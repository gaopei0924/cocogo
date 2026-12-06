/**
 * 沒有任何文字的內容不送翻譯：電子書的分隔線「* * *」、頁碼「— 12 —」、「(1)」、「12–15」、
 * 「2024/05/03」、只有表情符號。以前這些都會送出，白花額度，回來還多一行一樣的東西。
 * 字母、漢字、假名、韓文都算文字，「第一章」「1,234,567円」照翻。
 *
 * 一組文字序列化之後還帶著占位標籤與占位符（<a i=1>12</a>、{1}），裡面的「a」「i」不能當成文字：
 * 去掉這些之後沒有文字的一組（只有數字、行內程式碼、圖片）也不送。只有自訂術語的一組照送。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const { apiTranslate } = require("../apis");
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

const sentTexts = () => apiTranslate.mock.calls.map(([args]) => args.text);

const paragraphs = (texts) => {
  const root = document.createElement("main");
  root.id = "root";
  texts.forEach((text) => {
    const p = document.createElement("p");
    p.textContent = text;
    root.appendChild(p);
  });
  document.body.replaceChildren(root);
};

describe("Translator skips content without any letters", () => {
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

  const NO_LETTERS = [
    "* * *",
    "***",
    "＊　＊　＊",
    "· · ·",
    "— 12 —",
    "—— 12 ——",
    "(1)",
    "12–15",
    "1 / 12",
    "2024/05/03",
    "$1,200 – $1,500",
    "+886 2 1234 5678",
    "👍👍",
    "①②",
  ];

  test.each(NO_LETTERS)("%s is not sent", async (text) => {
    paragraphs([text]);

    createTranslator();
    await flushAsync();

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(
      document.querySelector(`.${Translator.KISS_CLASS.warpper}`)
    ).toBeNull();
  });

  test.each([
    "第一章",
    "一九八四",
    "1,234,567円",
    "Q&A",
    "OK",
    "제1장",
    "No. 5",
  ])("%s has letters and is still sent", async (text) => {
    paragraphs([text]);

    createTranslator();
    await flushAsync();

    expect(sentTexts()).toHaveLength(1);
  });

  test("a group made only of placeholder tags and digits is not sent, the text next to it is", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Chapter one<br><b>123</b></p></main>';

    createTranslator();
    await flushAsync();

    // 第二組序列化後是「<a i=1>123</a>」：標籤裡的字母不算文字
    expect(sentTexts()).toEqual(["Chapter one"]);
  });

  test("a group made only of inline code and digits is not sent", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target"><code>foo()</code> 12</p></main>';

    createTranslator();
    await flushAsync();

    expect(apiTranslate).not.toHaveBeenCalled();
  });

  test("a group made only of a custom term is still sent", async () => {
    document.body.innerHTML = '<main id="root"><p>GitHub</p></main>';

    createTranslator({ terms: "GitHub,吉特哈布" });
    await flushAsync();

    expect(sentTexts()).toEqual(["{1}"]);
  });
});
