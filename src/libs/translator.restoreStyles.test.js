/**
 * 規則的 selectStyle／parentStyle／grandStyle 會解開段落（與上一層、上兩層）「最多顯示幾行」、固定高度這類限制，
 * 譯文才不會被截掉。關掉翻譯（disable）或停止（stop）時要放回網頁原本的樣子：
 * 1. 原本有的值與優先順序照原樣放回，原本沒有的屬性拿掉，其他屬性不動。
 * 2. 網頁在 Cocogo 寫入之後自己改過的屬性不動。
 * 3. 重新掃描（rescan）時不放回：譯文馬上又會放上去，放回去的話限制會一收一放；紀錄也不能跟著清掉。
 * 4. style 不是 CSSStyleDeclaration 的元素照舊翻譯，關掉時也不丟錯。
 * jsdom 不認得 -webkit-line-clamp（設了會被丟掉），這裡看 max-height／height；line-clamp 由 E2E 看。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true：預設回傳 undefined（一般網頁），要當成章節 iframe 時在測試裡設定
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));

const { apiTranslate } = require("../apis");
const { createHostRelayout } = require("./hostRelayout");
const { fakeHostRelayout } = require("./hostRelayout.testUtils");
const { DEFAULT_SELECT_STYLE } = require("../config/rules");
const { Translator } = require("./translator");

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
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
      selectStyle: DEFAULT_SELECT_STYLE,
      parentStyle: "",
      grandStyle: "",
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [],
      // 清單是空的，規則選的服務找不到：要同意使用第三方服務，才會用預設的 Google 翻譯
      // （沒同意就不送出，見 libs/missingService.js）
      thirdPartyConsent: "granted",
    },
  });

const target = () => document.getElementById("target");
const wrappersIn = (el) =>
  el.querySelectorAll(`.${Translator.KISS_CLASS.warpper}`);

describe("Translator restores the page's own inline styles", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯：${text}`, isSame: false })
    );

    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(el) {
        this.callback([{ target: el, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    };
    originalCSSStyleSheet = global.CSSStyleSheet;
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
    window.scrollBy = jest.fn();
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test("turning translation off puts back the previous values and removes added ones", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target" style="max-height: 40px; color: blue">A clamped summary of the article</p></main>';

    const translator = createTranslator();
    await flushAsync();
    expect(wrappersIn(target())).toHaveLength(1);
    expect(target().style.maxHeight).toBe("none");
    expect(target().style.height).toBe("auto");

    translator.toggle();

    expect(wrappersIn(target())).toHaveLength(0);
    expect(target().style.maxHeight).toBe("40px");
    expect(target().style.height).toBe("");
    expect(target().style.color).toBe("blue");
    expect(target().style.getPropertyPriority("max-height")).toBe("");
  });

  test("an element without inline style ends up without any declarations", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">A plain paragraph of text</p></main>';

    const translator = createTranslator();
    await flushAsync();
    expect(target().style.maxHeight).toBe("none");

    translator.disable();

    expect(target().style.length).toBe(0);
  });

  test("a value the page changed after Cocogo wrote it is left alone", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target" style="max-height: 40px">A clamped summary of the article</p></main>';

    const translator = createTranslator();
    await flushAsync();
    // 網頁自己（例如按了「展開」）改了高度上限
    target().style.maxHeight = "80px";

    translator.disable();

    expect(target().style.maxHeight).toBe("80px");
    // 網頁沒碰過的屬性照樣放回
    expect(target().style.height).toBe("");
  });

  test("restores the previous priority", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target" style="max-height: 40px">A clamped summary of the article</p></main>';

    const translator = createTranslator({
      selectStyle: "max-height: none !important;",
    });
    await flushAsync();
    expect(target().style.getPropertyPriority("max-height")).toBe("important");

    translator.disable();

    expect(target().style.maxHeight).toBe("40px");
    expect(target().style.getPropertyPriority("max-height")).toBe("");
  });

  test("parentStyle and grandStyle are restored the same way, once for elements shared by several paragraphs", async () => {
    document.body.innerHTML = `<main id="root"><div id="grand" style="height: 120px"><div id="parent" style="max-height: 60px">
      <p id="one">The first card summary text</p><p id="two">The second card summary text</p>
    </div></div></main>`;
    const parent = document.getElementById("parent");
    const grand = document.getElementById("grand");

    const translator = createTranslator({
      selectStyle: "",
      parentStyle: "max-height: none;",
      grandStyle: "height: auto;",
    });
    await flushAsync();
    expect(apiTranslate).toHaveBeenCalledTimes(2);
    expect(parent.style.maxHeight).toBe("none");
    expect(grand.style.height).toBe("auto");

    translator.disable();

    expect(parent.style.maxHeight).toBe("60px");
    expect(grand.style.height).toBe("120px");
  });

  test("a rescan keeps the unclamped layout, and a later disable still restores the original", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target" style="max-height: 40px">A clamped summary of the article</p></main>';

    const translator = createTranslator();
    await flushAsync();

    translator.rescan();
    // 重新掃描時譯文清掉再翻：限制不放回，不會一收一放
    expect(target().style.maxHeight).toBe("none");
    await flushAsync();
    expect(wrappersIn(target())).toHaveLength(1);
    expect(target().style.maxHeight).toBe("none");

    translator.disable();

    expect(target().style.maxHeight).toBe("40px");
  });

  test("stop() restores as well; a frozen translator keeps its layout", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target" style="max-height: 40px">A clamped summary of the article</p></main>';

    const frozen = createTranslator();
    await flushAsync();
    frozen.freeze();
    expect(target().style.maxHeight).toBe("none");
    expect(wrappersIn(target())).toHaveLength(1);

    document.body.innerHTML =
      '<main id="root"><p id="target" style="max-height: 40px">A clamped summary of the article</p></main>';
    const translator = createTranslator();
    await flushAsync();
    expect(target().style.maxHeight).toBe("none");

    translator.stop();

    expect(target().style.maxHeight).toBe("40px");
  });

  test("turning translation back on unclamps again and the next disable restores again", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target" style="max-height: 40px">A clamped summary of the article</p></main>';

    const translator = createTranslator();
    await flushAsync();
    translator.disable();
    expect(target().style.maxHeight).toBe("40px");

    translator.enable();
    await flushAsync();
    expect(wrappersIn(target())).toHaveLength(1);
    expect(target().style.maxHeight).toBe("none");

    translator.disable();
    expect(target().style.maxHeight).toBe("40px");
  });

  test("a host whose style is not a CSSStyleDeclaration is translated and turning off does not throw", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">A paragraph with an odd style getter</p></main>';
    Object.defineProperty(target(), "style", {
      configurable: true,
      get: () => Symbol("Ch"),
    });

    const translator = createTranslator();
    await flushAsync();
    expect(wrappersIn(target())).toHaveLength(1);

    expect(() => translator.disable()).not.toThrow();
    expect(wrappersIn(target())).toHaveLength(0);
  });

  // 閱讀器的章節 iframe：清掉譯文與放回樣式一起只請閱讀器重排一次
  test("in a reader chapter the restore and the cleanup share one relayout", async () => {
    const relayout = fakeHostRelayout();
    createHostRelayout.mockReturnValue(relayout);
    document.body.innerHTML =
      '<main id="root"><p id="target" style="max-height: 40px">A clamped summary of the article</p><p id="other">Another paragraph of the chapter</p></main>';

    const translator = createTranslator();
    await flushAsync();
    relayout.schedule.mockClear();

    translator.disable();

    expect(target().style.maxHeight).toBe("40px");
    expect(relayout.schedule).toHaveBeenCalledTimes(1);
  });
});
