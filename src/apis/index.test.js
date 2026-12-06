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

jest.mock("../libs/request", () => ({
  normalizeHttpTimeout: (timeout) => {
    const normalizedTimeout = timeout || 30;
    return normalizedTimeout > 600
      ? normalizedTimeout
      : normalizedTimeout * 1000;
  },
}));

const mockSha256 = jest.fn();
const mockGetCacheDigest = jest.fn();

jest.mock("../libs/utils", () => ({
  sha256: (...args) => mockSha256(...args),
  withTimeout: jest.fn((promise) => promise),
}));

jest.mock("../libs/cacheDigest", () => ({
  getCacheDigest: (...args) => mockGetCacheDigest(...args),
}));

jest.mock("./trans", () => ({
  handleTranslate: jest.fn(),
  handleDict: jest.fn(),
  handleSubtitle: jest.fn(),
  handleSummarize: jest.fn(),
}));

import {
  apiDict,
  apiSubtitle,
  apiSummarizeContext,
  apiTranslate,
  clearPromptCacheSigMemo,
} from "./index";
import { TEXT_FORMAT_HTML, TEXT_FORMAT_TEXT } from "./textFormat";
import {
  handleDict,
  handleSubtitle,
  handleSummarize,
  handleTranslate,
} from "./trans";
import { fnPolyfill } from "../libs/fetch";
import { withTimeout } from "../libs/utils";
import { getBatchQueue } from "../libs/batchQueue";
import { getFetchPool } from "../libs/pool";
import { getHttpCachePolyfill, putHttpCachePolyfill } from "../libs/cache";
import {
  DEFAULT_API_LIST,
  DEFAULT_API_SETTING,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_DEEPL,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENAI,
} from "../config";

// 提示詞簽章會記住雜湊結果；各測試換了雜湊的替身，每個測試都從頭算
beforeEach(() => {
  clearPromptCacheSigMemo();
});

const getOpenAiApiSetting = (systemPrompt) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  apiSlug: "openai_test",
  key: "test-key",
  model: "test-model",
  useBatchFetch: true,
  useStream: false,
  systemPrompt,
});

const getBuiltinAiApiSetting = (httpTimeout) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_BUILTINAI),
  apiSlug: `builtinai_${httpTimeout}`,
  fetchInterval: 100,
  fetchLimit: 1,
  httpTimeout,
});

describe("apiTranslate BuiltinAI timeout", () => {
  beforeEach(() => {
    mockGetCacheDigest.mockResolvedValue("a".repeat(64));
    getFetchPool.mockReturnValue({
      push: (fn, args) => fn(args),
    });
    withTimeout.mockImplementation((promise) => promise);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("converts second-based timeout before calling withTimeout", async () => {
    fnPolyfill.mockResolvedValueOnce(["translated text", "en", ""]);

    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: getBuiltinAiApiSetting(30),
      useCache: false,
    });

    expect(withTimeout.mock.calls[0][1]).toBe(30000);
  });

  test("keeps legacy millisecond timeout before calling withTimeout", async () => {
    fnPolyfill.mockResolvedValueOnce(["translated text", "en", ""]);

    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: getBuiltinAiApiSetting(30000),
      useCache: false,
    });

    expect(withTimeout.mock.calls[0][1]).toBe(30000);
  });

  test("includes BuiltinAI error reason in thrown message", async () => {
    fnPolyfill.mockResolvedValueOnce([
      "",
      "auto",
      "Automatic detection of source language failed: low confidence",
    ]);

    await expect(
      apiTranslate({
        text: "hello",
        fromLang: "auto",
        toLang: "zh-CN",
        apiSetting: getBuiltinAiApiSetting(30),
        useCache: false,
      })
    ).rejects.toThrow(
      "apiBuiltinAITranslate got error: Automatic detection of source language failed: low confidence"
    );
  });
});

describe("apiDict", () => {
  beforeEach(() => {
    mockGetCacheDigest.mockImplementation(async (text) =>
      text.includes("dictionary prompt B") ||
      text.includes("dictionary user prompt B")
        ? "b".repeat(64)
        : "a".repeat(64)
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("delegates to dictionary handler with prompt and context", async () => {
    handleDict.mockResolvedValueOnce("## dictionary");

    const apiSetting = {
      ...getOpenAiApiSetting("batch prompt"),
      dictPrompt: "dictionary prompt {{context}} {{text}}",
    };
    const result = await apiDict({
      text: "library",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting,
      context: "The library is open.",
    });

    expect(result).toBe("## dictionary");
    expect(handleDict).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "library",
        fromLang: "en",
        toLang: "zh-CN",
        apiSetting,
        context: "The library is open.",
      })
    );
    expect(mockGetCacheDigest).toHaveBeenCalledWith(
      expect.stringContaining("The library is open."),
      "prompt-cache"
    );
    expect(getBatchQueue).not.toHaveBeenCalled();
  });

  test("returns cached dictionary markdown without calling handler", async () => {
    getHttpCachePolyfill.mockResolvedValueOnce({ markdown: "cached markdown" });

    const result = await apiDict({
      text: "library",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: {
        ...getOpenAiApiSetting("batch prompt"),
        dictPrompt: "dictionary prompt A",
      },
      context: "The library is open.",
    });

    expect(result).toBe("cached markdown");
    expect(handleDict).not.toHaveBeenCalled();
    expect(putHttpCachePolyfill).not.toHaveBeenCalled();
  });

  test("writes dictionary markdown cache using dictionary prompt signature", async () => {
    getHttpCachePolyfill.mockResolvedValue(null);
    handleDict.mockResolvedValueOnce("fresh markdown");

    await apiDict({
      text: "library",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: {
        ...getOpenAiApiSetting("batch prompt"),
        dictPrompt: "dictionary prompt B",
        dictUserPrompt: "dictionary user prompt A",
      },
      context: "The library is open.",
    });

    expect(putHttpCachePolyfill).toHaveBeenCalledWith(
      expect.stringContaining("promptSig=bbbbbbbbbbbbbbbb"),
      null,
      { markdown: "fresh markdown" }
    );
  });

  test("dictionary prompt signature includes dictionary user prompt", async () => {
    getHttpCachePolyfill.mockResolvedValue(null);
    handleDict.mockResolvedValueOnce("fresh markdown");

    await apiDict({
      text: "library",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: {
        ...getOpenAiApiSetting("batch prompt"),
        dictPrompt: "dictionary prompt A",
        dictUserPrompt: "dictionary user prompt B",
      },
      context: "The library is open.",
    });

    expect(putHttpCachePolyfill).toHaveBeenCalledWith(
      expect.stringContaining("promptSig=bbbbbbbbbbbbbbbb"),
      null,
      { markdown: "fresh markdown" }
    );
  });
});

