const mockTranslatorInstances = [];
const mockTranslatorArgs = [];
const mockTransboxInstances = [];
const mockTransboxArgs = [];
const mockInputTranslatorInstances = [];
const mockPopupInstances = [];
const mockFabInstances = [];
const activeManagers = [];

jest.mock("../config", () => ({
  MSG_HOVERNODE_TOGGLE: "hovernode-toggle",
  MSG_INPUT_TRANSLATE: "input-translate",
  MSG_TRANS_TOGGLE: "trans-toggle",
  MSG_TRANS_TOGGLE_ONLY: "trans-toggle-only",
  MSG_TRANS_TOGGLE_STYLE: "trans-toggle-style",
  MSG_TRANS_GETRULE: "trans-getrule",
  MSG_TRANS_PUTRULE: "trans-putrule",
  // 管理器 import 的常數都要有值：少了的話 switch 裡的 case 會變成 case undefined
  MSG_TRANS_REFRESH: "trans-refresh",
  MSG_TRANS_STATE_CHANGED: "trans-state-changed",
  STOKEY_SETTING: "setting-key",
  MSG_OPEN_TRANBOX: "open-tranbox",
  MSG_TRANSBOX_TOGGLE: "transbox-toggle",
  MSG_POPUP_TOGGLE: "popup-toggle",
  MSG_MOUSEHOVER_TOGGLE: "mousehover-toggle",
  MSG_TRANSINPUT_TOGGLE: "transinput-toggle",
  MSG_RELAY_TO_FRAMES: "relay-to-frames",
  OPT_SHORTCUT_TRANSLATE: "translate",
  OPT_SHORTCUT_TRANSONLY: "transonly",
  OPT_SHORTCUT_STYLE: "style",
  OPT_SHORTCUT_POPUP: "popup",
  OPT_SHORTCUT_SETTING: "setting",
  newI18n: () => (key) => key,
}));

jest.mock("./browser", () => ({
  browser: {
    runtime: {
      // 執行環境還活著時 runtime.id 一定有值；沒有的話管理器會當成擴充功能已失效（見 libs/extContext.js）
      id: "cocogo-test-extension-id",
      onMessage: {
        addListener: jest.fn(),
        removeListener: jest.fn(),
      },
    },
  },
}));

jest.mock("./translator", () => ({
  Translator: jest.fn().mockImplementation((args) => {
    mockTranslatorArgs.push(args);
    const instance = {
      setting: args.setting,
      rule: args.rule,
      stop: jest.fn(function stop() {
        this.rule.transOpen = "false";
      }),
      rescan: jest.fn(),
      resume: jest.fn(),
      rescanSubtree: jest.fn(),
      toggle: jest.fn(),
      toggleTransOnly: jest.fn(),
      toggleStyle: jest.fn(),
      updateRule: jest.fn(),
      toggleTransbox: jest.fn(function toggleTransbox() {
        this.setting.tranboxSetting.transOpen =
          !this.setting.tranboxSetting.transOpen;
      }),
      toggleMouseHover: jest.fn(),
      toggleInputTranslate: jest.fn(function toggleInputTranslate() {
        this.setting.inputRule.transOpen = !this.setting.inputRule.transOpen;
      }),
      toggleHoverNode: jest.fn(),
    };
    mockTranslatorInstances.push(instance);
    return instance;
  }),
}));

jest.mock("./tranbox", () => ({
  TransboxManager: jest.fn().mockImplementation((setting) => {
    mockTransboxArgs.push(setting);
    const instance = {
      disable: jest.fn(),
      toggle: jest.fn(),
    };
    mockTransboxInstances.push(instance);
    return instance;
  }),
}));

jest.mock("./inputTranslate", () => ({
  InputTranslator: jest.fn().mockImplementation(() => {
    const instance = {
      disable: jest.fn(),
      toggle: jest.fn(),
      handleTranslate: jest.fn(),
    };
    mockInputTranslatorInstances.push(instance);
    return instance;
  }),
}));

jest.mock("./popupManager", () => ({
  PopupManager: jest.fn().mockImplementation(() => {
    const instance = {
      destroy: jest.fn(),
      toggle: jest.fn(),
    };
    mockPopupInstances.push(instance);
    return instance;
  }),
}));

