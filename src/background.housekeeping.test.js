/**
 * 每日整理：很多人的瀏覽器幾個星期都不關，以前過期的翻譯快取、訂閱的網站規則只在瀏覽器啟動、
 * 擴充功能更新時才處理。現在每次 service worker 啟動幾秒後檢查一次，距離上次整理滿一天才做：
 * 清掉過期快取（選了下次開啟瀏覽器時清除就跳過）、改寫停用的模型、更新訂閱規則。
 * - 開始前先寫下時間；讀寫不到上次的時間就不整理。
 * - 瀏覽器啟動、安裝與更新的事件自己會整理：同一次 worker 啟動不再跑延後的那一次，訂閱只下載一遍。
 * - 還不到整理的時間時，訂閱仍交給它自己的時間限制（全部失敗後約一小時再試，限制本身見 subRules.retry.test.js）。
 *
 * 用 jest.resetModules() 後重新載入 background.js 模擬 worker 重啟；storage.local 的內容放在測試檔裡，重啟後仍是同一份。
 */
const mockListeners = {};
const mockLocalData = {};

const mockListen = (name) => ({
  addListener: (cb) => {
    mockListeners[name] = cb;
  },
});

const mockBrowser = {
  runtime: {
    onInstalled: mockListen("onInstalled"),
    onStartup: mockListen("onStartup"),
    onMessage: mockListen("onMessage"),
    onConnect: mockListen("onConnect"),
    openOptionsPage: jest.fn(),
  },
  i18n: { getUILanguage: () => "zh-TW", getMessage: (key) => key },
  contextMenus: { removeAll: jest.fn(), create: jest.fn() },
  declarativeNetRequest: {
    getDynamicRules: jest.fn(),
    updateDynamicRules: jest.fn(),
  },
  storage: {
    local: { get: jest.fn(), set: jest.fn() },
  },
};

const mockKissLog = jest.fn();
const mockGetSettingWithDefault = jest.fn();
const mockMigrateStoredTransApis = jest.fn();
const mockPrune = jest.fn();
const mockTryClearCaches = jest.fn();
const mockTrySyncAllSubRules = jest.fn();

