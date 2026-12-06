/**
 * 設定頁存了新的金鑰、模型、提示詞時，開著的分頁不必重新整理就換上（以前要重新整理，Kobo 得重新打開書）：
 * 1. 擴充功能模式訂閱設定的變動；連續寫入合併成一次，讀最新的設定後只比對會影響請求的欄位，
 *    一樣就什麼都不做（設定頁每改一個開關都會整份寫回去）。
 * 2. 有不同時翻譯器、翻譯框、輸入框翻譯各換上新的服務清單與提示詞；翻譯框與輸入框的開關不動。
 * 3. 管理器自己的那份也換掉，SPA 換頁重建子模組後仍是新的設定。
 * 4. 停止、擴充功能失效（凍結）時取消訂閱；油猴模式不訂閱。
 */
const mockTranslatorInstances = [];
const mockStorageListeners = [];
const mockUnsubscribes = [];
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

const { STOKEY_SETTING } = require("../config");
const { Translator } = require("./translator");
const { TransboxManager } = require("./tranbox");
const { InputTranslator } = require("./inputTranslate");
const { PopupManager } = require("./popupManager");
const { FabManager } = require("./fabManager");
const { shortcutRegister } = require("./shortcut");
const { getSettingWithDefault, onStorageKeyChanged } = require("./storage");
const { kissLog } = require("./log");
const TranslatorManager = require("./translatorManager").default;

const DELAY = TranslatorManager.LIVE_SETTING_DELAY;

const OPENAI = {
  apiSlug: "OpenAI",
  apiType: "OpenAI",
  key: "",
  model: "gpt-4o-mini",
};
const PROMPTS = [{ slug: "mine", systemPrompt: "Translate." }];

// 啟動時讀到的設定：OpenAI 還沒填金鑰
const baseSetting = () => ({
  uiLang: "zh_TW",
  touchModes: [],
  shortcuts: {},
  contextMenuType: 0,
  darkMode: "light",
  tranboxSetting: { transOpen: true, triggerMode: "click" },
  inputRule: { transOpen: true },
  mouseHoverSetting: { useMouseHover: false },
  transApis: [{ ...OPENAI }],
  prompts: [...PROMPTS],
  subtitleSetting: {
    enabled: true,
    segPromptMode: "follow_api",
    segPromptSlug: "subtitle",
  },
  fallbackOnMissingKey: true,
  thirdPartyConsent: "unset",
});

const alive = () => {
  mockBrowser = {
    runtime: {
      id: "cocogo-test-extension-id",
      onMessage: { addListener: jest.fn(), removeListener: jest.fn() },
    },
  };
};

let storedSetting;

const setupMocks = () => {
  Translator.mockImplementation((args) => {
    const instance = {
      setting: args.setting,
      rule: args.rule,
      runtimeOverrides: {},
      stop: jest.fn(),
      rescan: jest.fn(),
      freeze: jest.fn(),
      updateRule: jest.fn(),
      updateSetting: jest.fn(function updateSetting(patch) {
        this.setting = { ...this.setting, ...patch };
      }),
    };
    mockTranslatorInstances.push(instance);
    return instance;
  });
  TransboxManager.mockImplementation(() => ({
    disable: jest.fn(),
    toggle: jest.fn(),
    update: jest.fn(),
    enable: jest.fn(),
    updateApiSetting: jest.fn(),
  }));
  InputTranslator.mockImplementation(() => ({
    disable: jest.fn(),
    toggle: jest.fn(),
    enable: jest.fn(),
    updateConfig: jest.fn(),
    updateApiSetting: jest.fn(),
  }));
  PopupManager.mockImplementation(() => ({
    destroy: jest.fn(),
    toggle: jest.fn(),
  }));
  FabManager.mockImplementation(() => ({ destroy: jest.fn() }));
  // 油猴頂層會註冊快捷鍵，stop 時要能呼叫清理函式
  shortcutRegister.mockImplementation(() => jest.fn());

  onStorageKeyChanged.mockImplementation((key, callback) => {
    const unsubscribe = jest.fn();
    mockStorageListeners.push({ key, callback });
    mockUnsubscribes.push(unsubscribe);
    return unsubscribe;
  });
  getSettingWithDefault.mockImplementation(async () =>
    JSON.parse(JSON.stringify(storedSetting))
  );
};

