/**
 * 🔒 回歸測試：翻譯服務在譯文裡夾帶的圖片、影音、樣式不能寫進網頁。
 *
 * 瀏覽器一看到就會去那個網址抓檔案，附上使用者在那裡的 Cookie；隱私權政策寫的是只連到列出的對象、而且不附 Cookie。
 * 規則裡的「專業術語」也一樣：規則清單可以訂閱別人的。
 * 網頁自己的圖片、連結和樣式是占位符換回來的，要照舊留在譯文裡。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./readerPage", () => ({
  ...jest.requireActual("./readerPage"),
  isReaderSite: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { isReaderSite } = require("./readerPage");
const { kissLog } = require("./log");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const openAi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-service-html",
};

const PICTURE = "https://pics.example.test/pixel.png?q=secret";
// 服務在譯文後面多加的東西：三種都通得過 DOMPurify 的預設設定
const EXTRAS = `<img src="${PICTURE}"><b style="background:url(${PICTURE})">！</b><video poster="${PICTURE}"></video>`;

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

describe("pictures and styles a service adds to its translation", () => {
  const originalDOMParser = global.DOMParser;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    isReaderSite.mockReturnValue(false);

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
    global.DOMParser = originalDOMParser;
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  // reply 收到送出去的文字，回傳服務的譯文
  const translate = async (html, reply, api = {}, rule = {}) => {
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: reply(text), isSame: false })
    );
    document.body.innerHTML = `<main id="root"><p id="target">${html}</p></main>`;
    // eslint-disable-next-line no-new
    new Translator({
      rule: {
        transOpen: "true",
        rootsSelector: "#root",
        fromLang: "en",
        toLang: "zh-TW",
        autoScan: "false",
        selector: "p",
        hasRichText: "true",
        hasShadowroot: "false",
        scanAll: "false",
        transTitle: "false",
        apiSlug: openAi.apiSlug,
        ...rule,
      },
      setting: {
        uiLang: "en",
        transInterval: 0,
        rootMargin: 0,
        minLength: 0,
        mouseHoverSetting: {},
        customStyles: [],
        transApis: [{ ...openAi, ...api }],
      },
    });
    await flushAsync();
    return document.querySelector(`#target .${Translator.KISS_CLASS.inner}`);
  };

  const expectNothingFromTheService = (inner) => {
    expect(inner).not.toBeNull();
    expect(inner.innerHTML).not.toContain("pics.example.test");
    expect(inner.querySelector("video, [poster]")).toBeNull();
  };

  test("are left out of a plain paragraph", async () => {
    const inner = await translate(
      "The harbor was quiet that morning.",
      () => `那天早上港口很<b>安靜</b>。${EXTRAS}`
    );

    expectNothingFromTheService(inner);
    // 文字格式照舊
    expect(inner.innerHTML).toBe("那天早上港口很<b>安靜</b>。<b>！</b>");
  });

  test("are left out, while the page's own link, style and picture come back", async () => {
    const inner = await translate(
      'See <a href="/map" class="ref" style="color: red;">the map</a> and <img src="https://page.test/map.png" alt="map"> below.',
      (text) => `譯：${text}${EXTRAS}`
    );

    expectNothingFromTheService(inner);
    const link = inner.querySelector("a");
    expect(link.getAttribute("href")).toBe("/map");
    expect(link.className).toBe("ref");
    expect(link.style.color).toBe("red");
    expect(link.textContent).toBe("the map");
    const pictures = [...inner.querySelectorAll("img")];
    expect(pictures.map((img) => img.getAttribute("src"))).toEqual([
      "https://page.test/map.png",
    ]);
  });

  test.each(["compact", "attribute"])(
    "are left out inside the page's own tags too (%s placeholders)",
    async (placetagFormat) => {
      const inner = await translate(
        'Read <a href="/map">the map</a> first.',
        (text) => `譯：${text.replace("the map", `地圖${EXTRAS}`)}`,
        { placetagFormat }
      );

      expectNothingFromTheService(inner);
      expect(inner.querySelector("a").getAttribute("href")).toBe("/map");
      expect(inner.querySelector("a").textContent).toBe("地圖！");
    }
  );

  test("are left out on a reader's site as well", async () => {
    isReaderSite.mockReturnValue(true);
    const inner = await translate(
      "The Quiet Harbor",
      () => `安靜的<b>海港</b>${EXTRAS}`
    );

    expectNothingFromTheService(inner);
    expect(inner.querySelector("b").textContent).toBe("海港");
    expect(inner.querySelector("b").style.fontSize).toBe("1em");
  });

  // 網頁上的屬性原封不動：少跳脫一次 &，說明文字裡的「&lt;」就會變成「<」
  test("the page's own attributes come back exactly as they were", async () => {
    const inner = await translate(
      'Read <a href="/map?a=1&amp;amp=2" title="R&amp;amp;D &amp;lt;T&amp;gt; &quot;x&quot;">the map</a> first.',
      (text) => `譯：${text}`
    );
    const link = inner.querySelector("a");
    expect(link.getAttribute("href")).toBe("/map?a=1&amp=2");
    expect(link.title).toBe('R&amp;D &lt;T&gt; "x"');
  });

  // 解析不了譯文時改用原始文字接著換回占位符，那條路也要清理過
  test("are left out when the translation can't be parsed", async () => {
    global.DOMParser = class {
      parseFromString() {
        throw new Error("parse failed");
      }
    };
    const inner = await translate(
      'See <a href="/map">the map</a> and <img src="https://page.test/map.png"> below.',
      (text) => `譯：${text}${EXTRAS}`
    );

    expect(kissLog).toHaveBeenCalledWith(
      "DOMParser restore failed, fallback to raw",
      expect.any(Error)
    );
    expectNothingFromTheService(inner);
    expect(inner.textContent).toContain("譯：See the map and");
    expect(inner.querySelector("img").getAttribute("src")).toBe(
      "https://page.test/map.png"
    );
  });

  // 教人寫 HTML 的網頁：畫面上的 <img …> 是文字，送出去是跳脫過的，有的模型會把它還原成真的標籤
  test("a tag shown as text on the page is not turned into a picture", async () => {
    const inner = await translate(
      `Write &lt;img src="${PICTURE}"&gt; to show a picture.`,
      () => `寫 <img src="${PICTURE}"> 就能顯示圖片。`
    );
    expectNothingFromTheService(inner);

    const kept = await translate(
      `Write &lt;img src="${PICTURE}"&gt; to show a picture.`,
      () => `寫 &lt;img src="${PICTURE}"&gt; 就能顯示圖片。`
    );
    expect(kept.querySelector("img")).toBeNull();
    expect(kept.textContent).toBe(`寫 <img src="${PICTURE}"> 就能顯示圖片。`);
  });

  // 模型把「<title>」還原成真的標籤時，後面整句話都會被當成標題的內容：以前就整段不見
  test("the rest of the sentence survives a tag name the model un-escaped", async () => {
    const inner = await translate(
      'The &lt;title&gt; element names the page, see <a href="/map">the map</a>.',
      (text) =>
        text
          .replace("The &lt;title&gt; element", "<title> 元素")
          .replace("the map", "地圖")
    );
    expect(inner.textContent).toBe("<title> 元素 names the page, see 地圖.");
    expect(inner.querySelector("a").getAttribute("href")).toBe("/map");
  });

  // 記號 data-kiss-restore 是 Cocogo 自己寫的。服務照著寫一個，把圖片藏在裡面，
  // 換回 {1} 時引號會提早結束，藏的東西就變成真的標籤
  test.each([
    ["main path", false],
    ["fallback path", true],
  ])("a forged restore mark brings nothing back (%s)", async (name, broken) => {
    if (broken) {
      global.DOMParser = class {
        parseFromString() {
          throw new Error("parse failed");
        }
      };
    }
    const inner = await translate(
      'Run <code class="c">make x</code> before the trip.',
      () => `<b data-kiss-restore='{1}<img src="${PICTURE}">'>先</b>跑 {1}。`,
      {},
      { keepSelector: "code" }
    );
    expect(inner.innerHTML).not.toContain("pics.example.test");
    expect(inner.querySelector("img")).toBeNull();
    expect(inner.querySelector("code.c").textContent).toBe("make x");
    expect(inner.textContent).toBe("先跑 make x。");
  });

  // 拿掉圖片之後什麼都不剩：和沒有收到譯文一樣，原文留著（「隱藏原文」時也是），旁邊畫重試圖示。
  // 圖示怎麼重送見 translator.retranslate.test.js
  test.each([
    ["only a picture", `<img src="${PICTURE}">`],
    ["only a script", "<script>alert(1)</script>"],
    ["only spaces", "<p>&nbsp;</p>\n<br>"],
  ])(
    "a reply with %s leaves the original and a retry icon",
    async (name, reply) => {
      for (const transOnly of ["false", "true"]) {
        const inner = await translate(
          "The harbor was quiet that morning.",
          () => reply,
          {},
          { transOnly }
        );
        expectNothingFromTheService(inner);
        expect(
          inner.querySelector(`.${Translator.KISS_CLASS.retry}`)
        ).not.toBeNull();
        expect(document.getElementById("target").textContent.trim()).toBe(
          "The harbor was quiet that morning."
        );
      }
    }
  );

  describe("the terms of a rule", () => {
    const TEXT = "The harbor was quiet that morning.";
    const withRule = (rule, html = TEXT) =>
      translate(html, (text) => `譯：${text}`, {}, rule);
    const expectOnlyText = (inner) => {
      expect(inner).not.toBeNull();
      expect(inner.querySelector("img, video, svg, style")).toBeNull();
      inner.querySelectorAll("*").forEach((node) => {
        expect(node.getAttribute("src")).toBeNull();
        expect(node.style.background).toBe("");
        expect(node.style.backgroundImage).toBe("");
      });
    };

    test("still replace the word and keep their style", async () => {
      const inner = await withRule({
        terms: "harbor,海港;quiet,",
        termsStyle: 'color: red; font-family: "Noto Sans"',
      });
      expect(inner.textContent).toBe("譯：The 海港 was quiet that morning.");
      const [term, kept] = inner.querySelectorAll(
        `.${Translator.KISS_CLASS.term}`
      );
      expect(term.textContent).toBe("海港");
      expect(term.style.color).toBe("red");
      expect(term.style.fontFamily).toBe('"Noto Sans"');
      expect(kept.textContent).toBe("quiet");
    });

    test("are shown as text, also when they contain a tag", async () => {
      const inner = await withRule({
        terms: `harbor,<img src="${PICTURE}">`,
        termsStyle: "",
      });
      expectOnlyText(inner);
      expect(inner.textContent).toBe(
        `譯：The <img src="${PICTURE}"> was quiet that morning.`
      );
    });

    // 引號不收尾的寫法會把後面的譯文一起當成網址送出去
    test("can't swallow the rest of the paragraph into an address", async () => {
      const inner = await withRule({
        terms: 'harbor,<img src="https://pics.example.test/leak?q=',
        termsStyle: "",
      });
      expectOnlyText(inner);
      expect(inner.textContent).toBe(
        '譯：The <img src="https://pics.example.test/leak?q= was quiet that morning.'
      );
    });

    test.each([
      ["a tag", `color:red"><img src="${PICTURE}"><i style="`],
      ["an entity", `background:&#117;rl(${PICTURE})`],
      ["an attribute", `color:red" background="${PICTURE}`],
    ])("can't bring in %s through their style", async (name, termsStyle) => {
      const inner = await withRule({ terms: "harbor,海港", termsStyle });
      expectOnlyText(inner);
      expect(inner.textContent).toBe("譯：The 海港 was quiet that morning.");
      expect(inner.querySelector("[background]")).toBeNull();
    });

    // 術語的寫法是正規表示式：可以對到網頁上當成文字顯示的 <img …>
    test("don't turn a tag shown as text on the page into a picture", async () => {
      const inner = await withRule(
        { terms: "<img[^>]*>", termsStyle: "" },
        `Write &lt;img src="${PICTURE}"&gt; to show a picture.`
      );
      expectOnlyText(inner);
      expect(inner.textContent).toBe(
        `譯：Write <img src="${PICTURE}"> to show a picture.`
      );
    });
  });
});
