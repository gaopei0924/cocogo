/**
 * 背景頁的訊息處理器：
 * - 規則與設定的雲端同步改由背景頁執行，content.js 才不必打包 webdav。
 * - 注入 CSS 要落在發出訊息的那個分頁與 frame，而不是目前作用中的分頁；
 *   用 scripting.insertCSS（不在網頁主環境執行程式），沒有 scripting 的 MV2 退回 tabs.insertCSS。
 */
import browser from "webextension-polyfill";
import {
  KV_RULES_KEY,
  KV_SETTING_KEY,
  KV_WORDS_KEY,
  MSG_INJECT_CSS,
  MSG_SAVE_RULE,
  MSG_SYNC_DATA,
  MSG_SYNC_RULES,
} from "./config";
import { syncData, trySyncRules } from "./libs/sync";
import { saveRule } from "./libs/rules";
import { getCurTabId } from "./libs/msg";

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
      insertCSS: jest.fn(),
    },
    tabs: {
      insertCSS: jest.fn(),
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

describe("custom CSS injection", () => {
  const CSS = ".ad { display: none; }";
  const { insertCSS } = browser.scripting;

  beforeEach(() => {
    browser.scripting.insertCSS = insertCSS;
    insertCSS.mockResolvedValue(undefined);
    browser.tabs.insertCSS.mockResolvedValue(undefined);
    getCurTabId.mockResolvedValue(99);
  });

  afterEach(() => {
    browser.scripting.insertCSS = insertCSS;
  });

  const injectedTarget = () => insertCSS.mock.calls[0][0].target;

  test("lands in the frame that asked, even when its tab is in the background", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 3 });

    expect(insertCSS).toHaveBeenCalledWith({
      target: { tabId: 7, frameIds: [3] },
      css: CSS,
    });
    expect(getCurTabId).not.toHaveBeenCalled();
  });

  test("does not run any code in the page's main world", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 3 });

    expect(browser.scripting.executeScript).not.toHaveBeenCalled();
  });

  test("the top frame (frameId 0) is targeted on its own", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 0 });

    expect(injectedTarget()).toEqual({ tabId: 7, frameIds: [0] });
  });

  test("without a frame id it covers every frame of the sender's tab", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 } });

    expect(injectedTarget()).toEqual({ tabId: 7, allFrames: true });
  });

  test("a sender outside any tab falls back to the active tab", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { id: "extension-id" });

    expect(injectedTarget()).toEqual({ tabId: 99, allFrames: true });
  });

  test.each([undefined, "", "   ", 42, { css: CSS }])(
    "injects nothing for %p",
    async (args) => {
      await dispatch(MSG_INJECT_CSS, args, { tab: { id: 7 }, frameId: 3 });

      expect(insertCSS).not.toHaveBeenCalled();
      expect(browser.tabs.insertCSS).not.toHaveBeenCalled();
    }
  );

  test("an injection failure is passed back to the sender", async () => {
    insertCSS.mockRejectedValue(
      new Error("Cannot access contents of the page")
    );

    await expect(
      dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 3 })
    ).rejects.toThrow("Cannot access contents of the page");
  });

  describe("MV2 builds without the scripting API", () => {
    beforeEach(() => {
      browser.scripting.insertCSS = undefined;
    });

    test("insert into the sender's frame with tabs.insertCSS", async () => {
      await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 3 });

      expect(browser.tabs.insertCSS).toHaveBeenCalledWith(7, {
        code: CSS,
        frameId: 3,
      });
    });

    test("the top frame is frame 0, not all frames", async () => {
      await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 0 });

      expect(browser.tabs.insertCSS).toHaveBeenCalledWith(7, {
        code: CSS,
        frameId: 0,
      });
    });

    test("without a frame id every frame of the tab gets the CSS", async () => {
      await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 } });

      expect(browser.tabs.insertCSS).toHaveBeenCalledWith(7, {
        code: CSS,
        allFrames: true,
      });
    });
  });
});
