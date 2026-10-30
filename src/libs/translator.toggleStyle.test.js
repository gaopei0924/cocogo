/**
 * 快捷鍵（Alt+C）切換模糊樣式：再按一次要回到切換前的樣式，
 * 不是一律變成「無」。新安裝預設是「閱讀（推薦）」，舊寫法會在按兩次後把它弄丟。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));

const { Translator } = require("./translator");
const {
  OPT_STYLE_FUZZY,
  OPT_STYLE_HIGHLIGHT,
  OPT_STYLE_NONE,
  OPT_STYLE_READING,
} = require("../config/styles");

const createTranslator = (textStyle) =>
  new Translator({
    rule: {
      transOpen: "false",
      rootsSelector: "#root",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "true",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      textStyle,
    },
    setting: {
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [],
    },
  });

describe("Translator.toggleStyle", () => {
  let originalCSSStyleSheet;
  let originalIntersectionObserver;

  beforeEach(() => {
    document.documentElement.innerHTML = "<head></head><body></body>";
    originalCSSStyleSheet = global.CSSStyleSheet;
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
    // jsdom 沒有 IntersectionObserver；這裡不翻譯網頁，只要建構得起來
    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  afterEach(() => {
    global.CSSStyleSheet = originalCSSStyleSheet;
    global.IntersectionObserver = originalIntersectionObserver;
  });

  test("閱讀樣式 → 模糊 → 回到閱讀樣式", () => {
    const translator = createTranslator(OPT_STYLE_READING);

    translator.toggleStyle();
    expect(translator.rule.textStyle).toBe(OPT_STYLE_FUZZY);

    translator.toggleStyle();
    expect(translator.rule.textStyle).toBe(OPT_STYLE_READING);
  });

  test("「無」的使用者行為不變：無 → 模糊 → 無", () => {
    const translator = createTranslator(OPT_STYLE_NONE);

    translator.toggleStyle();
    translator.toggleStyle();
    expect(translator.rule.textStyle).toBe(OPT_STYLE_NONE);
  });

  test("一開始就是模糊（使用者存的就是模糊）時，退回「無」", () => {
    const translator = createTranslator(OPT_STYLE_FUZZY);

    translator.toggleStyle();
    expect(translator.rule.textStyle).toBe(OPT_STYLE_NONE);
  });

  test("中途從 Popup 換了樣式，下一輪記住的是新樣式", () => {
    const translator = createTranslator(OPT_STYLE_READING);

    translator.toggleStyle(); // 模糊（記住閱讀）
    translator.updateRule({ textStyle: OPT_STYLE_HIGHLIGHT });
    translator.toggleStyle(); // 模糊（改記住反白）
    expect(translator.rule.textStyle).toBe(OPT_STYLE_FUZZY);

    translator.toggleStyle();
    expect(translator.rule.textStyle).toBe(OPT_STYLE_HIGHLIGHT);
  });
});
