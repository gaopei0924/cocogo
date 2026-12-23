/**
 * 「重新翻譯畫面上的段落」（MSG_TRANS_REFRESH）在管理器這一層怎麼傳。
 *
 * - 工具列 Popup：sendTabMsg 送到分頁的每個 frame，各 frame 各自重送自己畫面上的段落
 * - 網頁面板（頂層的 processActions）：自己做，再請背景頁廣播給 iframe（Kobo 的段落在章節 iframe 裡）
 * - 兩邊的按鈕都要知道重送了幾段：一段都沒送時不能說「已要求」
 * - 🔒 油猴模式不走 postMessage：這個動作不讀快取、每次都重新計費，
 *   父頁面的網頁腳本也能 postMessage，收下的話網頁就能一直叫 iframe 重送、花使用者的額度
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
// 管理器會訂閱設定的變動（見 #refreshLiveSetting）；真的 storage 會載入只能在擴充功能裡跑的 polyfill
jest.mock("./storage", () => ({
  getSettingWithDefault: jest.fn(),
  onStorageKeyChanged: jest.fn(),
}));
jest.mock("./iframe", () => ({ sendIframeMsg: jest.fn() }));
jest.mock("./browser", () => ({
  browser: {
    runtime: {
      // 執行環境還活著時 runtime.id 一定有值；沒有的話管理器會當成擴充功能已失效（見 libs/extContext.js）
      id: "cocogo-test-extension-id",
      onMessage: { addListener: jest.fn(), removeListener: jest.fn() },
    },
  },
}));
const mockPopupOptions = [];
// CRA 的 Jest 預設 resetMocks: true，會在每個測試前清掉 mockImplementation，
// 這些與頁面 UI 相關的模組改用普通類別替身
jest.mock("./tranbox", () => ({
  TransboxManager: class {
    disable() {}
    toggle() {}
  },
}));
jest.mock("./inputTranslate", () => ({
  InputTranslator: class {
    disable() {}
    toggle() {}
    handleTranslate() {}
  },
}));
jest.mock("./popupManager", () => ({
  // 頁面內 Popup 會拿到 processActions，用來模擬頂層頁面自己的介面發出的指令
  PopupManager: class {
    constructor(options) {
      mockPopupOptions.push(options);
    }
    destroy() {}
    toggle() {}
  },
}));
jest.mock("./fabManager", () => ({
  FabManager: class {
    destroy() {}
  },
}));

const { sendBgMsg } = require("./msg");
const { sendIframeMsg } = require("./iframe");
const { browser } = require("./browser");
const {
  DEFAULT_API_LIST,
  MSG_RELAY_TO_FRAMES,
  MSG_TRANS_REFRESH,
  MSG_TRANS_TOGGLE,
} = require("../config");
const { Translator } = require("./translator");
const TranslatorManager = require("./translatorManager").default;

const activeManagers = [];

function createManager({ isIframe = false, isUserscript = false } = {}) {
  const manager = new TranslatorManager({
    rule: {
      transOpen: "false",
      rootsSelector: "#root",
      selector: "p",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "true",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      apiSlug: "OpenAI",
    },
    setting: {
      touchModes: [],
      shortcuts: {},
      contextMenuType: 0,
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      tranboxSetting: { transOpen: false },
      inputRule: { transOpen: false },
      customStyles: [],
      transApis: [
        {
          ...DEFAULT_API_LIST.find((api) => api.apiType === "OpenAI"),
          key: "sk-test-refresh",
        },
      ],
    },
    fabConfig: { isHide: true },
    favWords: [],
    isIframe,
    isUserscript,
  });
  manager.start();
  activeManagers.push(manager);
  return manager;
}

// 最後註冊的 runtime.onMessage 處理器（等同背景頁、工具列 Popup 送來的訊息）
const sendRuntimeMessage = (message) => {
  const { calls } = browser.runtime.onMessage.addListener.mock;
  return calls[calls.length - 1][0](message, {}, jest.fn());
};

// 送一則訊息給這個 frame，回傳它的回覆；沒有回覆時是 undefined（見 #handleBrowserMessage 的 return false）
const askFrame = (message) => {
  const { calls } = browser.runtime.onMessage.addListener.mock;
  const sendResponse = jest.fn();
  const replied = calls[calls.length - 1][0](message, {}, sendResponse);
  expect(sendResponse).toHaveBeenCalledTimes(replied ? 1 : 0);
  return replied ? sendResponse.mock.calls[0][0] : undefined;
};

// 頂層頁面自己的介面（頁面內 Popup）發出的指令
const processFromPageUi = (message) =>
  mockPopupOptions[mockPopupOptions.length - 1].processActions(message);

const dispatchWindowMessage = (data, source = window.parent) =>
  window.dispatchEvent(new MessageEvent("message", { data, source }));

const relayCalls = () =>
  sendBgMsg.mock.calls.filter(([action]) => action === MSG_RELAY_TO_FRAMES);

describe("TranslatorManager re-translates the paragraphs on screen", () => {
  let retranslateVisible;

  beforeEach(() => {
    jest.useFakeTimers();
    mockPopupOptions.length = 0;
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML = '<main id="root"><p>Hello</p></main>';
    sendBgMsg.mockResolvedValue(true);
    global.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
    retranslateVisible = jest
      .spyOn(Translator.prototype, "retranslateVisible")
      .mockReturnValue(0);
  });

  afterEach(() => {
    activeManagers.forEach((manager) => manager.stop());
    activeManagers.length = 0;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("the toolbar popup's message makes this frame re-translate, without relaying again", () => {
    createManager();
    sendRuntimeMessage({ action: MSG_TRANS_REFRESH });

    expect(retranslateVisible).toHaveBeenCalledTimes(1);
    // Popup 的 sendTabMsg 本來就送到每個 frame，不再二次廣播
    expect(relayCalls()).toHaveLength(0);
  });

  test("an iframe acts on the relayed message from the background", () => {
    createManager({ isIframe: true });
    sendRuntimeMessage({ action: MSG_TRANS_REFRESH, frameRelay: true });

    expect(retranslateVisible).toHaveBeenCalledTimes(1);
  });

  test("the in-page panel re-translates the top frame and asks the background to tell the iframes", () => {
    createManager();
    processFromPageUi({ action: MSG_TRANS_REFRESH, args: { text: "x" } });

    expect(retranslateVisible).toHaveBeenCalledTimes(1);
    expect(relayCalls()).toEqual([
      [MSG_RELAY_TO_FRAMES, { action: MSG_TRANS_REFRESH, args: undefined }],
    ]);
  });

  describe("回報重新翻譯了幾段", () => {
    test("工具列的 Popup 問每個 frame：有重送的才回覆段數，一段都沒送的不回覆", () => {
      createManager();
      // Kobo 的頂層畫面上沒有段落；它先回覆的話，Popup 就拿不到章節 iframe 的段數
      expect(askFrame({ action: MSG_TRANS_REFRESH })).toBeUndefined();

      retranslateVisible.mockReturnValue(3);
      // 🔒 只有段數，不必附上規則與設定
      expect(askFrame({ action: MSG_TRANS_REFRESH })).toEqual({
        retranslated: 3,
      });
    });

    test("章節 iframe 收到轉發後回覆段數；其他轉發的動作照舊不回覆", () => {
      createManager({ isIframe: true });
      retranslateVisible.mockReturnValue(2);
      expect(askFrame({ action: MSG_TRANS_REFRESH, frameRelay: true })).toEqual(
        { retranslated: 2 }
      );

      retranslateVisible.mockReturnValue(0);
      expect(
        askFrame({ action: MSG_TRANS_REFRESH, frameRelay: true })
      ).toBeUndefined();
      expect(
        askFrame({ action: MSG_TRANS_TOGGLE, frameRelay: true })
      ).toBeUndefined();
    });

    test("頂層收到自己發起的轉發時不再送一次，也不回覆", () => {
      createManager();
      retranslateVisible.mockReturnValue(2);
      expect(
        askFrame({ action: MSG_TRANS_REFRESH, frameRelay: true })
      ).toBeUndefined();
      expect(retranslateVisible).not.toHaveBeenCalled();
    });

    test("網頁面板：頂層一段都沒有時，拿到的是 iframe 回報的段數", async () => {
      createManager();
      sendBgMsg.mockResolvedValue({ retranslated: 4 });
      await expect(
        processFromPageUi({ action: MSG_TRANS_REFRESH })
      ).resolves.toEqual({ retranslated: 4 });

      // 沒有 iframe 重送時，背景頁只回答有沒有送出去
      sendBgMsg.mockResolvedValue(true);
      await expect(
        processFromPageUi({ action: MSG_TRANS_REFRESH })
      ).resolves.toEqual({ retranslated: 0 });

      sendBgMsg.mockRejectedValue(new Error("background is gone"));
      await expect(
        processFromPageUi({ action: MSG_TRANS_REFRESH })
      ).resolves.toEqual({ retranslated: 0 });
    });

    test("網頁面板：頂層自己有重送時馬上知道，不等背景頁", () => {
      createManager();
      retranslateVisible.mockReturnValue(2);
      sendBgMsg.mockReturnValue(new Promise(() => {}));
      expect(processFromPageUi({ action: MSG_TRANS_REFRESH })).toEqual({
        retranslated: 2,
      });
      // iframe 一樣要各自重送自己的
      expect(relayCalls()).toHaveLength(1);
    });
  });

  describe("userscript mode", () => {
    test("🔒 an iframe ignores the action when it comes by postMessage", () => {
      createManager({ isIframe: true, isUserscript: true });
      const toggle = jest.spyOn(Translator.prototype, "toggle");

      dispatchWindowMessage({ action: MSG_TRANS_REFRESH });
      expect(retranslateVisible).not.toHaveBeenCalled();
      expect(sendIframeMsg).not.toHaveBeenCalled();

      // 其他可轉發的動作照舊
      dispatchWindowMessage({ action: MSG_TRANS_TOGGLE });
      expect(toggle).toHaveBeenCalledTimes(1);
    });

    test("the top frame re-translates itself but does not postMessage the action", async () => {
      createManager({ isUserscript: true });

      const result = processFromPageUi({ action: MSG_TRANS_REFRESH });
      expect(retranslateVisible).toHaveBeenCalledTimes(1);
      expect(sendIframeMsg).not.toHaveBeenCalled();
      expect(sendBgMsg).not.toHaveBeenCalled();
      await expect(result).resolves.toEqual({ retranslated: 0 });

      processFromPageUi({ action: MSG_TRANS_TOGGLE });
      expect(sendIframeMsg).toHaveBeenCalledWith(MSG_TRANS_TOGGLE, undefined);
    });
  });
});
