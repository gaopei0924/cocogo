/**
 * Translator 送給 apiTranslate 的 fallbackOnMissingKey 必須跟著基本設定的開關。
 *
 * 背景：選用的服務沒填金鑰時，apiTranslate 預設改用免金鑰的 Google 翻譯。使用者關掉開關後，
 * 整頁、懸停翻譯與規則腳本的 KT.apiTranslate 都不能再把文字送給 Google。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));

const { apiTranslate } = require("../apis");
const { DEFAULT_API_LIST } = require("../config");
const { Translator } = require("./translator");

const flushAsync = async (rounds = 2) => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = (rule = {}, setting = {}) =>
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
      apiSlug: "OpenAI",
      transStartHook: "",
      transEndHook: "",
      injectJs: "",
      injectCss: "",
      ...rule,
    },
    setting: {
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [
        { ...DEFAULT_API_LIST.find((api) => api.apiType === "OpenAI") },
      ],
      ...setting,
    },
  });

const callFor = (predicate) =>
  apiTranslate.mock.calls.map(([args]) => args).find(predicate);

describe("Translator key fallback switch", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    document.documentElement.innerHTML = "<head></head><body></body>";
    apiTranslate.mockResolvedValue({ trText: "譯文", isSame: false });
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
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test.each([
    ["an old setting without the switch", {}, true],
    ["the switch on", { fallbackOnMissingKey: true }, true],
    ["the switch off", { fallbackOnMissingKey: false }, false],
  ])("page translation follows %s", async (_, setting, expected) => {
    document.body.innerHTML = '<main id="root"><p>Hello page</p></main>';

    createTranslator({}, setting);
    await flushAsync();

    const args = callFor(({ text }) => text.includes("Hello page"));
    expect(args.fallbackOnMissingKey).toBe(expected);
  });

  test("a transStartHook cannot turn the fallback back on", async () => {
    document.body.innerHTML = '<main id="root"><p>Hook page</p></main>';

    createTranslator(
      {
        transStartHook: "(args) => ({ ...args, fallbackOnMissingKey: true })",
      },
      { fallbackOnMissingKey: false }
    );
    await flushAsync();

    const args = callFor(({ text }) => text.includes("Hook page"));
    expect(args.fallbackOnMissingKey).toBe(false);
  });

  test("KT.apiTranslate cannot turn the fallback back on", async () => {
    document.body.innerHTML = '<main id="root"><p>Hello</p></main>';

    const translator = createTranslator(
      {
        transOpen: "false",
        injectJs:
          "KT.apiTranslate({ text: 'script probe', fallbackOnMissingKey: true });",
      },
      { fallbackOnMissingKey: false }
    );
    translator.enable();
    await flushAsync();

    const args = callFor(({ text }) => text === "script probe");
    expect(args.fallbackOnMissingKey).toBe(false);
  });

  test("KT.apiTranslate falls back by default", async () => {
    document.body.innerHTML = '<main id="root"><p>Hello</p></main>';

    const translator = createTranslator({
      transOpen: "false",
      injectJs: "KT.apiTranslate({ text: 'script default' });",
    });
    translator.enable();
    await flushAsync();

    const args = callFor(({ text }) => text === "script default");
    expect(args.fallbackOnMissingKey).toBe(true);
  });
});