jest.mock("webextension-polyfill", () => mockBrowser);
// config 會讀 LogLevel
jest.mock("./libs/log", () => ({
  kissLog: mockKissLog,
  logger: {
    setLevel: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
  LogLevel: { INFO: { value: 1 } },
}));
jest.mock("./libs/storage", () => ({
  getSettingWithDefault: mockGetSettingWithDefault,
  tryInitDefaultData: jest.fn(),
  runDataMigration: jest.fn(),
  migrateStoredTransApis: mockMigrateStoredTransApis,
}));
jest.mock("./views/Options/apiKeyOnboarding", () => ({
  markApiKeyNoticePending: jest.fn(),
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
  tryClearCaches: mockTryClearCaches,
  getHttpCache: jest.fn(),
  putHttpCache: jest.fn(),
  pruneExpiredHttpCache: mockPrune,
}));
jest.mock("./libs/msg", () => ({
  sendTabMsg: jest.fn(),
  getCurTabId: jest.fn(),
}));
jest.mock("./libs/subRules", () => ({
  trySyncAllSubRules: mockTrySyncAllSubRules,
}));
jest.mock("./libs/rules", () => ({ saveRule: jest.fn() }));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const { STOKEY_HOUSEKEEPING_AT } = require("./config");

const HOUR = 60 * 60 * 1000;
const DELAY = 5000;
const NOW = Date.UTC(2026, 11, 6, 8);
const SUBRULES = [{ url: "https://example.com/rules.json" }];

const flush = async () => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

/** 模擬 worker（重新）啟動：清掉模組快取後重新載入 background.js。 */
const startWorker = async () => {
  jest.resetModules();
  require("./background");
  await flush();
};

const waitForHousekeeping = async () => {
  jest.advanceTimersByTime(DELAY);
  await flush();
};

const { local } = mockBrowser.storage;

// 先載入一次，把第一次轉譯整串模組的時間放在這裡：多個測試檔同時跑時，冷啟動可能超過單一測試的 5 秒上限
beforeAll(() => {
  jest.useFakeTimers();
  require("./background");
  jest.clearAllTimers();
  jest.useRealTimers();
}, 30000);

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  Object.keys(mockLocalData).forEach((key) => delete mockLocalData[key]);
  local.get.mockImplementation(async (keys) =>
    Object.fromEntries(
      []
        .concat(keys)
        .filter((key) => key in mockLocalData)
        .map((key) => [key, mockLocalData[key]])
    )
  );
  local.set.mockImplementation(async (items) => {
    Object.assign(mockLocalData, items);
  });
  mockGetSettingWithDefault.mockResolvedValue({
    clearCache: false,
    subrulesList: SUBRULES,
  });
  mockPrune.mockResolvedValue(0);
  mockMigrateStoredTransApis.mockResolvedValue(undefined);
  mockTrySyncAllSubRules.mockResolvedValue(undefined);
  mockBrowser.contextMenus.removeAll.mockResolvedValue(undefined);
  mockBrowser.declarativeNetRequest.getDynamicRules.mockResolvedValue([]);
  mockBrowser.declarativeNetRequest.updateDynamicRules.mockResolvedValue(
    undefined
  );
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("daily housekeeping on a worker start", () => {
  test("the first start runs it a few seconds later: time stored first, then prune, models, rules", async () => {
    await startWorker();
    jest.advanceTimersByTime(DELAY - 1);
    await flush();
    expect(mockPrune).not.toHaveBeenCalled();
    expect(local.set).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    await flush();

    // 寫下的是整理開始的時間（worker 啟動後 5 秒）
    expect(local.set).toHaveBeenCalledWith({
      [STOKEY_HOUSEKEEPING_AT]: NOW + DELAY,
    });
    expect(mockPrune).toHaveBeenCalledTimes(1);
    // 保留天數由 libs/cacheRetention.js 照設定決定，不在這裡帶
    expect(mockPrune).toHaveBeenCalledWith();
    expect(mockMigrateStoredTransApis).toHaveBeenCalledTimes(1);
    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);
    expect(mockTrySyncAllSubRules).toHaveBeenCalledWith({
      subrulesList: SUBRULES,
    });
    expect(local.set.mock.invocationCallOrder[0]).toBeLessThan(
      mockPrune.mock.invocationCallOrder[0]
    );
  });

  test("another start within a day only lets the subscription check its own limit", async () => {
    mockLocalData[STOKEY_HOUSEKEEPING_AT] = NOW - 23 * HOUR;

    await startWorker();
    await waitForHousekeeping();

    expect(local.get).toHaveBeenCalledWith(STOKEY_HOUSEKEEPING_AT);
    expect(local.set).not.toHaveBeenCalled();
    expect(mockPrune).not.toHaveBeenCalled();
    expect(mockMigrateStoredTransApis).not.toHaveBeenCalled();
    // 訂閱有自己的時間限制（平常一天一次，全部失敗後約一小時，見 libs/subRules.js）
    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);
    expect(mockTrySyncAllSubRules).toHaveBeenCalledWith({
      subrulesList: SUBRULES,
    });
  });

  test("a start a day later runs it again", async () => {
    mockLocalData[STOKEY_HOUSEKEEPING_AT] = NOW - 24 * HOUR;

    await startWorker();
    await waitForHousekeeping();

    expect(mockPrune).toHaveBeenCalledTimes(1);
    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);
    expect(mockLocalData[STOKEY_HOUSEKEEPING_AT]).toBe(NOW + DELAY);
  });

  test("runs at most once per worker start, and once a day across restarts", async () => {
    await startWorker();
    await waitForHousekeeping();
    await waitForHousekeeping();
    expect(mockPrune).toHaveBeenCalledTimes(1);

    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);

    // 一小時後 worker 被喚醒：不再整理，訂閱交給它自己的時間限制
    jest.setSystemTime(NOW + HOUR);
    await startWorker();
    await waitForHousekeeping();
    expect(mockPrune).toHaveBeenCalledTimes(1);
    expect(mockMigrateStoredTransApis).toHaveBeenCalledTimes(1);
    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(2);
  });

  test("a clock moved back (stored time in the future) counts as due", async () => {
    mockLocalData[STOKEY_HOUSEKEEPING_AT] = NOW + 3 * HOUR;

    await startWorker();
    await waitForHousekeeping();

    expect(mockPrune).toHaveBeenCalledTimes(1);
    expect(mockLocalData[STOKEY_HOUSEKEEPING_AT]).toBe(NOW + DELAY);
  });

  test("with 'clear the cache when the browser closes' the prune is skipped, the rest still runs", async () => {
    mockGetSettingWithDefault.mockResolvedValue({
      clearCache: true,
      subrulesList: SUBRULES,
    });

    await startWorker();
    await waitForHousekeeping();

    expect(mockPrune).not.toHaveBeenCalled();
    expect(mockTryClearCaches).not.toHaveBeenCalled();
    expect(mockMigrateStoredTransApis).toHaveBeenCalledTimes(1);
    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);
  });

  test("a failing step is logged and the next steps still run", async () => {
    const err = new Error("cache broken");
    mockPrune.mockRejectedValue(err);
    mockMigrateStoredTransApis.mockImplementation(() => {
      throw new Error("migration broken");
    });

    await startWorker();
    await waitForHousekeeping();

    expect(mockKissLog).toHaveBeenCalledWith(
      "daily housekeeping: prune cache",
      err
    );
    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);
  });

  test("when the time cannot be read, nothing runs", async () => {
    const err = new Error("storage unavailable");
    local.get.mockRejectedValue(err);

    await startWorker();
    await waitForHousekeeping();

    expect(mockKissLog).toHaveBeenCalledWith("daily housekeeping", err);
    expect(mockPrune).not.toHaveBeenCalled();
    expect(mockTrySyncAllSubRules).not.toHaveBeenCalled();
  });

  test("when the time cannot be stored, nothing runs (it would run on every wake)", async () => {
    local.set.mockRejectedValue(new Error("quota"));

    await startWorker();
    await waitForHousekeeping();

    expect(mockPrune).not.toHaveBeenCalled();
    expect(mockTrySyncAllSubRules).not.toHaveBeenCalled();
  });

  test("when the setting cannot be read, nothing runs", async () => {
    await startWorker();
    mockGetSettingWithDefault.mockRejectedValue(new Error("storage down"));
    await waitForHousekeeping();

    expect(mockPrune).not.toHaveBeenCalled();
    expect(mockTrySyncAllSubRules).not.toHaveBeenCalled();
  });
});

