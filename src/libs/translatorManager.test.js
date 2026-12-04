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

jest.mock("./log", () => ({
  kissLog: jest.fn(),
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
  },
}));

const { browser } = require("./browser");
const { Translator } = require("./translator");
const { TransboxManager } = require("./tranbox");
const { InputTranslator } = require("./inputTranslate");
const { PopupManager } = require("./popupManager");
const { FabManager } = require("./fabManager");
const { shortcutRegister } = require("./shortcut");
const { touchTapListener } = require("./touch");
const TranslatorManager = require("./translatorManager").default;
const { subscribeInnerAction } = require("./innerChannel");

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

  test("rescans on bfcache pageshow when the document container is unchanged", () => {
    const manager = createManager();
    manager.start();

    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true })
    );
    jest.runOnlyPendingTimers();

    expect(mockTranslatorInstances[0].rescan).toHaveBeenCalledTimes(1);
    expect(Translator).toHaveBeenCalledTimes(1);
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
