/**
 * MV3 的背景 service worker 閒置一下就會被關掉、下次事件再重新啟動，模組變數全部歸零：
 * - 設定裡選的日誌等級原本只在瀏覽器啟動（onStartup）時套用，worker 重啟後又回到預設的 INFO。
 * - 獨立翻譯視窗的 id 只存在記憶體，重啟後快捷鍵會再開一個新視窗，關閉時也不會記下位置。
 *
 * 這裡用 jest.resetModules() 後重新載入 background.js 模擬 worker 重啟；
 * 瀏覽器 API 與 storage.session 的內容放在測試檔裡，重啟後仍是同一份。
 */
const mockListeners = {};
const mockSessionData = {};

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
  },
  windows: {
    getAll: jest.fn(),
    update: jest.fn(),
    create: jest.fn(),
    get: jest.fn(),
    onFocusChanged: mockListen("onFocusChanged"),
    onBoundsChanged: mockListen("onBoundsChanged"),
    onRemoved: mockListen("onRemoved"),
  },
  storage: {
    local: { get: jest.fn(), set: jest.fn() },
    session: { get: jest.fn(), set: jest.fn(), remove: jest.fn() },
  },
};

const mockLogger = {
  setLevel: jest.fn(),
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};
const mockKissLog = jest.fn();
const mockGetSettingWithDefault = jest.fn();

jest.mock("webextension-polyfill", () => mockBrowser);
// config 會讀 LogLevel
jest.mock("./libs/log", () => ({
  kissLog: mockKissLog,
  logger: mockLogger,
  LogLevel: { INFO: { value: 1 } },
}));
jest.mock("./libs/storage", () => ({
  getSettingWithDefault: mockGetSettingWithDefault,
  tryInitDefaultData: jest.fn(),
  runDataMigration: jest.fn(),
  migrateStoredTransApis: jest.fn(),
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
  tryClearCaches: jest.fn(),
  getHttpCache: jest.fn(),
  putHttpCache: jest.fn(),
}));
jest.mock("./libs/msg", () => ({
  sendTabMsg: jest.fn(),
  getCurTabId: jest.fn(),
}));
jest.mock("./libs/subRules", () => ({ trySyncAllSubRules: jest.fn() }));
jest.mock("./libs/rules", () => ({ saveRule: jest.fn() }));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const MSG_OPEN_SEPARATE_WINDOW = "open_separate_window";
const STOKEY_SEPARATE_WINDOW = "Cocogo_separate_window";
const STOKEY_SEPARATE_WINDOW_ID = "Cocogo_separate_window_id";
const STOKEY_SEPARATE_WINDOW_LAST_BOUNDS = "Cocogo_separate_window_last_bounds";

