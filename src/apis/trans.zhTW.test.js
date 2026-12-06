/**
 * 目標語言是臺灣繁體中文（zh-TW）時補齊臺灣用語的要求。
 *
 * 內建的 JSON 批次與非批次提示詞本來就有「臺灣繁體中文用語」這一句；XML、LINE 批次提示詞與
 * 字幕提示詞沒有，AI 詞典的提示詞更是整份簡體字。這裡檢查：
 * - 只在送出請求時補上，而且只補在內建提示詞後面；自訂提示詞、其他語言一個字都不動；
 * - AI 詞典改用繁體版的提示詞，其他語言與自訂提示詞照舊。
 * 預設提示詞本身不能改（它是譯文快取簽章的一部分），由 config/prompt.zhTW.test.js 另外鎖住。
 */
import {
  genTransReq,
  handleDict,
  handleSubtitle,
  handleSummarize,
} from "./trans";
import { resolveDictPromptSetting } from "./dictPrompt";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_GEMINI,
  OPT_TRANS_OPENAI,
  defaultDictPrompt,
  defaultDictPromptZhTW,
  defaultDictUserPrompt,
  defaultDictUserPromptZhTW,
  defaultNobatchPrompt,
  defaultNobatchUserPrompt,
  defaultSubtitlePrompt,
  defaultSystemPrompt,
  defaultSystemPromptLines,
  defaultSystemPromptXml,
  promptStyleNoteZhTW,
} from "../config";
import { fetchData } from "../libs/fetch";

jest.mock("query-string", () => ({
  stringify: (obj) => new URLSearchParams(obj).toString(),
}));

jest.mock("@streamparser/json", () =>
  jest.requireActual("../../node_modules/@streamparser/json/dist/cjs/index.js")
);

const { TextDecoder, TextEncoder } = require("util");
global.TextEncoder = global.TextEncoder || TextEncoder;
global.TextDecoder = global.TextDecoder || TextDecoder;

jest.mock("../libs/fetch", () => ({
  fetchData: jest.fn(),
  fetchStream: jest.fn(),
}));

jest.mock("../libs/docInfo", () => ({
  getDocInfo: () => ({ title: "", description: "", summary: "" }),
}));

const settingOf = (apiType, update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  key: "test-key",
  model: "test-model",
  useBatchFetch: true,
  useStream: false,
  fetchInterval: 0,
  fetchLimit: 1,
  httpTimeout: 1000,
  systemPrompt: defaultSystemPrompt,
  nobatchPrompt: defaultNobatchPrompt,
  nobatchUserPrompt: defaultNobatchUserPrompt,
  subtitlePrompt: defaultSubtitlePrompt,
  dictPrompt: defaultDictPrompt,
  dictUserPrompt: defaultDictUserPrompt,
  ...update,
});

// 整頁翻譯送出的請求：系統提示詞的內容（實際的呼叫是 to 放語言名稱、toLang 放代碼）
const pageSystemPrompt = async (update = {}, langs = {}) => {
  const [, init] = await genTransReq({
    ...settingOf(OPT_TRANS_OPENAI, update),
    texts: ["Hello <b>World</b>!"],
    from: "English",
    to: "Traditional Chinese",
    fromLang: "en",
    toLang: "zh-TW",
    ...langs,
  });
  return JSON.parse(init.body).messages[0].content;
};

const chat = (content) => ({
  choices: [{ message: { role: "assistant", content } }],
});
const firstBody = () => JSON.parse(fetchData.mock.calls[0][1].body);

afterEach(() => {
  jest.resetAllMocks();
});

