/**
 * 背景頁的安裝事件：只有「全新安裝」才記下 API 金鑰引導的待顯示狀態，
 * 既有使用者更新版本時不該突然冒出「還沒有設定 AI 翻譯服務」。
 * 全新安裝也會打開一次設定頁，載入未封裝項目後馬上看得到那則提示；
 * 打不開時只記錄，右鍵選單、網路規則與訂閱同步照常設定。
 */
import browser from "webextension-polyfill";
import { markApiKeyNoticePending } from "./views/Options/apiKeyOnboarding";
import {
  getSettingWithDefault,
  runDataMigration,
  tryInitDefaultData,
} from "./libs/storage";
import { trySyncAllSubRules } from "./libs/subRules";
import { kissLog } from "./libs/log";

const mockListeners = {};

jest.mock("webextension-polyfill", () => {
  const listen = (name) => ({
    addListener: (cb) => {
      mockListeners[name] = cb;
    },
  });
  return {
    runtime: {
      onInstalled: listen("onInstalled"),
      onStartup: listen("onStartup"),
      onMessage: listen("onMessage"),
      onConnect: listen("onConnect"),
      openOptionsPage: jest.fn(),
    },
    i18n: {
      getUILanguage: () => "zh-TW",
      getMessage: (key) => key,
    },
    contextMenus: {
      removeAll: jest.fn(),
      create: jest.fn(),
    },
    declarativeNetRequest: {
      getDynamicRules: jest.fn(),
      updateDynamicRules: jest.fn(),
    },
  };
});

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

// CRA 的 jest 設定開了 resetMocks，實作要在 beforeEach 裡補上
jest.mock("./views/Options/apiKeyOnboarding", () => ({
  markApiKeyNoticePending: jest.fn(),
}));

jest.mock("./libs/storage", () => ({
  getSettingWithDefault: jest.fn(),
  tryInitDefaultData: jest.fn(),
  runDataMigration: jest.fn(),
  migrateStoredTransApis: jest.fn(),
}));
jest.mock("./libs/sync", () => ({ trySyncSettingAndRules: jest.fn() }));
jest.mock("./libs/fetch", () => ({
  fetchHandle: jest.fn(),
  fetchStreamNative: jest.fn(),
}));
jest.mock("./libs/cache", () => ({
  tryClearCaches: jest.fn(),
  getHttpCache: jest.fn(),
  putHttpCache: jest.fn(),
  // 啟動與更新時清掉過期快取（libs/cache.js）
  pruneExpiredHttpCache: jest.fn(() => Promise.resolve(0)),
}));
jest.mock("./libs/msg", () => ({
  sendTabMsg: jest.fn(),
  getCurTabId: jest.fn(),
}));
jest.mock("./libs/subRules", () => ({ trySyncAllSubRules: jest.fn() }));
jest.mock("./libs/rules", () => ({ saveRule: jest.fn() }));
jest.mock("./libs/injector", () => ({
  injectInlineJsBg: jest.fn(),
  injectInternalCss: jest.fn(),
}));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

// 右鍵選單與網路規則在安裝事件裡不等待，讓排隊中的工作跑完
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("background onInstalled", () => {
  beforeAll(() => {
    require("./background");
  });

  beforeEach(() => {
    markApiKeyNoticePending.mockResolvedValue(undefined);
    getSettingWithDefault.mockResolvedValue({});
    tryInitDefaultData.mockResolvedValue(undefined);
    runDataMigration.mockResolvedValue(undefined);
    browser.runtime.openOptionsPage.mockResolvedValue(undefined);
    browser.contextMenus.removeAll.mockResolvedValue(undefined);
    browser.declarativeNetRequest.getDynamicRules.mockResolvedValue([]);
    browser.declarativeNetRequest.updateDynamicRules.mockResolvedValue(
      undefined
    );
  });

  test("a fresh install queues the API key onboarding notice", async () => {
    await mockListeners.onInstalled({ reason: "install" });

    expect(markApiKeyNoticePending).toHaveBeenCalledTimes(1);
  });

  test("an update does not show the notice to existing users", async () => {
    await mockListeners.onInstalled({ reason: "update" });

    expect(runDataMigration).toHaveBeenCalledTimes(1);
    expect(markApiKeyNoticePending).not.toHaveBeenCalled();
  });

  // 舊版寫的快取沒有寫入時間，更新後馬上清掉（libs/cache.js 的 7 天期限）
  test("an update clears cache entries that are expired or have no timestamp", async () => {
    const { pruneExpiredHttpCache } = require("./libs/cache");
    pruneExpiredHttpCache.mockClear();

    await mockListeners.onInstalled({ reason: "update" });

    expect(pruneExpiredHttpCache).toHaveBeenCalledTimes(1);
  });

  test("a fresh install opens the options page once, after the notice is queued", async () => {
    await mockListeners.onInstalled({ reason: "install" });

    expect(browser.runtime.openOptionsPage).toHaveBeenCalledTimes(1);
    expect(browser.runtime.openOptionsPage).toHaveBeenCalledWith();
    // 設定頁打開時要已經讀得到「待顯示」狀態
    expect(markApiKeyNoticePending.mock.invocationCallOrder[0]).toBeLessThan(
      browser.runtime.openOptionsPage.mock.invocationCallOrder[0]
    );
  });

  test.each([
    "update",
    "chrome_update",
    "browser_update",
    "shared_module_update",
  ])("%s never opens the options page", async (reason) => {
    await mockListeners.onInstalled({ reason });
    await settle();

    expect(browser.runtime.openOptionsPage).not.toHaveBeenCalled();
  });

  test("an event without details opens nothing", async () => {
    await mockListeners.onInstalled(undefined);
    await settle();

    expect(browser.runtime.openOptionsPage).not.toHaveBeenCalled();
  });

  test.each([
    [
      "rejects",
      () => Promise.reject(new Error("Could not create an options page.")),
    ],
    [
      "throws",
      () => {
        throw new Error("Could not create an options page.");
      },
    ],
  ])(
    "when opening the options page %s, it is logged and setup still runs",
    async (_label, openOptionsPage) => {
      browser.runtime.openOptionsPage.mockImplementation(openOptionsPage);

      await expect(
        mockListeners.onInstalled({ reason: "install" })
      ).resolves.toBeUndefined();
      await settle();

      expect(kissLog).toHaveBeenCalledWith(
        "open onboarding page",
        expect.objectContaining({
          message: "Could not create an options page.",
        })
      );
      expect(browser.contextMenus.create).toHaveBeenCalled();
      expect(browser.declarativeNetRequest.getDynamicRules).toHaveBeenCalled();
      expect(trySyncAllSubRules).toHaveBeenCalledTimes(1);
    }
  );
});