const SEPARATE_WINDOW = {
  id: 42,
  type: "popup",
  left: 100,
  top: 100,
  width: 400,
  height: 400,
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 模擬 worker（重新）啟動：清掉模組快取後重新載入 background.js。 */
const startWorker = async () => {
  jest.resetModules();
  require("./background");
  await settle();
};

const openSeparateWindow = () =>
  mockListeners.onMessage({ action: MSG_OPEN_SEPARATE_WINDOW }, {});

const { session, local } = mockBrowser.storage;
const originalSession = session;

// 先載入一次，把第一次轉譯整串模組的時間放在這裡：多個測試檔同時跑時，冷啟動可能超過單一測試的 5 秒上限
beforeAll(() => {
  require("./background");
}, 30000);

beforeEach(() => {
  mockBrowser.storage.session = originalSession;
  Object.keys(mockSessionData).forEach((key) => delete mockSessionData[key]);

  // 與 chrome.storage 相同：鍵可以是單一字串或陣列
  session.get.mockImplementation(async (keys) =>
    Object.fromEntries(
      []
        .concat(keys)
        .filter((key) => key in mockSessionData)
        .map((key) => [key, mockSessionData[key]])
    )
  );
  session.set.mockImplementation(async (items) => {
    Object.assign(mockSessionData, items);
  });
  session.remove.mockImplementation(async (keys) => {
    [].concat(keys).forEach((key) => delete mockSessionData[key]);
  });
  local.get.mockResolvedValue({});
  local.set.mockResolvedValue(undefined);

  mockGetSettingWithDefault.mockResolvedValue({});
  mockBrowser.windows.create.mockResolvedValue(SEPARATE_WINDOW);
  mockBrowser.windows.update.mockResolvedValue(SEPARATE_WINDOW);
  mockBrowser.windows.getAll.mockResolvedValue([]);
  mockBrowser.windows.get.mockResolvedValue({
    ...SEPARATE_WINDOW,
    state: "normal",
  });
});

describe("log level after a worker restart", () => {
  test("the stored log level is applied on every worker start, without onStartup", async () => {
    mockGetSettingWithDefault.mockResolvedValue({ logLevel: 0 });

    await startWorker();

    expect(mockLogger.setLevel).toHaveBeenCalledWith(0);
  });

  test("a failed settings read is logged, not thrown", async () => {
    const err = new Error("storage unavailable");
    mockGetSettingWithDefault.mockRejectedValue(err);

    await startWorker();

    expect(mockKissLog).toHaveBeenCalledWith("restore log level", err);
    expect(mockLogger.setLevel).not.toHaveBeenCalled();
  });

  test("no stored level leaves the default alone", async () => {
    mockGetSettingWithDefault.mockResolvedValue(undefined);

    await startWorker();

    expect(mockLogger.setLevel).not.toHaveBeenCalled();
  });
});

describe("separate translation window after a worker restart", () => {
  test("opening the window remembers its id in storage.session", async () => {
    await startWorker();

    await openSeparateWindow();

    expect(mockBrowser.windows.create).toHaveBeenCalledTimes(1);
    expect(mockSessionData[STOKEY_SEPARATE_WINDOW_ID]).toBe(42);
  });

  test("the window opened before the restart is focused, not opened again", async () => {
    await startWorker();
    await openSeparateWindow();
    mockBrowser.windows.create.mockClear();

    await startWorker();
    mockBrowser.windows.getAll.mockResolvedValue([
      { id: 1, type: "normal" },
      SEPARATE_WINDOW,
    ]);
    await openSeparateWindow();

    expect(mockBrowser.windows.update).toHaveBeenCalledWith(42, {
      focused: true,
    });
    expect(mockBrowser.windows.create).not.toHaveBeenCalled();
  });

  test("closing the window after a restart still saves its last position", async () => {
    await startWorker();
    await openSeparateWindow();

    await startWorker();
    const moved = { id: 42, left: 300, top: 200, width: 500, height: 600 };
    await mockListeners.onBoundsChanged(moved);
    await mockListeners.onRemoved(42);

    expect(local.set).toHaveBeenCalledWith({
      [STOKEY_SEPARATE_WINDOW]: {
        left: 300,
        top: 200,
        width: 500,
        height: 600,
      },
    });
    expect(mockSessionData).not.toHaveProperty(STOKEY_SEPARATE_WINDOW_ID);
    expect(mockSessionData).not.toHaveProperty(
      STOKEY_SEPARATE_WINDOW_LAST_BOUNDS
    );
  });

  test("a window moved before the restart and closed right after it still saves where it was moved", async () => {
    // 移動視窗 → worker 閒置被關掉 → 重啟後沒有任何移動或焦點事件就直接關掉視窗
    await startWorker();
    await openSeparateWindow();
    const moved = { id: 42, left: 300, top: 200, width: 500, height: 600 };
    await mockListeners.onBoundsChanged(moved);

    await startWorker();
    await mockListeners.onRemoved(42);

    expect(local.set).toHaveBeenCalledTimes(1);
    expect(local.set).toHaveBeenCalledWith({
      [STOKEY_SEPARATE_WINDOW]: {
        left: 300,
        top: 200,
        width: 500,
        height: 600,
      },
    });
    expect(mockSessionData).toEqual({});
  });

  test("a position read on a focus change before the restart is kept too", async () => {
    await startWorker();
    await openSeparateWindow();
    mockBrowser.windows.get.mockResolvedValue({
      ...SEPARATE_WINDOW,
      left: 250.4,
      top: 120.6,
      width: 640,
      height: 480,
      state: "normal",
    });
    await mockListeners.onFocusChanged(42);

    await startWorker();
    await mockListeners.onRemoved(42);

    expect(local.set).toHaveBeenCalledWith({
      [STOKEY_SEPARATE_WINDOW]: {
        left: 250,
        top: 121,
        width: 640,
        height: 480,
      },
    });
  });

  test("a focus change after a restart refreshes the cached position", async () => {
    await startWorker();
    await openSeparateWindow();

    await startWorker();
    await mockListeners.onFocusChanged(7);

    expect(mockBrowser.windows.get).toHaveBeenCalledWith(42);
  });

  test("a stored id whose window is gone opens a new window", async () => {
    mockSessionData[STOKEY_SEPARATE_WINDOW_ID] = 42;
    await startWorker();
    mockBrowser.windows.getAll.mockResolvedValue([{ id: 1, type: "normal" }]);
    mockBrowser.windows.create.mockResolvedValue({
      ...SEPARATE_WINDOW,
      id: 43,
    });

    await openSeparateWindow();

    expect(mockBrowser.windows.create).toHaveBeenCalledTimes(1);
    expect(mockSessionData[STOKEY_SEPARATE_WINDOW_ID]).toBe(43);
  });

  test("closing another window keeps the stored id", async () => {
    mockSessionData[STOKEY_SEPARATE_WINDOW_ID] = 42;
    await startWorker();

    await mockListeners.onRemoved(7);

    expect(mockSessionData[STOKEY_SEPARATE_WINDOW_ID]).toBe(42);
    expect(local.set).not.toHaveBeenCalled();
  });

  test("storage.session is read once per worker start, not on every event", async () => {
    mockSessionData[STOKEY_SEPARATE_WINDOW_ID] = 42;
    await startWorker();

    await mockListeners.onFocusChanged(1);
    await mockListeners.onFocusChanged(2);
    await mockListeners.onBoundsChanged({ id: 1, left: 0 });

    expect(session.get).toHaveBeenCalledTimes(1);
  });

  test("without storage.session the id stays in memory only (no stale ids on disk)", async () => {
    // storage.local 會跨瀏覽器重啟保留，視窗 id 重啟後會被重複使用，可能聚焦到不相干的視窗
    mockBrowser.storage.session = undefined;
    await startWorker();

    await openSeparateWindow();
    mockBrowser.windows.getAll.mockResolvedValue([SEPARATE_WINDOW]);
    await openSeparateWindow();

    expect(mockBrowser.windows.create).toHaveBeenCalledTimes(1);
    expect(mockBrowser.windows.update).toHaveBeenCalledWith(42, {
      focused: true,
    });
    expect(local.set).not.toHaveBeenCalled();
  });

  test("a failing storage.session is logged and the window still opens", async () => {
    const err = new Error("session storage unavailable");
    session.get.mockRejectedValue(err);
    session.set.mockRejectedValue(err);
    await startWorker();

    await openSeparateWindow();

    expect(mockBrowser.windows.create).toHaveBeenCalledTimes(1);
    expect(mockKissLog).toHaveBeenCalledWith("restore separate window id", err);
    expect(mockKissLog).toHaveBeenCalledWith("save separate window id", err);
  });
});
