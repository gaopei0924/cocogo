/**
 * 臺灣用語的補充不能動到既有的快取鍵。
 *
 * - 整頁翻譯與字幕：補的那一句只加在送出的請求上，快取簽章照舊用設定裡的提示詞原文計算，
 *   讀過的頁面、看過的字幕不會因為升級而重新翻譯。
 * - AI 詞典：只有「目標語言是 zh-TW、而且還在用內建的簡體詞典提示詞」這一種情況改用繁體版，
 *   簽章跟著變（以前快取的簡體釋義不再拿出來）；其他語言與自訂提示詞的簽章輸入一個位元組都不變。
 */
import {
  apiDict,
  apiSubtitle,
  apiTranslate,
  clearPromptCacheSigMemo,
} from "./index";
import { handleDict, handleSubtitle } from "./trans";
import { getBatchQueue } from "../libs/batchQueue";
import { getHttpCachePolyfill, putHttpCachePolyfill } from "../libs/cache";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_OPENAI,
  defaultDictPrompt,
  defaultDictPromptZhTW,
  defaultDictUserPrompt,
  defaultDictUserPromptZhTW,
  defaultSubtitlePrompt,
  defaultSystemPromptLines,
  defaultSystemPromptXml,
  promptStyleNoteZhTW,
} from "../config";

jest.mock("query-string", () => ({
  stringify: (obj) => new URLSearchParams(obj).toString(),
}));

jest.mock("../libs/fetch", () => ({
  fetchData: jest.fn(),
  fnPolyfill: jest.fn(),
}));

jest.mock("../libs/browser", () => ({
  isBuiltinAIAvailable: true,
}));

jest.mock("../libs/cache", () => ({
  getHttpCachePolyfill: jest.fn(),
  putHttpCachePolyfill: jest.fn(),
}));

jest.mock("../libs/docInfo", () => ({
  getDocInfo: () => ({ title: "Doc", description: "Desc", summary: "Summary" }),
}));

jest.mock("../libs/batchQueue", () => ({
  getBatchQueue: jest.fn(),
}));

jest.mock("../libs/pool", () => ({
  getFetchPool: jest.fn(() => ({
    push: (fn, args) => fn(args),
  })),
}));

const mockGetCacheDigest = jest.fn();

jest.mock("../libs/cacheDigest", () => ({
  getCacheDigest: (...args) => mockGetCacheDigest(...args),
}));

jest.mock("./trans", () => ({
  handleTranslate: jest.fn(),
  handleDict: jest.fn(),
  handleSubtitle: jest.fn(),
  handleSummarize: jest.fn(),
}));

const openAiSetting = (update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  apiSlug: "openai_test",
  key: "test-key",
  model: "test-model",
  tone: "",
  aiTerms: "",
  useBatchFetch: true,
  useStream: false,
  dictPrompt: defaultDictPrompt,
  dictUserPrompt: defaultDictUserPrompt,
  subtitlePrompt: defaultSubtitlePrompt,
  ...update,
});

// 送去算提示詞簽章的文字（第一行是範圍）
const signedTexts = (scope) =>
  mockGetCacheDigest.mock.calls
    .map(([text]) => text)
    .filter((text) => text.startsWith(`${scope}\n`));

const lookUp = (toLang, update) =>
  apiDict({
    text: "library",
    fromLang: "en",
    toLang,
    apiSetting: openAiSetting(update),
    context: "The library is open.",
  });

beforeEach(() => {
  clearPromptCacheSigMemo();
  // 雜湊替身：內容不同，簽章（取前 16 個字元）就不同
  mockGetCacheDigest.mockImplementation(async (text) =>
    Array.from(text)
      .reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % 0xfffffff, 7)
      .toString(16)
      .padEnd(64, "0")
  );
  getHttpCachePolyfill.mockResolvedValue(null);
  handleDict.mockResolvedValue("## 詞條：library");
});

afterEach(() => {
  jest.clearAllMocks();
});

