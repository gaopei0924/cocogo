/**
 * 右鍵選單的指令要送到被點擊的那個分頁（onClicked 的第二個參數），
 * 而不是「目前作用中的分頁」；拿不到分頁時才退回作用中的分頁。
 */
import browser from "webextension-polyfill";
import {
  CMD_OPEN_OPTIONS,
  CMD_OPEN_TRANBOX,
  CMD_TOGGLE_STYLE,
  CMD_TOGGLE_TRANSLATE,
  CMD_TOGGLE_TRANSLATE_ONLY,
  MSG_OPEN_TRANBOX,
  MSG_TRANS_TOGGLE,
  MSG_TRANS_TOGGLE_ONLY,
  MSG_TRANS_TOGGLE_STYLE,
} from "./config";
import { kissLog } from "./libs/log";
import { sendTabMsg } from "./libs/msg";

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
    contextMenus: {
      onClicked: listen("onContextMenuClicked"),
    },
    tabs: {
      sendMessage: jest.fn(),
    },
  };
});

jest.mock("./libs/log", () => ({
  kissLog: jest.fn(),
  logger: { setLevel: jest.fn() },
  LogLevel: { INFO: { value: 1 } },
}));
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
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const click = (info, tab) => mockListeners.onContextMenuClicked(info, tab);

// 點擊處理不回傳 Promise，讓排隊中的訊息與錯誤處理跑完
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(() => {
  require("./background");
});

beforeEach(() => {
  browser.tabs.sendMessage.mockResolvedValue(undefined);
  sendTabMsg.mockResolvedValue(undefined);
});

describe("context menu clicks", () => {
  test.each([
    [CMD_TOGGLE_TRANSLATE, MSG_TRANS_TOGGLE],
    [CMD_TOGGLE_TRANSLATE_ONLY, MSG_TRANS_TOGGLE_ONLY],
    [CMD_TOGGLE_STYLE, MSG_TRANS_TOGGLE_STYLE],
  ])("%s goes to the tab that was clicked", async (menuItemId, action) => {
    click({ menuItemId }, { id: 5, active: false });
    await settle();

    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(5, {
      action,
      args: undefined,
    });
    expect(sendTabMsg).not.toHaveBeenCalled();
  });

  test("the selected text opens the translation box in the clicked tab", async () => {
    click({ menuItemId: CMD_OPEN_TRANBOX, selectionText: "hello" }, { id: 8 });
    await settle();

    // 不知道是哪個 frame 時送給頂層 frame，不送給分頁裡所有 frame（見 background.openTranbox.test.js）
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(
      8,
      {
        action: MSG_OPEN_TRANBOX,
        args: { text: "hello" },
      },
      { frameId: 0 }
    );
  });

  test.each([undefined, null, {}, { id: -1 }])(
    "without a usable tab (%p) it falls back to the active tab",
    async (tab) => {
      click({ menuItemId: CMD_TOGGLE_TRANSLATE }, tab);
      await settle();

      expect(sendTabMsg).toHaveBeenCalledWith(MSG_TRANS_TOGGLE, undefined);
      expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
    }
  );

  test("opening the options page sends no message", async () => {
    click({ menuItemId: CMD_OPEN_OPTIONS }, { id: 5 });
    await settle();

    expect(browser.runtime.openOptionsPage).toHaveBeenCalledTimes(1);
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
  });

  test("a tab without the content script is logged, not thrown", async () => {
    const err = new Error(
      "Could not establish connection. Receiving end does not exist."
    );
    browser.tabs.sendMessage.mockRejectedValue(err);

    click({ menuItemId: CMD_TOGGLE_TRANSLATE }, { id: 5 });
    await settle();

    expect(kissLog).toHaveBeenCalledWith("context menu message", err);
  });
});
