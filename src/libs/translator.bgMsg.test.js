/**
 * 回歸測試：內容腳本送給 background 的單向訊息（注入自訂 CSS、更新圖示）失敗時，
 * 例如擴充功能剛更新導致 context 失效、或 background 注入被頁面擋下，
 * 要記到 kissLog，不能變成內容腳本裡沒人接住的 Promise rejection。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./client", () => ({
  ...jest.requireActual("./client"),
  isExt: true,
}));

const { apiTranslate } = require("../apis");
const { sendBgMsg } = require("./msg");
const { kissLog } = require("./log");
const { Translator } = require("./translator");
const { MSG_INJECT_CSS, MSG_UPDATE_ICON } = require("../config");

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = (rule = {}) =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "true",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      injectCss: "body { color: red; }",
      ...rule,
    },
    setting: {
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [],
    },
  });

describe("Translator background messages", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML = '<main id="root"><p>Hello world</p></main>';
    apiTranslate.mockResolvedValue({ trText: "Translated", isSame: false });
    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    originalCSSStyleSheet = global.CSSStyleSheet;
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test("logs a failed CSS injection instead of leaving the rejection unhandled", async () => {
    const injectError = new Error("Extension context invalidated.");
    sendBgMsg.mockImplementation((action) =>
      action === MSG_INJECT_CSS
        ? Promise.reject(injectError)
        : Promise.resolve()
    );

    createTranslator();
    await flushAsync();

    expect(sendBgMsg).toHaveBeenCalledWith(
      MSG_INJECT_CSS,
      "body { color: red; }"
    );
    expect(kissLog).toHaveBeenCalledWith("inject css", injectError);
  });

  test("logs a CSS injection that throws synchronously", async () => {
    const injectError = new Error("runtime unavailable");
    sendBgMsg.mockImplementation((action) => {
      if (action === MSG_INJECT_CSS) {
        throw injectError;
      }
      return Promise.resolve();
    });

    createTranslator();
    await flushAsync();

    expect(kissLog).toHaveBeenCalledWith("inject css", injectError);
  });

  test("logs a failed icon update on enable and disable", async () => {
    const iconError = new Error("Could not establish connection.");
    sendBgMsg.mockImplementation((action) =>
      action === MSG_UPDATE_ICON ? Promise.reject(iconError) : Promise.resolve()
    );

    const translator = createTranslator({ injectCss: "" });
    await flushAsync();
    translator.disable();
    await flushAsync();

    expect(sendBgMsg).toHaveBeenCalledWith(MSG_UPDATE_ICON, true);
    expect(sendBgMsg).toHaveBeenCalledWith(MSG_UPDATE_ICON, false);
    expect(
      kissLog.mock.calls.filter(
        ([label, err]) => label === "update icon" && err === iconError
      )
    ).toHaveLength(2);
  });
});
