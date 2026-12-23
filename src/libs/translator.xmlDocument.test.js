/**
 * 回歸測試：XHTML 的電子書章節（Kobo 網頁閱讀器把章節當成 application/xhtml+xml 載入）。
 *
 * 1. XML 文件的 tagName 是小寫。REPLACE 標籤（sup、code…）原本拿 tagName 直接比對大寫的清單，
 *    比對不到就當成一般文字送出：「1815<sup>1</sup>」的註腳編號掉了上標，譯文變成「18151」。
 * 2. 譯文要經 setElementHtml 寫回，XML 文件才不會因為 <br>、<img> 丟 SyntaxError
 *    （XML 文件本身的行為在 xmlDocument.test.js 測）。
 * 3. 「重新翻譯畫面上的段落」在 XHTML 章節裡走 #cleanupDirectTranslations 加 #processNode：
 *    把測試文件切成真的 XML 文件（tagName 小寫、innerHTML 以 XML 語法解析），
 *    這條路上用 innerHTML 寫 HTML 語法、或拿 tagName 直接比大寫，都會讓測試失敗。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true：預設回傳 undefined（一般網頁），要當章節 iframe 時在測試裡設定
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
jest.mock("./xmlDocument", () => ({
  ...jest.requireActual("./xmlDocument"),
  setElementHtml: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { createHostRelayout } = require("./hostRelayout");
const { fakeHostRelayout } = require("./hostRelayout.testUtils");
const { kissLog } = require("./log");
const { Translator } = require("./translator");
const { setElementHtml } = require("./xmlDocument");

const actualSetElementHtml = jest.requireActual("./xmlDocument").setElementHtml;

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

  // jsdom 的測試文件是 HTML 文件，而且沒有辦法用設定改成 XML 文件（Jest 27 的 docblock 不能帶 jsdom 選項）。
  // 這裡把同一份文件的解析模式切成 XML、型別改成 application/xhtml+xml，
  // 跟閱讀器用 blob: 載入的 XHTML 章節一樣：之後建立的元素 tagName 是小寫，innerHTML 以 XML 語法解析
  describe("re-translating the paragraphs on screen in an XHTML chapter", () => {
    const XHTML_NS = "http://www.w3.org/1999/xhtml";
    let documentImpl;
    let savedMode;

    beforeEach(() => {
      const implSymbol = Object.getOwnPropertySymbols(document).find(
        (symbol) => symbol.description === "impl"
      );
      documentImpl = document[implSymbol];
      savedMode = {
        parsingMode: documentImpl._parsingMode,
        contentType: documentImpl.contentType,
      };
      documentImpl._parsingMode = "xml";
      documentImpl.contentType = "application/xhtml+xml";
      // 閱讀器的章節 iframe：段落在不在目前這一頁照 #viewNodes 判斷
      createHostRelayout.mockImplementation(() => fakeHostRelayout());
    });

    afterEach(() => {
      documentImpl._parsingMode = savedMode.parsingMode;
      documentImpl.contentType = savedMode.contentType;
    });

    test("the translation is replaced, tag names still match and the HTML goes through setElementHtml", async () => {
      document.body.innerHTML = `<main xmlns="${XHTML_NS}" id="root"><p id="target">The letter was dated 1815<sup>1</sup> and sealed,<img src="seal.png" alt=""/> with red wax.</p></main>`;
      const target = document.getElementById("target");
      // 前提：這真的是 XML 文件，HTML 語法寫不進去
      expect(document.contentType).toBe("application/xhtml+xml");
      expect(target.tagName).toBe("p");
      expect(target.querySelector("sup").tagName).toBe("sup");
      expect(() => {
        document.createElement("div").innerHTML = "a<br>b";
      }).toThrow();

      let round = "舊";
      apiTranslate.mockImplementation(({ text }) =>
        Promise.resolve({ trText: `${round}譯：${text}`, isSame: false })
      );
      const translator = createTranslator({ transOnly: "true" });
      await flushAsync();
      expect(apiTranslate).toHaveBeenCalledTimes(1);
      // 上標整個換成占位符；圖片也不當成文字送出
      const firstText = requestText();
      expect(firstText).toContain("1815{1} and sealed");
      expect(firstText).not.toContain("seal.png");
      const oldInner = translationOf(target);
      expect(oldInner.textContent).toContain("舊譯：");
      expect(setElementHtml).toHaveBeenCalledTimes(1);

      round = "新";
      expect(translator.retranslateVisible()).toBe(1);
      await flushAsync();

      expect(apiTranslate).toHaveBeenCalledTimes(2);
      const [{ text, refreshCache }] = apiTranslate.mock.calls[1];
      expect(refreshCache).toBe(true);
      // 重送的文字跟第一次一樣：上標的比對沒有因為小寫的 tagName 失效
      expect(text).toBe(firstText);

      const newInner = translationOf(target);
      expect(newInner).not.toBe(oldInner);
      expect(newInner.textContent).toBe(
        "新譯：The letter was dated 18151 and sealed, with red wax."
      );
      expect(newInner.querySelector("sup")?.textContent).toBe("1");
      expect(newInner.querySelector("img")).not.toBeNull();
      expect(setElementHtml).toHaveBeenCalledTimes(2);
      expect(setElementHtml.mock.calls[1][0]).toBe(newInner);
      // 只有一份譯文；隱藏原文時原文沒有露出來
      expect(
        target.querySelectorAll(`.${Translator.KISS_CLASS.inner}`)
      ).toHaveLength(1);
      const visibleOriginal = [...target.childNodes]
        .filter(
          (node) => !node.classList?.contains(Translator.KISS_CLASS.warpper)
        )
        .map((node) => node.textContent)
        .join("")
        .trim();
      expect(visibleOriginal).toBe("");
      // 沒有任何一步丟錯（寫入失敗、比對失敗都會記到 kissLog）
      expect(kissLog).not.toHaveBeenCalled();
    });
  });
});