describe("Taiwan wording note for batch presets", () => {
  test.each([
    ["XML", defaultSystemPromptXml],
    ["LINE", defaultSystemPromptLines],
  ])("%s preset with a zh-TW target ends with the note", async (_, preset) => {
    const prompt = await pageSystemPrompt({ systemPrompt: preset });

    expect(prompt).toBe(`${preset}\n\n${promptStyleNoteZhTW}`);
  });

  test.each([
    ["Japanese", { to: "Japanese", toLang: "ja" }],
    ["Simplified Chinese", { to: "Simplified Chinese", toLang: "zh-CN" }],
    ["English", { to: "English", toLang: "en" }],
  ])("XML preset with a %s target is left alone", async (_, langs) => {
    const prompt = await pageSystemPrompt(
      { systemPrompt: defaultSystemPromptXml },
      langs
    );

    expect(prompt).toBe(defaultSystemPromptXml);
  });

  // 內建的 JSON 批次提示詞規則 9 本來就有這一句，不重複加
  test("the default JSON preset is sent as is", async () => {
    await expect(pageSystemPrompt()).resolves.toBe(defaultSystemPrompt);
  });

  test("a custom batch prompt is never modified", async () => {
    const custom = `${defaultSystemPromptXml}\nExtra rule: keep it short.`;

    await expect(pageSystemPrompt({ systemPrompt: custom })).resolves.toBe(
      custom
    );
    await expect(
      pageSystemPrompt({ systemPrompt: "Translate the segments." })
    ).resolves.toBe("Translate the segments.");
  });

  // 非批次請求用的是 nobatchPrompt；就算 systemPrompt 欄位留著 XML 提示詞也不能加
  test("non-batch requests are not touched", async () => {
    const prompt = await pageSystemPrompt({
      useBatchFetch: false,
      systemPrompt: defaultSystemPromptXml,
    });

    expect(prompt).toBe(defaultNobatchPrompt);
  });

  test("Claude and Gemini get the note in their own system field", async () => {
    const args = {
      texts: ["Hello"],
      from: "English",
      to: "Traditional Chinese",
      fromLang: "en",
      toLang: "zh-TW",
    };
    const [, claudeInit] = await genTransReq({
      ...settingOf(OPT_TRANS_CLAUDE, { systemPrompt: defaultSystemPromptXml }),
      ...args,
    });
    const [, geminiInit] = await genTransReq({
      ...settingOf(OPT_TRANS_GEMINI, {
        systemPrompt: defaultSystemPromptLines,
      }),
      ...args,
    });

    expect(JSON.parse(claudeInit.body).system).toBe(
      `${defaultSystemPromptXml}\n\n${promptStyleNoteZhTW}`
    );
    expect(JSON.parse(geminiInit.body).contents[0].parts[0].text).toBe(
      `${defaultSystemPromptLines}\n\n${promptStyleNoteZhTW}`
    );
  });

  test("the note asks for Taiwan wording and full-width punctuation", () => {
    expect(promptStyleNoteZhTW).toContain("zh-TW");
    expect(promptStyleNoteZhTW).toContain("臺灣繁體中文用語");
    expect(promptStyleNoteZhTW).toMatch(/full-width punctuation/i);
    expect(promptStyleNoteZhTW).not.toMatch(/\{\{\w+\}\}/);
  });
});

describe("Taiwan wording note for AI subtitles", () => {
  const events = [
    { start: 0, end: 1000, text: "Good" },
    { start: 1000, end: 2000, text: "morning." },
  ];
  const reply = chat('[{"s":0,"e":1,"o":"Good morning.","t":"早安。"}]');

  // 字幕請求只帶語言代碼（from／to），沒有 toLang
  const subtitleSystemPrompt = async (to, update = {}) => {
    fetchData.mockResolvedValueOnce(reply);
    await handleSubtitle({
      events,
      from: "en",
      to,
      apiSetting: settingOf(OPT_TRANS_OPENAI, update),
    });
    return firstBody().messages[0].content;
  };

  test("the built-in subtitle prompt with a zh-TW target ends with the note", async () => {
    const prompt = await subtitleSystemPrompt("zh-TW");

    expect(prompt.endsWith(`\n\n${promptStyleNoteZhTW}`)).toBe(true);
    expect(prompt).toContain("Target Language: zh-TW.");
    // 前面仍然是完整的內建字幕提示詞（佔位符已代入）
    expect(prompt).toContain('"t":"早上好。"}]');
  });

  test.each(["ja", "zh-CN", "en"])("a %s target gets no note", async (to) => {
    const prompt = await subtitleSystemPrompt(to);

    expect(prompt).not.toContain(promptStyleNoteZhTW);
    expect(prompt.endsWith('"t":"早上好。"}]')).toBe(true);
  });

  test("a custom subtitle prompt is never modified", async () => {
    const custom = 'Segment into {"s":0,"e":0} by id. Target: {{to}}.';

    await expect(
      subtitleSystemPrompt("zh-TW", { subtitlePrompt: custom })
    ).resolves.toBe('Segment into {"s":0,"e":0} by id. Target: zh-TW.');
  });
});