jest.mock("./fabManager", () => ({
  FabManager: jest.fn().mockImplementation(() => {
    const instance = {
      destroy: jest.fn(),
    };
    mockFabInstances.push(instance);
    return instance;
  }),
}));

jest.mock("./shortcut", () => ({
  shortcutRegister: jest.fn(() => jest.fn()),
}));

jest.mock("./touch", () => ({
  touchTapListener: jest.fn(() => jest.fn()),
}));

jest.mock("./iframe", () => ({
  sendIframeMsg: jest.fn(),
}));

jest.mock("./msg", () => ({
  sendBgMsg: jest.fn(),
}));
// 管理器會訂閱設定的變動（見 #refreshLiveSetting）；真的 storage 會載入只能在擴充功能裡跑的 polyfill
jest.mock("./storage", () => ({
  getSettingWithDefault: jest.fn(),
  onStorageKeyChanged: jest.fn(),
}));

jest.mock("./log", () => ({
  kissLog: jest.fn(),
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
  },
}));

// 🔒 真的從往返快取回來的 pageshow 是瀏覽器發出的；jsdom 無法把事件設成 isTrusted，
// 帶 mockTrusted 標記的事件視為瀏覽器發出的
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

// 是不是閱讀器的網站由測試決定；章節裡怎麼判斷見 readerPagePress.test.js
jest.mock("./readerPage", () => ({ isReaderSite: jest.fn() }));
jest.mock("./readerPagePress", () => ({ watchReaderPagePress: jest.fn() }));

const { browser } = require("./browser");
const { isReaderSite } = require("./readerPage");
const { watchReaderPagePress } = require("./readerPagePress");
const { Translator } = require("./translator");
const { TransboxManager } = require("./tranbox");
const { InputTranslator } = require("./inputTranslate");
const { PopupManager } = require("./popupManager");
const { FabManager } = require("./fabManager");
const { shortcutRegister } = require("./shortcut");
const { touchTapListener } = require("./touch");
const TranslatorManager = require("./translatorManager").default;
const { subscribeInnerAction } = require("./innerChannel");

const restoredPageshow = (persisted = true) =>
  Object.assign(new PageTransitionEvent("pageshow", { persisted }), {
    mockTrusted: true,
  });

function setupMockConstructors() {
  // CRA 的 resetMocks 會清掉工廠裡的實作；油猴頂層會註冊快捷鍵，stop 時要能呼叫清理函式
  shortcutRegister.mockImplementation(() => jest.fn());
  touchTapListener.mockImplementation(() => jest.fn());

  Translator.mockImplementation((args) => {
    mockTranslatorArgs.push(args);
    const instance = {
      setting: args.setting,
      rule: args.rule,
      stop: jest.fn(function stop() {
        this.rule.transOpen = "false";
      }),
      rescan: jest.fn(),
      resume: jest.fn(),
      rescanSubtree: jest.fn(),
      toggle: jest.fn(),
      toggleTransOnly: jest.fn(),
      toggleStyle: jest.fn(),
      updateRule: jest.fn(),
      toggleTransbox: jest.fn(function toggleTransbox() {
        this.setting.tranboxSetting.transOpen =
          !this.setting.tranboxSetting.transOpen;
      }),
      toggleMouseHover: jest.fn(),
      toggleInputTranslate: jest.fn(function toggleInputTranslate() {
        this.setting.inputRule.transOpen = !this.setting.inputRule.transOpen;
      }),
      toggleHoverNode: jest.fn(),
    };
    mockTranslatorInstances.push(instance);
    return instance;
  });

  TransboxManager.mockImplementation((setting) => {
    mockTransboxArgs.push(setting);
    const instance = {
      disable: jest.fn(),
      toggle: jest.fn(),
    };
    mockTransboxInstances.push(instance);
    return instance;
  });

  InputTranslator.mockImplementation(() => {
    const instance = {
      disable: jest.fn(),
      toggle: jest.fn(),
      handleTranslate: jest.fn(),
    };
    mockInputTranslatorInstances.push(instance);
    return instance;
  });

  PopupManager.mockImplementation(() => {
    const instance = {
      destroy: jest.fn(),
      toggle: jest.fn(),
    };
    mockPopupInstances.push(instance);
    return instance;
  });

  FabManager.mockImplementation(() => {
    const instance = {
      destroy: jest.fn(),
    };
    mockFabInstances.push(instance);
    return instance;
  });
}

