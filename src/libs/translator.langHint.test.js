/**
 * 只有漢字的日文短詞（「歴史」「概要」）被瀏覽器的語言偵測猜成中文：譯文語言是中文時，
 * 整段被當成「已經是中文」跳過，日文網頁、日文電子書的短標題、表格儲存格都不翻。
 *
 * 修法：偵測結果是中文時，看段落所在位置標示的語言（往上找最近的 xml:lang 或 lang，
 * XHTML 的電子書章節用 xml:lang）。標示日文的照日文送出；沒有標示、標示中文或其他語言
 * （很多中文網站的範本寫著 lang="en"）的照舊跳過，中文網頁不會把中文送去翻成中文。
 * 偵測用的文字也不含段落裡行內的 <style>、<script>。
 *
 * 另外一半（日文維基百科的側欄目錄整塊在 <nav> 裡、被全域的忽略清單略過）見最後一組。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// 瀏覽器內建的語言偵測（chrome.i18n.detectLanguage）換成可控制的假函式，其餘照舊
jest.mock("./browser", () => ({
  ...jest.requireActual("./browser"),
  browser: { i18n: { detectLanguage: jest.fn() } },
}));
// 🔒 懸停翻譯只認真實的滑鼠移動；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實操作
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const { browser } = require("./browser");
const { Translator } = require("./translator");
const {
  BUILTIN_RULES,
  GLOBLA_RULE,
  OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
} = require("../config");

const XML_NS = "http://www.w3.org/XML/1998/namespace";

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
      fromLang: "auto",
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

// 瀏覽器對短文字的典型回答：不可靠、最可能是中文
const unreliableChinese = () =>
  browser.i18n.detectLanguage.mockResolvedValue({
    isReliable: false,
    languages: [{ language: "zh" }],
  });

const sentTexts = () => apiTranslate.mock.calls.map(([args]) => args.text);
const fromLangOf = (text) =>
  apiTranslate.mock.calls.find(([args]) => args.text === text)?.[0].fromLang;
const translationOf = (host) =>
  host.querySelector(`:scope > .${Translator.KISS_CLASS.warpper}`);

describe("Translator uses the declared language when detection guesses Chinese", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.documentElement.removeAttribute("lang");
    document.documentElement.removeAttributeNS(XML_NS, "lang");
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯：${text}`, isSame: false })
    );
    unreliableChinese();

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
    document.documentElement.removeAttribute("lang");
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test("a page declared Japanese: a Han-only heading is sent as Japanese and shown", async () => {
    document.documentElement.lang = "ja";
    document.body.innerHTML =
      '<main id="root"><p id="history">歴史</p><p id="outline">概要</p></main>';

    createTranslator();
    await flushAsync();

    expect(sentTexts()).toEqual(expect.arrayContaining(["歴史", "概要"]));
    expect(fromLangOf("歴史")).toBe("ja");
    expect(fromLangOf("概要")).toBe("ja");
    expect(translationOf(document.getElementById("history"))).not.toBeNull();
  });

  test("a page without any declaration: the same heading is still skipped as Chinese", async () => {
    document.body.innerHTML = '<main id="root"><p id="history">歴史</p></main>';

    createTranslator();
    await flushAsync();

    expect(browser.i18n.detectLanguage).toHaveBeenCalledWith("歴史");
    expect(apiTranslate).not.toHaveBeenCalled();
  });

  test.each(["zh-TW", "zh-Hant", "en", "ko"])(
    "a page declared %s keeps skipping Han-only text (Chinese pages do not send Chinese)",
    async (lang) => {
      document.documentElement.lang = lang;
      document.body.innerHTML =
        '<main id="root"><p>歴史</p><p>關於我們</p></main>';

      createTranslator();
      await flushAsync();

      expect(apiTranslate).not.toHaveBeenCalled();
    }
  );

  test("a Chinese page declared en with a Japanese title in a headline sends nothing", async () => {
    // 中文標題裡夾一個日文作品名：假名夠多，但標示的是其他語言，照舊跳過
    document.documentElement.lang = "en";
    document.body.innerHTML =
      '<main id="root"><p>ドラえもん 大雄的新恐龍</p><p>[閒聊] ウマ娘 新角色</p></main>';

    createTranslator();
    await flushAsync();

    expect(apiTranslate).not.toHaveBeenCalled();
  });

  test("when the target is Japanese, a short Chinese quote on a Japanese page is still sent", async () => {
    // 改判只為了救回譯文是中文時被跳過的段落；譯文是日文時不改判，否則中文短句反而被當成日文跳過
    document.documentElement.lang = "ja";
    document.body.innerHTML = '<main id="root"><p id="quote">你好吗</p></main>';

    createTranslator({ toLang: "ja" });
    await flushAsync();

    expect(sentTexts()).toEqual(["你好吗"]);
    expect(fromLangOf("你好吗")).toBe("zh-CN");
  });

  test("the nearest declaration wins over the page's", async () => {
    document.documentElement.lang = "ja";
    document.body.innerHTML =
      '<main id="root"><div lang="zh-TW"><p id="quote">關於我們</p></div><p id="own">歴史</p></main>';

    createTranslator();
    await flushAsync();

    expect(sentTexts()).toEqual(["歴史"]);
  });

  test("a Japanese section on a Chinese page is sent as Japanese", async () => {
    document.documentElement.lang = "zh-TW";
    document.body.innerHTML =
      '<main id="root"><p>關於我們</p><section lang="ja-JP"><p>目次</p></section></main>';

    createTranslator();
    await flushAsync();

    expect(sentTexts()).toEqual(["目次"]);
    expect(fromLangOf("目次")).toBe("ja");
  });

  test("an empty lang attribute means unknown: it stops the search and the text stays skipped", async () => {
    document.documentElement.lang = "ja";
    document.body.innerHTML =
      '<main id="root"><div lang=""><p>歴史</p></div></main>';

    createTranslator();
    await flushAsync();

    expect(apiTranslate).not.toHaveBeenCalled();
  });

  test("XHTML book chapters: xml:lang on an ancestor counts, and wins over lang on the same element", async () => {
    document.body.innerHTML =
      '<main id="root"><section id="chapter"><h2>第一章</h2><p id="target">歴史</p></section></main>';
    const chapter = document.getElementById("chapter");
    // XML 文件解析出來的 xml:lang 是 XML 命名空間的屬性
    chapter.setAttributeNS(XML_NS, "xml:lang", "ja");
    chapter.setAttribute("lang", "zh");

    createTranslator({ selector: "p, h2" });
    await flushAsync();

    expect(sentTexts()).toEqual(expect.arrayContaining(["第一章", "歴史"]));
    expect(fromLangOf("歴史")).toBe("ja");
  });

  test("long Han-only text is left to the detector even on a Japanese page", async () => {
    document.documentElement.lang = "ja";
    // 二十五個漢字：多半真的是中文（日文書裡引用的漢文、標錯語言的中文網頁）
    document.body.innerHTML =
      '<main id="root"><p>這是一段完全沒有假名而且超過二十個漢字的中文句子內容</p></main>';

    createTranslator();
    await flushAsync();

    expect(apiTranslate).not.toHaveBeenCalled();
  });

  test("inline <style> inside the paragraph does not reach the detector", async () => {
    document.documentElement.lang = "ja";
    document.body.innerHTML =
      '<main id="root"><p id="cell"><style>.mw-parser-output .x{color:red}</style>歴史</p></main>';

    createTranslator();
    await flushAsync();

    expect(browser.i18n.detectLanguage).toHaveBeenCalledWith("歴史");
    expect(sentTexts()).toEqual(["歴史"]);
  });

  test("the hover bubble uses the same declaration", async () => {
    document.documentElement.lang = "ja";
    document.body.innerHTML = '<main id="root"><p id="target">歴史</p></main>';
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
    document.getElementById("target").dispatchEvent(event);
    jest.advanceTimersByTime(100);
    await Promise.resolve();
    translator.toggleHoverNode();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0]).toEqual(
      expect.objectContaining({ text: "歴史", fromLang: "ja" })
    );
    expect(
      document.querySelector(`.${Translator.KISS_CLASS.hoverBubble}`)
        .textContent
    ).toBe("譯：歴史");
    translator.stop();
  });
});

// 日文維基百科（Vector 2022 外觀）的側欄目錄：整塊在 <nav id="mw-panel-toc"> 裡
describe("Wikipedia sidebar table of contents in other languages", () => {
  const WIKI_RULE = BUILTIN_RULES.find(
    ({ pattern }) => pattern === "https://*.wikipedia.org/"
  );
  const TOC = `<main id="root"><nav id="mw-panel-toc"><ul>
    <li class="vector-toc-list-item"><a class="vector-toc-link" href="#a"><div class="vector-toc-text"><span class="vector-toc-numb">1</span> <span id="approach">アプローチ</span></div></a></li>
    <li class="vector-toc-list-item"><a class="vector-toc-link" href="#h"><div class="vector-toc-text"><span class="vector-toc-numb">2</span> <span id="history">歴史</span></div></a></li>
  </ul></nav><p id="body">本文の段落です。</p></main>`;

  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.documentElement.lang = "ja";
    document.body.innerHTML = TOC;
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯：${text}`, isSame: false })
    );
    // 片假名、帶假名的句子瀏覽器認得出是日文；只有漢字的短詞猜成中文
    browser.i18n.detectLanguage.mockImplementation((text) =>
      Promise.resolve(
        /[ぁ-ヺ]/.test(text)
          ? { isReliable: true, languages: [{ language: "ja" }] }
          : { isReliable: false, languages: [{ language: "zh" }] }
      )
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
    document.documentElement.removeAttribute("lang");
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  // 全域規則的預設值（自動掃描、預設選擇器），只換忽略清單
  const wikiTranslator = (ignoreSelector) =>
    createTranslator({
      selector: GLOBLA_RULE.selector,
      autoScan: "true",
      ignoreSelector,
    });

  test("the test rule is the built-in one and has no nav", () => {
    expect(WIKI_RULE).toBeDefined();
    expect(WIKI_RULE.ignoreSelector).not.toMatch(/(^|,)\s*nav\s*(,|$)/);
    expect(GLOBLA_RULE.ignoreSelector).toMatch(/(^|,)\s*nav\s*(,|$)/);
  });

  test("with the global ignore list (no Wikipedia rule) the ToC is skipped, as before", async () => {
    wikiTranslator(GLOBLA_RULE.ignoreSelector);
    await flushAsync();

    expect(sentTexts()).toEqual(["本文の段落です。"]);
  });

  test("with the Wikipedia rule the ToC entries are translated, Han-only ones too", async () => {
    wikiTranslator(WIKI_RULE.ignoreSelector);
    await flushAsync();

    const texts = sentTexts().join("\n");
    expect(texts).toContain("アプローチ");
    expect(texts).toContain("歴史");
    expect(texts).toContain("本文の段落です。");
    // 只有數字的目錄編號不送
    expect(sentTexts()).not.toContain("1");
    expect(sentTexts()).not.toContain("2");
  });
});