describe("browser start, install and update already do the housekeeping", () => {
  test("a browser start downloads the rules once, not again a few seconds later", async () => {
    await startWorker();
    await mockListeners.onStartup();
    await waitForHousekeeping();

    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);
    expect(mockPrune).toHaveBeenCalledTimes(1);
    // 下一次每日整理從現在起算一天
    expect(mockLocalData[STOKEY_HOUSEKEEPING_AT]).toBe(NOW);

    // 23 小時後 worker 被喚醒：不整理，只讓訂閱自己判斷（它記的時間還不到一天，不會下載）
    jest.setSystemTime(NOW + 23 * HOUR);
    await startWorker();
    await waitForHousekeeping();
    expect(mockPrune).toHaveBeenCalledTimes(1);
    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(2);
  });

  // 開瀏覽器時剛好沒網路、之後瀏覽器一直開著：訂閱不必等到隔天才再試
  test("after an offline browser start, a worker start an hour later gives the rules another try", async () => {
    await startWorker();
    await mockListeners.onStartup();
    await waitForHousekeeping();
    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);

    jest.setSystemTime(NOW + HOUR + 60 * 1000);
    await startWorker();
    await waitForHousekeeping();

    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(2);
    expect(mockTrySyncAllSubRules).toHaveBeenLastCalledWith({
      subrulesList: SUBRULES,
    });
    // 快取與模型仍是一天一次
    expect(mockPrune).toHaveBeenCalledTimes(1);
    expect(mockMigrateStoredTransApis).toHaveBeenCalledTimes(1);
    expect(mockLocalData[STOKEY_HOUSEKEEPING_AT]).toBe(NOW);
  });

  test.each(["update", "install"])(
    "onInstalled (%s) stores the time and the delayed run stays quiet",
    async (reason) => {
      await startWorker();
      await mockListeners.onInstalled({ reason });
      await waitForHousekeeping();

      expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);
      expect(mockLocalData[STOKEY_HOUSEKEEPING_AT]).toBe(NOW);
    }
  );

  test("a failure to store the time does not stop the browser-start work", async () => {
    local.set.mockRejectedValue(new Error("quota"));

    await startWorker();
    await mockListeners.onStartup();
    await flush();

    expect(mockTrySyncAllSubRules).toHaveBeenCalledTimes(1);
    expect(mockPrune).toHaveBeenCalledTimes(1);
    expect(mockKissLog).toHaveBeenCalledWith(
      "housekeeping time",
      expect.any(Error)
    );
  });
});
