/**
 * Translator 送給 apiTranslate 的 fallbackOnMissingKey 必須跟著基本設定的開關。
 *
 * 背景：選用的服務沒填金鑰時，apiTranslate 預設改用免金鑰的 Google 翻譯。使用者關掉開關後，
 * 整頁與懸停翻譯都不能再把文字送給 Google。規則腳本（injectJs 的 KT.apiTranslate、
 * transStartHook）2026-12 起已不會執行（Sval 已移除），這裡只確認它們確實沒有作用。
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
      // 這裡測的是開關本身，預設已同意使用第三方服務；沒同意的情況另外測
      thirdPartyConsent: "granted",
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

  test.each([
    ["not decided yet", "unset"],
    ["declined", "denied"],
  ])(
    "never falls back to Google when third-party consent is %s",
    async (_, consent) => {
      document.body.innerHTML = '<main id="root"><p>Consent page</p></main>';

      createTranslator(
        {},
        { fallbackOnMissingKey: true, thirdPartyConsent: consent }
      );
      await flushAsync();

      const args = callFor(({ text }) => text.includes("Consent page"));
      expect(args.fallbackOnMissingKey).toBe(false);
    }
  );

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

  test("a rule script cannot send anything at all (injectJs no longer runs)", async () => {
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

    expect(callFor(({ text }) => text === "script probe")).toBeUndefined();
  });
});
