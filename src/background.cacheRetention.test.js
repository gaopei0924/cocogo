/**
 * 背景頁與翻譯快取的保留時間：
 * - 每次 service worker 啟動都登記「照設定頁選的天數」；真正讀設定要等到第一次用到。
 * - 🔒 天數只由背景頁自己讀設定決定。
 * - 設定頁問快取用量的訊息只回傳筆數與大小。
 */
import { MSG_CACHE_USAGE, DEFAULT_CACHE_TIMEOUT } from "./config";
import { getSettingWithDefault } from "./libs/storage";
import { tryGetCacheUsage } from "./libs/cache";
import {
  CACHE_MAX_AGE_REFRESH_MS,
  getCacheMaxAge,
} from "./libs/cacheRetention";

const mockListeners = {};

jest.mock("webextension-polyfill", () => {
  const listen = (name) => ({
    addListener: (cb) => {
      mockListeners[name] = cb;
    },
  });
  return {
    runtime: {
      openOptionsPage: jest.fn(),
      getURL: (path) => `chrome-extension://cocogo/${path}`,
      onInstalled: listen("onInstalled"),
      onStartup: listen("onStartup"),
      onMessage: listen("onMessage"),
      onConnect: listen("onConnect"),
    },
    scripting: { executeScript: jest.fn(), insertCSS: jest.fn() },
    tabs: { create: jest.fn(), insertCSS: jest.fn(), sendMessage: jest.fn() },
    action: { setIcon: jest.fn() },
  };
});

jest.mock("./views/Options/apiKeyOnboarding", () => ({
  markApiKeyNoticePending: jest.fn(),
}));
jest.mock("./libs/storage", () => ({
  getSettingWithDefault: jest.fn(),
  tryInitDefaultData: jest.fn(),
  runDataMigration: jest.fn(),
  migrateStoredTransApis: jest.fn(),
}));
jest.mock("./libs/sync", () => ({
  trySyncSettingAndRules: jest.fn(),
  trySyncRules: jest.fn(),
  syncData: jest.fn(),
}));
jest.mock("./libs/fetch", () => ({
  fetchHandle: jest.fn(),
  fetchStreamNative: jest.fn(),
}));
jest.mock("./libs/cache", () => ({
  tryClearCaches: jest.fn(),
  tryGetCacheUsage: jest.fn(),
  getHttpCache: jest.fn(),
  putHttpCache: jest.fn(),
  pruneExpiredHttpCache: jest.fn(() => Promise.resolve(0)),
}));
jest.mock("./libs/msg", () => ({
  sendTabMsg: jest.fn(),
  getCurTabId: jest.fn(),
}));
jest.mock("./libs/subRules", () => ({ trySyncAllSubRules: jest.fn() }));
jest.mock("./libs/rules", () => ({ saveRule: jest.fn() }));
jest.mock("./libs/injector", () => ({ injectInternalCss: jest.fn() }));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const DAY_SECONDS = 24 * 3600;
let now = Date.UTC(2026, 11, 1);

// 讓「一分鐘內不重讀」過期，下一次會重新讀設定
const expireMemo = () => {
  now += CACHE_MAX_AGE_REFRESH_MS;
};

let settingReadsAtStartup;

beforeAll(async () => {
  getSettingWithDefault.mockResolvedValue({});
  require("./background");
  // 啟動時 restoreLogLevel 會讀一次設定（套用日誌等級），等它結束
  await Promise.resolve();
  await Promise.resolve();
  settingReadsAtStartup = getSettingWithDefault.mock.calls.length;
});

beforeEach(() => {
  // CRA 的 Jest 設定每個測試前都會重設 mock，所以時間要在這裡重新接上
  jest.spyOn(Date, "now").mockImplementation(() => now);
  expireMemo();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("cache lifetime in the background", () => {
  test("starting the worker does not read the setting for the cache", () => {
    // 只有套用日誌等級的那一次
    expect(settingReadsAtStartup).toBe(1);
  });

  test.each([
    [7, 7],
    [30, 30],
    [90, 90],
  ])(
    "keeps the cache for the %s days chosen in settings",
    async (cacheDays, days) => {
      getSettingWithDefault.mockResolvedValue({ cacheDays });

      await expect(getCacheMaxAge()).resolves.toBe(days * DAY_SECONDS);
    }
  );

  test.each([
    ["an old setting without the field", {}],
    ["a number that is not offered", { cacheDays: 365 }],
    ["zero", { cacheDays: 0 }],
    ["text", { cacheDays: "30" }],
    ["no setting at all", undefined],
  ])("uses 7 days for %s", async (_, setting) => {
    getSettingWithDefault.mockResolvedValue(setting);

    await expect(getCacheMaxAge()).resolves.toBe(DEFAULT_CACHE_TIMEOUT);
  });

  test("reads the setting once for a burst of lookups, then again a minute later", async () => {
    getSettingWithDefault.mockResolvedValue({ cacheDays: 30 });

    await Promise.all([getCacheMaxAge(), getCacheMaxAge(), getCacheMaxAge()]);
    await getCacheMaxAge();
    expect(getSettingWithDefault).toHaveBeenCalledTimes(1);

    getSettingWithDefault.mockResolvedValue({ cacheDays: 90 });
    expireMemo();
    await expect(getCacheMaxAge()).resolves.toBe(90 * DAY_SECONDS);
    expect(getSettingWithDefault).toHaveBeenCalledTimes(2);
  });

  test("keeps the last value when a later read of the setting fails", async () => {
    getSettingWithDefault.mockResolvedValue({ cacheDays: 90 });
    await getCacheMaxAge();

    getSettingWithDefault.mockRejectedValue(new Error("storage down"));
    expireMemo();

    await expect(getCacheMaxAge()).resolves.toBe(90 * DAY_SECONDS);
  });
});

describe("cache usage message", () => {
  const dispatch = (action, args, sender = {}) =>
    mockListeners.onMessage({ action, args }, sender);

  test("answers the settings page with the entry count and size", async () => {
    tryGetCacheUsage.mockResolvedValue({ count: 3214, bytes: 12345678 });

    await expect(dispatch(MSG_CACHE_USAGE)).resolves.toEqual({
      count: 3214,
      bytes: 12345678,
    });
    expect(tryGetCacheUsage).toHaveBeenCalledTimes(1);
    expect(tryGetCacheUsage).toHaveBeenCalledWith();
  });

  test("passes on 'unknown' when the usage cannot be read", async () => {
    tryGetCacheUsage.mockResolvedValue(null);

    await expect(
      dispatch(MSG_CACHE_USAGE, { anything: 1 })
    ).resolves.toBeNull();
  });
});