describe("apiTranslate prompt queue isolation", () => {
  beforeEach(() => {
    mockGetCacheDigest.mockImplementation(async (text) =>
      text.includes("batch prompt B") ? "b".repeat(64) : "a".repeat(64)
    );
    getBatchQueue.mockImplementation(() => ({
      addTask: jest.fn().mockResolvedValue(["translated text", ""]),
    }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("uses prompt signature in batch queue key", async () => {
    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: getOpenAiApiSetting("batch prompt A"),
      useCache: false,
    });
    await apiTranslate({
      text: "world",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: getOpenAiApiSetting("batch prompt B"),
      useCache: false,
    });

    const queueKeys = getBatchQueue.mock.calls.map(([key]) => key);

    expect(queueKeys).toHaveLength(2);
    expect(queueKeys[0]).toContain("_aaaaaaaaaaaaaaaa");
    expect(queueKeys[1]).toContain("_bbbbbbbbbbbbbbbb");
    expect(queueKeys[0]).not.toBe(queueKeys[1]);
  });

  test("does not include subtitle prompt in batch queue key", async () => {
    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: {
        ...getOpenAiApiSetting("batch prompt A"),
        subtitlePrompt: "subtitle prompt A",
      },
      useCache: false,
    });
    // 簽章會記住；清掉才看得到第二次送去雜湊的內容
    clearPromptCacheSigMemo();
    await apiTranslate({
      text: "world",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: {
        ...getOpenAiApiSetting("batch prompt A"),
        subtitlePrompt: "subtitle prompt B",
      },
      useCache: false,
    });

    const queueKeys = getBatchQueue.mock.calls.map(([key]) => key);
    const signedTexts = mockGetCacheDigest.mock.calls.map(([text]) => text);

    expect(queueKeys).toHaveLength(2);
    expect(queueKeys[0]).toBe(queueKeys[1]);
    expect(signedTexts[0]).not.toContain("subtitle prompt A");
    expect(signedTexts[1]).not.toContain("subtitle prompt B");
  });

  test("does not include prompt slug in batch queue key", async () => {
    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: {
        ...getOpenAiApiSetting("batch prompt A"),
        batchPromptSlug: "prompt_a",
      },
      useCache: false,
    });
    // 簽章會記住；清掉才看得到第二次送去雜湊的內容
    clearPromptCacheSigMemo();
    await apiTranslate({
      text: "world",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: {
        ...getOpenAiApiSetting("batch prompt A"),
        batchPromptSlug: "prompt_b",
      },
      useCache: false,
    });

    const queueKeys = getBatchQueue.mock.calls.map(([key]) => key);
    const signedTexts = mockGetCacheDigest.mock.calls.map(([text]) => text);

    expect(queueKeys).toHaveLength(2);
    expect(queueKeys[0]).toBe(queueKeys[1]);
    expect(signedTexts[0]).not.toContain("prompt_a");
    expect(signedTexts[1]).not.toContain("prompt_b");
  });
});