function createManager({
  rule = { transOpen: "true" },
  setting = {},
  isIframe = false,
  isUserscript = false,
  transboxOnly = false,
} = {}) {
  const manager = new TranslatorManager({
    setting: {
      touchModes: [],
      shortcuts: {},
      tranboxSetting: { transOpen: true },
      inputRule: { transOpen: true },
      contextMenuType: 0,
      ...setting,
    },
    rule,
    fabConfig: { isHide: false },
    favWords: [],
    isIframe,
    isUserscript,
    transboxOnly,
  });
  activeManagers.push(manager);
  return manager;
}

function replaceBody() {
  const newBody = document.createElement("body");
  document.body.replaceWith(newBody);
}

async function flushMutationObserver() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("TranslatorManager SPA lifecycle", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    jest.clearAllMocks();

    mockTranslatorInstances.length = 0;
    mockTranslatorArgs.length = 0;
    mockTransboxInstances.length = 0;
    mockTransboxArgs.length = 0;
    mockInputTranslatorInstances.length = 0;
    mockPopupInstances.length = 0;
    mockFabInstances.length = 0;
    activeManagers.length = 0;
    setupMockConstructors();
  });

  afterEach(() => {
    activeManagers.forEach((manager) => manager.stop());
    activeManagers.length = 0;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("restarts runtime modules when body is replaced", async () => {
    const manager = createManager();
    manager.start();

    replaceBody();
    await flushMutationObserver();
    jest.runOnlyPendingTimers();

    expect(Translator).toHaveBeenCalledTimes(2);
    expect(mockTranslatorInstances[0].stop).toHaveBeenCalledTimes(1);
    expect(mockPopupInstances[0].destroy).toHaveBeenCalledTimes(1);
    expect(mockFabInstances[0].destroy).toHaveBeenCalledTimes(1);
    expect(browser.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);
  });

  test("使用者拖過懸浮球之後網站換掉 <body>：重建的懸浮球用新的位置，不跳回載入時的", async () => {
    const manager = createManager();
    manager.start();
    const [{ fabConfig, onMoved }] = FabManager.mock.calls[0];
    expect(fabConfig).toEqual({ isHide: false });

    const position = { x: 978, y: 300, rx: 0.978, ry: 0.375 };
    onMoved(position);
    replaceBody();
    await flushMutationObserver();
    jest.runOnlyPendingTimers();

    expect(FabManager).toHaveBeenCalledTimes(2);
    expect(FabManager.mock.calls[1][0].fabConfig).toEqual({
      isHide: false,
      ...position,
    });
  });

  test("does not restart after stop", async () => {
    const manager = createManager();
    manager.start();
    manager.stop();

    replaceBody();
    await flushMutationObserver();
    jest.runOnlyPendingTimers();

    expect(Translator).toHaveBeenCalledTimes(1);
  });

  test("preserves disabled translation and UI settings across restart", async () => {
    const manager = createManager({
      rule: { transOpen: "false" },
      setting: {
        tranboxSetting: { transOpen: false },
        inputRule: { transOpen: false },
      },
    });
    manager.start();

    replaceBody();
    await flushMutationObserver();
    jest.runOnlyPendingTimers();

    expect(mockTranslatorArgs[1].rule.transOpen).toBe("false");
    expect(mockTransboxArgs[1].tranboxSetting.transOpen).toBe(false);
    expect(mockTranslatorArgs[1].setting.inputRule.transOpen).toBe(false);
  });

  test("coalesces navigation rescan and body replacement into one restart", async () => {
    const manager = createManager();
    manager.start();

    document.documentElement.dispatchEvent(new Event("turbo:load"));
    replaceBody();
    await flushMutationObserver();
    jest.runOnlyPendingTimers();

    expect(Translator).toHaveBeenCalledTimes(2);
    expect(mockTranslatorInstances[0].rescan).not.toHaveBeenCalled();
  });

  // 按「上一頁」從往返快取回來：翻好的譯文還在，只補沒翻完的（Translator.resume），不再整頁清掉重翻
  test("resumes instead of rescanning on bfcache pageshow when the document container is unchanged", () => {
    const manager = createManager();
    manager.start();

    window.dispatchEvent(restoredPageshow());
    jest.runOnlyPendingTimers();

    expect(mockTranslatorInstances[0].resume).toHaveBeenCalledTimes(1);
    expect(mockTranslatorInstances[0].rescan).not.toHaveBeenCalled();
    expect(Translator).toHaveBeenCalledTimes(1);
  });

  test("an ordinary first pageshow does nothing", () => {
    const manager = createManager();
    manager.start();

    window.dispatchEvent(restoredPageshow(false));
    jest.runOnlyPendingTimers();

    expect(mockTranslatorInstances[0].resume).not.toHaveBeenCalled();
    expect(mockTranslatorInstances[0].rescan).not.toHaveBeenCalled();
  });

  // 🔒 網頁自己造的 pageshow（persisted: true）不能讓 Cocogo 補送請求
  test("a pageshow forged by the page does not resume", () => {
    const manager = createManager();
    manager.start();

    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true })
    );
    jest.runOnlyPendingTimers();

    expect(mockTranslatorInstances[0].resume).not.toHaveBeenCalled();
    expect(mockTranslatorInstances[0].rescan).not.toHaveBeenCalled();
  });

  test("a bfcache restore whose body was replaced still restarts", async () => {
    const manager = createManager();
    manager.start();

    window.dispatchEvent(restoredPageshow());
    replaceBody();
    await flushMutationObserver();
    jest.runOnlyPendingTimers();

    expect(Translator).toHaveBeenCalledTimes(2);
    expect(mockTranslatorInstances[0].resume).not.toHaveBeenCalled();
    expect(mockTranslatorInstances[0].stop).toHaveBeenCalledTimes(1);
  });

  test("turbo:load still rescans the whole page", () => {
    const manager = createManager();
    manager.start();

    document.documentElement.dispatchEvent(new Event("turbo:load"));
    jest.runOnlyPendingTimers();

    expect(mockTranslatorInstances[0].rescan).toHaveBeenCalledTimes(1);
    expect(mockTranslatorInstances[0].rescanSubtree).not.toHaveBeenCalled();
  });

  // GitHub 這類網站延遲載入的 Turbo frame：只重掃載入完的那幾個 frame，整頁的譯文不動
  test("turbo:frame-load rescans only the frames that loaded", () => {
    const manager = createManager();
    manager.start();
    const first = document.createElement("turbo-frame");
    const second = document.createElement("turbo-frame");
    document.body.append(first, second);

    first.dispatchEvent(new Event("turbo:frame-load", { bubbles: true }));
    second.dispatchEvent(new Event("turbo:frame-load", { bubbles: true }));
    jest.runOnlyPendingTimers();

    const translator = mockTranslatorInstances[0];
    expect(translator.rescan).not.toHaveBeenCalled();
    expect(translator.rescanSubtree.mock.calls).toEqual([[first], [second]]);
  });

  test("a frame load in the same round as turbo:load needs only the whole-page rescan", () => {
    const manager = createManager();
    manager.start();
    const frame = document.createElement("turbo-frame");
    document.body.append(frame);

    frame.dispatchEvent(new Event("turbo:frame-load", { bubbles: true }));
    document.documentElement.dispatchEvent(new Event("turbo:load"));
    jest.runOnlyPendingTimers();

    const translator = mockTranslatorInstances[0];
    expect(translator.rescan).toHaveBeenCalledTimes(1);
    expect(translator.rescanSubtree).not.toHaveBeenCalled();
  });

  // 同一輪裡 frame 載入完、又從往返快取回來：只重掃 frame 不包含補翻，兩個都要做
  test("a frame load in the same round as a bfcache restore also resumes", () => {
    const manager = createManager();
    manager.start();
    const frame = document.createElement("turbo-frame");
    document.body.append(frame);

    window.dispatchEvent(restoredPageshow());
    frame.dispatchEvent(new Event("turbo:frame-load", { bubbles: true }));
    jest.runOnlyPendingTimers();

    const translator = mockTranslatorInstances[0];
    expect(translator.rescanSubtree.mock.calls).toEqual([[frame]]);
    expect(translator.resume).toHaveBeenCalledTimes(1);
    expect(translator.rescan).not.toHaveBeenCalled();
  });

  test("a frame load alone does not resume", () => {
    const manager = createManager();
    manager.start();
    const frame = document.createElement("turbo-frame");
    document.body.append(frame);

    frame.dispatchEvent(new Event("turbo:frame-load", { bubbles: true }));
    jest.runOnlyPendingTimers();

    expect(mockTranslatorInstances[0].resume).not.toHaveBeenCalled();
  });

  test("a pending frame rescan is dropped when the manager stops", () => {
    const manager = createManager();
    manager.start();
    const frame = document.createElement("turbo-frame");
    document.body.append(frame);

    frame.dispatchEvent(new Event("turbo:frame-load", { bubbles: true }));
    manager.stop();
    jest.runOnlyPendingTimers();

    expect(mockTranslatorInstances[0].rescanSubtree).not.toHaveBeenCalled();
  });

  test("starts only the transbox and message listener in transbox-only mode", () => {
    const manager = createManager({ transboxOnly: true });
    manager.start();

    expect(TransboxManager).toHaveBeenCalledTimes(1);
    expect(Translator).not.toHaveBeenCalled();
    expect(InputTranslator).not.toHaveBeenCalled();
    expect(PopupManager).not.toHaveBeenCalled();
    expect(FabManager).not.toHaveBeenCalled();
    expect(browser.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);
  });

  test("passes open-tranbox args through the inner channel, not a DOM event", () => {
    const manager = createManager({ transboxOnly: true });
    const innerListener = jest.fn();
    const documentDispatch = jest.spyOn(document, "dispatchEvent");
    manager.start();
    const unsubscribe = subscribeInnerAction(innerListener);

    const runtimeHandler =
      browser.runtime.onMessage.addListener.mock.calls[0][0];
    const sendResponse = jest.fn();
    runtimeHandler(
      { action: "open-tranbox", args: { text: "hello" } },
      {},
      sendResponse
    );

    expect(innerListener).toHaveBeenCalledTimes(1);
    expect(innerListener).toHaveBeenCalledWith({
      action: "open-tranbox",
      args: { text: "hello" },
    });
    expect(documentDispatch).not.toHaveBeenCalled();

    unsubscribe();
    documentDispatch.mockRestore();
  });

  // 面板開著時用快速鍵、手勢開關翻譯：面板要跟著變，不然開關會和頁面相反（見 views/Action）
  test.each([
    ["trans-toggle", undefined, true],
    ["trans-toggle-only", undefined, true],
    ["trans-toggle-style", undefined, true],
    ["trans-putrule", { transOnly: "true" }, true],
    ["transinput-toggle", undefined, false],
    ["mousehover-toggle", undefined, false],
  ])("面板要不要跟著更新：%s", (action, args, told) => {
    const manager = createManager();
    manager.start();
    const [translator] = mockTranslatorInstances;
    let toggledBefore;
    const listener = jest.fn(() => {
      // 通知要在翻譯器切換之後才送，面板讀到的才是新的狀態
      toggledBefore =
        translator.toggle.mock.calls.length +
        translator.toggleTransOnly.mock.calls.length +
        translator.toggleStyle.mock.calls.length +
        translator.updateRule.mock.calls.length;
    });
    const unsubscribe = subscribeInnerAction(listener);

    browser.runtime.onMessage.addListener.mock.calls[0][0](
      { action, args },
      {},
      jest.fn()
    );
    unsubscribe();

    expect(listener.mock.calls).toEqual(
      told ? [[{ action: "trans-state-changed" }]] : []
    );
    if (told) expect(toggledBefore).toBe(1);
  });

  // 「打開翻譯框」分頁裡每個 frame 都收得到；只有接手的 frame 回覆，
  // 背景頁靠有沒有人回覆決定要不要再請頂層開空白框（見 libs/tranboxRouting.js）
  describe("在 Kobo 點書頁收起面板", () => {
    test("只在閱讀器網站的章節 frame 看點擊與 Esc，換頁重建時不重複掛，停止時拆掉", () => {
      const stopWatch = jest.fn();
      isReaderSite.mockReturnValue(true);
      watchReaderPagePress.mockReturnValue(stopWatch);
      const manager = createManager({ isIframe: true });

      manager.start();
      manager.restart("test");
      expect(watchReaderPagePress).toHaveBeenCalledTimes(1);
      expect(stopWatch).not.toHaveBeenCalled();

      manager.stop();
      expect(stopWatch).toHaveBeenCalledTimes(1);
    });

    test.each([
      ["閱讀器的外殼（面板自己聽得到點擊）", true, { isIframe: false }],
      ["一般網頁裡的 iframe", false, { isIframe: true }],
      [
        "只開選字翻譯的頁面（沒有面板）",
        true,
        { isIframe: true, transboxOnly: true },
      ],
    ])("不掛：%s", (_name, readerSite, options) => {
      isReaderSite.mockReturnValue(readerSite);
      const manager = createManager(options);

      manager.start();
      manager.stop();

      expect(watchReaderPagePress).not.toHaveBeenCalled();
    });
  });

  describe("answering open-tranbox", () => {
    const send = (message, listener) => {
      const manager = createManager({ transboxOnly: true });
      manager.start();
      const unsubscribe = subscribeInnerAction(listener);
      const runtimeHandler =
        browser.runtime.onMessage.addListener.mock.calls[0][0];
      const sendResponse = jest.fn();
      const keepOpen = runtimeHandler(message, {}, sendResponse);
      unsubscribe();
      return { keepOpen, sendResponse };
    };

    test("the frame that handled it replies { handled: true } and nothing else", () => {
      const { keepOpen, sendResponse } = send(
        { action: "open-tranbox" },
        () => true
      );

      expect(keepOpen).toBe(true);
      expect(sendResponse).toHaveBeenCalledTimes(1);
      // 回覆裡不再附上規則與設定
      expect(sendResponse).toHaveBeenCalledWith({ handled: true });
    });

    test("a frame that did not handle it stays silent", () => {
      const listener = jest.fn(() => false);
      const { keepOpen, sendResponse } = send(
        { action: "open-tranbox", args: { force: true } },
        listener
      );

      expect(listener).toHaveBeenCalledWith({
        action: "open-tranbox",
        args: { force: true },
      });
      expect(keepOpen).toBe(false);
      expect(sendResponse).not.toHaveBeenCalled();
    });

    test("a frame without a selection box stays silent", () => {
      const manager = createManager({ transboxOnly: true });
      manager.start();
      const runtimeHandler =
        browser.runtime.onMessage.addListener.mock.calls[0][0];
      const sendResponse = jest.fn();

      const keepOpen = runtimeHandler(
        { action: "open-tranbox", args: { text: "hello" } },
        {},
        sendResponse
      );

      expect(keepOpen).toBe(false);
      expect(sendResponse).not.toHaveBeenCalled();
    });
  });

  test("cleans up transbox-only runtime on stop", () => {
    const manager = createManager({ transboxOnly: true });
    manager.start();
    manager.stop();

    expect(browser.runtime.onMessage.removeListener).toHaveBeenCalledWith(
      browser.runtime.onMessage.addListener.mock.calls[0][0]
    );
    expect(mockTransboxInstances[0].disable).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["the top frame", { isIframe: false }],
    ["an iframe", { isIframe: true }],
    ["transbox-only mode", { transboxOnly: true }],
  ])(
    "extension mode in %s listens only to runtime messages, never to page events",
    (_label, options) => {
      const addListener = jest.spyOn(window, "addEventListener");
      const manager = createManager(options);
      manager.start();

      const types = addListener.mock.calls.map(([type]) => type);
      expect(types).not.toContain("message");
      expect(types).not.toContain("cocogo_translator");
      expect(browser.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);
    }
  );

  test("a userscript iframe keeps its window message channel and removes it on stop", () => {
    const addListener = jest.spyOn(window, "addEventListener");
    const removeListener = jest.spyOn(window, "removeEventListener");
    const manager = createManager({ isUserscript: true, isIframe: true });
    manager.start();

    const messageCall = addListener.mock.calls.find(
      ([type]) => type === "message"
    );
    expect(messageCall).toBeDefined();
    expect(browser.runtime.onMessage.addListener).not.toHaveBeenCalled();

    manager.stop();

    expect(removeListener).toHaveBeenCalledWith("message", messageCall[1]);
  });

  test.each([
    ["the top frame", {}],
    ["transbox-only mode", { transboxOnly: true }],
  ])(
    "a userscript page in %s registers no window message listener at all",
    (_label, options) => {
      const addListener = jest.spyOn(window, "addEventListener");
      const removeListener = jest.spyOn(window, "removeEventListener");
      const manager = createManager({ isUserscript: true, ...options });
      manager.start();

      const addedTypes = addListener.mock.calls.map(([type]) => type);
      expect(addedTypes).not.toContain("message");
      expect(addedTypes).not.toContain("cocogo_translator");
      expect(browser.runtime.onMessage.addListener).not.toHaveBeenCalled();

      manager.stop();

      const removedTypes = removeListener.mock.calls.map(([type]) => type);
      expect(removedTypes).not.toContain("message");
      expect(browser.runtime.onMessage.removeListener).not.toHaveBeenCalled();
    }
  );

  test("an iframe's runtime listener is removed on stop", () => {
    const manager = createManager({ isIframe: true });
    manager.start();
    manager.stop();

    expect(browser.runtime.onMessage.removeListener).toHaveBeenCalledWith(
      browser.runtime.onMessage.addListener.mock.calls[0][0]
    );
  });

  describe("answering a rule query from the extension", () => {
    const SECRET_SETTING = { transApis: [{ key: "sk-test-top-frame-secret" }] };
    const RULE = {
      transOpen: "true",
      transOnly: "false",
      apiSlug: "openai",
      selector: "p",
    };

    const ask = (message) => {
      const manager = createManager({ rule: RULE, setting: SECRET_SETTING });
      manager.start();
      const runtimeHandler =
        browser.runtime.onMessage.addListener.mock.calls[0][0];
      const sendResponse = jest.fn();
      const keepOpen = runtimeHandler(message, {}, sendResponse);
      expect(keepOpen).toBe(true);
      expect(sendResponse).toHaveBeenCalledTimes(1);
      return sendResponse.mock.calls[0][0];
    };

    // 背景頁替新的子 frame 問頂層開關，只用得到這兩個欄位，不必每次都傳整份設定
    test("a state-only query gets just the two on/off flags", () => {
      const reply = ask({ action: "trans-getrule", args: { stateOnly: true } });

      expect(reply).toEqual({
        rule: { transOpen: "true", transOnly: "false" },
      });
      expect(JSON.stringify(reply)).not.toContain("sk-test");
    });

    // Popup 要顯示整份規則與設定
    test("a plain query still gets the full rule and setting", () => {
      const reply = ask({ action: "trans-getrule" });

      expect(reply.rule).toEqual(expect.objectContaining(RULE));
      expect(reply.setting).toEqual(expect.objectContaining(SECRET_SETTING));
    });

    test("stateOnly does not trim the reply to other actions", () => {
      const reply = ask({ action: "trans-toggle", args: { stateOnly: true } });

      expect(reply.setting).toEqual(expect.objectContaining(SECRET_SETTING));
    });
  });

  test("frame-relayed actions are applied by iframes as background commands", () => {
    const { sendBgMsg } = require("./msg");
    const manager = createManager({ isIframe: true });
    manager.start();
    const runtimeHandler =
      browser.runtime.onMessage.addListener.mock.calls[0][0];

    runtimeHandler(
      { action: "transbox-toggle", frameRelay: true },
      {},
      jest.fn()
    );
    runtimeHandler(
      { action: "mousehover-toggle", frameRelay: true },
      {},
      jest.fn()
    );

    expect(mockTransboxInstances[0].toggle).toHaveBeenCalledTimes(1);
    expect(mockTranslatorInstances[0].toggleMouseHover).toHaveBeenCalledTimes(
      1
    );
    expect(sendBgMsg).not.toHaveBeenCalled();
  });
});