describe("AI dictionary in Taiwan Traditional Chinese", () => {
  const lookUp = async (toLang, update = {}) => {
    fetchData.mockResolvedValueOnce(chat("## 詞條：library"));
    await handleDict({
      text: "library",
      from: "English",
      to: toLang === "zh-TW" ? "Traditional Chinese" : "Simplified Chinese",
      fromLang: "en",
      toLang,
      apiSetting: settingOf(OPT_TRANS_OPENAI, update),
      context: "The library closes at six.",
    });
    return firstBody().messages;
  };

  test("the built-in prompt with a zh-TW target uses the Traditional template", async () => {
    const messages = await lookUp("zh-TW");

    expect(messages[0].content).toBe(defaultDictPromptZhTW);
    expect(messages[1].content).toContain("## [Target / 目標文字] (Required)");
    expect(messages[1].content).toContain(
      "所在段落：The library closes at six."
    );
    expect(messages[1].content.endsWith("library")).toBe(true);
    // 翻譯用的那一句不會加到詞典請求
    expect(messages[0].content).not.toContain(promptStyleNoteZhTW);
  });

  test("old settings without a dictionary user prompt also switch", async () => {
    const messages = await lookUp("zh-TW", { dictUserPrompt: undefined });

    expect(messages[0].content).toBe(defaultDictPromptZhTW);
    expect(messages[1].content).toContain("目標文字");
  });

  test("other target languages keep the built-in prompt", async () => {
    const messages = await lookUp("zh-CN");

    expect(messages[0].content).toBe(defaultDictPrompt);
    expect(messages[1].content).toContain("## [Target / 目标文本] (Required)");
  });

  test("a custom dictionary prompt is never replaced", async () => {
    const messages = await lookUp("zh-TW", {
      dictPrompt: "Explain {{text}} briefly.",
      dictUserPrompt: "Word: {{text}}",
    });

    expect(messages[0].content).toBe("Explain library briefly.");
    expect(messages[1].content).toBe("Word: library");
  });

  test("a custom user prompt keeps the whole pair as configured", async () => {
    const messages = await lookUp("zh-TW", {
      dictUserPrompt: "Word: {{text}}",
    });

    expect(messages[0].content).toBe(defaultDictPrompt);
    expect(messages[1].content).toBe("Word: library");
  });

  test("resolveDictPromptSetting returns the same object when nothing changes", () => {
    const custom = settingOf(OPT_TRANS_OPENAI, { dictPrompt: "custom" });
    const builtin = settingOf(OPT_TRANS_OPENAI);

    expect(resolveDictPromptSetting(custom, "zh-TW")).toBe(custom);
    expect(resolveDictPromptSetting(builtin, "ja")).toBe(builtin);
    expect(resolveDictPromptSetting(undefined, "zh-TW")).toBeUndefined();

    const resolved = resolveDictPromptSetting(builtin, "zh-TW");
    expect(resolved).not.toBe(builtin);
    expect(resolved).toMatchObject({
      dictPrompt: defaultDictPromptZhTW,
      dictUserPrompt: defaultDictUserPromptZhTW,
      dictPromptSlug: builtin.dictPromptSlug,
    });
    // 已經換過的設定再傳一次不會再變
    expect(resolveDictPromptSetting(resolved, "zh-TW")).toBe(resolved);
    // 呼叫端的設定沒有被改到
    expect(builtin.dictPrompt).toBe(defaultDictPrompt);
  });
});

describe("requests that must not get the note", () => {
  test("the video summary request is unchanged", async () => {
    fetchData.mockResolvedValueOnce(chat("summary"));

    await handleSummarize({
      title: "t",
      description: "d",
      transcript: "hello",
      apiSetting: settingOf(OPT_TRANS_OPENAI, {
        systemPrompt: defaultSystemPromptXml,
      }),
    });

    expect(firstBody().messages[0].content).not.toContain(promptStyleNoteZhTW);
  });
});
