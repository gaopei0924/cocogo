/**
 * 回歸測試：XHTML 的電子書章節（Kobo 網頁閱讀器把章節當成 application/xhtml+xml 載入）。
 *
 * 1. XML 文件的 tagName 是小寫。REPLACE 標籤（sup、code…）原本拿 tagName 直接比對大寫的清單，
 *    比對不到就當成一般文字送出：「1815<sup>1</sup>」的註腳編號掉了上標，譯文變成「18151」。
 * 2. 譯文要經 setElementHtml 寫回，XML 文件才不會因為 <br>、<img> 丟 SyntaxError
 *    （XML 文件本身的行為在 xmlDocument.test.js 測）。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./xmlDocument", () => ({
  ...jest.requireActual("./xmlDocument"),
  setElementHtml: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { Translator } = require("./translator");
const { setElementHtml } = require("./xmlDocument");

const actualSetElementHtml = jest.requireActual("./xmlDocument").setElementHtml;

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = () =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "false",
      selector: "p",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      hasRichText: "true",
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [],
    },
  });

const requestText = () => apiTranslate.mock.calls[0][0].text;

const translationOf = (host) =>
  host.querySelector(`.${Translator.KISS_CLASS.inner}`);

describe("Translator in XHTML book chapters", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    // 原樣回傳請求文字，占位符會被還原成原本的標籤
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯：${text}`, isSame: false })
    );
    // 只記錄呼叫，實際寫入照原本的實作（CRA 的 resetMocks 會在每個測試前清掉實作）
    setElementHtml.mockImplementation(actualSetElementHtml);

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

  test("a footnote marker keeps its <sup> when tagName is lowercase", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">The letter was dated 1815 and sealed.</p></main>';
    const target = document.getElementById("target");
    // jsdom 的測試文件是 HTML 文件，HTML 元素的 tagName 一律大寫。
    // 不屬於 HTML 命名空間的元素不會被轉大寫，用它重現 XML 文件裡小寫的 tagName
    const sup = document.createElementNS(null, "sup");
    sup.textContent = "1";
    expect(sup.tagName).toBe("sup");
    const textNode = target.firstChild;
    target.insertBefore(
      sup,
      textNode.splitText("The letter was dated 1815".length)
    );

    createTranslator();
    await flushAsync();

    // 上標整個換成 {1}，不把編號當成內文送去翻譯
    expect(requestText()).toBe("The letter was dated 1815{1} and sealed.");
    const translation = translationOf(target);
    expect(translation.querySelector("sup").textContent).toBe("1");
    expect(translation.textContent).toBe(
      "譯：The letter was dated 18151 and sealed."
    );
  });

  test("the translation is written through setElementHtml", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">First line of the poem,<img src="a.png"> with a picture.</p></main>';
    const target = document.getElementById("target");

    createTranslator();
    await flushAsync();

    const translation = translationOf(target);
    expect(setElementHtml).toHaveBeenCalledTimes(1);
    expect(setElementHtml.mock.calls[0][0]).toBe(translation);
    expect(translation.querySelector("img")).not.toBeNull();
  });
});
