/**
 * Kobo 閱讀器載入章節時，會替書裡的文字逐個寫上行內字級，再加一條「其他元素一律 1rem」的樣式。
 * Cocogo 之後才加進章節的元素沒有行內字級，譯文就比原文小一截（標題差最多），所以在閱讀器的網站上明寫跟外層一樣大（1em）。
 * 一般網頁不寫：譯文本來就跟著外層，寫了反而蓋掉使用者自訂譯文樣式（class）裡的字級。
 *
 * 這裡的章節都沒有版面監看（jsdom 的頁面不在 iframe 裡），和閱讀器的無障礙模式一樣：字級不能靠它判斷。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

// CRA 的 Jest 設定 resetMocks: true，每個測試前會清掉 mock 的實作，所以在 beforeEach 裡重設
jest.mock("./readerPage", () => ({
  ...jest.requireActual("./readerPage"),
  isReaderSite: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { isReaderSite } = require("./readerPage");
const { Translator } = require("./translator");
const {
  DEFAULT_API_LIST,
  OPT_HIGHLIGHT_WORDS_BEFORETRANS,
  OPT_TRANS_OPENAI,
} = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-reader-font-size",
};

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

describe("translations on a reader's site follow the size of the book's text", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML =
      '<main id="root"><h1 id="target">The Quiet Harbor</h1></main>';
    // 模擬服務原樣保留占位符，譯文裡才有術語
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

  const translate = async ({
    onReader,
    rule = {},
    favWords = [],
    api = {},
  }) => {
    isReaderSite.mockReturnValue(onReader);
    const translator = new Translator({
      rule: {
        transOpen: "true",
        rootsSelector: "#root",
        fromLang: "en",
        toLang: "zh-TW",
        autoScan: "false",
        selector: "h1",
        hasRichText: "true",
        hasShadowroot: "false",
        scanAll: "false",
        transTitle: "false",
        apiSlug: baseApi.apiSlug,
        ...rule,
      },
      setting: {
        uiLang: "en",
        transInterval: 0,
        rootMargin: 0,
        minLength: 0,
        mouseHoverSetting: {},
        customStyles: [],
        transApis: [{ ...baseApi, ...api }],
      },
      favWords,
    });
    await flushAsync();
    const find = (name) => document.querySelector(`#target .${name}`);
    return {
      translator,
      wrapper: find(Translator.KISS_CLASS.warpper),
      inner: find(Translator.KISS_CLASS.inner),
      term: find(Translator.KISS_CLASS.term),
      highlight: find(Translator.KISS_CLASS.highlight),
    };
  };

  test("the translation takes the size of the paragraph it belongs to", async () => {
    const { wrapper, inner } = await translate({ onReader: true });

    expect(inner.textContent).toContain("譯：The Quiet Harbor");
    expect(wrapper.style.fontSize).toBe("1em");
    expect(inner.style.fontSize).toBe("1em");
  });

  test("a size the reader wrote for the translation still wins", async () => {
    const { inner } = await translate({
      onReader: true,
      rule: { textExtStyle: "color: red; font-size: 20px;" },
    });

    expect(inner.style.fontSize).toBe("20px");
    expect(inner.style.color).toBe("red");
  });

  test("glossary terms follow it too, unless their own style sets a size", async () => {
    const { term } = await translate({
      onReader: true,
      rule: { terms: "Harbor,海港", termsStyle: "font-weight: bold;" },
    });

    expect(term.textContent).toBe("海港");
    expect(term.style.fontSize).toBe("1em");
    expect(term.style.fontWeight).toBe("bold");

    document.getElementById("target").innerHTML = "The Quiet Harbor";
    const { term: sized } = await translate({
      onReader: true,
      rule: { terms: "Harbor,海港", termsStyle: "font-size: 12px;" },
    });
    expect(sized.style.fontSize).toBe("12px");
  });

  // 標出收藏單字會把書裡的字包進新的 <b>：沒寫字級的話，被標的那個字會縮小
  test("highlighting a saved word does not shrink it, unless its own style sets a size", async () => {
    const rule = { highlightWords: OPT_HIGHLIGHT_WORDS_BEFORETRANS };
    const { highlight } = await translate({
      onReader: true,
      rule: { ...rule, highlightStyle: "color: red;" },
      favWords: ["quiet"],
    });

    expect(highlight.textContent).toBe("Quiet");
    expect(highlight.style.fontSize).toBe("1em");
    expect(highlight.style.color).toBe("red");

    document.getElementById("target").innerHTML = "The Quiet Harbor";
    const { highlight: sized } = await translate({
      onReader: true,
      rule: { ...rule, highlightStyle: "font-size: 2em;" },
      favWords: ["quiet"],
    });
    expect(sized.style.fontSize).toBe("2em");
  });

  // 譯文裡不是書的標籤：服務自己加的 <b>，或編號對不上的占位標籤（原文只有 <i1>，卻回了 <i2>）
  describe("tags the service made up", () => {
    const answerWith = (trText) =>
      apiTranslate.mockResolvedValue({ trText, isSame: false });

    test("are as large as the words around them", async () => {
      answerWith("安靜的<b>海港</b>");
      const { inner } = await translate({ onReader: true });

      expect(inner.innerHTML).toBe('安靜的<b style="font-size: 1em;">海港</b>');
    });

    // 占位符用「屬性格式」時，收尾的占位標籤是沒有編號的 </i>，和服務自己寫的一樣
    test("end where the service ended them, in the attribute format too", async () => {
      answerWith("<i>哈姆雷特</i>是莎士比亞的劇作");
      const { inner } = await translate({
        onReader: true,
        api: { placetagFormat: "attribute" },
      });

      expect(inner.innerHTML).toBe(
        '<i style="font-size: 1em;">哈姆雷特</i>是莎士比亞的劇作'
      );
    });

    test("do not change the book's own tags next to them", async () => {
      document.getElementById("target").innerHTML =
        'The <i style="font-size: 1.167rem;">Quiet</i> Harbor <em>itself</em>';
      answerWith("<i2>那座</i2><i1>安靜</i1>的海港<i9>！</i9>");
      const { inner } = await translate({ onReader: true });

      // 書的標籤照抄：寫了字級的留著，沒寫的（和章節的基本字級一樣大）也不補
      const book = inner.querySelector("i");
      expect(book.textContent).toBe("安靜");
      expect(book.getAttribute("style")).toBe("font-size: 1.167rem;");
      expect(inner.querySelector("em").textContent).toBe("那座");
      expect(inner.querySelector("em").hasAttribute("style")).toBe(false);
      const unknown = [...inner.querySelectorAll("span")];
      expect(unknown.map((el) => el.textContent)).toEqual(["！"]);
      expect(unknown[0].style.fontSize).toBe("1em");
    });

    test("are left alone on other websites", async () => {
      answerWith("安靜的<b>海港</b> &amp; 碼頭");
      const { inner } = await translate({ onReader: false });

      expect(inner.innerHTML).toBe("安靜的<b>海港</b> &amp; 碼頭");
    });
  });

  // 翻譯失敗時滑鼠移到重試圖示上的說明：浮層掛在章節的 body 底下，裡面的字也會被閱讀器改大
  test("the note on the retry icon keeps its own size", async () => {
    apiTranslate.mockRejectedValue(new Error("HTTP 500"));
    await translate({ onReader: true });

    const icon = document.querySelector(`.${Translator.KISS_CLASS.retry}`);
    icon.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    jest.runOnlyPendingTimers();
    const panel = [...document.querySelectorAll("span.notranslate")].find(
      (el) => el.style.position === "fixed"
    );
    const texts = [...panel.querySelectorAll("span")];
    expect(panel.style.fontSize).toBe("12px");
    expect(texts.length).toBeGreaterThan(0);
    texts.forEach((el) => expect(el.style.fontSize).toBe("1em"));
  });

  test("other websites get no size of their own, so custom style classes keep working", async () => {
    const { wrapper, inner, term, highlight } = await translate({
      onReader: false,
      rule: {
        terms: "Harbor,海港",
        termsStyle: "font-weight: bold;",
        highlightWords: OPT_HIGHLIGHT_WORDS_BEFORETRANS,
        highlightStyle: "color: red;",
      },
      favWords: ["quiet"],
    });

    expect(wrapper.hasAttribute("style")).toBe(false);
    expect(inner.hasAttribute("style")).toBe(false);
    expect(term.getAttribute("style")).toBe("font-weight: bold;");
    expect(highlight.style.fontSize).toBe("");
  });
});
