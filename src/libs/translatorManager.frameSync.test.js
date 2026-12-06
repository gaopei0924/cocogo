/**
 * 之後才建立的子 frame（Kobo 翻到新的一章）和頂層保持一致：
 * 1. 頂層回答「現在的狀態」時，連同讀者啟動後改過的規則欄位（翻譯服務、語言、譯文樣式等）一起給，
 *    只給實際改過、而且在執行期白名單裡的欄位；SPA 換頁重建翻譯器時這份紀錄不能掉。
 * 2. 子 frame 問頂層的答案逾時後才到時（背景程式剛被喚醒），照樣補上；
 *    讀者已經在這個 frame 切換過翻譯開關就不套用；只換過樣式或改過規則，就只略過那些欄位。
 */
const mockTranslatorInstances = [];
const mockTranslatorArgs = [];
const activeManagers = [];

jest.mock("./browser", () => ({
  browser: {
    runtime: {
      id: "cocogo-test-extension-id",
      onMessage: { addListener: jest.fn(), removeListener: jest.fn() },
    },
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
jest.mock("./reloadHint", () => ({
  createReloadHintTexts: jest.fn(),
  showReloadHint: jest.fn(),
}));

const {
  MSG_TRANS_GETRULE,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_TOGGLE,
  MSG_TRANS_TOGGLE_ONLY,
  MSG_TRANS_TOGGLE_STYLE,
} = require("../config");
const { browser } = require("./browser");
const { Translator } = require("./translator");
const { TransboxManager } = require("./tranbox");
const { InputTranslator } = require("./inputTranslate");
const { PopupManager } = require("./popupManager");
const { FabManager } = require("./fabManager");
const { shortcutRegister } = require("./shortcut");
const TranslatorManager = require("./translatorManager").default;

const TRANS_APIS = [
  { apiSlug: "OpenAI", key: "sk-test-1" },
  { apiSlug: "DeepSeek", key: "sk-test-2" },
];

const setupMocks = () => {
  Translator.mockImplementation((args) => {
    mockTranslatorArgs.push(args);
    const instance = {
      setting: args.setting,
      rule: args.rule,
      runtimeOverrides: { ...(args.runtimeOverrides || {}) },
      stop: jest.fn(),
      rescan: jest.fn(),
      toggle: jest.fn(),
      toggleTransOnly: jest.fn(),
      toggleStyle: jest.fn(),
      enable: jest.fn(),
      disable: jest.fn(),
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
  FabManager.mockImplementation(() => ({ destroy: jest.fn() }));
  shortcutRegister.mockImplementation(() => jest.fn());
  browser.runtime.onMessage.addListener.mockImplementation(() => {});
};

const createManager = ({
  rule = { transOpen: "true", transOnly: "false" },
  isIframe = false,
  isUserscript = false,
  start = true,
} = {}) => {
  const manager = new TranslatorManager({
    setting: {
      touchModes: [],
      shortcuts: {},
      tranboxSetting: { transOpen: true },
      inputRule: { transOpen: true },
      contextMenuType: 0,
      transApis: TRANS_APIS,
    },
    rule,
    fabConfig: { isHide: false },
    favWords: [],
    isIframe,
    isUserscript,
  });
  activeManagers.push(manager);
  if (start) manager.start();
  return manager;
};

const translator = (index = 0) => mockTranslatorInstances[index];
// 背景頁送來的訊息（Popup、Alt+Q、背景頁替子 frame 問狀態、頂層經背景頁的轉發）
const fromBackground = (message) => {
  const handler = browser.runtime.onMessage.addListener.mock.calls[0][0];
  const sendResponse = jest.fn();
  handler(message, {}, sendResponse);
  return sendResponse.mock.calls[0]?.[0];
};

beforeEach(() => {
  jest.useFakeTimers();
  document.documentElement.innerHTML = "<head></head><body></body>";
  mockTranslatorInstances.length = 0;
  mockTranslatorArgs.length = 0;
  setupMocks();
});

afterEach(() => {
  activeManagers.forEach((manager) => manager.stop());
  activeManagers.length = 0;
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe("the top frame tells new child frames what the reader changed", () => {
  const askState = () =>
    fromBackground({ action: MSG_TRANS_GETRULE, args: { stateOnly: true } });

  test("a state-only reply carries the changed rule fields, checked against the whitelist", () => {
    createManager();
    translator().runtimeOverrides = {
      apiSlug: "DeepSeek",
      textStyle: "dash_box",
      toLang: "ja",
      // 這幾個不沿用：transOnly 跟著開關另外給、isPlainText 只給純文字頁、其他不在白名單
      transOnly: "true",
      isPlainText: true,
      injectCss: "body{display:none}",
      selector: "script",
    };

    expect(askState()).toEqual({
      rule: { transOpen: "true", transOnly: "false" },
      patch: { apiSlug: "DeepSeek", textStyle: "dash_box", toLang: "ja" },
    });
  });

  test("nothing changed: the reply stays the two flags only", () => {
    createManager();

    const reply = askState();
    expect(reply).toEqual({ rule: { transOpen: "true", transOnly: "false" } });
    expect(Object.keys(reply)).toEqual(["rule"]);
  });

  // Popup 要的完整回覆不變；patch 只放在給子 frame 的精簡回覆裡
  test("a full rule query does not get a patch", () => {
    createManager();
    translator().runtimeOverrides = { toLang: "ja" };

    const reply = fromBackground({ action: MSG_TRANS_GETRULE });
    expect(reply).not.toHaveProperty("patch");
    expect(reply.setting).toBeDefined();
  });

  // SPA 換頁會重建翻譯器；紀錄跟著交接，之後的新章節仍然沿用讀者的選擇
  test("an SPA restart hands the record over to the new translator", async () => {
    createManager();
    translator().runtimeOverrides = { toLang: "ja", textStyle: "dash_box" };

    document.body.replaceWith(document.createElement("body"));
    await Promise.resolve();
    await Promise.resolve();
    jest.runOnlyPendingTimers();

    expect(Translator).toHaveBeenCalledTimes(2);
    expect(mockTranslatorArgs[1].runtimeOverrides).toEqual({
      toLang: "ja",
      textStyle: "dash_box",
    });
    expect(askState().patch).toEqual({ toLang: "ja", textStyle: "dash_box" });
  });
});

describe("a child frame catches up with a late answer from the top frame", () => {
  test("turning on: the rule fields are set first, then translation starts", () => {
    const manager = createManager({
      rule: { transOpen: "false", transOnly: "false" },
      isIframe: true,
    });

    const applied = manager.applyLateTopFrameState({
      transOpen: "true",
      transOnly: "true",
      patch: { textStyle: "dash_box", apiSlug: "DeepSeek" },
    });

    expect(applied).toBe(true);
    const { updateRule, enable, disable } = translator();
    expect(updateRule).toHaveBeenCalledTimes(1);
    expect(updateRule).toHaveBeenCalledWith({
      textStyle: "dash_box",
      apiSlug: "DeepSeek",
      transOnly: "true",
    });
    expect(enable).toHaveBeenCalledTimes(1);
    expect(updateRule.mock.invocationCallOrder[0]).toBeLessThan(
      enable.mock.invocationCallOrder[0]
    );
    expect(disable).not.toHaveBeenCalled();
  });

  // 先關再改：否則會先用新的服務把畫面上的段落重翻一次才關掉
  test("turning off: translation stops first, then the rule fields follow", () => {
    const manager = createManager({
      rule: { transOpen: "true" },
      isIframe: true,
    });

    manager.applyLateTopFrameState({
      transOpen: "false",
      patch: { toLang: "ja" },
    });

    const { updateRule, enable, disable } = translator();
    expect(disable).toHaveBeenCalledTimes(1);
    expect(updateRule).toHaveBeenCalledWith({ toLang: "ja" });
    expect(disable.mock.invocationCallOrder[0]).toBeLessThan(
      updateRule.mock.invocationCallOrder[0]
    );
    expect(enable).not.toHaveBeenCalled();
  });

  test("only the on/off flag: no rule update", () => {
    const manager = createManager({
      rule: { transOpen: "false" },
      isIframe: true,
    });

    manager.applyLateTopFrameState({ transOpen: "true" });

    expect(translator().updateRule).not.toHaveBeenCalled();
    expect(translator().enable).toHaveBeenCalledTimes(1);
  });

  // 🔒 和準時收到時一樣：不認得的服務不沿用，白名單外的欄位不套用
  test("a service this frame does not know and fields outside the whitelist are dropped", () => {
    const manager = createManager({
      rule: { transOpen: "false" },
      isIframe: true,
    });

    manager.applyLateTopFrameState({
      transOpen: "true",
      patch: { apiSlug: "NotConfigured", selector: "script", toLang: "ja" },
    });

    expect(translator().updateRule).toHaveBeenCalledWith({ toLang: "ja" });
  });

  // 讀者在這之間按過 Alt+Q（或只顯示譯文的切換）：那是比這個答案更新的開關操作
  test.each([
    ["toggled translation", { action: MSG_TRANS_TOGGLE }],
    ["toggled translation-only", { action: MSG_TRANS_TOGGLE_ONLY }],
  ])("ignored after the reader %s in this frame", (_label, message) => {
    const manager = createManager({
      rule: { transOpen: "false" },
      isIframe: true,
    });
    fromBackground(message);
    const { updateRule, enable, disable } = translator();
    updateRule.mockClear();

    expect(manager.applyLateTopFrameState({ transOpen: "true" })).toBe(false);
    expect(enable).not.toHaveBeenCalled();
    expect(disable).not.toHaveBeenCalled();
    expect(updateRule).not.toHaveBeenCalled();
  });

  // 等待期間讀者換了樣式或在 Popup 改了規則（會廣播到每個 frame）：
  // 只略過讀者動過的欄位，翻譯開關照樣跟上，否則這一章會一直維持原文
  test.each([
    [
      "switched the style",
      { action: MSG_TRANS_TOGGLE_STYLE },
      { toLang: "ja", apiSlug: "DeepSeek" },
    ],
    [
      "changed a rule through a relay",
      {
        action: MSG_TRANS_PUTRULE,
        args: { toLang: "ko", transOnly: "false" },
        frameRelay: true,
      },
      { textStyle: "dash_box", apiSlug: "DeepSeek" },
    ],
  ])(
    "after the reader %s, the late on/off still applies without those fields",
    (_label, message, expectedPatch) => {
      const manager = createManager({
        rule: { transOpen: "false" },
        isIframe: true,
      });
      fromBackground(message);
      const { updateRule, enable, disable } = translator();
      updateRule.mockClear();

      expect(
        manager.applyLateTopFrameState({
          transOpen: "true",
          transOnly: "true",
          patch: { textStyle: "dash_box", toLang: "ja", apiSlug: "DeepSeek" },
        })
      ).toBe(true);
      expect(updateRule).toHaveBeenCalledTimes(1);
      expect(updateRule).toHaveBeenCalledWith(
        message.action === MSG_TRANS_PUTRULE
          ? expectedPatch
          : { ...expectedPatch, transOnly: "true" }
      );
      expect(enable).toHaveBeenCalledTimes(1);
      expect(disable).not.toHaveBeenCalled();
    }
  );

  test("a rule query from the background does not count as the reader's change", () => {
    const manager = createManager({
      rule: { transOpen: "false" },
      isIframe: true,
    });
    fromBackground({ action: MSG_TRANS_GETRULE });

    expect(manager.applyLateTopFrameState({ transOpen: "true" })).toBe(true);
  });

  test.each([
    ["the top frame", { isIframe: false }],
    ["a userscript iframe", { isIframe: true, isUserscript: true }],
    ["a manager that has not started", { isIframe: true, start: false }],
  ])("ignored in %s", (_label, options) => {
    const manager = createManager({ rule: { transOpen: "false" }, ...options });

    expect(manager.applyLateTopFrameState({ transOpen: "true" })).toBe(false);
    mockTranslatorInstances.forEach((instance) =>
      expect(instance.enable).not.toHaveBeenCalled()
    );
  });

  test("ignored after stop()", () => {
    const manager = createManager({
      rule: { transOpen: "false" },
      isIframe: true,
    });
    manager.stop();

    expect(manager.applyLateTopFrameState({ transOpen: "true" })).toBe(false);
    expect(translator().enable).not.toHaveBeenCalled();
  });

  test.each([null, {}, { transOpen: "*" }, { transOpen: true }, "true"])(
    "an invalid answer (%p) is ignored",
    (state) => {
      const manager = createManager({
        rule: { transOpen: "false" },
        isIframe: true,
      });

      expect(manager.applyLateTopFrameState(state)).toBe(false);
      expect(translator().enable).not.toHaveBeenCalled();
      expect(translator().disable).not.toHaveBeenCalled();
    }
  );
});
