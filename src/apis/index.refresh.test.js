/**
 * 「重新翻譯畫面上的段落」在 API 這一層的行為（refreshCache），以及批次佇列的急件判斷（isUrgent）。
 *
 * - 重新翻譯不讀快取、一定送出，新的譯文照樣寫回快取（蓋掉舊的那一筆）
 * - 不跟正在路上、一模一樣的一般請求共用（那一筆可能就是送出舊譯文的那一輪）；
 *   同樣是重新翻譯的才共用，之後的一般請求也改跟它
 * - 改用 Google 備援時也一樣
 * - 請求的其他參數不變（不調溫度之類的）
 */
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
  normalizeHttpTimeout: (timeout) => (timeout || 30) * 1000,
}));

const mockGetCacheDigest = jest.fn();

jest.mock("../libs/utils", () => ({
  sha256: jest.fn(),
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

import { apiTranslate, clearPromptCacheSigMemo } from "./index";
import { TEXT_FORMAT_HTML } from "./textFormat";
import { getBatchQueue } from "../libs/batchQueue";
import { handleTranslate } from "./trans";
import { getHttpCachePolyfill, putHttpCachePolyfill } from "../libs/cache";
import { DEFAULT_API_LIST, OPT_TRANS_OPENAI } from "../config";

const openAi = (update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  apiSlug: "openai_refresh",
  key: "test-key",
  model: "test-model",
  useBatchFetch: true,
  useStream: false,
  systemPrompt: "batch prompt",
  ...update,
});

// 讓還在等快取、提示詞簽章的呼叫走到送出（或跟著等）那一步
const ticks = async (count = 10) => {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

describe("apiTranslate refreshCache", () => {
  let addTask;
  let pending;

  const translate = (text, extra = {}) =>
    apiTranslate({
      text,
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: openAi(),
      textFormat: TEXT_FORMAT_HTML,
      ...extra,
    });

  beforeEach(() => {
    clearPromptCacheSigMemo();
    mockGetCacheDigest.mockResolvedValue("r".repeat(64));
    pending = [];
    addTask = jest.fn(
      () =>
        new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        })
    );
    getBatchQueue.mockImplementation(() => ({ addTask }));
    // 快取裡已經有一筆（AI 之前翻壞的譯文）
    getHttpCachePolyfill.mockResolvedValue({
      trText: "舊的譯文",
      isSame: false,
      srLang: "en",
      srCode: "en",
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("without refresh, the cached translation is used and nothing is sent", async () => {
    await expect(translate("Hello")).resolves.toMatchObject({
      trText: "舊的譯文",
    });
    expect(addTask).not.toHaveBeenCalled();
    expect(putHttpCachePolyfill).not.toHaveBeenCalled();
  });

  test("a refresh skips the cache, sends the text and writes the new translation back", async () => {
    const result = translate("Hello", { refreshCache: true });
    await ticks();
    expect(getHttpCachePolyfill).not.toHaveBeenCalled();
    expect(addTask).toHaveBeenCalledTimes(1);
    expect(addTask.mock.calls[0][0]).toBe("Hello");

    pending[0].resolve(["新的譯文", "en"]);
    await expect(result).resolves.toMatchObject({ trText: "新的譯文" });
    // 同一個快取鍵：之後再讀到的是新的譯文
    expect(putHttpCachePolyfill).toHaveBeenCalledTimes(1);
    const [cacheInput, , value] = putHttpCachePolyfill.mock.calls[0];
    expect(value).toMatchObject({ trText: "新的譯文" });

    // 一般請求用的也是同一個鍵
    getHttpCachePolyfill.mockClear();
    await translate("Hello");
    expect(getHttpCachePolyfill).toHaveBeenCalledWith(cacheInput);
  });

  test("a refresh does not join an identical request already in flight", async () => {
    getHttpCachePolyfill.mockResolvedValue(null);
    const normal = translate("Reply");
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(1);

    const refresh = translate("Reply", { refreshCache: true });
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(2);

    pending[0].resolve(["舊", "en"]);
    pending[1].resolve(["新", "en"]);
    await expect(normal).resolves.toMatchObject({ trText: "舊" });
    await expect(refresh).resolves.toMatchObject({ trText: "新" });
  });

  test("identical refreshes share one request, and later plain requests follow it", async () => {
    getHttpCachePolyfill.mockResolvedValue(null);
    // 畫面上兩段一模一樣的「Reply」
    const first = translate("Reply", { refreshCache: true });
    const second = translate("Reply", { refreshCache: true });
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(1);

    // 重新翻譯還在路上時，一模一樣的一般請求跟著它，拿到的是新的譯文
    const plain = translate("Reply");
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(1);

    pending[0].resolve(["新", "en"]);
    await expect(Promise.all([first, second, plain])).resolves.toEqual([
      expect.objectContaining({ trText: "新" }),
      expect.objectContaining({ trText: "新" }),
      expect.objectContaining({ trText: "新" }),
    ]);
    expect(putHttpCachePolyfill).toHaveBeenCalledTimes(1);
  });

  test("a failed refresh is not remembered and the old cache entry is left alone", async () => {
    const result = translate("Hello", { refreshCache: true });
    await ticks();
    pending[0].reject(new Error("boom"));
    await expect(result).rejects.toThrow("boom");
    expect(putHttpCachePolyfill).not.toHaveBeenCalled();

    const again = translate("Hello", { refreshCache: true });
    await ticks();
    expect(addTask).toHaveBeenCalledTimes(2);
    pending[1].resolve(["新的譯文", "en"]);
    await expect(again).resolves.toMatchObject({ trText: "新的譯文" });
  });

  test("a refresh sends the same request as a plain one (no other parameter changes)", async () => {
    getHttpCachePolyfill.mockResolvedValue(null);
    const plain = translate("Plain text");
    await ticks();
    const refresh = translate("Refresh text", { refreshCache: true });
    await ticks();
    pending.forEach(({ resolve }) => resolve(["譯", "en"]));
    await Promise.all([plain, refresh]);

    const [plainArgs, refreshArgs] = addTask.mock.calls.map(([, args]) => args);
    // 只多了「這一段是重送的」標記（上下文據此不帶含有這一段的回合），其他參數一模一樣
    const { refresh: refreshFlag, ...restRefreshArgs } = refreshArgs;
    expect(refreshFlag).toBe(true);
    expect(restRefreshArgs).toEqual(plainArgs);
    expect(plainArgs).not.toHaveProperty("refresh");
    expect(refreshArgs.apiSetting).toEqual(openAi());
    expect(getBatchQueue.mock.calls[0][0]).toBe(getBatchQueue.mock.calls[1][0]);
  });

  test("without batching, a refresh marks its one text as re-sent and a plain request does not", async () => {
    getHttpCachePolyfill.mockResolvedValue(null);
    handleTranslate.mockImplementation(async function* () {
      yield { id: 0, result: ["譯", "en"] };
    });
    const single = (text, extra) =>
      translate(text, {
        apiSetting: openAi({ useBatchFetch: false }),
        ...extra,
      });

    await single("Plain single");
    await single("Refresh single", { refreshCache: true });

    expect(handleTranslate).toHaveBeenCalledTimes(2);
    const [[, plainArgs], [, refreshArgs]] = handleTranslate.mock.calls;
    expect(plainArgs).not.toHaveProperty("refreshIds");
    const { refreshIds, ...restRefreshArgs } = refreshArgs;
    expect(refreshIds).toEqual([0]);
    expect(restRefreshArgs).toEqual(plainArgs);
    expect(addTask).not.toHaveBeenCalled();
  });

  test("the refresh survives the Google fallback for a service without a key", async () => {
    const result = apiTranslate({
      text: "Hello",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: openAi({ key: "" }),
      textFormat: TEXT_FORMAT_HTML,
      fallbackOnMissingKey: true,
      refreshCache: true,
    });
    await ticks();
    expect(getHttpCachePolyfill).not.toHaveBeenCalled();
    expect(addTask).toHaveBeenCalledTimes(1);
    pending[0].resolve(["新的譯文", "en"]);
    await expect(result).resolves.toMatchObject({
      trText: "新的譯文",
      keyFallback: expect.any(Object),
    });
    expect(putHttpCachePolyfill).toHaveBeenCalledTimes(1);
  });
});

describe("apiTranslate isUrgent", () => {
  let addTask;

  beforeEach(() => {
    clearPromptCacheSigMemo();
    mockGetCacheDigest.mockResolvedValue("u".repeat(64));
    getHttpCachePolyfill.mockResolvedValue(null);
    addTask = jest.fn().mockResolvedValue(["譯", "en"]);
    getBatchQueue.mockImplementation(() => ({ addTask }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("hands the caller's urgency check to the batch queue", async () => {
    const isUrgent = jest.fn(() => true);
    await apiTranslate({
      text: "On screen",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: openAi(),
      textFormat: TEXT_FORMAT_HTML,
      isUrgent,
    });
    expect(addTask.mock.calls[0][1].isUrgent).toBe(isUrgent);
    // 只是交給佇列，不是在這裡就問
    expect(isUrgent).not.toHaveBeenCalled();
  });

  test("the urgency check survives the Google fallback", async () => {
    const isUrgent = () => true;
    await apiTranslate({
      text: "On screen",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: openAi({ key: "" }),
      textFormat: TEXT_FORMAT_HTML,
      fallbackOnMissingKey: true,
      isUrgent,
    });
    expect(addTask.mock.calls[0][1].isUrgent).toBe(isUrgent);
  });

  test("callers without it leave the task without one", async () => {
    await apiTranslate({
      text: "Selection",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: openAi(),
    });
    expect(addTask.mock.calls[0][1].isUrgent).toBeUndefined();
  });
});
