/**
 * 背景頁的安裝事件：只有「全新安裝」才記下 API 金鑰引導的待顯示狀態，
 * 既有使用者更新版本時不該突然冒出「還沒有設定 AI 翻譯服務」。
 */
import { markApiKeyNoticePending } from "./views/Options/apiKeyOnboarding";
import {
  getSettingWithDefault,
  runDataMigration,
  tryInitDefaultData,
} from "./libs/storage";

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
    },
    i18n: {
      getUILanguage: () => "zh-TW",
      getMessage: (key) => key,
    },
    contextMenus: {
      removeAll: () => Promise.resolve(),
      create: () => {},
    },
    declarativeNetRequest: {
      getDynamicRules: () => Promise.resolve([]),
      updateDynamicRules: () => Promise.resolve(),
    },
  };
});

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

describe("background onInstalled", () => {
  beforeAll(() => {
    require("./background");
  });

  beforeEach(() => {
    markApiKeyNoticePending.mockResolvedValue(undefined);
    getSettingWithDefault.mockResolvedValue({});
    tryInitDefaultData.mockResolvedValue(undefined);
    runDataMigration.mockResolvedValue(undefined);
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
});
