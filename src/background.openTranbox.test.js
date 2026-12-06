/**
 * 「打開翻譯框」（快速鍵 Alt+S、右鍵選單「翻譯所選文字」）整個分頁只開一個框、只送一次翻譯請求。
 *
 * 以前指令送給分頁裡所有 frame、每個 frame 都照做：Kobo 閱讀器的外殼加上章節 iframe
 * 一次跳出好幾個框，帶文字時每個 frame 還各送一次翻譯請求。
 * 現在只有接手的 frame 回覆 { handled: true }（見 libs/tranboxRouting.js），背景頁照回覆決定下一步。
 */
import browser from "webextension-polyfill";
import {
  CMD_OPEN_TRANBOX,
  CMD_TOGGLE_TRANBOX,
  MSG_OPEN_TRANBOX,
  MSG_TRANSBOX_TOGGLE,
} from "./config";
import { kissLog } from "./libs/log";
import { getCurTabId, sendTabMsg } from "./libs/msg";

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
    commands: {
      onCommand: listen("onCommand"),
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
  // 判斷「分頁裡沒有接收端」用真的那一份
  isNoReceiverError: jest.requireActual("./libs/msg").isNoReceiverError,
}));
jest.mock("./libs/subRules", () => ({ trySyncAllSubRules: jest.fn() }));
jest.mock("./libs/rules", () => ({ saveRule: jest.fn() }));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const TAB = 7;
const HANDLED = { handled: true };
const OPEN = { action: MSG_OPEN_TRANBOX };
const OPEN_FORCED = { action: MSG_OPEN_TRANBOX, args: { force: true } };
const openWith = (text) => ({ action: MSG_OPEN_TRANBOX, args: { text } });

const noReceiver = () =>
  new Error("Could not establish connection. Receiving end does not exist.");

const pressShortcut = (command = CMD_OPEN_TRANBOX) =>
  mockListeners.onCommand(command);
const clickMenu = (info, tab = { id: TAB }) =>
  mockListeners.onContextMenuClicked(
    { menuItemId: CMD_OPEN_TRANBOX, ...info },
    tab
  );

// 處理器不回傳 Promise，讓排隊中的訊息與錯誤處理跑完
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const sent = () => browser.tabs.sendMessage.mock.calls;

beforeAll(() => {
  require("./background");
});

beforeEach(() => {
  // 沒有 frame 回覆時，tabs.sendMessage 的結果是 undefined
  browser.tabs.sendMessage.mockResolvedValue(undefined);
  sendTabMsg.mockResolvedValue(undefined);
  getCurTabId.mockResolvedValue(TAB);
});

describe("the open-tranbox shortcut", () => {
  test("a frame with the selection takes it: nothing more is sent", async () => {
    browser.tabs.sendMessage.mockResolvedValueOnce(HANDLED);

    pressShortcut();
    await settle();

    expect(sent()).toEqual([[TAB, OPEN]]);
    // 不再用舊的廣播（每個 frame 都照做）
    expect(sendTabMsg).not.toHaveBeenCalled();
  });

  test("no frame takes it: the top frame is asked to open an empty box", async () => {
    pressShortcut();
    await settle();

    expect(sent()).toEqual([
      [TAB, OPEN],
      [TAB, OPEN_FORCED, { frameId: 0 }],
    ]);
  });

  // 預先轉譯的頁面主 frame 不是 0：改成廣播，force 只有頂層 frame 會理會
  test("the top frame has no receiver: the forced request is broadcast", async () => {
    browser.tabs.sendMessage
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(noReceiver());

    pressShortcut();
    await settle();

    expect(sent()).toEqual([
      [TAB, OPEN],
      [TAB, OPEN_FORCED, { frameId: 0 }],
      [TAB, OPEN_FORCED],
    ]);
    expect(kissLog).not.toHaveBeenCalled();
  });

  test("a tab without the content script is not an error", async () => {
    browser.tabs.sendMessage.mockRejectedValue(noReceiver());

    pressShortcut();
    await settle();

    expect(sent()).toEqual([[TAB, OPEN]]);
    expect(kissLog).not.toHaveBeenCalled();
  });

  test("any other failure is logged, not thrown", async () => {
    const err = new Error("tab was closed");
    browser.tabs.sendMessage.mockRejectedValue(err);

    pressShortcut();
    await settle();

    expect(kissLog).toHaveBeenCalledWith("open tranbox", err);
  });

  test.each([undefined, null, -1])(
    "without an active tab (%p) nothing is sent",
    async (tabId) => {
      getCurTabId.mockResolvedValue(tabId);

      pressShortcut();
      await settle();

      expect(sent()).toEqual([]);
    }
  );

  // 開關類的指令照舊送給所有 frame
  test("the toggle-tranbox shortcut still goes to every frame", async () => {
    pressShortcut(CMD_TOGGLE_TRANBOX);
    await settle();

    expect(sendTabMsg).toHaveBeenCalledWith(MSG_TRANSBOX_TOGGLE);
    expect(sent()).toEqual([]);
  });
});

