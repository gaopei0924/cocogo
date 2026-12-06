/**
 * 日文書的注音（振假名，<ruby>漢字<rt>かんじ</rt></ruby>）不再混進譯文。
 *
 * 以前 rt、rp 換成占位符、ruby 包一層占位標籤：讀音跟著原文送出去，還原時原本的
 * <ruby>…<rt>かな</rt></ruby> 又套回模型寫的中文上，中文譯文頂著日文讀音；沒開富文本時讀音直接
 * 接在漢字後面送出（「漢字かんじ」）。現在送翻譯時略過讀音、ruby 當成透明的，
 * 網頁上的原文不動，讀音照舊顯示。XHTML 的電子書章節 tagName 是小寫，一樣要認得。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const { Translator } = require("./translator");
const { OPT_MOUSE_HOVER_DISPLAY_BUBBLE } = require("../config");

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = (rule = {}, setting = {}) =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      fromLang: "ja",
      toLang: "zh-TW",
      autoScan: "false",
      selector: "p",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      hasRichText: "true",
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
      ...setting,
    },
  });

const RUBY_PARAGRAPH =
  '<p id="target"><ruby>漢字<rt>かんじ</rt></ruby>を<ruby>読<rp>(</rp><rt>よ</rt><rp>)</rp></ruby>む</p>';

const requestText = () => apiTranslate.mock.calls[0][0].text;
const byId = (id) => document.getElementById(id);
const translationOf = (host) =>
  host.querySelector(`:scope > .${Translator.KISS_CLASS.warpper}`);

describe("Translator leaves ruby readings (furigana) out of the translation", () => {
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
      observe(target) {
        this.callback([{ target, isIntersecting: true }]);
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

  test.each(["true", "false"])(
    "rich text %s: only the base text is sent, the copy has no ruby, the original keeps its readings",
    async (hasRichText) => {
      document.body.innerHTML = `<main id="root">${RUBY_PARAGRAPH}</main>`;
      const target = byId("target");

      createTranslator({ hasRichText });
      await flushAsync();

      expect(requestText()).toBe("漢字を読む");
      const translation = translationOf(target);
      expect(translation).not.toBeNull();
      expect(translation.textContent).toContain("譯：漢字を読む");
      expect(translation.querySelector("ruby, rt, rp")).toBeNull();
      // 網頁上的原文不動
      expect(target.querySelectorAll(":scope > ruby > rt")).toHaveLength(2);
      expect(target.querySelectorAll(":scope > ruby > rp")).toHaveLength(2);
    }
  );

  test("<rtc> annotation containers are left out too", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target"><ruby>東京<rtc><rt>とう</rt><rt>きょう</rt></rtc></ruby>へ行く</p></main>';

    createTranslator();
    await flushAsync();

    expect(requestText()).toBe("東京へ行く");
  });

  test("Kobo sentence markers around or inside ruby are both handled", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="outer"><span class="koboSpan" id="kobo.1.1"><ruby>漢字<rt>かんじ</rt></ruby>を読む</span></p>' +
      '<p id="inner"><ruby><span class="koboSpan" id="kobo.1.2">漢字</span><rt>かんじ</rt></ruby>を書く</p></main>';

    createTranslator();
    await flushAsync();

    expect(apiTranslate.mock.calls.map(([args]) => args.text)).toEqual([
      "漢字を読む",
      "漢字を書く",
    ]);
  });

  test("XHTML chapters: lower-case rt / rp / ruby tag names are recognised", async () => {
    document.body.innerHTML = '<main id="root"><p id="target"></p></main>';
    const target = byId("target");
    // jsdom 的測試文件是 HTML 文件；不屬於 HTML 命名空間的元素 tagName 不轉大寫，用它重現 XML 文件
    const ruby = document.createElementNS(null, "ruby");
    const rp1 = document.createElementNS(null, "rp");
    const rt = document.createElementNS(null, "rt");
    const rp2 = document.createElementNS(null, "rp");
    expect(rt.tagName).toBe("rt");
    rp1.textContent = "(";
    rt.textContent = "かんじ";
    rp2.textContent = ")";
    ruby.append("漢字", rp1, rt, rp2);
    target.append(ruby, "を読む");

    createTranslator();
    await flushAsync();

    expect(requestText()).toBe("漢字を読む");
  });

  test("translation-only mode: switching back shows the original with its readings", async () => {
    document.body.innerHTML = `<main id="root">${RUBY_PARAGRAPH}</main>`;
    const target = byId("target");

    const translator = createTranslator({ transOnly: "true" });
    await flushAsync();

    // 只顯示譯文時原文收起來
    expect(target.querySelectorAll(":scope > ruby")).toHaveLength(0);

    translator.toggleTransOnly();
    await flushAsync();

    expect(target.querySelectorAll(":scope > ruby > rt")).toHaveLength(2);
    expect(target.textContent).toContain("漢字かんじを読(よ)む");
  });

  test("the hover bubble sends the text without readings", async () => {
    document.body.innerHTML = `<main id="root">${RUBY_PARAGRAPH}</main>`;
    const translator = createTranslator(
      { transOpen: "false" },
      {
        preInit: true,
        mouseHoverSetting: {
          useMouseHover: true,
          mouseHoverKey: ["ControlLeft"],
          mouseHoverKey2: [],
          displayMode: OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
        },
      }
    );
    await flushAsync();

    const event = new MouseEvent("mousemove", {
      bubbles: true,
      clientX: 20,
      clientY: 20,
    });
    event.mockTrusted = true;
    byId("target").dispatchEvent(event);
    jest.advanceTimersByTime(100);
    await Promise.resolve();
    translator.toggleHoverNode();
    await flushAsync();

    expect(requestText()).toBe("漢字を読む");
    translator.stop();
  });
});