describe("apiDict prompt signature and the Traditional template", () => {
  test("zh-TW with the built-in prompt: signs and sends the Traditional template", async () => {
    await lookUp("zh-TW");

    expect(signedTexts("dict")).toEqual([
      [
        "dict",
        defaultDictPromptZhTW,
        defaultDictUserPromptZhTW,
        "test-model",
        "",
        "",
        "",
      ].join("\n"),
    ]);
    expect(handleDict.mock.calls[0][0].apiSetting).toMatchObject({
      dictPrompt: defaultDictPromptZhTW,
      dictUserPrompt: defaultDictUserPromptZhTW,
    });
  });

  // 既有使用者的詞典快取：簽章輸入與 2.2.2 完全相同
  test.each(["zh-CN", "ja", "en"])(
    "%s with the built-in prompt: the signed text is unchanged",
    async (toLang) => {
      await lookUp(toLang);

      expect(signedTexts("dict")).toEqual([
        [
          "dict",
          defaultDictPrompt,
          defaultDictUserPrompt,
          "test-model",
          "",
          "",
          "",
        ].join("\n"),
      ]);
      expect(handleDict.mock.calls[0][0].apiSetting).toMatchObject({
        dictPrompt: defaultDictPrompt,
        dictUserPrompt: defaultDictUserPrompt,
      });
    }
  );

  test("zh-TW with a custom prompt: the signed text is unchanged", async () => {
    const custom = {
      dictPrompt: "Explain {{text}} in Traditional Chinese.",
      dictUserPrompt: "Word: {{text}}",
    };

    await lookUp("zh-TW", custom);

    expect(signedTexts("dict")).toEqual([
      [
        "dict",
        custom.dictPrompt,
        custom.dictUserPrompt,
        "test-model",
        "",
        "",
        "",
      ].join("\n"),
    ]);
    expect(handleDict.mock.calls[0][0].apiSetting).toMatchObject(custom);
  });

  // 以前用簡體提示詞查到的釋義存在另一個鍵底下，換成繁體版後不會再被拿出來
  test("zh-TW look-ups no longer share a cache entry with the Simplified prompt", async () => {
    await lookUp("zh-TW");
    await lookUp("zh-CN");

    const sigOf = (cacheUrl) =>
      new URLSearchParams(cacheUrl.split("?")[1]).get("promptSig");
    const [zhTW, zhCN] = putHttpCachePolyfill.mock.calls.map(([url]) =>
      sigOf(url)
    );

    expect(zhTW).toHaveLength(16);
    expect(zhCN).toHaveLength(16);
    expect(zhTW).not.toBe(zhCN);
  });
});

describe("page and subtitle signatures ignore the Taiwan note", () => {
  test.each([
    ["XML", defaultSystemPromptXml],
    ["LINE", defaultSystemPromptLines],
  ])(
    "%s batch preset with a zh-TW target signs the preset as stored",
    async (_, preset) => {
      getBatchQueue.mockImplementation(() => ({
        addTask: jest.fn().mockResolvedValue(["譯文", ""]),
      }));

      await apiTranslate({
        text: "hello",
        fromLang: "en",
        toLang: "zh-TW",
        apiSetting: openAiSetting({ systemPrompt: preset }),
        useCache: false,
      });

      expect(signedTexts("batch")).toEqual([
        ["batch", preset, "test-model", "", "", ""].join("\n"),
      ]);
      mockGetCacheDigest.mock.calls.forEach(([text]) => {
        expect(text).not.toContain(promptStyleNoteZhTW);
      });
    }
  );

  test("the built-in subtitle prompt with a zh-TW target signs the preset as stored", async () => {
    handleSubtitle.mockResolvedValue([
      { start: 0, end: 1000, text: "hello", translation: "哈囉" },
    ]);

    await apiSubtitle({
      videoId: "video",
      chunkSign: "0-1",
      fromLang: "en",
      toLang: "zh-TW",
      events: [{ start: 0, end: 1000, text: "hello" }],
      apiSetting: openAiSetting(),
    });

    expect(signedTexts("subtitle")).toEqual([
      ["subtitle", defaultSubtitlePrompt].join("\n"),
    ]);
    // 交給 handleSubtitle 的設定也還是原本那一份（那一句由 genTransReq 在送出時補上）
    expect(handleSubtitle.mock.calls[0][0].apiSetting.subtitlePrompt).toBe(
      defaultSubtitlePrompt
    );
  });
});