describe("the translate-selection context menu", () => {
  test("the text goes only to the frame that was right-clicked", async () => {
    browser.tabs.sendMessage.mockResolvedValueOnce(HANDLED);

    clickMenu({ selectionText: "hello", frameId: 3 });
    await settle();

    // 只有一個 frame 收到文字，也就只有一個框、一次翻譯請求
    expect(sent()).toEqual([[TAB, openWith("hello"), { frameId: 3 }]]);
  });

  test("a click in the top frame targets frame 0", async () => {
    browser.tabs.sendMessage.mockResolvedValueOnce(HANDLED);

    clickMenu({ selectionText: "hello", frameId: 0 });
    await settle();

    expect(sent()).toEqual([[TAB, openWith("hello"), { frameId: 0 }]]);
  });

  // 選取的文字不再送給分頁裡所有 frame（廣告、留言外掛這類內嵌框架也收得到）：只改送給頂層
  test("the clicked frame has no content script: the top frame gets it, not every frame", async () => {
    browser.tabs.sendMessage.mockRejectedValueOnce(noReceiver());

    clickMenu({ selectionText: "hello", frameId: 3 });
    await settle();

    expect(sent()).toEqual([
      [TAB, openWith("hello"), { frameId: 3 }],
      [TAB, openWith("hello"), { frameId: 0 }],
    ]);
    expect(kissLog).not.toHaveBeenCalled();
  });

  test("the clicked frame did not take it: the top frame gets it, not every frame", async () => {
    clickMenu({ selectionText: "hello", frameId: 3 });
    await settle();

    expect(sent()).toEqual([
      [TAB, openWith("hello"), { frameId: 3 }],
      [TAB, openWith("hello"), { frameId: 0 }],
    ]);
  });

  test("the top frame was clicked and did not take it: nothing else is sent", async () => {
    clickMenu({ selectionText: "hello", frameId: 0 });
    await settle();

    expect(sent()).toEqual([[TAB, openWith("hello"), { frameId: 0 }]]);
  });

  // 預先轉譯的頁面主 frame 不是 0：廣播，但標成只給頂層，內嵌框架拿到也不開
  test("no receiver at frame 0 either: broadcast for the top frame only", async () => {
    browser.tabs.sendMessage
      .mockRejectedValueOnce(noReceiver())
      .mockRejectedValueOnce(noReceiver());

    clickMenu({ selectionText: "hello", frameId: 3 });
    await settle();

    expect(sent()).toEqual([
      [TAB, openWith("hello"), { frameId: 3 }],
      [TAB, openWith("hello"), { frameId: 0 }],
      [
        TAB,
        { action: MSG_OPEN_TRANBOX, args: { text: "hello", topOnly: true } },
      ],
    ]);
    expect(kissLog).not.toHaveBeenCalled();
  });

  test("the clicked top frame has no receiver: broadcast for the top frame only", async () => {
    browser.tabs.sendMessage.mockRejectedValueOnce(noReceiver());

    clickMenu({ selectionText: "hello", frameId: 0 });
    await settle();

    expect(sent()).toEqual([
      [TAB, openWith("hello"), { frameId: 0 }],
      [
        TAB,
        { action: MSG_OPEN_TRANBOX, args: { text: "hello", topOnly: true } },
      ],
    ]);
  });

  test.each([undefined, -1, "3"])(
    "without a usable frame id (%p) it goes to the top frame, not every frame",
    async (frameId) => {
      clickMenu({ selectionText: "hello", frameId });
      await settle();

      expect(sent()).toEqual([[TAB, openWith("hello"), { frameId: 0 }]]);
    }
  );

  test("without a usable frame id and no receiver at frame 0: broadcast for the top frame only", async () => {
    browser.tabs.sendMessage.mockRejectedValueOnce(noReceiver());

    clickMenu({ selectionText: "hello" });
    await settle();

    expect(sent()).toEqual([
      [TAB, openWith("hello"), { frameId: 0 }],
      [
        TAB,
        { action: MSG_OPEN_TRANBOX, args: { text: "hello", topOnly: true } },
      ],
    ]);
  });

  test.each([undefined, "", "   "])(
    "without selected text (%p) it works like the shortcut",
    async (selectionText) => {
      clickMenu({ selectionText, frameId: 3 });
      await settle();

      expect(sent()).toEqual([
        [TAB, OPEN],
        [TAB, OPEN_FORCED, { frameId: 0 }],
      ]);
    }
  );

  test("a failure in the clicked frame is logged, not thrown", async () => {
    const err = new Error("tab was closed");
    browser.tabs.sendMessage.mockRejectedValue(err);

    clickMenu({ selectionText: "hello", frameId: 3 });
    await settle();

    expect(sent()).toEqual([[TAB, openWith("hello"), { frameId: 3 }]]);
    expect(kissLog).toHaveBeenCalledWith("context menu message", err);
  });
});
