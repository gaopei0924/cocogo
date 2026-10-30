/**
 * 安全回歸測試（管理器層級）：網頁可觸達的訊息管道不得改寫白名單外的規則欄位。
 *
 * 網頁可觸達的管道：
 * - 公開事件 CustomEvent("cocogo_translator")：每個頁面都有
 * - window "message"：iframe 內（以及油猴模式）
 * 兩者都會走到 MSG_TRANS_PUTRULE → Translator.updateRule。這裡使用真正的 Translator，
 * 確認從網頁送出 transStartHook 後，即使開始翻譯也讀不到任何 API 金鑰。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./iframe", () => ({ sendIframeMsg: jest.fn() }));
jest.mock("./browser", () => ({
  browser: {
    runtime: {
      onMessage: { addListener: jest.fn(), removeListener: jest.fn() },
    },
  },
}));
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
  PopupManager: class {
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
const { sendIframeMsg } = require("./iframe");
const {
  DEFAULT_API_LIST,
  EVENT_KISS_INNER,
  EVENT_KISS_TRANSLATOR,
  MSG_OPEN_TRANBOX,
  MSG_POPUP_TOGGLE,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_TOGGLE,
} = require("../config");
const TranslatorManager = require("./translatorManager").default;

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

const dispatchPageEvent = (detail) =>
  window.dispatchEvent(new CustomEvent(EVENT_KISS_TRANSLATOR, { detail }));

const dispatchWindowMessage = (data, source = window.parent) =>
  window.dispatchEvent(new MessageEvent("message", { data, source }));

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
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.documentElement.removeAttribute("data-leak");
    document.body.innerHTML =
      '<main id="root"><p>Hello world from a book</p></main>';
    apiTranslate.mockResolvedValue({ trText: "Translated", isSame: false });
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
  });

  test("a page CustomEvent cannot set scripts or non-allowed fields, and no key leaks", async () => {
    const manager = createManager();

    dispatchPageEvent({
      action: MSG_TRANS_PUTRULE,
      args: { ...ATTACK_ARGS, toLang: "ja" },
    });

    expectNoScriptsOrForeignFields(manager._translator.rule);
    expect(manager._translator.rule.toLang).toBe("ja");

    dispatchPageEvent({ action: MSG_TRANS_TOGGLE });
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalled();
    expect(leakAttr()).toBeNull();
  });

  test("an iframe postMessage from the parent cannot set scripts or non-allowed fields", async () => {
    const manager = createManager({ isIframe: true });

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

  test("userscript window messages are filtered the same way", () => {
    const manager = createManager({ isUserscript: true });

    dispatchWindowMessage({ action: MSG_TRANS_PUTRULE, args: ATTACK_ARGS });

    expectNoScriptsOrForeignFields(manager._translator.rule);
  });

  test("an iframe ignores messages that do not come from its parent window", () => {
    const manager = createManager({ isIframe: true });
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
    createManager({ isIframe: true });
    const innerHandler = jest.fn();
    document.addEventListener(EVENT_KISS_INNER, innerHandler);

    dispatchWindowMessage({
      action: MSG_OPEN_TRANBOX,
      args: { text: "spend the user's API quota" },
    });

    expect(innerHandler).not.toHaveBeenCalled();
    document.removeEventListener(EVENT_KISS_INNER, innerHandler);
  });

  test("a rule update with nothing allowed does not touch the translator", () => {
    const manager = createManager();
    const updateRule = jest.spyOn(manager._translator, "updateRule");

    dispatchPageEvent({ action: MSG_TRANS_PUTRULE, args: ATTACK_ARGS });
    dispatchPageEvent({ action: MSG_TRANS_PUTRULE, args: null });

    expect(updateRule).not.toHaveBeenCalled();
  });

  test("malformed page messages are ignored without throwing", () => {
    const manager = createManager({ isIframe: true });
    const before = manager._translator.rule;

    expect(() => {
      dispatchPageEvent(null);
      dispatchPageEvent("trans_putrule");
      dispatchPageEvent({ action: { toString: () => MSG_TRANS_PUTRULE } });
      dispatchWindowMessage(null);
      dispatchWindowMessage("toggle_translate");
      dispatchWindowMessage({ action: 42 });
    }).not.toThrow();
    expect(manager._translator.rule).toEqual(before);
  });

  test("relays to child iframes carry only allow-listed rule fields", () => {
    createManager();

    dispatchPageEvent({
      action: MSG_TRANS_PUTRULE,
      args: { ...ATTACK_ARGS, toLang: "ja" },
    });

    expect(sendIframeMsg).toHaveBeenCalledTimes(1);
    expect(sendIframeMsg).toHaveBeenCalledWith(MSG_TRANS_PUTRULE, {
      toLang: "ja",
    });
  });

  test("UI-only actions and free-text payloads are not relayed to child iframes", () => {
    createManager();

    dispatchPageEvent({ action: MSG_OPEN_TRANBOX, args: { text: "secret" } });
    dispatchPageEvent({ action: MSG_POPUP_TOGGLE });
    dispatchPageEvent({ action: MSG_TRANS_TOGGLE, args: { anything: 1 } });

    expect(sendIframeMsg).toHaveBeenCalledTimes(1);
    expect(sendIframeMsg).toHaveBeenCalledWith(MSG_TRANS_TOGGLE, undefined);
  });
});
