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

import { apiDict, apiTranslate } from "./index";
import { TEXT_FORMAT_HTML, TEXT_FORMAT_TEXT } from "./textFormat";
import { handleDict, handleTranslate } from "./trans";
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
  OPT_TRANS_OPENAI,
} from "../config";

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
      useCache: false,
    });

    expect(apiSetting.apiType).toBe(OPT_TRANS_OPENAI);
    expect(apiSetting.key).toBe("");
  });

  // 設定頁的「測試」按鈕要測的是使用者選的服務本身，不能被備援掩蓋
  test("can opt out so an API test reports the missing key", async () => {
    addTask.mockResolvedValueOnce(["譯文", ""]);

    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi(),
      useCache: false,
      fallbackOnMissingKey: false,
    });

    const [queueKey] = getBatchQueue.mock.calls[0];
    expect(queueKey.startsWith("openai_keyless_")).toBe(true);
    expect(addTask.mock.calls[0][1].apiSetting.apiType).toBe(OPT_TRANS_OPENAI);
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
      useCache: false,
    });
    const optedOut = await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi(),
      useCache: false,
      fallbackOnMissingKey: false,
    });

    expect(withKey).not.toHaveProperty("keyFallback");
    expect(optedOut).not.toHaveProperty("keyFallback");
  });

  test("keeps using a service that has a key", async () => {
    addTask.mockResolvedValueOnce(["譯文", ""]);

    await apiTranslate({
      text: "hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: keylessOpenAi({ key: "sk-test" }),
      useCache: false,
    });

    expect(getBatchQueue.mock.calls[0][0].startsWith("openai_keyless_")).toBe(
      true
    );
  });
});
