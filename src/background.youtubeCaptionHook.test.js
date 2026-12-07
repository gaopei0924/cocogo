/**
 * 背景頁照設定登記 YouTube 字幕攔截器，讓它在網頁一開始就裝上（條件與登記內容見
 * subtitle/youtubeCaptionHook.test.js）。Chrome／Edge 版在安裝或更新時重新登記、瀏覽器啟動時對一次、
 * Cocogo 的設定一改就再對一次；其他資料的改動不理。Firefox 版沒有提早登記，照舊由內容腳本注入。
 *
 * 用 jest.resetModules() 後重新載入 background.js，換掉 REACT_APP_CLIENT 模擬不同瀏覽器的建置。
 */
const mockListeners = {};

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
    onChanged: mockListen("storageChanged"),
  },
  scripting: {
    getRegisteredContentScripts: jest.fn(),
    registerContentScripts: jest.fn(),
    unregisterContentScripts: jest.fn(),
  },
};

const mockGetSettingWithDefault = jest.fn();

jest.mock("webextension-polyfill", () => mockBrowser);
// config 會讀 LogLevel
jest.mock("./libs/log", () => ({
  kissLog: jest.fn(),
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
  pruneExpiredHttpCache: jest.fn(),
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

const { STOKEY_SETTING, DEFAULT_SUBTITLE_SETTING } = require("./config");
const { YOUTUBE_CAPTION_HOOK_ID } = require("./subtitle/youtubeCaptionHook");

const ON = {
  subtitleSetting: { ...DEFAULT_SUBTITLE_SETTING },
  transApis: [{ apiSlug: DEFAULT_SUBTITLE_SETTING.apiSlug }],
  blacklist: "",
};
const OFF = {
  ...ON,
  subtitleSetting: { ...DEFAULT_SUBTITLE_SETTING, enabled: false },
};

const { scripting } = mockBrowser;
const registered = new Map();
const originalClient = process.env.REACT_APP_CLIENT;

const flush = async () => {
  for (let i = 0; i < 50; i += 1) {
    await Promise.resolve();
  }
};

/** 模擬某個瀏覽器的建置：清掉模組快取後重新載入 background.js。 */
const startWorker = async (client) => {
  jest.resetModules();
  process.env.REACT_APP_CLIENT = client;
  require("./background");
  await flush();
};

const settingChanged = async (changes, areaName = "local") => {
  mockListeners.storageChanged(changes, areaName);
  await flush();
};

// 先載入一次，把第一次轉譯整串模組的時間放在這裡：多個測試檔同時跑時，冷啟動可能超過單一測試的 5 秒上限
beforeAll(() => {
  jest.useFakeTimers();
  process.env.REACT_APP_CLIENT = "chrome";
  require("./background");
  jest.clearAllTimers();
}, 30000);

afterAll(() => {
  jest.useRealTimers();
  if (originalClient === undefined) {
    delete process.env.REACT_APP_CLIENT;
  } else {
    process.env.REACT_APP_CLIENT = originalClient;
  }
});

beforeEach(() => {
  registered.clear();
  mockGetSettingWithDefault.mockResolvedValue(ON);
  mockBrowser.storage.local.get.mockResolvedValue({});
  mockBrowser.storage.local.set.mockResolvedValue(undefined);
  mockBrowser.contextMenus.removeAll.mockResolvedValue(undefined);
  mockBrowser.declarativeNetRequest.getDynamicRules.mockResolvedValue([]);
  mockBrowser.declarativeNetRequest.updateDynamicRules.mockResolvedValue(
    undefined
  );
  scripting.getRegisteredContentScripts.mockImplementation(async ({ ids }) =>
    [...registered.values()].filter((script) => ids.includes(script.id))
  );
  scripting.registerContentScripts.mockImplementation(async (scripts) => {
    scripts.forEach((script) => registered.set(script.id, script));
  });
  scripting.unregisterContentScripts.mockImplementation(async ({ ids }) => {
    ids.forEach((id) => registered.delete(id));
  });
});

afterEach(() => {
  jest.clearAllTimers();
});

describe("Chrome／Edge 版", () => {
  test.each(["chrome", "edge"])(
    "%s：全新安裝後照預設設定登記，在 YouTube 網頁一開始、網頁環境執行字幕攔截器",
    async (client) => {
      await startWorker(client);

      await mockListeners.onInstalled({ reason: "install" });
      await flush();

      expect(registered.get(YOUTUBE_CAPTION_HOOK_ID)).toEqual(
        expect.objectContaining({
          js: ["injector-subtitle.js"],
          matches: ["https://www.youtube.com/*"],
          runAt: "document_start",
          world: "MAIN",
        })
      );
    }
  );

  test("更新版本：已經登記的也先取消再重新登記（換掉舊版留下的內容）", async () => {
    await startWorker("chrome");
    registered.set(YOUTUBE_CAPTION_HOOK_ID, {
      id: YOUTUBE_CAPTION_HOOK_ID,
      js: ["old-injector.js"],
    });

    await mockListeners.onInstalled({ reason: "update" });
    await flush();

    expect(scripting.unregisterContentScripts).toHaveBeenCalledTimes(1);
    expect(registered.get(YOUTUBE_CAPTION_HOOK_ID).js).toEqual([
      "injector-subtitle.js",
    ]);
  });

  test("瀏覽器啟動：照設定再對一次（字幕翻譯關著就取消登記）", async () => {
    await startWorker("chrome");
    registered.set(YOUTUBE_CAPTION_HOOK_ID, { id: YOUTUBE_CAPTION_HOOK_ID });
    mockGetSettingWithDefault.mockResolvedValue(OFF);

    await mockListeners.onStartup();
    await flush();

    expect(registered.has(YOUTUBE_CAPTION_HOOK_ID)).toBe(false);
  });

  test("Cocogo 的設定一改就再對一次：關掉字幕翻譯取消登記，打開再登記", async () => {
    await startWorker("chrome");

    mockGetSettingWithDefault.mockResolvedValue(ON);
    await settingChanged({ [STOKEY_SETTING]: { newValue: "{}" } });
    expect(registered.has(YOUTUBE_CAPTION_HOOK_ID)).toBe(true);

    mockGetSettingWithDefault.mockResolvedValue(OFF);
    await settingChanged({ [STOKEY_SETTING]: { newValue: "{}" } });
    expect(registered.has(YOUTUBE_CAPTION_HOOK_ID)).toBe(false);

    mockGetSettingWithDefault.mockResolvedValue(ON);
    await settingChanged({ [STOKEY_SETTING]: { newValue: "{}" } });
    expect(registered.has(YOUTUBE_CAPTION_HOOK_ID)).toBe(true);
  });

  test("其他資料的改動（介面狀態、sync 區）不理", async () => {
    await startWorker("chrome");

    await settingChanged({ Cocogo_fab: { newValue: "{}" } });
    await settingChanged({ [STOKEY_SETTING]: { newValue: "{}" } }, "sync");

    expect(scripting.getRegisteredContentScripts).not.toHaveBeenCalled();
    expect(scripting.registerContentScripts).not.toHaveBeenCalled();
  });
});

describe("Firefox 版", () => {
  test("不提早登記（安裝、啟動、設定改動都一樣），照舊由內容腳本注入", async () => {
    await startWorker("firefox");

    await mockListeners.onInstalled({ reason: "install" });
    await mockListeners.onStartup();
    await settingChanged({ [STOKEY_SETTING]: { newValue: "{}" } });

    expect(scripting.getRegisteredContentScripts).not.toHaveBeenCalled();
    expect(scripting.registerContentScripts).not.toHaveBeenCalled();
    expect(registered.size).toBe(0);
  });
});