const createManager = ({
  isIframe = false,
  isUserscript = false,
  transboxOnly = false,
  setting = baseSetting(),
} = {}) => {
  const manager = new TranslatorManager({
    setting,
    rule: { transOpen: "true", apiSlug: "OpenAI" },
    fabConfig: { isHide: false },
    favWords: [],
    isIframe,
    isUserscript,
    transboxOnly,
  });
  activeManagers.push(manager);
  manager.start();
  return manager;
};

// 設定頁（或別的分頁）寫入設定：儲存的值改掉，再通知所有訂閱者
const storeSetting = (update) => {
  storedSetting = update(JSON.parse(JSON.stringify(storedSetting)));
  mockStorageListeners
    .filter(({ key }) => key === STOKEY_SETTING)
    .forEach(({ callback }) =>
      callback({ newValue: JSON.stringify(storedSetting) })
    );
};

const withKey = (setting, key = "sk-new-key") => ({
  ...setting,
  transApis: setting.transApis.map((api) =>
    api.apiSlug === "OpenAI" ? { ...api, key } : api
  ),
});

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
};
const waitForRefresh = async () => {
  jest.advanceTimersByTime(DELAY);
  await flush();
};

const translator = (index = 0) => mockTranslatorInstances[index];
const transbox = (index = 0) => TransboxManager.mock.results[index].value;
const inputTranslator = (index = 0) =>
  InputTranslator.mock.results[index].value;

beforeEach(() => {
  jest.useFakeTimers();
  document.documentElement.innerHTML = "<head></head><body></body>";
  mockTranslatorInstances.length = 0;
  mockStorageListeners.length = 0;
  mockUnsubscribes.length = 0;
  storedSetting = baseSetting();
  alive();
  setupMocks();
});