// 長頁面不用一批等一批：AI 服務的批次佇列最多同時兩批，要照順序帶上下文時、其他引擎維持一次一批
describe("apiTranslate batch concurrency", () => {
  beforeEach(() => {
    mockGetCacheDigest.mockResolvedValue("a".repeat(64));
    getBatchQueue.mockImplementation(() => ({
      addTask: jest.fn().mockResolvedValue(["譯文", ""]),
    }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // 回傳這次建立佇列時的 [key, taskFn, options]
  const queueFor = async (apiSetting) => {
    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting,
      useCache: false,
    });
    const { calls } = getBatchQueue.mock;
    return calls[calls.length - 1];
  };

  test("AI services allow two batches at a time", async () => {
    const [, , options] = await queueFor(getOpenAiApiSetting("batch prompt A"));

    expect(options.maxConcurrent).toBe(2);
  });

  test("with context on, batches stay one at a time in a queue of their own", async () => {
    const [plainKey] = await queueFor(getOpenAiApiSetting("batch prompt A"));
    const [contextKey, , options] = await queueFor({
      ...getOpenAiApiSetting("batch prompt A"),
      useContext: true,
    });

    expect(options.maxConcurrent).toBe(1);
    expect(contextKey).not.toBe(plainKey);
  });

  test("engines that are not AI keep one batch at a time", async () => {
    const [, , options] = await queueFor({
      ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_DEEPL),
      apiSlug: "deepl_test",
      key: "test-key",
      useBatchFetch: true,
    });

    expect(options.maxConcurrent).toBe(1);
  });

  // 開著的分頁換上新的設定（見 libs/liveSetting.js）：批次只用第一筆的設定送出，新的段落不能搭上舊設定那一批
  test("a new key, URL, model or batch size gets a queue of its own; the same setting shares one", async () => {
    const [baseKey] = await queueFor(getOpenAiApiSetting("batch prompt A"));
    const [sameKey] = await queueFor(getOpenAiApiSetting("batch prompt A"));
    const changed = [];
    for (const patch of [
      { key: "new-key" },
      { url: "https://proxy.example.test/v1/chat/completions" },
      { model: "other-model" },
      { batchSize: 3 },
    ]) {
      const [key] = await queueFor({
        ...getOpenAiApiSetting("batch prompt A"),
        ...patch,
      });
      changed.push(key);
    }

    expect(sameKey).toBe(baseKey);
    changed.forEach((key) => expect(key).not.toBe(baseKey));
    expect(new Set(changed).size).toBe(changed.length);
    // 鍵裡只有雜湊，沒有金鑰本身
    [baseKey, ...changed].forEach((key) => {
      expect(key).not.toContain("test-key");
      expect(key).not.toContain("new-key");
    });
  });

  test("Ollama keeps one batch at a time", async () => {
    const [, , options] = await queueFor({
      ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OLLAMA),
      apiSlug: "ollama_test",
      useBatchFetch: true,
      useStream: false,
    });

    expect(options.maxConcurrent).toBe(1);
  });
});

