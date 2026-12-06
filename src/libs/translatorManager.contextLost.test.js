/**
 * 擴充功能重新載入或更新之後（執行環境失效），舊分頁裡的管理器要安靜收工：
 * 1. 發現失效（回到分頁、按下滑鼠、頂層的定時檢查、子 frame 請頂層檢查）時凍結翻譯器，
 *    已經翻好的譯文留著，不再因為 SPA 換頁重建子模組。
 * 2. 「請重新整理頁面」的提示只在頂層顯示，而且只在讀者正在用 Cocogo 時：
 *    發現時正在翻譯，或之後按了懸浮球、面板；沒在用的分頁不提示。
 * 3. 子 frame（Kobo 的章節）自己不畫提示，改請頂層檢查一次。
 * 4. 油猴模式沒有會失效的執行環境，不監看。
 */
const mockTranslatorInstances = [];
const mockFabArgs = [];
const activeManagers = [];
let mockBrowser;

jest.mock("./browser", () => ({
  get browser() {
    return mockBrowser;
  },
}));

jest.mock("./translator", () => ({ Translator: jest.fn() }));
jest.mock("./tranbox", () => ({ TransboxManager: jest.fn() }));
jest.mock("./inputTranslate", () => ({ InputTranslator: jest.fn() }));
jest.mock("./popupManager", () => ({ PopupManager: jest.fn() }));
jest.mock("./fabManager", () => ({ FabManager: jest.fn() }));
jest.mock("./shortcut", () => ({ shortcutRegister: jest.fn() }));
jest.mock("./touch", () => ({ touchTapListener: jest.fn() }));
jest.mock("./iframe", () => ({ sendIframeMsg: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
// 管理器會訂閱設定的變動（見 #refreshLiveSetting）；真的 storage 會載入只能在擴充功能裡跑的 polyfill
jest.mock("./storage", () => ({
  getSettingWithDefault: jest.fn(),
  onStorageKeyChanged: jest.fn(),
}));
// config 會讀 LogLevel
jest.mock("./log", () => ({
  kissLog: jest.fn(),
  logger: { debug: jest.fn(), info: jest.fn() },
  LogLevel: { INFO: { value: 1 } },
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

jest.mock("./reloadHint", () => ({
  createReloadHintTexts: jest.fn(),
  showReloadHint: jest.fn(),
}));
// jsdom 的 window 就是頂層，子 frame 對頂層送的事件改成看有沒有呼叫
jest.mock("./extContext", () => ({
  ...jest.requireActual("./extContext"),
  notifyTopFrameContextLost: jest.fn(),
}));

const { MSG_TRANS_TOGGLE, MSG_POPUP_TOGGLE } = require("../config");
const { Translator } = require("./translator");
const { TransboxManager } = require("./tranbox");
const { InputTranslator } = require("./inputTranslate");
const { PopupManager } = require("./popupManager");
const { FabManager } = require("./fabManager");
const { shortcutRegister } = require("./shortcut");
const { sendBgMsg } = require("./msg");
const { createReloadHintTexts, showReloadHint } = require("./reloadHint");
const {
  CONTEXT_CHECK_INTERVAL,
  CONTEXT_LOST_EVENT,
  notifyTopFrameContextLost,
  reportContextLost,
} = require("./extContext");
const TranslatorManager = require("./translatorManager").default;

const TEXTS = { message: "reload", reload: "Reload page", close: "Close" };

const alive = () => {
  mockBrowser = {
    runtime: {
      id: "cocogo-test-extension-id",
      onMessage: { addListener: jest.fn(), removeListener: jest.fn() },
    },
  };
};
// 失效後 runtime 還在，但 id 變成 undefined
const lose = () => {
  delete mockBrowser.runtime.id;
};

const setupMocks = () => {
  Translator.mockImplementation((args) => {
    const instance = {
      setting: args.setting,
      rule: args.rule,
      runtimeOverrides: {},
      stop: jest.fn(),
      rescan: jest.fn(),
      resume: jest.fn(),
      toggle: jest.fn(),
      freeze: jest.fn(),
      updateRule: jest.fn(),
    };
    mockTranslatorInstances.push(instance);
    return instance;
  });
  TransboxManager.mockImplementation(() => ({
    disable: jest.fn(),
    toggle: jest.fn(),
  }));
  InputTranslator.mockImplementation(() => ({
    disable: jest.fn(),
    toggle: jest.fn(),
  }));
  PopupManager.mockImplementation(() => ({
    destroy: jest.fn(),
    toggle: jest.fn(),
  }));
  FabManager.mockImplementation((args) => {
    mockFabArgs.push(args);
    return { destroy: jest.fn() };
  });
  // 油猴頂層會註冊快捷鍵，stop 時要能呼叫清理函式
  shortcutRegister.mockImplementation(() => jest.fn());
  createReloadHintTexts.mockReturnValue(TEXTS);
  showReloadHint.mockReturnValue(true);
};

const createManager = ({
  rule = { transOpen: "true" },
  isIframe = false,
  isUserscript = false,
  uiLang = "en",
} = {}) => {
  const manager = new TranslatorManager({
    setting: {
      touchModes: [],
      shortcuts: {},
      tranboxSetting: { transOpen: true },
      inputRule: { transOpen: true },
      contextMenuType: 0,
      uiLang,
      darkMode: "dark",
    },
    rule,
    fabConfig: { isHide: false },
    favWords: [],
    isIframe,
    isUserscript,
  });
  activeManagers.push(manager);
  manager.start();
  return manager;
};

const translator = (index = 0) => mockTranslatorInstances[index];
// 懸浮球與面板呼叫的 processActions（和讀者按下去走同一條路）
const pressFab = (action) => mockFabArgs[0].processActions({ action });
const focus = () => window.dispatchEvent(new Event("focus"));

beforeEach(() => {
  jest.useFakeTimers();
  document.documentElement.innerHTML = "<head></head><body></body>";
  mockTranslatorInstances.length = 0;
  mockFabArgs.length = 0;
  alive();
  setupMocks();
});

afterEach(() => {
  activeManagers.forEach((manager) => manager.stop());
  activeManagers.length = 0;
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe("TranslatorManager after the extension context is lost", () => {
  test("captures the hint texts in the UI language while the extension is still alive", () => {
    createManager({ uiLang: "ja" });

    expect(createReloadHintTexts).toHaveBeenCalledTimes(1);
    expect(createReloadHintTexts).toHaveBeenCalledWith("ja");
  });

  test("the top frame freezes the translator and shows the hint when it was translating", () => {
    createManager({ rule: { transOpen: "true" } });
    const { removeListener, addListener } = mockBrowser.runtime.onMessage;

    lose();
    focus();

    expect(translator().freeze).toHaveBeenCalledTimes(1);
    // 已經翻好的譯文留著：不是 stop()
    expect(translator().stop).not.toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalledWith(addListener.mock.calls[0][0]);
    expect(showReloadHint).toHaveBeenCalledTimes(1);
    expect(showReloadHint).toHaveBeenCalledWith(TEXTS, { darkMode: "dark" });
  });

  // 沒在用的分頁不提示，否則每次更新，每個開著的分頁都會跳出來
  test("an idle tab stays silent until the reader uses Cocogo there", () => {
    createManager({ rule: { transOpen: "false" } });

    lose();
    focus();
    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(showReloadHint).not.toHaveBeenCalled();

    pressFab(MSG_TRANS_TOGGLE);
    expect(showReloadHint).toHaveBeenCalledTimes(1);
    // 不再假裝有反應：不切換、也不請背景頁轉發給子 frame
    expect(translator().toggle).not.toHaveBeenCalled();
    expect(sendBgMsg).not.toHaveBeenCalled();
  });

  test("the floating button notices the loss by itself, even before any check ran", () => {
    createManager({ rule: { transOpen: "false" } });
    const popup = PopupManager.mock.results[0].value;

    lose();
    pressFab(MSG_POPUP_TOGGLE);

    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(showReloadHint).toHaveBeenCalledTimes(1);
    expect(popup.toggle).not.toHaveBeenCalled();
  });

  // 讀者一直停在同一個看得到的分頁讀書時，沒有任何事件，只能靠頂層的定時檢查
  test("the top frame checks on a timer", () => {
    createManager({ rule: { transOpen: "true" } });

    lose();
    jest.advanceTimersByTime(CONTEXT_CHECK_INTERVAL - 1);
    expect(translator().freeze).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(showReloadHint).toHaveBeenCalledTimes(1);
  });

  test("a child frame alone has no timer", () => {
    createManager({ rule: { transOpen: "true" }, isIframe: true });

    lose();
    jest.advanceTimersByTime(CONTEXT_CHECK_INTERVAL * 3);

    expect(translator().freeze).not.toHaveBeenCalled();
  });

  // Kobo 的章節 iframe 靠內容寬度量頁數，提示不能畫在裡面；請頂層現在檢查一次
  test("a translating chapter iframe asks the top frame once instead of drawing the hint", () => {
    createManager({ rule: { transOpen: "true" }, isIframe: true });

    lose();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    reportContextLost({ inUse: true });

    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(showReloadHint).not.toHaveBeenCalled();
    expect(notifyTopFrameContextLost).toHaveBeenCalledTimes(1);
  });

  test("an idle chapter iframe does not bother the top frame", () => {
    createManager({ rule: { transOpen: "false" }, isIframe: true });

    lose();
    focus();

    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(notifyTopFrameContextLost).not.toHaveBeenCalled();
  });

  test("the top frame shows the hint when a chapter asks, but only once the context is really gone", () => {
    createManager({ rule: { transOpen: "false" } });

    // 🔒 網頁也能送這個事件：擴充功能還活著時什麼都不做
    window.dispatchEvent(new Event(CONTEXT_LOST_EVENT));
    expect(translator().freeze).not.toHaveBeenCalled();
    expect(showReloadHint).not.toHaveBeenCalled();

    lose();
    window.dispatchEvent(new Event(CONTEXT_LOST_EVENT));
    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(showReloadHint).toHaveBeenCalledTimes(1);
  });

  test("nothing is rebuilt after the loss: a replaced body does not restart the modules", async () => {
    createManager();
    lose();
    focus();

    document.body.replaceWith(document.createElement("body"));
    await Promise.resolve();
    await Promise.resolve();
    jest.runOnlyPendingTimers();

    expect(Translator).toHaveBeenCalledTimes(1);
  });

  // 在往返快取裡的期間擴充功能更新了：按「上一頁」回來時翻譯器維持凍結，不補翻、不重掃、不重建
  test("a page restored from the back/forward cache after the update stays frozen", () => {
    createManager({ rule: { transOpen: "true" } });

    lose();
    window.dispatchEvent(
      Object.assign(new PageTransitionEvent("pageshow", { persisted: true }), {
        mockTrusted: true,
      })
    );
    jest.runOnlyPendingTimers();

    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(translator().resume).not.toHaveBeenCalled();
    expect(translator().rescan).not.toHaveBeenCalled();
    expect(translator().stop).not.toHaveBeenCalled();
    expect(Translator).toHaveBeenCalledTimes(1);
    expect(showReloadHint).toHaveBeenCalledTimes(1);
  });

  test("stop() after the loss does not throw even when the runtime API is gone", () => {
    const manager = createManager();
    lose();
    focus();
    mockBrowser.runtime.onMessage.removeListener.mockImplementation(() => {
      throw new Error("Extension context invalidated.");
    });

    expect(() => manager.stop()).not.toThrow();
  });

  test("after stop() the manager no longer reacts", () => {
    const manager = createManager();
    manager.stop();

    lose();
    focus();
    jest.advanceTimersByTime(CONTEXT_CHECK_INTERVAL);
    window.dispatchEvent(new Event(CONTEXT_LOST_EVENT));

    expect(translator().freeze).not.toHaveBeenCalled();
    expect(showReloadHint).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("while the extension is alive the floating button works as before", () => {
    createManager({ rule: { transOpen: "false" } });

    focus();
    pressFab(MSG_TRANS_TOGGLE);

    expect(translator().toggle).toHaveBeenCalledTimes(1);
    expect(translator().freeze).not.toHaveBeenCalled();
    expect(showReloadHint).not.toHaveBeenCalled();
  });

  // 油猴腳本沒有擴充功能的執行環境，不會失效
  test("a userscript page never watches and keeps working", () => {
    mockBrowser = undefined;
    const addListener = jest.spyOn(window, "addEventListener");
    createManager({ isUserscript: true, rule: { transOpen: "false" } });

    expect(createReloadHintTexts).not.toHaveBeenCalled();
    expect(addListener.mock.calls.map(([type]) => type)).not.toContain(
      CONTEXT_LOST_EVENT
    );
    expect(jest.getTimerCount()).toBe(0);

    pressFab(MSG_TRANS_TOGGLE);
    expect(translator().toggle).toHaveBeenCalledTimes(1);
    addListener.mockRestore();
  });
});