afterEach(() => {
  activeManagers.forEach((manager) => manager.stop());
  activeManagers.length = 0;
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe("TranslatorManager picks up new API settings without a reload", () => {
  test("subscribes to the setting key in the extension", () => {
    createManager();

    expect(onStorageKeyChanged).toHaveBeenCalledTimes(1);
    expect(onStorageKeyChanged).toHaveBeenCalledWith(
      STOKEY_SETTING,
      expect.any(Function)
    );
  });

  test("the userscript build does not subscribe", () => {
    createManager({ isUserscript: true });

    expect(onStorageKeyChanged).not.toHaveBeenCalled();
  });

  test("a new API key reaches the translator, the selection box and input translation", async () => {
    createManager();

    storeSetting((setting) => withKey(setting));
    // 還在等設定頁可能接著寫入的下一筆
    expect(getSettingWithDefault).not.toHaveBeenCalled();
    await waitForRefresh();

    expect(getSettingWithDefault).toHaveBeenCalledTimes(1);
    expect(translator().updateSetting).toHaveBeenCalledTimes(1);
    const patch = translator().updateSetting.mock.calls[0][0];
    expect(patch.transApis).toEqual([{ ...OPENAI, key: "sk-new-key" }]);
    expect(patch.prompts).toEqual(PROMPTS);
    // 只給會影響請求的欄位：開關與版面不跟著換
    expect(Object.keys(patch).sort()).toEqual(
      [
        "fallbackOnMissingKey",
        "prompts",
        "subtitleSetting",
        "thirdPartyConsent",
        "transApis",
      ].sort()
    );

    expect(transbox().updateApiSetting).toHaveBeenCalledTimes(1);
    expect(transbox().updateApiSetting).toHaveBeenCalledWith({
      transApis: [{ ...OPENAI, key: "sk-new-key" }],
      prompts: PROMPTS,
    });
    // 翻譯框的開關不能被打開或關掉（update() 會照 props 開關框）
    expect(transbox().update).not.toHaveBeenCalled();
    expect(transbox().enable).not.toHaveBeenCalled();
    expect(transbox().disable).not.toHaveBeenCalled();

    expect(inputTranslator().updateApiSetting).toHaveBeenCalledTimes(1);
    expect(inputTranslator().updateApiSetting.mock.calls[0][0]).toEqual({
      transApis: [{ ...OPENAI, key: "sk-new-key" }],
      prompts: PROMPTS,
      subtitleSetting: storedSetting.subtitleSetting,
    });
    expect(inputTranslator().updateConfig).not.toHaveBeenCalled();
    expect(inputTranslator().disable).not.toHaveBeenCalled();

    // 不重新掃描、不重翻
    expect(translator().rescan).not.toHaveBeenCalled();
    expect(translator().updateRule).not.toHaveBeenCalled();
  });

  test("a burst of writes is read once, after the last one", async () => {
    createManager();

    storeSetting((setting) => withKey(setting, "sk-1"));
    jest.advanceTimersByTime(DELAY - 1);
    storeSetting((setting) => withKey(setting, "sk-2"));
    jest.advanceTimersByTime(DELAY - 1);
    storeSetting((setting) => withKey(setting, "sk-3"));
    await waitForRefresh();

    expect(getSettingWithDefault).toHaveBeenCalledTimes(1);
    expect(translator().updateSetting).toHaveBeenCalledTimes(1);
    expect(translator().updateSetting.mock.calls[0][0].transApis[0].key).toBe(
      "sk-3"
    );
  });

  test.each([
    ["the same setting written again", (setting) => setting],
    ["the interface language", (setting) => ({ ...setting, uiLang: "en" })],
    ["the dark mode", (setting) => ({ ...setting, darkMode: "dark" })],
    [
      "the selection box switch",
      (setting) => ({
        ...setting,
        tranboxSetting: { ...setting.tranboxSetting, transOpen: false },
      }),
    ],
    [
      "a subtitle field the requests do not read",
      (setting) => ({
        ...setting,
        subtitleSetting: { ...setting.subtitleSetting, enabled: false },
      }),
    ],
  ])("ignores %s", async (_, update) => {
    createManager();

    storeSetting(update);
    await waitForRefresh();

    expect(getSettingWithDefault).toHaveBeenCalledTimes(1);
    expect(translator().updateSetting).not.toHaveBeenCalled();
    expect(transbox().updateApiSetting).not.toHaveBeenCalled();
    expect(inputTranslator().updateApiSetting).not.toHaveBeenCalled();
  });

  test.each([
    ["a new model", (s) => ({ ...s, transApis: [{ ...OPENAI, model: "x" }] })],
    ["a deleted service", (s) => ({ ...s, transApis: [] })],
    [
      "an edited prompt",
      (s) => ({ ...s, prompts: [{ slug: "mine", systemPrompt: "Other." }] }),
    ],
    [
      "the Google fallback switch",
      (s) => ({ ...s, fallbackOnMissingKey: false }),
    ],
    [
      "the third-party consent",
      (s) => ({ ...s, thirdPartyConsent: "granted" }),
    ],
  ])("applies %s", async (_, update) => {
    createManager();

    storeSetting(update);
    await waitForRefresh();

    expect(translator().updateSetting).toHaveBeenCalledTimes(1);
    const patch = translator().updateSetting.mock.calls[0][0];
    expect(patch.transApis).toEqual(storedSetting.transApis);
    expect(patch.prompts).toEqual(storedSetting.prompts);
    expect(patch.fallbackOnMissingKey).toBe(storedSetting.fallbackOnMissingKey);
    expect(patch.thirdPartyConsent).toBe(storedSetting.thirdPartyConsent);
  });

  test("the subtitle prompt choice is applied, other subtitle fields stay as they were", async () => {
    const setting = baseSetting();
    createManager({ setting });

    storeSetting((stored) => ({
      ...stored,
      subtitleSetting: {
        // 這一項只影響字幕本身，不必換上
        enabled: false,
        segPromptMode: "global",
        segPromptSlug: "mine",
      },
    }));
    await waitForRefresh();

    expect(translator().updateSetting.mock.calls[0][0].subtitleSetting).toEqual(
      { enabled: true, segPromptMode: "global", segPromptSlug: "mine" }
    );
  });

  test("an SPA restart keeps the new setting", async () => {
    const manager = createManager();

    storeSetting((setting) => withKey(setting));
    await waitForRefresh();
    manager.restart("test");

    expect(Translator).toHaveBeenCalledTimes(2);
    expect(Translator.mock.calls[1][0].setting.transApis).toEqual([
      { ...OPENAI, key: "sk-new-key" },
    ]);
    expect(TransboxManager.mock.calls[1][0].transApis).toEqual([
      { ...OPENAI, key: "sk-new-key" },
    ]);
    expect(InputTranslator.mock.calls[1][0].transApis).toEqual([
      { ...OPENAI, key: "sk-new-key" },
    ]);
    // 換上一次之後再寫入同樣的值：已經是新的，不再換
    storeSetting((setting) => setting);
    await waitForRefresh();
    expect(translator(1).updateSetting).not.toHaveBeenCalled();
  });

  test("a child frame updates its translator and selection box (it has no input translation)", async () => {
    createManager({ isIframe: true });

    storeSetting((setting) => withKey(setting));
    await waitForRefresh();

    expect(translator().updateSetting).toHaveBeenCalledTimes(1);
    expect(transbox().updateApiSetting).toHaveBeenCalledTimes(1);
    expect(InputTranslator).not.toHaveBeenCalled();
  });

  test("a PDF page with only the selection box updates the box", async () => {
    createManager({ transboxOnly: true });

    storeSetting((setting) => withKey(setting));
    await waitForRefresh();

    expect(Translator).not.toHaveBeenCalled();
    expect(transbox().updateApiSetting).toHaveBeenCalledTimes(1);
  });

  test("stop() unsubscribes and drops a pending read", async () => {
    const manager = createManager();

    storeSetting((setting) => withKey(setting));
    manager.stop();
    await waitForRefresh();

    expect(mockUnsubscribes[0]).toHaveBeenCalledTimes(1);
    expect(getSettingWithDefault).not.toHaveBeenCalled();
    expect(translator().updateSetting).not.toHaveBeenCalled();
  });

  test("a lost extension context unsubscribes and applies nothing", async () => {
    createManager();

    storeSetting((setting) => withKey(setting));
    delete mockBrowser.runtime.id;
    window.dispatchEvent(new Event("focus"));
    await waitForRefresh();

    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(mockUnsubscribes[0]).toHaveBeenCalledTimes(1);
    expect(getSettingWithDefault).not.toHaveBeenCalled();
    expect(translator().updateSetting).not.toHaveBeenCalled();
  });

  test("a failed read is logged and changes nothing", async () => {
    createManager();
    const err = new Error("storage unavailable");
    getSettingWithDefault.mockRejectedValueOnce(err);

    storeSetting((setting) => withKey(setting));
    await waitForRefresh();

    expect(kissLog).toHaveBeenCalledWith("refresh live setting", err);
    expect(translator().updateSetting).not.toHaveBeenCalled();
  });

  test("a read that fails because the extension was just reloaded freezes quietly", async () => {
    createManager();
    getSettingWithDefault.mockImplementationOnce(async () => {
      delete mockBrowser.runtime.id;
      throw new Error("Extension context invalidated.");
    });

    storeSetting((setting) => withKey(setting));
    await waitForRefresh();

    expect(kissLog).not.toHaveBeenCalledWith(
      "refresh live setting",
      expect.anything()
    );
    expect(translator().freeze).toHaveBeenCalledTimes(1);
    expect(translator().updateSetting).not.toHaveBeenCalled();
  });
});