// 同一句正在翻的時候，後面一模一樣的請求等同一個結果，不再各送一次
describe("apiTranslate identical requests in flight", () => {
  let addTask;
  let pending;

  // 讓還在等快取、提示詞簽章的呼叫走到送出（或跟著等）那一步
  const ticks = async (count = 10) => {
    for (let i = 0; i < count; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };

  const translate = (text, extra = {}) =>
    apiTranslate({
      text,
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: getOpenAiApiSetting("batch prompt A"),
      ...extra,
    });

  const abortError = () =>
    new DOMException("The operation was aborted.", "AbortError");

  beforeEach(() => {
    mockGetCacheDigest.mockResolvedValue("a".repeat(64));
    pending = [];
    addTask = jest.fn(
      () =>
        new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        })
    );
    getBatchQueue.mockImplementation(() => ({ addTask }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("the same text requested twice is sent once and both callers get it", async () => {
    const first = translate("Reply");
    const second = translate("Reply");
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(1);

    pending[0].resolve(["回覆", ""]);

    await expect(first).resolves.toMatchObject({ trText: "回覆" });
    await expect(second).resolves.toMatchObject({ trText: "回覆" });
    expect(putHttpCachePolyfill).toHaveBeenCalledTimes(1);
  });

  test("a failure reaches every waiting caller but is not remembered", async () => {
    const first = translate("Share");
    const second = translate("Share");
    await ticks();
    pending[0].reject(new Error("boom"));

    await expect(first).rejects.toThrow("boom");
    await expect(second).rejects.toThrow("boom");

    // 下一次照常重送
    const again = translate("Share");
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(2);
    pending[1].resolve(["分享", ""]);
    await expect(again).resolves.toMatchObject({ trText: "分享" });
  });

  test("a waiting caller that gives up does not cancel the request", async () => {
    const controller = new AbortController();
    const first = translate("Like");
    const second = translate("Like", { signal: controller.signal });
    await ticks();

    controller.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });

    pending[0].resolve(["讚", ""]);
    await expect(first).resolves.toMatchObject({ trText: "讚" });
    expect(addTask).toHaveBeenCalledTimes(1);
  });

  test("when the first caller gives up, the ones waiting translate on their own", async () => {
    const controller = new AbortController();
    const first = translate("Copy", { signal: controller.signal });
    const second = translate("Copy");
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(1);

    controller.abort();
    // 已經被取消的那一筆不再讓新的呼叫跟著等
    const third = translate("Copy");
    pending[0].reject(abortError());
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await ticks();

    expect(addTask).toHaveBeenCalledTimes(2);
    pending[1].resolve(["複製", ""]);
    await expect(second).resolves.toMatchObject({ trText: "複製" });
    await expect(third).resolves.toMatchObject({ trText: "複製" });
  });

  test("when translation is turned off, waiting callers are not resent", async () => {
    const first = translate("Edit");
    const second = translate("Edit");
    await ticks();

    // 關掉翻譯時請求池被清空，呼叫端本身沒有被取消
    pending[0].reject(abortError());

    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(1);
  });

  test("other formats and calls that skip the cache are not shared", async () => {
    const all = [
      translate("Delete"),
      translate("Delete", { textFormat: TEXT_FORMAT_HTML }),
      translate("Delete", { useCache: false }),
    ];
    await ticks();

    expect(addTask).toHaveBeenCalledTimes(3);
    pending.forEach(({ resolve }) => resolve(["刪除", ""]));
    await expect(Promise.all(all)).resolves.toHaveLength(3);
  });

  test("a finished translation is no longer shared", async () => {
    const first = translate("Quote");
    await ticks();
    pending[0].resolve(["引用", ""]);
    await first;

    // 快取的替身沒有存東西：完成後同一句會再送一次（實際上會由快取接手）
    const second = translate("Quote");
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(2);
    pending[1].resolve(["引用", ""]);
    await expect(second).resolves.toMatchObject({ trText: "引用" });
  });
});

describe("apiTranslate text format forwarding", () => {
  let addTask;

  beforeEach(() => {
    mockGetCacheDigest.mockResolvedValue("a".repeat(64));
    addTask = jest.fn().mockResolvedValue(["譯文", ""]);
    getBatchQueue.mockImplementation(() => ({ addTask }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const translateAs = (textFormat, update = {}) =>
    apiTranslate({
      text: "<i1>Italic</i1>",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: { ...getOpenAiApiSetting("batch prompt A"), ...update },
      useCache: false,
      fallbackOnMissingKey: true,
      ...(textFormat && { textFormat }),
    });

  // 批次結果要知道是不是 html，才不會把 <i1> 佔位標籤解碼掉
  test("passes textFormat to the batch task", async () => {
    await translateAs(TEXT_FORMAT_HTML);
    await translateAs();

    expect(addTask.mock.calls[0][1].textFormat).toBe(TEXT_FORMAT_HTML);
    expect(addTask.mock.calls[1][1].textFormat).toBe(TEXT_FORMAT_TEXT);
  });

  // 一個批次只用第一筆任務的參數，整頁（html）與劃詞框（text）不能併進同一個請求
  test("keeps html and plain text tasks in different batch queues", async () => {
    await translateAs(TEXT_FORMAT_HTML);
    await translateAs(TEXT_FORMAT_TEXT);

    const [htmlKey, textKey] = getBatchQueue.mock.calls.map(([key]) => key);
    expect(htmlKey.startsWith("openai_test_")).toBe(true);
    expect(htmlKey).not.toBe(textKey);
  });

  test("passes textFormat to a single non-batch request", async () => {
    async function* single() {
      yield { id: 0, result: ["譯文", ""] };
    }
    handleTranslate.mockImplementationOnce(single);

    await translateAs(TEXT_FORMAT_HTML, { useBatchFetch: false });

    expect(handleTranslate).toHaveBeenCalledWith(
      ["<i1>Italic</i1>"],
      expect.objectContaining({ textFormat: TEXT_FORMAT_HTML })
    );
  });

  test("passes textFormat through the missing-key fallback", async () => {
    await translateAs(TEXT_FORMAT_HTML, { key: "" });

    expect(addTask.mock.calls[0][1].apiSetting).toBe(DEFAULT_API_SETTING);
    expect(addTask.mock.calls[0][1].textFormat).toBe(TEXT_FORMAT_HTML);
  });
});

// 換模型、語氣或術語後，已讀過的頁面要重新翻譯，不能一直顯示快取裡的舊譯文
describe("apiTranslate cache key settings", () => {
  const { createHash } = require("crypto");
  const fakeDigest = (text) => createHash("sha256").update(text).digest("hex");

  beforeEach(() => {
    mockGetCacheDigest.mockImplementation(async (text) => fakeDigest(text));
    getHttpCachePolyfill.mockResolvedValue(null);
    getBatchQueue.mockImplementation(() => ({
      addTask: jest.fn().mockResolvedValue(["譯文", ""]),
    }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const translateWith = async (update = {}, glossary) => {
    if (update.useBatchFetch === false) {
      handleTranslate.mockImplementationOnce(async function* () {
        yield { id: 0, result: ["譯文", ""] };
      });
    }
    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: { ...getOpenAiApiSetting("batch prompt A"), ...update },
      glossary,
    });
    return {
      cacheUrl: getHttpCachePolyfill.mock.calls.at(-1)[0],
      queueKey: getBatchQueue.mock.calls.at(-1)?.[0],
    };
  };

  test.each([
    ["model", { model: "model-a" }, { model: "model-b" }],
    ["tone", { tone: "formal" }, { tone: "casual" }],
    ["aiTerms", { aiTerms: "Frodo,佛羅多" }, { aiTerms: "Frodo,佛羅" }],
    [
      "model (non-batch)",
      { useBatchFetch: false, model: "model-a" },
      { useBatchFetch: false, model: "model-b" },
    ],
  ])("a different %s gives a different cache key", async (_, a, b) => {
    const first = await translateWith(a);
    const second = await translateWith(b);

    expect(first.cacheUrl).not.toBe(second.cacheUrl);
  });

  test("a different rule glossary gives a different cache key", async () => {
    const first = await translateWith({}, { Frodo: "佛羅多" });
    const second = await translateWith({}, { Frodo: "福多" });

    expect(first.cacheUrl).not.toBe(second.cacheUrl);
  });

  test("glossary order and an empty glossary do not change the key", async () => {
    const first = await translateWith({}, { Sam: "山姆", Frodo: "佛羅多" });
    const second = await translateWith({}, { Frodo: "佛羅多", Sam: "山姆" });
    const none = await translateWith({});
    const empty = await translateWith({}, {});

    expect(first.cacheUrl).toBe(second.cacheUrl);
    expect(none.cacheUrl).toBe(empty.cacheUrl);
  });

  test("identical settings give identical keys", async () => {
    const first = await translateWith({ model: "model-a" });
    const second = await translateWith({ model: "model-a" });

    expect(first.cacheUrl).toBe(second.cacheUrl);
    expect(first.queueKey).toBe(second.queueKey);
  });

  // 一個批次只用第一筆任務的設定送出，不同模型的段落不能併進同一個請求
  test("tasks for different models use different batch queues", async () => {
    const first = await translateWith({ model: "model-a" });
    const second = await translateWith({ model: "model-b" });

    expect(first.queueKey).not.toBe(second.queueKey);
  });

  test("the AI dictionary cache key also follows the model", async () => {
    const lookUp = async (model) => {
      handleDict.mockResolvedValueOnce("## library");
      await apiDict({
        text: "library",
        fromLang: "en",
        toLang: "zh-TW",
        apiSetting: {
          ...getOpenAiApiSetting("batch prompt"),
          dictPrompt: "dictionary prompt",
          model,
        },
        docInfo: { title: "Doc" },
      });
      return getHttpCachePolyfill.mock.calls.at(-1)[0];
    };

    expect(await lookUp("model-a")).not.toBe(await lookUp("model-b"));
    expect(await lookUp("model-a")).toBe(await lookUp("model-a"));
  });

  // Google、DeepL、Microsoft 這類非 AI 引擎的快取鍵維持原樣，舊快取照常可用
  test("plain engines keep their pre-change cache key", async () => {
    getBatchQueue.mockImplementation(() => ({
      addTask: jest.fn().mockResolvedValue(["你好", "en"]),
    }));

    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: { ...DEFAULT_API_SETTING, model: "ignored", tone: "x" },
      glossary: { Frodo: "佛羅多" },
    });

    expect(mockGetCacheDigest).toHaveBeenCalledWith("plain", "prompt-cache");
    expect(getHttpCachePolyfill.mock.calls[0][0]).toContain(
      `promptSig=${fakeDigest("plain").slice(0, 16)}`
    );
  });

  // 升版不能讓讀過的頁面重新翻譯、重新計費：鍵裡的版本固定是 2.2.0 用的「2.2」，
  // 2.2.0 存下的快取也繼續有效
  describe("app version", () => {
    const realVersion = process.env.REACT_APP_VERSION;

    afterEach(() => {
      process.env.REACT_APP_VERSION = realVersion;
    });

    test("a version bump keeps the translation cache key", async () => {
      const keyAt = async (appVersion) => {
        process.env.REACT_APP_VERSION = appVersion;
        return (await translateWith({ model: "model-a" })).cacheUrl;
      };

      const at220 = await keyAt("2.2.0");
      expect(at220).toContain("&version=2.2&");
      expect(await keyAt("2.2.1")).toBe(at220);
      expect(await keyAt("2.3.0")).toBe(at220);
      expect(await keyAt("3.0.0")).toBe(at220);
    });

    test("a version bump keeps the AI dictionary cache key", async () => {
      const keyAt = async (appVersion) => {
        process.env.REACT_APP_VERSION = appVersion;
        handleDict.mockResolvedValueOnce("## library");
        await apiDict({
          text: "library",
          fromLang: "en",
          toLang: "zh-TW",
          apiSetting: {
            ...getOpenAiApiSetting("batch prompt"),
            dictPrompt: "dictionary prompt",
          },
          docInfo: { title: "Doc" },
        });
        return getHttpCachePolyfill.mock.calls.at(-1)[0];
      };

      const at220 = await keyAt("2.2.0");
      expect(at220).toContain("&version=2.2&");
      expect(await keyAt("2.3.0")).toBe(at220);
    });
  });
});

// 整頁翻譯每一段都要用提示詞簽章；http:// 網頁每算一次就是一趟背景頁往返，同一份設定只算一次
describe("apiTranslate prompt signature memo", () => {
  const { createHash } = require("crypto");
  const fakeDigest = (text) => createHash("sha256").update(text).digest("hex");

  beforeEach(() => {
    mockGetCacheDigest.mockImplementation(async (text) => fakeDigest(text));
    getBatchQueue.mockImplementation(() => ({
      addTask: jest.fn().mockResolvedValue(["譯文", ""]),
    }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const translate = (systemPrompt, glossary, text = "hello") =>
    apiTranslate({
      text,
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: getOpenAiApiSetting(systemPrompt),
      glossary,
      useCache: false,
    });
  const queueKeys = () => getBatchQueue.mock.calls.map(([key]) => key);

  test("the same settings are hashed once for every paragraph", async () => {
    await translate("prompt A", undefined, "first paragraph");
    await translate("prompt A", undefined, "second paragraph");
    await Promise.all([
      translate("prompt A", undefined, "third paragraph"),
      translate("prompt A", undefined, "fourth paragraph"),
    ]);

    expect(mockGetCacheDigest).toHaveBeenCalledTimes(1);
    expect(new Set(queueKeys()).size).toBe(1);
  });

  test("a different prompt or glossary still gives a new signature", async () => {
    await translate("prompt A");
    await translate("prompt B");
    await translate("prompt A", { Frodo: "佛羅多" });
    await translate("prompt A", { Frodo: "福多" });
    await translate("prompt A");

    expect(mockGetCacheDigest).toHaveBeenCalledTimes(4);
    const [a, b, glossaryA, glossaryB, againA] = queueKeys();
    expect(new Set([a, b, glossaryA, glossaryB]).size).toBe(4);
    expect(againA).toBe(a);
  });

  test("a failed hash is not remembered", async () => {
    mockGetCacheDigest.mockRejectedValueOnce(new Error("digest failed"));

    await expect(translate("prompt A")).rejects.toThrow("digest failed");
    await translate("prompt A");

    expect(mockGetCacheDigest).toHaveBeenCalledTimes(2);
    expect(queueKeys()[0]).toContain(
      fakeDigest(mockGetCacheDigest.mock.calls[1][0]).slice(0, 16)
    );
  });

  test("keeps at most 50 signatures and drops the oldest first", async () => {
    for (let i = 0; i <= 50; i += 1) {
      await translate(`prompt ${i}`);
    }
    expect(mockGetCacheDigest).toHaveBeenCalledTimes(51);

    await translate("prompt 50");
    expect(mockGetCacheDigest).toHaveBeenCalledTimes(51);

    await translate("prompt 0");
    expect(mockGetCacheDigest).toHaveBeenCalledTimes(52);
  });
});

describe("apiTranslate non-batch stream", () => {
  beforeEach(() => {
    mockGetCacheDigest.mockResolvedValue("a".repeat(64));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("consumes non-batch stream results without the batch queue", async () => {
    const onStreamChunk = jest.fn();
    async function* streamResult() {
      yield { id: 0, partialText: "阶段译文", isComplete: false };
      yield { id: 0, result: ["最终译文", ""] };
    }
    handleTranslate.mockImplementationOnce(streamResult);

    const result = await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-CN",
      apiSetting: {
        ...getOpenAiApiSetting("batch prompt A"),
        useBatchFetch: false,
        useStream: true,
        streamRenderMode: "realtime",
      },
      onStreamChunk,
      useCache: false,
    });

    expect(result.trText).toBe("最终译文");
    expect(getBatchQueue).not.toHaveBeenCalled();
    expect(handleTranslate).toHaveBeenCalledWith(
      ["hello"],
      expect.objectContaining({
        onStreamChunk,
        apiSetting: expect.objectContaining({
          useBatchFetch: false,
          useStream: true,
        }),
      })
    );
    expect(onStreamChunk).toHaveBeenCalledWith({
      id: 0,
      text: "阶段译文",
      isComplete: false,
    });
    expect(onStreamChunk).toHaveBeenCalledWith({
      id: 0,
      text: ["最终译文", ""],
      isComplete: true,
    });
  });
});

describe("apiTranslate DeepL Traditional Chinese", () => {
  const deeplSetting = {
    ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_DEEPL),
    key: "test-key",
    useBatchFetch: true,
  };

  beforeEach(() => {
    mockGetCacheDigest.mockResolvedValue("c".repeat(64));
    getHttpCachePolyfill.mockResolvedValue(null);
    getBatchQueue.mockImplementation(() => ({
      addTask: jest.fn().mockResolvedValue(["你好", "ZH"]),
    }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const cacheKeyFor = async (apiSetting) => {
    await apiTranslate({
      text: "hello",
      fromLang: "auto",
      toLang: "zh-TW",
      apiSetting,
      useCache: true,
    });
    return getHttpCachePolyfill.mock.calls.at(-1)[0];
  };

  test("old DeepL cache entries are not reused after the ZH-HANT fix", async () => {
    expect(await cacheKeyFor(deeplSetting)).toContain("rev=");
  });

  test("other engines keep their existing cache keys", async () => {
    expect(await cacheKeyFor(getOpenAiApiSetting("prompt"))).not.toContain(
      "rev="
    );
  });

  test("Chinese text with a Simplified target is still recognised as the same language", async () => {
    const result = await apiTranslate({
      text: "你好",
      fromLang: "auto",
      toLang: "zh-CN",
      apiSetting: deeplSetting,
      useCache: false,
    });
    expect(result.isSame).toBe(true);
  });

  test("a Traditional target still converts Chinese text", async () => {
    const result = await apiTranslate({
      text: "你好",
      fromLang: "auto",
      toLang: "zh-TW",
      apiSetting: deeplSetting,
      useCache: false,
    });
    expect(result.isSame).toBe(false);
  });

  test("the detected ZH source still resolves to a language code", async () => {
    const result = await apiTranslate({
      text: "你好",
      fromLang: "auto",
      toLang: "zh-TW",
      apiSetting: deeplSetting,
      useCache: false,
    });
    expect(result.srCode).toBe("zh-CN");
  });
});

describe("apiTranslate without an API key", () => {
  const keylessOpenAi = (update = {}) => ({
    ...getOpenAiApiSetting("batch prompt"),
    apiSlug: "openai_keyless",
    key: "",
    ...update,
  });

  let addTask;

  beforeEach(() => {
    mockGetCacheDigest.mockResolvedValue("d".repeat(64));
    getHttpCachePolyfill.mockResolvedValue(null);
    addTask = jest.fn().mockResolvedValue(["&quot;哈囉&quot;<br>世界", "en"]);
    getBatchQueue.mockImplementation(() => ({ addTask }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // 新安裝沒填金鑰時，懸停翻譯、劃詞框與字幕都改用免金鑰的 Google 2，而不是一直報錯
  test("translates with the default free service instead of failing", async () => {
    const result = await apiTranslate({
      text: '"Hello"\nworld',
      fromLang: "auto",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi(),
      fallbackOnMissingKey: true,
      useCache: false,
    });

    const [queueKey] = getBatchQueue.mock.calls[0];
    expect(queueKey.startsWith(`${DEFAULT_API_SETTING.apiSlug}_`)).toBe(true);
    const [requestText, args] = addTask.mock.calls[0];
    expect(requestText).toBe('"Hello"<br>world');
    expect(args.apiSetting).toBe(DEFAULT_API_SETTING);
    expect(args.to).toBe("zh-TW");
    expect(result.trText).toBe('"哈囉"\n世界');
    expect(handleTranslate).not.toHaveBeenCalled();
  });

  test("covers subtitle line translation as well", async () => {
    const onStreamChunk = jest.fn();
    const signal = new AbortController().signal;

    const result = await apiTranslate({
      text: "Good morning",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi({ useBatchFetch: false, useStream: true }),
      fallbackOnMissingKey: true,
      docInfo: { summary: "A cooking video" },
      signal,
      onStreamChunk,
    });

    const [, args] = addTask.mock.calls[0];
    expect(args.signal).toBe(signal);
    expect(args.docInfo).toEqual({ summary: "A cooking video" });
    expect(result.trText).toBe('"哈囉"\n世界');
    expect(putHttpCachePolyfill).toHaveBeenCalledWith(
      expect.stringContaining(`apiSlug=${DEFAULT_API_SETTING.apiSlug}`),
      null,
      expect.objectContaining({ trText: "&quot;哈囉&quot;<br>世界" })
    );
  });

  test("does not touch the caller's settings", async () => {
    const apiSetting = Object.freeze(keylessOpenAi());

    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting,
      fallbackOnMissingKey: true,
      useCache: false,
    });

    expect(apiSetting.apiType).toBe(OPT_TRANS_OPENAI);
    expect(apiSetting.key).toBe("");
  });

  // 🔒 呼叫端沒有明確允許（isKeyFallbackActive）就不改送 Google：之後新增的呼叫端
  //    忘了傳 fallbackOnMissingKey，也不會繞過使用者的同意
  test("does not switch to Google unless the caller allows it", async () => {
    const error = await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi(),
      useCache: false,
    }).catch((err) => err);

    expect(error.name).toBe("MissingApiKeyError");
    expect(getBatchQueue).not.toHaveBeenCalled();
    expect(addTask).not.toHaveBeenCalled();
  });

  // 設定頁的「測試」按鈕要測的是使用者選的服務本身，不能被備援掩蓋
  // 關掉改用 Google 的開關時，沒有金鑰就在送出前停下，文字不送到任何地方（2026-12；
  // 以前會照樣送到選用的服務、再被拒絕）。設定頁的測試按鈕也因此直接顯示「沒有金鑰」
  test("refuses to send anything when opted out and the key is missing", async () => {
    const error = await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi(),
      useCache: false,
      fallbackOnMissingKey: false,
    }).catch((err) => err);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("MissingApiKeyError");
    expect(error.apiName).toBeTruthy();
    expect(getBatchQueue).not.toHaveBeenCalled();
    expect(addTask).not.toHaveBeenCalled();
  });

  // 整頁翻譯送的是已序列化的 HTML，不能再跳脫一次，也不能把譯文的實體解碼，
  // 否則網頁上當成文字顯示的 <b> 會變成真的標籤寫進 innerHTML
  test("passes serialized page HTML through untouched", async () => {
    const serialized =
      "Use &lt;b&gt;bold&lt;/b&gt; tags for <i1>emphasis</i1>.";
    addTask.mockResolvedValueOnce([
      "使用 &lt;b&gt;粗體&lt;/b&gt; 標籤來<i1>強調</i1>。",
      "en",
    ]);
    const onStreamChunk = jest.fn();

    const result = await apiTranslate({
      text: serialized,
      fromLang: "auto",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi(),
      fallbackOnMissingKey: true,
      useCache: false,
      onStreamChunk,
      textFormat: TEXT_FORMAT_HTML,
    });

    const [requestText, args] = addTask.mock.calls[0];
    expect(requestText).toBe(serialized);
    expect(args.apiSetting).toBe(DEFAULT_API_SETTING);
    expect(result.trText).toBe(
      "使用 &lt;b&gt;粗體&lt;/b&gt; 標籤來<i1>強調</i1>。"
    );

    args.onStreamChunk({ id: 0, text: "&lt;y", isComplete: false });
    expect(onStreamChunk).toHaveBeenCalledWith({
      id: 0,
      text: "&lt;y",
      isComplete: false,
    });
  });

  test("treats text as plain text unless told otherwise", async () => {
    addTask.mockResolvedValueOnce(["x&lt;y", "en"]);

    const result = await apiTranslate({
      text: "x<y",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi(),
      fallbackOnMissingKey: true,
      useCache: false,
      textFormat: TEXT_FORMAT_TEXT,
    });

    expect(addTask.mock.calls[0][0]).toBe("x&lt;y");
    expect(result.trText).toBe("x<y");
  });

  test.each([["markdown"], [null], [42]])(
    "rejects an unknown text format (%p)",
    async (textFormat) => {
      await expect(
        apiTranslate({
          text: "hello",
          fromLang: "en",
          toLang: "zh-TW",
          apiSetting: keylessOpenAi(),
          fallbackOnMissingKey: true,
          useCache: false,
          textFormat,
        })
      ).rejects.toThrow("Unsupported text format");
      expect(addTask).not.toHaveBeenCalled();
    }
  );

  // 劃詞翻譯框靠這個欄位標出實際翻譯的服務；快取只存譯文，不存這個說明
  test("tells the caller which service actually translated", async () => {
    const result = await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi({ apiName: "My OpenAI" }),
      fallbackOnMissingKey: true,
    });

    expect(result.keyFallback).toEqual({
      fromApiSlug: "openai_keyless",
      fromApiName: "My OpenAI",
      apiSlug: DEFAULT_API_SETTING.apiSlug,
      apiName: DEFAULT_API_SETTING.apiName,
    });
    const [, , cached] = putHttpCachePolyfill.mock.calls[0];
    expect(cached).not.toHaveProperty("keyFallback");
  });

  test("still reports the fallback when the translation comes from the cache", async () => {
    const cached = Object.freeze({
      trText: "快取&lt;譯文",
      srLang: "en",
      srCode: "",
      isSame: false,
    });
    getHttpCachePolyfill.mockResolvedValueOnce(cached);

    const result = await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi(),
      fallbackOnMissingKey: true,
    });

    expect(addTask).not.toHaveBeenCalled();
    expect(result.trText).toBe("快取<譯文");
    expect(result.keyFallback.apiSlug).toBe(DEFAULT_API_SETTING.apiSlug);
    expect(cached).not.toHaveProperty("keyFallback");
  });

  test("leaves results from the chosen service unmarked", async () => {
    addTask.mockResolvedValueOnce(["譯文", ""]);

    const withKey = await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi({ key: "sk-test" }),
      fallbackOnMissingKey: true,
      useCache: false,
    });
    addTask.mockResolvedValueOnce(["譯文", ""]);
    const optedOutWithKey = await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi({ key: "sk-test" }),
      useCache: false,
      fallbackOnMissingKey: false,
    });

    expect(withKey).not.toHaveProperty("keyFallback");
    expect(optedOutWithKey).not.toHaveProperty("keyFallback");
  });

  test("keeps using a service that has a key", async () => {
    addTask.mockResolvedValueOnce(["譯文", ""]);

    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi({ key: "sk-test" }),
      fallbackOnMissingKey: true,
      useCache: false,
    });

    expect(getBatchQueue.mock.calls[0][0].startsWith("openai_keyless_")).toBe(
      true
    );
  });
});

