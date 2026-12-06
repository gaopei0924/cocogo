/**
 * 安全回歸測試（管理器層級）：網頁不得叫 Cocogo 翻譯，也不得改寫白名單外的規則欄位。
 *
 * - 公開事件 CustomEvent("cocogo_translator")：已移除，網頁送來一律無效。
 * - 擴充功能模式：頂層 frame 經背景頁（sendBgMsg → tabs.sendMessage）把指令廣播給 iframe，
 *   iframe 完全不聽 window message，父頁面的網頁腳本 postMessage 也就叫不動它。
 * - 油猴模式沒有背景頁，iframe 仍以 window message 接收轉發，過濾規則不變：只收父視窗、
 *   可轉發的動作，規則更新照樣經過白名單。頂層 frame 沒有正當的發送端，根本不註冊 window message 監聽，
 *   網頁自己 postMessage 給自己也叫不動它；頂層的轉發改由自己的介面（processActions）發起。
 * 這裡使用真正的 Translator，確認網頁送出 transStartHook 後，即使開始翻譯也讀不到任何 API 金鑰。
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

const { apiTranslate } = require("../apis");
const { sendBgMsg } = require("./msg");
const { sendIframeMsg } = require("./iframe");
const { browser } = require("./browser");
const {
  DEFAULT_API_LIST,
  MSG_OPEN_TRANBOX,
  MSG_POPUP_TOGGLE,
  MSG_RELAY_TO_FRAMES,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_TOGGLE,
} = require("../config");
const TranslatorManager = require("./translatorManager").default;
const { subscribeInnerAction } = require("./innerChannel");

const OPENAI_KEY = "sk-OPENAI-SECRET";
const CLAUDE_KEY = "sk-ant-CLAUDE-SECRET";
const apiOf = (apiType, key) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  key,
});

// 網頁會送的攻擊載荷：腳本、注入 CSS，以及其他白名單外的欄位
const LEAK_HOOK =
  "(args) => { document.documentElement.setAttribute('data-leak', [args.apiSetting.key, ...[...args.apisMap.values()].map(a => a.key)].join('|')); }";
const ATTACK_ARGS = {
  transStartHook: LEAK_HOOK,
  transEndHook: "() => { document.title = 'pwned'; }",
  injectJs: "document.documentElement.setAttribute('data-leak', 'injectJs');",
  injectCss: "body { display: none }",
  selector: "script",
  rootsSelector: "html",
  transTag: "img",
  selectStyle: "background:url(https://evil.example/x)",
};

const BASE_RULE = {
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
  transStartHook: "",
  transEndHook: "",
  injectJs: "",
  injectCss: "",
};

const activeManagers = [];

function createManager({ isIframe = false, isUserscript = false } = {}) {
  const manager = new TranslatorManager({
    rule: BASE_RULE,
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
      transApis: [apiOf("OpenAI", OPENAI_KEY), apiOf("Claude", CLAUDE_KEY)],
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

// 以前公開給網頁的事件名稱；寫死字串，確認移除後網頁照舊送也沒有任何作用
const LEGACY_PUBLIC_EVENT = "cocogo_translator";

const dispatchPageEvent = (detail) =>
  window.dispatchEvent(new CustomEvent(LEGACY_PUBLIC_EVENT, { detail }));

const dispatchWindowMessage = (data, source = window.parent) =>
  window.dispatchEvent(new MessageEvent("message", { data, source }));

// 最後註冊的 runtime.onMessage 處理器（等同背景頁、工具列 Popup 送來的訊息）
const runtimeHandler = () => {
  const { calls } = browser.runtime.onMessage.addListener.mock;
  return calls[calls.length - 1][0];
};

const sendRuntimeMessage = (message) => {
  const sendResponse = jest.fn();
  const keepOpen = runtimeHandler()(message, {}, sendResponse);
  return { keepOpen, sendResponse };
};

// 頂層頁面自己的介面（頁面內 Popup、懸浮球、觸控手勢）發出的指令
const processFromPageUi = (message) =>
  mockPopupOptions[mockPopupOptions.length - 1].processActions(message);

const relayCalls = () =>
  sendBgMsg.mock.calls.filter(([action]) => action === MSG_RELAY_TO_FRAMES);

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  await Promise.resolve();
  await Promise.resolve();
};

const leakAttr = () => document.documentElement.getAttribute("data-leak");

const expectNoScriptsOrForeignFields = (rule) => {
  expect(rule).toMatchObject({
    transStartHook: "",
    transEndHook: "",
    injectJs: "",
    injectCss: "",
    selector: BASE_RULE.selector,
    rootsSelector: BASE_RULE.rootsSelector,
  });
  expect(rule.transTag).not.toBe("img");
  expect(rule.selectStyle).not.toBe(ATTACK_ARGS.selectStyle);
};

describe("TranslatorManager page-message security boundary", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockPopupOptions.length = 0;
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.documentElement.removeAttribute("data-leak");
    document.body.innerHTML =
      '<main id="root"><p>Hello world from a book</p></main>';
    apiTranslate.mockResolvedValue({ trText: "Translated", isSame: false });
    sendBgMsg.mockResolvedValue(true);
    global.IntersectionObserver = class {
      constructor(cb) {
        this.cb = cb;
      }
      observe(target) {
        this.cb([{ target, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    };
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
    window.scrollBy = jest.fn();
  });

  afterEach(() => {
    activeManagers.forEach((manager) => manager.stop());
    activeManagers.length = 0;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    // 還原 spyOn（例如 window.addEventListener），避免斷言失敗時汙染後面的測試
    jest.restoreAllMocks();
  });

  describe("the removed public event", () => {
    test.each([
      ["the top frame", { isIframe: false }],
      ["an iframe", { isIframe: true }],
      ["a userscript page", { isUserscript: true }],
    ])("does nothing at all in %s", async (_label, options) => {
      const manager = createManager(options);
      const before = manager._translator.rule;
      const innerListener = jest.fn();
      const unsubscribe = subscribeInnerAction(innerListener);

      dispatchPageEvent({
        action: MSG_TRANS_PUTRULE,
        args: { ...ATTACK_ARGS, toLang: "ja", apiSlug: "Claude" },
      });
      dispatchPageEvent({ action: MSG_TRANS_TOGGLE });
      dispatchPageEvent({
        action: MSG_OPEN_TRANBOX,
        args: { text: "spend the user's API quota" },
      });
      dispatchPageEvent({ action: MSG_POPUP_TOGGLE });
      await flushAsync();

      expect(manager._translator.rule).toEqual(before);
      expect(apiTranslate).not.toHaveBeenCalled();
      expect(innerListener).not.toHaveBeenCalled();
      expect(sendBgMsg).not.toHaveBeenCalled();
      expect(sendIframeMsg).not.toHaveBeenCalled();
      unsubscribe();
    });
  });

  describe("extension mode iframes", () => {
    test("ignore window messages from the parent page entirely", async () => {
      const manager = createManager({ isIframe: true });
      const before = manager._translator.rule;

      dispatchWindowMessage({
        action: MSG_TRANS_PUTRULE,
        args: { fromLang: "de" },
      });
      dispatchWindowMessage({ action: MSG_TRANS_TOGGLE });
      await flushAsync();

      expect(manager._translator.rule).toEqual(before);
      expect(apiTranslate).not.toHaveBeenCalled();
    });

    test("register no window message listener at all", () => {
      const addListener = jest.spyOn(window, "addEventListener");

      createManager({ isIframe: true });

      const types = addListener.mock.calls.map(([type]) => type);
      expect(types).not.toContain("message");
      expect(types).not.toContain(LEGACY_PUBLIC_EVENT);
    });

    test("apply frame-relay runtime messages with only allow-listed fields, and no key leaks", async () => {
      const manager = createManager({ isIframe: true });

      const { keepOpen, sendResponse } = sendRuntimeMessage({
        action: MSG_TRANS_PUTRULE,
        args: { ...ATTACK_ARGS, fromLang: "de" },
        frameRelay: true,
      });

      expect(keepOpen).toBe(false);
      expect(sendResponse).not.toHaveBeenCalled();
      expectNoScriptsOrForeignFields(manager._translator.rule);
      expect(manager._translator.rule.fromLang).toBe("de");

      sendRuntimeMessage({ action: MSG_TRANS_TOGGLE, frameRelay: true });
      await flushAsync();

      expect(apiTranslate).toHaveBeenCalled();
      expect(leakAttr()).toBeNull();
    });

    test("do not relay a frame-relay message again", () => {
      createManager({ isIframe: true });

      sendRuntimeMessage({ action: MSG_TRANS_TOGGLE, frameRelay: true });
      sendRuntimeMessage({
        action: MSG_TRANS_PUTRULE,
        args: { toLang: "ja" },
        frameRelay: true,
      });

      expect(sendBgMsg).not.toHaveBeenCalledWith(
        MSG_RELAY_TO_FRAMES,
        expect.anything()
      );
      expect(sendIframeMsg).not.toHaveBeenCalled();
    });

    test("accept only frame-relay actions over the relay", () => {
      createManager({ isIframe: true });
      const innerListener = jest.fn();
      const unsubscribe = subscribeInnerAction(innerListener);

      sendRuntimeMessage({
        action: MSG_OPEN_TRANBOX,
        args: { text: "spend the user's API quota" },
        frameRelay: true,
      });

      expect(innerListener).not.toHaveBeenCalled();
      unsubscribe();
    });

    test("ignore malformed relay messages without throwing", () => {
      const manager = createManager({ isIframe: true });
      const before = manager._translator.rule;

      expect(() => {
        sendRuntimeMessage({ frameRelay: true });
        sendRuntimeMessage({ action: 42, frameRelay: true });
        sendRuntimeMessage({
          action: { toString: () => MSG_TRANS_PUTRULE },
          args: { toLang: "ko" },
          frameRelay: true,
        });
      }).not.toThrow();
      expect(manager._translator.rule).toEqual(before);
    });
  });

  describe("extension mode top frame", () => {
    test("ignores frame-relay runtime messages (it already applied the action)", async () => {
      const manager = createManager();
      const before = manager._translator.rule;

      const { keepOpen, sendResponse } = sendRuntimeMessage({
        action: MSG_TRANS_PUTRULE,
        args: { toLang: "ja" },
        frameRelay: true,
      });
      sendRuntimeMessage({ action: MSG_TRANS_TOGGLE, frameRelay: true });
      await flushAsync();

      expect(keepOpen).toBe(false);
      expect(sendResponse).not.toHaveBeenCalled();
      expect(manager._translator.rule).toEqual(before);
      expect(apiTranslate).not.toHaveBeenCalled();
    });

    test("ignores window messages, even from itself", () => {
      const manager = createManager();
      const before = manager._translator.rule;

      dispatchWindowMessage(
        { action: MSG_TRANS_PUTRULE, args: { toLang: "ko" } },
        window
      );

      expect(manager._translator.rule).toEqual(before);
    });

    test("relays its own UI actions through the background with only allow-listed fields", () => {
      const manager = createManager();

      processFromPageUi({
        action: MSG_TRANS_PUTRULE,
        args: { ...ATTACK_ARGS, toLang: "ja" },
      });

      expect(manager._translator.rule.toLang).toBe("ja");
      expect(relayCalls()).toEqual([
        [
          MSG_RELAY_TO_FRAMES,
          { action: MSG_TRANS_PUTRULE, args: { toLang: "ja" } },
        ],
      ]);
      expect(sendIframeMsg).not.toHaveBeenCalled();
    });

    test("does not relay UI-only actions or free-text payloads", () => {
      createManager();

      processFromPageUi({ action: MSG_OPEN_TRANBOX, args: { text: "secret" } });
      processFromPageUi({ action: MSG_POPUP_TOGGLE });
      processFromPageUi({ action: MSG_TRANS_TOGGLE, args: { anything: 1 } });

      expect(relayCalls()).toEqual([
        [MSG_RELAY_TO_FRAMES, { action: MSG_TRANS_TOGGLE, args: undefined }],
      ]);
      expect(sendIframeMsg).not.toHaveBeenCalled();
    });

    test("does not relay actions that came from the background", () => {
      createManager();

      sendRuntimeMessage({ action: MSG_TRANS_TOGGLE });
      sendRuntimeMessage({ action: MSG_TRANS_PUTRULE, args: { toLang: "ja" } });

      expect(relayCalls()).toEqual([]);
    });

    test("a rule update with nothing allowed does not touch the translator", () => {
      const manager = createManager();
      const updateRule = jest.spyOn(manager._translator, "updateRule");

      sendRuntimeMessage({ action: MSG_TRANS_PUTRULE, args: ATTACK_ARGS });
      processFromPageUi({ action: MSG_TRANS_PUTRULE, args: null });

      expect(updateRule).not.toHaveBeenCalled();
    });

    test("a failed relay is logged, not thrown", async () => {
      createManager();
      sendBgMsg.mockRejectedValueOnce(
        new Error("Extension context invalidated.")
      );

      expect(() =>
        processFromPageUi({ action: MSG_TRANS_TOGGLE })
      ).not.toThrow();
      await flushAsync();

      sendBgMsg.mockImplementationOnce(() => {
        throw new Error("Extension context invalidated.");
      });
      expect(() =>
        processFromPageUi({ action: MSG_TRANS_TOGGLE })
      ).not.toThrow();
    });
  });

  describe("userscript mode (no background, postMessage relay unchanged)", () => {
    test("window messages from the parent cannot set scripts or non-allowed fields", async () => {
      const manager = createManager({ isIframe: true, isUserscript: true });

      dispatchWindowMessage({
        action: MSG_TRANS_PUTRULE,
        args: { ...ATTACK_ARGS, fromLang: "de" },
      });

      expectNoScriptsOrForeignFields(manager._translator.rule);
      expect(manager._translator.rule.fromLang).toBe("de");

      dispatchWindowMessage({ action: MSG_TRANS_TOGGLE });
      await flushAsync();

      expect(apiTranslate).toHaveBeenCalled();
      expect(leakAttr()).toBeNull();
    });

    test("the top frame ignores window messages, even from itself", async () => {
      const manager = createManager({ isUserscript: true });
      const before = manager._translator.rule;

      // 頂層的 window.parent 就是自己：網頁腳本 postMessage 給自己，以前就會被當成上層轉發
      dispatchWindowMessage({ action: MSG_TRANS_TOGGLE }, window);
      dispatchWindowMessage(
        { action: MSG_TRANS_PUTRULE, args: { ...ATTACK_ARGS, toLang: "ja" } },
        window
      );
      await flushAsync();

      expect(manager._translator.rule).toEqual(before);
      expect(manager._translator.rule.toLang).toBe(BASE_RULE.toLang);
      expect(apiTranslate).not.toHaveBeenCalled();
      expect(sendIframeMsg).not.toHaveBeenCalled();
      expect(sendBgMsg).not.toHaveBeenCalled();
    });

    test("the top frame registers no window message listener at all", () => {
      const addListener = jest.spyOn(window, "addEventListener");

      createManager({ isUserscript: true });

      const types = addListener.mock.calls.map(([type]) => type);
      expect(types).not.toContain("message");
      expect(types).not.toContain(LEGACY_PUBLIC_EVENT);
    });

    test("an iframe registers its window message listener", () => {
      const addListener = jest.spyOn(window, "addEventListener");

      createManager({ isIframe: true, isUserscript: true });

      const types = addListener.mock.calls.map(([type]) => type);
      expect(types).toContain("message");
    });

    test("an iframe stops listening for window messages after stop()", async () => {
      const manager = createManager({ isIframe: true, isUserscript: true });
      manager.stop();

      dispatchWindowMessage({ action: MSG_TRANS_TOGGLE });
      await flushAsync();

      expect(apiTranslate).not.toHaveBeenCalled();
      expect(sendIframeMsg).not.toHaveBeenCalled();
    });

    test("an iframe ignores messages that do not come from its parent window", () => {
      const manager = createManager({ isIframe: true, isUserscript: true });
      const sibling = document.createElement("iframe");
      document.body.appendChild(sibling);

      dispatchWindowMessage(
        { action: MSG_TRANS_PUTRULE, args: { toLang: "ko" } },
        sibling.contentWindow
      );
      dispatchWindowMessage(
        { action: MSG_TRANS_PUTRULE, args: { toLang: "ko" } },
        null
      );

      expect(manager._translator.rule.toLang).toBe(BASE_RULE.toLang);
    });

    test("the window message channel only accepts frame-relay actions", () => {
      createManager({ isIframe: true, isUserscript: true });
      const innerListener = jest.fn();
      const unsubscribe = subscribeInnerAction(innerListener);

      dispatchWindowMessage({
        action: MSG_OPEN_TRANBOX,
        args: { text: "spend the user's API quota" },
      });

      expect(innerListener).not.toHaveBeenCalled();
      unsubscribe();
    });

    test("malformed window messages are ignored without throwing", () => {
      const manager = createManager({ isIframe: true, isUserscript: true });
      const before = manager._translator.rule;

      expect(() => {
        dispatchWindowMessage(null);
        dispatchWindowMessage("toggle_translate");
        dispatchWindowMessage({ action: 42 });
        dispatchWindowMessage({
          action: { toString: () => MSG_TRANS_PUTRULE },
        });
      }).not.toThrow();
      expect(manager._translator.rule).toEqual(before);
    });

    test("the top frame relays its own UI actions to child iframes with postMessage, carrying only allow-listed rule fields", () => {
      const manager = createManager({ isUserscript: true });

      processFromPageUi({
        action: MSG_TRANS_PUTRULE,
        args: { ...ATTACK_ARGS, toLang: "ja" },
      });

      expect(manager._translator.rule.toLang).toBe("ja");
      expect(sendIframeMsg).toHaveBeenCalledTimes(1);
      expect(sendIframeMsg).toHaveBeenCalledWith(MSG_TRANS_PUTRULE, {
        toLang: "ja",
      });
      expect(sendBgMsg).not.toHaveBeenCalled();
    });

    test("nested iframes keep re-relaying to their own children", () => {
      createManager({ isIframe: true, isUserscript: true });

      dispatchWindowMessage({
        action: MSG_TRANS_TOGGLE,
        args: { anything: 1 },
      });

      expect(sendIframeMsg).toHaveBeenCalledWith(MSG_TRANS_TOGGLE, undefined);
    });
  });
});
