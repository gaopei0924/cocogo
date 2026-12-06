/**
 * 原樣保留的內容：
 * 1. 數學公式（KaTeX、MathJax 3 的 mjx-container、MathJax 2）整個換成一個占位符、原樣放回譯文，
 *    不再一個字一個 span 拆開送出去；只有公式的區塊整塊不送。內建清單，不靠使用者存著的 keepSelector。
 *    「掃描全部節點」時不套用。
 * 2. 整個區塊只有一段程式碼、按鍵、程式輸出、變數或 MathML 公式（code、kbd、samp、var、math）時不送去翻譯；
 *    段落裡夾著的照舊整段送、換成占位符。只有 <cite> 或連結的段落照舊要翻（不看 keepSelector）。
 * 3. XHTML 的電子書章節（tagName 是小寫）一樣。
 * 公式的 DOM 照 KaTeX 與 MathJax 3（CHTML 輸出加 assistive MathML）產生的結構縮寫。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { DEFAULT_KEEP_SELECTOR } = require("../config/rules");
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
      hasRichText: "true",
      keepSelector: DEFAULT_KEEP_SELECTOR,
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

const MATHML_NS = "http://www.w3.org/1998/Math/MathML";

const requestedTexts = () => apiTranslate.mock.calls.map(([args]) => args.text);
const wrappersIn = (el) =>
  el.querySelectorAll(`.${Translator.KISS_CLASS.warpper}`);
const byId = (id) => document.getElementById(id);

// KaTeX：看不到的 MathML（螢幕閱讀器用）加上一個字一個 span 的畫面版本
const KATEX =
  '<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><mi>x</mi><mo>=</mo><mn>1</mn></mrow><annotation encoding="application/x-tex">x=1</annotation></semantics></math></span>' +
  '<span class="katex-html" aria-hidden="true"><span class="base"><span class="strut" style="height:0.43em;"></span><span class="mord mathnormal">x</span><span class="mrel">=</span></span><span class="base"><span class="mord">1</span></span></span></span>';

// MathJax 3 的 CHTML 輸出：字形由 CSS 畫，沒有文字；文字在 assistive MathML 裡
const MATHJAX3 =
  '<mjx-container class="MathJax" jax="CHTML"><mjx-math class="MJX-TEX" aria-hidden="true"><mjx-mi class="mjx-i"><mjx-c class="mjx-c1D466 TEX-I"></mjx-c></mjx-mi></mjx-math>' +
  '<mjx-assistive-mml unselectable="on" display="inline"><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>y</mi></math></mjx-assistive-mml></mjx-container>';

describe("Translator verbatim content", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    // 原樣回傳請求文字，占位符會被還原成原本的節點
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

  describe("math formulas", () => {
    test("an inline KaTeX formula is one placeholder and comes back intact", async () => {
      document.body.innerHTML = `<main id="root"><p id="target">Let ${KATEX} be the starting value.</p></main>`;

      createTranslator();
      await flushAsync();

      // 只有一個占位符，沒有每個字各一組的占位標籤
      expect(requestedTexts()).toEqual(["Let {1} be the starting value."]);
      const [wrapper] = wrappersIn(byId("target"));
      const copy = wrapper.querySelector(".katex");
      expect(copy).not.toBeNull();
      // 畫面版本整個原樣放回（譯文副本會經過 DOMPurify，MathML 裡它不認得的標籤另外處理，這裡不看）
      expect(copy.querySelector(".katex-html").innerHTML).toBe(
        byId("target").querySelector(".katex-html").innerHTML
      );
    });

    test("a block that holds only a display formula is not sent", async () => {
      document.body.innerHTML = `<main id="root"><p id="intro">The value is defined below.</p><p id="target"><span class="katex-display">${KATEX}</span></p></main>`;

      createTranslator();
      await flushAsync();

      expect(requestedTexts()).toEqual(["The value is defined below."]);
      expect(wrappersIn(byId("target"))).toHaveLength(0);
    });

    test("MathJax 3: an inline mjx-container is one placeholder, a lone one is not sent", async () => {
      document.body.innerHTML = `<main id="root"><p id="inline">The height ${MATHJAX3} keeps growing every year.</p><div id="alone">${MATHJAX3}</div></main>`;

      createTranslator();
      await flushAsync();

      expect(requestedTexts()).toEqual([
        "The height {1} keeps growing every year.",
      ]);
      expect(wrappersIn(byId("alone"))).toHaveLength(0);
      // 譯文副本會經過 DOMPurify：mjx-* 自訂標籤被拿掉，MathML 留著（Chrome 會直接畫出公式）
      const [wrapper] = wrappersIn(byId("inline"));
      expect(wrapper.querySelector("math")?.textContent).toBe("y");
    });

    test("MathJax 2 output (.MathJax) is kept the same way", async () => {
      document.body.innerHTML =
        '<main id="root"><p id="target">Take <span class="MathJax" id="MathJax-Element-1-Frame"><span class="math"><span class="mrow"><span class="mi">z</span></span></span></span> as the unknown value.</p></main>';

      createTranslator({ keepSelector: "code" });
      await flushAsync();

      expect(requestedTexts()).toEqual(["Take {1} as the unknown value."]);
    });

    // 規則的 keepSelector 寫錯（丟 SyntaxError）時照舊記錄、不中斷，內建的公式清單照樣有效
    test("an invalid keepSelector does not stop the built-in list", async () => {
      document.body.innerHTML = `<main id="root"><p id="target">Let ${KATEX} be the starting value.</p></main>`;

      createTranslator({ keepSelector: "code, :::not-a-selector" });
      await flushAsync();

      expect(requestedTexts()).toEqual(["Let {1} be the starting value."]);
    });

    // 「掃描全部節點」是使用者要全部都翻：內建清單不套用
    test("scanAll turns the built-in list off", async () => {
      // 只放畫面版本：jsdom 對 MathML 元素算不出 getComputedStyle，「掃描全部節點」會去量它
      const visualOnly = KATEX.replace(
        /<span class="katex-mathml">.*?<\/math><\/span>/,
        ""
      );
      expect(visualOnly).not.toContain("<math");
      document.body.innerHTML = `<main id="root"><p id="target">Let ${visualOnly} be the starting value.</p></main>`;

      createTranslator({ scanAll: "true" });
      await flushAsync();

      const joined = requestedTexts().join("\n");
      expect(joined).toContain("Let");
      expect(joined).not.toContain("Let {1} be the starting value.");
    });
  });

  describe("blocks that hold only one verbatim element", () => {
    test("a list item that is only a command is not sent and nothing is inserted into the code", async () => {
      document.body.innerHTML =
        '<main id="root"><ul><li id="cmd"><code>npm install</code></li><li id="text">Install the dependencies first</li></ul></main>';

      createTranslator();
      await flushAsync();

      expect(requestedTexts()).toEqual(["Install the dependencies first"]);
      expect(wrappersIn(byId("cmd"))).toHaveLength(0);
      expect(byId("cmd").querySelector("code").textContent).toBe("npm install");
    });

    test("kbd, samp, var and MathML alone in a cell or block are not sent", async () => {
      document.body.innerHTML = `<main id="root"><table><tbody>
        <tr><td id="k"><kbd>Ctrl Shift</kbd></td><td id="d1">Opens the command menu</td></tr>
        <tr><td id="s"><samp>Build finished</samp></td><td id="v"><var>total amount</var></td></tr>
        </tbody></table>
        <div id="m"><math><mi>area</mi></math></div>
        <div id="mixed"><samp>Server started on port</samp><p id="after">Now open the page in a browser</p></div></main>`;

      createTranslator();
      await flushAsync();

      expect(requestedTexts().sort()).toEqual([
        "Now open the page in a browser",
        "Opens the command menu",
      ]);
      ["k", "s", "v", "m"].forEach((id) =>
        expect([id, wrappersIn(byId(id)).length]).toEqual([id, 0])
      );
      expect(byId("mixed").querySelector("samp").textContent).toBe(
        "Server started on port"
      );
    });

    test("code inside a sentence is still sent with the sentence as a placeholder", async () => {
      document.body.innerHTML =
        '<main id="root"><p id="target">Run <code>npm install</code> before you start.</p></main>';

      createTranslator();
      await flushAsync();

      expect(requestedTexts()).toEqual(["Run {1} before you start."]);
      expect(
        wrappersIn(byId("target"))[0].querySelector("code").textContent
      ).toBe("npm install");
    });

    test("a block with only kept elements and spaces is not sent", async () => {
      document.body.innerHTML =
        '<main id="root"><p id="target"><code>npm</code> <code>install</code></p></main>';

      createTranslator();
      await flushAsync();

      expect(apiTranslate).not.toHaveBeenCalled();
      expect(wrappersIn(byId("target"))).toHaveLength(0);
    });

    // keepSelector 裡的 cite 不算：只有書名或連結的段落照舊要翻
    test("a paragraph that is only a <cite> or a link is still translated", async () => {
      document.body.innerHTML =
        '<main id="root"><p id="cite"><cite>The Quiet Harbor</cite></p><p id="link"><a href="#guide">Read the visitor guide</a></p></main>';

      createTranslator();
      await flushAsync();

      expect(requestedTexts().sort()).toEqual([
        "Read the visitor guide",
        "The Quiet Harbor",
      ]);
    });

    // XHTML 的電子書章節：tagName 是小寫。jsdom 的測試文件是 HTML 文件，
    // 不屬於 HTML 命名空間的元素不會被轉大寫，用它重現 XML 文件裡小寫的 tagName
    test("works with lowercase tag names (XHTML chapters)", async () => {
      document.body.innerHTML =
        '<main id="root"><ul><li id="cmd"></li><li id="text">Install the dependencies first</li></ul></main>';
      const code = document.createElementNS(null, "code");
      code.textContent = "npm install";
      expect(code.tagName).toBe("code");
      byId("cmd").appendChild(code);

      createTranslator();
      await flushAsync();

      expect(requestedTexts()).toEqual(["Install the dependencies first"]);
      expect(wrappersIn(byId("cmd"))).toHaveLength(0);
    });

    // 有些 EPUB 轉檔工具輸出加了前綴的 MathML：tagName 是 "m:math"，要看 localName
    test("a namespace-prefixed MathML formula alone is not sent", async () => {
      document.body.innerHTML =
        '<main id="root"><p id="eq"></p><p id="text">The answer follows from the equation</p></main>';
      const math = document.createElementNS(MATHML_NS, "m:math");
      const mi = document.createElementNS(MATHML_NS, "m:mi");
      mi.textContent = "x";
      math.appendChild(mi);
      expect(math.tagName).toBe("m:math");
      byId("eq").appendChild(math);

      createTranslator();
      await flushAsync();

      expect(requestedTexts()).toEqual([
        "The answer follows from the equation",
      ]);
      expect(wrappersIn(byId("eq"))).toHaveLength(0);
    });

    // 「掃描全部節點」是使用者要全部都翻：只有程式碼的區塊照舊送出
    test("scanAll still sends a lone code block", async () => {
      document.body.innerHTML =
        '<main id="root"><ul><li id="cmd"><code>npm install</code></li></ul></main>';

      createTranslator({ scanAll: "true" });
      await flushAsync();

      expect(requestedTexts()).toEqual(["npm install"]);
    });
  });

  // 用選擇器挑段落的規則（autoScan "false"，例如 Kobo 的電子書章節）也一樣：
  // 只有一段原樣內容的段落不送，有自己文字的段落、只有書名的段落照舊要翻
  describe("rules that pick paragraphs by selector", () => {
    const selectorRule = {
      autoScan: "false",
      selector: "p, li",
      // Kobo 規則的 keepSelector 沒有 math
      keepSelector: "code, cite",
    };

    // XHTML 的章節：標籤名稱是小寫（見上方 "works with lowercase tag names"）
    const appendNs = (parent, ns, tag, text) => {
      const el = document.createElementNS(ns, tag);
      if (text) el.textContent = text;
      parent.appendChild(el);
      return el;
    };

    test("a paragraph that is only MathML or a key is not sent", async () => {
      document.body.innerHTML =
        '<main id="root"><p id="eq"></p><p id="key"><span id="wrap"></span></p><p id="text">Press the key to turn the page</p></main>';
      const math = appendNs(byId("eq"), MATHML_NS, "math");
      appendNs(math, MATHML_NS, "mi", "x");
      appendNs(math, MATHML_NS, "mo", "=");
      appendNs(math, MATHML_NS, "mn", "1");
      appendNs(byId("wrap"), null, "kbd", "Ctrl");

      createTranslator(selectorRule);
      await flushAsync();

      expect(requestedTexts()).toEqual(["Press the key to turn the page"]);
      expect(wrappersIn(byId("eq"))).toHaveLength(0);
      expect(wrappersIn(byId("key"))).toHaveLength(0);
    });

    // 規則的 keepSelector 不拿來略過：keepSelector 沒有的 <cite> 只有它的段落照舊要翻
    test("code inside a sentence and a cite-only paragraph are still sent", async () => {
      document.body.innerHTML =
        '<main id="root"><p id="sentence">Run <code>make</code> to build the book.</p><p id="cite"><cite>The Quiet Harbor</cite></p></main>';

      createTranslator({ ...selectorRule, keepSelector: "code" });
      await flushAsync();

      const texts = requestedTexts().sort();
      expect(texts).toHaveLength(2);
      expect(texts[0]).toContain("The Quiet Harbor");
      expect(texts[1]).toBe("Run {1} to build the book.");
    });
  });
});
