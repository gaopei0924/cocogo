/**
 * 翻譯快取保留多久：平常固定 7 天；背景頁登記「讀設定」的函式後，照使用者選的 7／30／90 天。
 * 背景頁每翻一段就查一次快取，所以設定要記住、隔一段時間才重讀，不能每次都讀 storage。
 */
import {
  CACHE_MAX_AGE_REFRESH_MS,
  LONGEST_CACHE_TIMEOUT,
  createCacheMaxAgeReader,
  getCacheMaxAge,
  setCacheMaxAgeResolver,
} from "./cacheRetention";
import { DEFAULT_CACHE_TIMEOUT } from "../config";
import { kissLog } from "./log";

jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const DAY_SECONDS = 24 * 3600;

afterEach(() => {
  setCacheMaxAgeResolver(null);
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe("getCacheMaxAge", () => {
  test("is 7 days until a resolver is registered", async () => {
    await expect(getCacheMaxAge()).resolves.toBe(DEFAULT_CACHE_TIMEOUT);
    expect(DEFAULT_CACHE_TIMEOUT).toBe(7 * DAY_SECONDS);
  });

  test("asks the registered resolver", async () => {
    setCacheMaxAgeResolver(async () => 30 * DAY_SECONDS);

    await expect(getCacheMaxAge()).resolves.toBe(30 * DAY_SECONDS);
  });

  test("the longest lifetime is the longest choice on the settings page", () => {
    expect(LONGEST_CACHE_TIMEOUT).toBe(90 * DAY_SECONDS);
  });

  // 過期的快取會被刪掉、救不回來：不知道使用者選幾天時用最長的時間（還是會過期），不照 7 天誤刪
  test.each([
    ["NaN", NaN],
    ["zero", 0],
    ["a negative number", -5],
    ["text", "forever"],
    ["nothing", undefined],
    ["Infinity", Infinity],
  ])(
    "uses the longest lifetime when the resolver returns %s",
    async (_, value) => {
      setCacheMaxAgeResolver(() => value);

      await expect(getCacheMaxAge()).resolves.toBe(LONGEST_CACHE_TIMEOUT);
    }
  );

  test("uses the longest lifetime and logs when the resolver fails", async () => {
    setCacheMaxAgeResolver(async () => {
      throw new Error("storage down");
    });

    await expect(getCacheMaxAge()).resolves.toBe(LONGEST_CACHE_TIMEOUT);
    expect(kissLog).toHaveBeenCalledWith("cache max age", expect.any(Error));
  });

  test("registering something that is not a function goes back to 7 days", async () => {
    setCacheMaxAgeResolver(async () => 90 * DAY_SECONDS);
    setCacheMaxAgeResolver("90 days");

    await expect(getCacheMaxAge()).resolves.toBe(DEFAULT_CACHE_TIMEOUT);
  });
});

describe("createCacheMaxAgeReader", () => {
  let now;

  beforeEach(() => {
    now = Date.UTC(2026, 11, 1);
    jest.spyOn(Date, "now").mockImplementation(() => now);
  });

  test("does not read anything until it is first used", () => {
    const read = jest.fn(async () => 30 * DAY_SECONDS);

    createCacheMaxAgeReader(read);

    expect(read).not.toHaveBeenCalled();
  });

  test("reads once and remembers the answer for a minute", async () => {
    const read = jest.fn(async () => 30 * DAY_SECONDS);
    const reader = createCacheMaxAgeReader(read);

    await expect(reader()).resolves.toBe(30 * DAY_SECONDS);
    now += CACHE_MAX_AGE_REFRESH_MS - 1;
    await expect(reader()).resolves.toBe(30 * DAY_SECONDS);

    expect(read).toHaveBeenCalledTimes(1);
  });

  test("lookups that arrive together share one read", async () => {
    const read = jest.fn(async () => 30 * DAY_SECONDS);
    const reader = createCacheMaxAgeReader(read);

    await Promise.all([reader(), reader(), reader()]);

    expect(read).toHaveBeenCalledTimes(1);
  });

  test("picks up a changed setting after the refresh interval", async () => {
    let days = 7;
    const read = jest.fn(async () => days * DAY_SECONDS);
    const reader = createCacheMaxAgeReader(read);

    await expect(reader()).resolves.toBe(7 * DAY_SECONDS);
    days = 90;
    now += CACHE_MAX_AGE_REFRESH_MS;

    await expect(reader()).resolves.toBe(90 * DAY_SECONDS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("a failed re-read keeps the last value instead of shortening the cache", async () => {
    const read = jest
      .fn()
      .mockResolvedValueOnce(90 * DAY_SECONDS)
      .mockRejectedValueOnce(new Error("storage down"));
    const reader = createCacheMaxAgeReader(read);

    await expect(reader()).resolves.toBe(90 * DAY_SECONDS);
    now += CACHE_MAX_AGE_REFRESH_MS;

    await expect(reader()).resolves.toBe(90 * DAY_SECONDS);
    expect(kissLog).toHaveBeenCalledWith(
      "read cache max age",
      expect.any(Error)
    );
  });

  // 背景頁每次重新啟動，記住的值都歸零：第一次就讀不到時不能當成 7 天，
  // 否則選了 30／90 天的人，放超過 7 天的快取在這段時間被查到就會被刪掉
  test("a failed first read means the longest lifetime, not 7 days", async () => {
    const reader = createCacheMaxAgeReader(async () => {
      throw new Error("storage down");
    });

    await expect(reader()).resolves.toBe(LONGEST_CACHE_TIMEOUT);
  });

  test("a failed read is not remembered: the next lookup reads again", async () => {
    const read = jest
      .fn()
      .mockRejectedValueOnce(new Error("storage down"))
      .mockResolvedValueOnce(30 * DAY_SECONDS);
    const reader = createCacheMaxAgeReader(read);

    await expect(reader()).resolves.toBe(LONGEST_CACHE_TIMEOUT);
    // 還沒過一分鐘
    now += 1000;

    await expect(reader()).resolves.toBe(30 * DAY_SECONDS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("lookups waiting on the same failed read share its answer", async () => {
    const read = jest.fn(async () => {
      throw new Error("storage down");
    });
    const reader = createCacheMaxAgeReader(read);

    await expect(Promise.all([reader(), reader(), reader()])).resolves.toEqual([
      LONGEST_CACHE_TIMEOUT,
      LONGEST_CACHE_TIMEOUT,
      LONGEST_CACHE_TIMEOUT,
    ]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test("after a failed re-read the next lookup reads again and keeps the last value meanwhile", async () => {
    const read = jest
      .fn()
      .mockResolvedValueOnce(30 * DAY_SECONDS)
      .mockRejectedValueOnce(new Error("storage down"))
      .mockResolvedValueOnce(7 * DAY_SECONDS);
    const reader = createCacheMaxAgeReader(read);

    await expect(reader()).resolves.toBe(30 * DAY_SECONDS);
    now += CACHE_MAX_AGE_REFRESH_MS;
    await expect(reader()).resolves.toBe(30 * DAY_SECONDS);

    await expect(reader()).resolves.toBe(7 * DAY_SECONDS);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
