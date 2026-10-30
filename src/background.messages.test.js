/**
 * 背景頁的訊息處理器：
 * - 規則與設定的雲端同步改由背景頁執行，content.js 才不必打包 webdav。
 */
import {
  KV_RULES_KEY,
  KV_SETTING_KEY,
  KV_WORDS_KEY,
  MSG_SAVE_RULE,
  MSG_SYNC_DATA,
  MSG_SYNC_RULES,
} from "./config";
import { syncData, trySyncRules } from "./libs/sync";
import { saveRule } from "./libs/rules";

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
    scripting: {
      executeScript: jest.fn(),
    },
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
  injectInternalCss: jest.fn(),
}));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const dispatch = (action, args, sender = {}) =>
  mockListeners.onMessage({ action, args }, sender);

beforeAll(() => {
  require("./background");
});

describe("cloud sync on behalf of content scripts and extension pages", () => {
  test("syncs the user rules", async () => {
    trySyncRules.mockResolvedValue(undefined);

    await dispatch(MSG_SYNC_RULES);

    expect(trySyncRules).toHaveBeenCalledTimes(1);
  });

  test("returns the sync result to the page that asked", async () => {
    const remote = { value: { remote: true }, isNew: true };
    syncData.mockResolvedValue(remote);

    await expect(
      dispatch(MSG_SYNC_DATA, { key: KV_SETTING_KEY, value: { local: true } })
    ).resolves.toBe(remote);
    expect(syncData).toHaveBeenCalledWith(KV_SETTING_KEY, { local: true });
  });

  test.each([KV_SETTING_KEY, KV_RULES_KEY, KV_WORDS_KEY])(
    "accepts the %s sync file",
    async (key) => {
      syncData.mockResolvedValue(undefined);

      await dispatch(MSG_SYNC_DATA, { key, value: {} });

      expect(syncData).toHaveBeenCalledWith(key, {});
    }
  );

  test("passes a sync failure back to the page", async () => {
    syncData.mockRejectedValue(new Error("sync data got err"));

    await expect(
      dispatch(MSG_SYNC_DATA, { key: KV_SETTING_KEY, value: {} })
    ).rejects.toThrow("sync data got err");
  });

  test("refuses to sync an unknown file", async () => {
    await expect(
      dispatch(MSG_SYNC_DATA, { key: "../other.json", value: {} })
    ).rejects.toThrow();
    await expect(dispatch(MSG_SYNC_DATA)).rejects.toThrow();
    expect(syncData).not.toHaveBeenCalled();
  });

  test("a rule saved through the background is synced by the background", async () => {
    const rule = { pattern: "example.com" };

    await dispatch(MSG_SAVE_RULE, rule);

    expect(saveRule).toHaveBeenCalledWith(rule, trySyncRules);
  });
});