// AI 詞典、AI 斷句、上下文增強也一樣：選的 AI 服務沒填金鑰就在送出前停下。
// 這些功能不能改用 Google，錯誤訊息只請使用者填金鑰（canFallback: false）
describe("AI features without an API key", () => {
  const keyless = () => ({
    ...getOpenAiApiSetting("batch prompt"),
    apiSlug: "openai_keyless",
    key: "",
  });

  beforeEach(() => {
    mockGetCacheDigest.mockResolvedValue("d".repeat(64));
    getHttpCachePolyfill.mockResolvedValue(null);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test.each([
    [
      "the AI dictionary",
      () =>
        apiDict({
          text: "library",
          fromLang: "en",
          toLang: "zh-TW",
          apiSetting: keyless(),
        }),
      handleDict,
    ],
    [
      "AI subtitle segmentation",
      () =>
        apiSubtitle({
          videoId: "video",
          chunkSign: "0-1",
          fromLang: "en",
          toLang: "zh-TW",
          events: [{ tStartMs: 0, segs: [{ utf8: "Hello" }] }],
          apiSetting: keyless(),
        }),
      handleSubtitle,
    ],
    [
      "the AI video summary",
      () =>
        apiSummarizeContext({
          videoId: "video",
          title: "Title",
          description: "Description",
          transcript: "Hello world",
          apiSetting: keyless(),
        }),
      handleSummarize,
    ],
  ])("%s stops before sending anything", async (_, call, handler) => {
    const error = await call().catch((err) => err);

    expect(error).toMatchObject({
      name: "MissingApiKeyError",
      apiName: keyless().apiName,
      canFallback: false,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(putHttpCachePolyfill).not.toHaveBeenCalled();
  });

  test("a dictionary entry already in the cache still shows", async () => {
    getHttpCachePolyfill.mockResolvedValueOnce({ markdown: "## cached" });

    await expect(
      apiDict({
        text: "library",
        fromLang: "en",
        toLang: "zh-TW",
        apiSetting: keyless(),
      })
    ).resolves.toBe("## cached");
    expect(handleDict).not.toHaveBeenCalled();
  });
});

// 沒有呼叫端、又把文字放在網址參數裡的舊介面已刪除（Google 線上語言偵測、百度朗讀）
test("the unused Google language detection and Baidu speech helpers are gone", () => {
  const apiModule = require("./index");
  expect(apiModule).not.toHaveProperty("apiGoogleLangdetect");
  expect(apiModule).not.toHaveProperty("apiBaiduTTS");
});
