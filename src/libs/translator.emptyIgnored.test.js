/**
 * 回歸測試：被忽略、但畫面上什麼都沒有的行內元素，不該把一段話切成好幾段分別翻譯。
 *
 * Kobo 網頁閱讀器的規則（readnow.kobo.com）把 [aria-hidden='true'] 加進忽略清單。
 * 有些書的標題裡夾著一個沒有文字的 <a aria-hidden="true">，剛好落在一個字中間；
 * #shouldBreak 以前只要子元素符合忽略清單就當分段點，結果標題開頭的「Th」被單獨送去翻成「這」，
 * 後半段另外翻（2026-12 用真書看到，2.2.2 也一樣）。
 * 這裡的標題是自己編的，結構照真書上看到的樣子：標題裡一個空的 aria-hidden 錨點把一個字切開。
 *
 * 規則用 matchRule 照擴充功能實際的方式合併出來（全域規則加上內建的 Kobo 規則），
 * 不在測試裡另外抄一份選擇器。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true：預設回傳 undefined（一般網頁），XHTML 章節那組在測試裡設定
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
// matchRule 讀的儲存與訂閱（同 rules.test.js；真的 storage.js 要在擴充功能裡才載入得了）
jest.mock("./storage", () => ({
  getRulesWithDefault: jest.fn(),
  setRules: jest.fn(),
  getDisabledSubRules: jest.fn(),
  getSettingWithDefault: jest.fn(),
}));
jest.mock("./subRules", () => ({ loadOrFetchSubRules: jest.fn() }));
jest.mock("./syncPolyfill", () => ({ trySyncRulesPolyfill: jest.fn() }));

const { apiTranslate } = require("../apis");
const { kissLog } = require("./log");
const { createHostRelayout } = require("./hostRelayout");
const { fakeHostRelayout } = require("./hostRelayout.testUtils");
const { getRulesWithDefault, getDisabledSubRules } = require("./storage");
const { loadOrFetchSubRules } = require("./subRules");
const { matchRule } = require("./rules");
const { COCOGO_ONLY_RULES, GLOBLA_RULE } = require("../config");
const { TRANSLATION_TAG } = require("../config/brand");
const { Translator } = require("./translator");

// 章節 iframe 比對規則時用嵌入它的頁面網址（見 libs/frameHref.js）
const KOBO_READER = "https://readnow.kobo.com/book/example";
// 沒有內建規則的一般網站：套用全域規則
const OTHER_SITE = "https://news.example.com/articles/1";
const SUB_URL = "https://rules.example/sub.json";
const RULE_SETTING = {
  injectRules: true,
  subrulesList: [{ url: SUB_URL, selected: true }],
};

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

// 這個網址實際會套用的規則；只把翻譯打開、指定語言（不做語言偵測），分段相關的欄位都照規則
const ruleFor = async (href, extra = {}) => ({
  ...(await matchRule(href, RULE_SETTING)),
  transOpen: "true",
  fromLang: "en",
  toLang: "zh-TW",
  ...extra,
});

const createTranslator = (rule) =>
  new Translator({
    rule,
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

const translate = async (href, extra) => {
  const translator = createTranslator(await ruleFor(href, extra));
  await flushAsync();
  return translator;
};

const requestTexts = () => apiTranslate.mock.calls.map(([{ text }]) => text);

const innersOf = (host) => [
  ...host.querySelectorAll(`.${Translator.KISS_CLASS.inner}`),
];

const isWrapper = (node) =>
  node.classList?.contains(Translator.KISS_CLASS.warpper);

// 頁面上看得到的原文：譯文容器以外的子節點
const originalText = (host) =>
  [...host.childNodes]
    .filter((node) => !isWrapper(node))
    .map((node) => node.textContent)
    .join("");

describe("ignored inline elements that show nothing", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    // jsdom 沒有瀏覽器的預設樣式，<a>、<span> 算出來的 display 是空字串，會被 #isBlockNode 當成區塊
    // （a、span 不在 TAGS.INLINE 裡，要看算出來的樣式）。補上瀏覽器的預設值，分段才跟真的網頁一樣
    document.documentElement.innerHTML =
      "<head><style>a, span { display: inline; }</style></head><body></body>";
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯：${text}`, isSame: false })
    );
    getRulesWithDefault.mockResolvedValue([{ ...GLOBLA_RULE }]);
    getDisabledSubRules.mockResolvedValue([]);
    // 預設訂閱源讀到的規則清單會補上 Cocogo 的內建規則（見 libs/subRules.js 的 withBuiltinRules）
    loadOrFetchSubRules.mockResolvedValue([...COCOGO_ONLY_RULES]);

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

  describe("on the Kobo reader", () => {
    test("precondition: the merged rule ignores aria-hidden elements", async () => {
      const rule = await ruleFor(KOBO_READER);
      const anchor = document.createElement("a");
      anchor.setAttribute("aria-hidden", "true");
      expect(anchor.matches(rule.ignoreSelector)).toBe(true);
      // 全域規則沒有忽略 aria-hidden：其他網站的空錨點本來就不是分段點
      const otherRule = await ruleFor(OTHER_SITE);
      expect(anchor.matches(otherRule.ignoreSelector)).toBe(false);
    });

    test("an empty aria-hidden anchor inside a word no longer splits the heading", async () => {
      document.body.innerHTML =
        '<main><h2 id="target">Th<a aria-hidden="true" id="anchor-7"></a>e Quiet Harbor</h2></main>';
      const target = document.getElementById("target");

      await translate(KOBO_READER);

      // 整個標題一次送出；以前是「Th」和「e Quiet Harbor」分兩次
      expect(requestTexts()).toEqual(["The Quiet Harbor"]);
      const inners = innersOf(target);
      expect(inners).toHaveLength(1);
      expect(inners[0].textContent).toBe("譯：The Quiet Harbor");
      // 錨點留在原文裡原本的位置，譯文副本裡沒有它，文件裡的 id 不會重複
      const anchor = document.getElementById("anchor-7");
      expect(anchor.parentNode).toBe(target);
      expect(anchor.previousSibling.textContent).toBe("Th");
      expect(anchor.nextSibling.textContent).toBe("e Quiet Harbor");
      expect(inners[0].querySelector("a")).toBeNull();
      expect(document.querySelectorAll('[id="anchor-7"]')).toHaveLength(1);
    });

    test("the same heading with Kobo sentence markers is sent in one piece", async () => {
      document.body.innerHTML =
        '<main><h2 id="target"><span class="koboSpan" id="kobo.3.1">Th</span><a aria-hidden="true" id="anchor-7"></a><span class="koboSpan" id="kobo.3.2">e Quiet Harbor</span></h2></main>';
      const target = document.getElementById("target");

      await translate(KOBO_READER);

      expect(requestTexts()).toEqual(["The Quiet Harbor"]);
      expect(innersOf(target)).toHaveLength(1);
      // 句子標記和錨點都只留在原文裡
      expect(innersOf(target)[0].querySelector("[id]")).toBeNull();
    });

    test("anchors at the start or the end are handled exactly as before", async () => {
      // 錨點不夾在文字中間時，以前送出的就是整段：請求文字一樣，快取照樣用得到；
      // 譯文放的位置也一樣，「僅顯示譯文」時錨點照舊留在頁面上（例如標題開頭當跳轉目標的錨點）。
      // 第三個是排版過的原始碼，錨點前後夾著換行
      document.body.innerHTML = `<main>
        <h2 id="start"><a aria-hidden="true" id="anchor-1"></a>The Quiet Harbor</h2>
        <h2 id="end">The Long Road<a aria-hidden="true" id="anchor-2"></a></h2>
        <h2 id="spaced">
          <a aria-hidden="true" id="anchor-3"></a>
          Tides and Shores
        </h2>
      </main>`;
      const start = document.getElementById("start");
      const end = document.getElementById("end");
      const spaced = document.getElementById("spaced");

      const translator = await translate(KOBO_READER);

      expect(requestTexts()).toEqual([
        "The Quiet Harbor",
        "The Long Road",
        "Tides and Shores",
      ]);
      // 譯文緊接在文字後面，結尾的錨點在譯文後面（跟以前一樣）
      expect(isWrapper(end.childNodes[1])).toBe(true);
      expect(end.lastChild.id).toBe("anchor-2");

      translator.toggleTransOnly();
      [start, end, spaced].forEach((host) => {
        expect(originalText(host).trim()).toBe("");
        expect(innersOf(host)).toHaveLength(1);
      });
      // 三個錨點都還在頁面上，沒有跟著原文收進備份
      ["anchor-1", "anchor-2", "anchor-3"].forEach((id) => {
        expect(document.getElementById(id)).not.toBeNull();
      });
      expect(document.getElementById("anchor-1").parentNode).toBe(start);

      translator.toggleTransOnly();
      expect(originalText(start)).toBe("The Quiet Harbor");
      expect(start.firstChild.id).toBe("anchor-1");
      expect(originalText(end)).toBe("The Long Road");
      expect(apiTranslate).toHaveBeenCalledTimes(3);
    });

    test("translation only hides the whole heading and puts the anchor back in place", async () => {
      document.body.innerHTML =
        '<main><h2 id="target">Th<a aria-hidden="true" id="anchor-7"></a>e Quiet Harbor</h2></main>';
      const target = document.getElementById("target");

      const translator = await translate(KOBO_READER);
      expect(requestTexts()).toEqual(["The Quiet Harbor"]);

      translator.toggleTransOnly();
      // 原文整個收起來，不會剩下「Th」掛在譯文前面
      expect(originalText(target).trim()).toBe("");
      expect(innersOf(target)[0].textContent).toBe("譯：The Quiet Harbor");

      translator.toggleTransOnly();
      // 換回雙語：錨點回到「Th」和「e」中間，只有一份
      expect(originalText(target)).toBe("The Quiet Harbor");
      const anchor = document.getElementById("anchor-7");
      expect(anchor.parentNode).toBe(target);
      expect(anchor.previousSibling.textContent).toBe("Th");
      expect(anchor.nextSibling.textContent).toBe("e Quiet Harbor");
      expect(document.querySelectorAll('[id="anchor-7"]')).toHaveLength(1);
      // 沒有多送請求
      expect(apiTranslate).toHaveBeenCalledTimes(1);
    });

    // 頁面上已經有譯文容器時（例如段落被搬動後重新掃描）不重新翻譯，而是從頁面找回原文是哪些節點
    // （#collectExistingTranslationNodes）。找回的範圍要跟建立分組時一樣，「僅顯示譯文」才收得乾淨
    describe("translations already on the page", () => {
      const existingWrapper = (text) =>
        `<${TRANSLATION_TAG} class="${Translator.KISS_CLASS.warpper} notranslate"><span class="${Translator.KISS_CLASS.space}"> </span><font class="${Translator.KISS_CLASS.inner}">${text}</font></${TRANSLATION_TAG}>`;

      test("the whole heading around a middle anchor is found again", async () => {
        document.body.innerHTML = `<main><h2 id="target">Th<a aria-hidden="true" id="anchor-7"></a>e Quiet Harbor${existingWrapper("譯：The Quiet Harbor")}</h2></main>`;
        const target = document.getElementById("target");

        const translator = await translate(KOBO_READER);
        expect(apiTranslate).not.toHaveBeenCalled();

        translator.toggleTransOnly();
        expect(originalText(target).trim()).toBe("");

        translator.toggleTransOnly();
        expect(originalText(target)).toBe("The Quiet Harbor");
        expect(
          document.getElementById("anchor-7").previousSibling.textContent
        ).toBe("Th");
        expect(apiTranslate).not.toHaveBeenCalled();
      });

      test("an anchor at the start stays outside the found group", async () => {
        document.body.innerHTML = `<main><h2 id="target"><a aria-hidden="true" id="anchor-1"></a>The Quiet Harbor${existingWrapper("譯：The Quiet Harbor")}</h2></main>`;
        const target = document.getElementById("target");

        const translator = await translate(KOBO_READER);
        translator.toggleTransOnly();

        expect(originalText(target).trim()).toBe("");
        expect(document.getElementById("anchor-1")?.parentNode).toBe(target);
        expect(apiTranslate).not.toHaveBeenCalled();
      });
    });

    test("aria-hidden content with text is still left out and still splits", async () => {
      // 第二段的 aria-hidden 不是段落的直接子節點，在句子標記裡面：整段一起送，它照舊不送
      document.body.innerHTML = `<main>
        <p id="direct">Chapter One<span aria-hidden="true">Ornament</span>The Beginning</p>
        <p id="nested"><span class="koboSpan" id="kobo.4.1">The tide <span aria-hidden="true">Ornament</span>came in.</span><span class="koboSpan" id="kobo.4.2"> Then it went out.</span></p>
      </main>`;

      await translate(KOBO_READER);

      expect(requestTexts()).toEqual([
        "Chapter One",
        "The Beginning",
        "The tide came in. Then it went out.",
      ]);
      expect(requestTexts().join("\n")).not.toContain("Ornament");
    });

    test.each([
      ["only a comment", '<a aria-hidden="true"><!-- page 12 --></a>'],
      [
        "only another empty inline element",
        '<a aria-hidden="true"><span class="marker"></span></a>',
      ],
    ])(
      "an empty anchor holding %s does not split either",
      async (_label, inner) => {
        document.body.innerHTML = `<main><h2 id="target">Th${inner}e Quiet Harbor</h2></main>`;

        await translate(KOBO_READER);

        expect(requestTexts()).toEqual(["The Quiet Harbor"]);
      }
    );

    test.each([
      // 畫面上是一個空格；忽略的內容不送，接起來會變成「The tidecame」
      ["an aria-hidden anchor holding a space", '<a aria-hidden="true"> </a>'],
      [
        "an image inside an aria-hidden span",
        '<span aria-hidden="true"><img src="ornament.png" alt=""></span>',
      ],
      // 瀏覽器會在 <q> 前後補上引號，空的 <q> 畫面上也看得到
      ["an empty aria-hidden quotation", '<q aria-hidden="true"></q>'],
      ["an empty aria-hidden button", '<button aria-hidden="true"></button>'],
    ])("%s still splits the paragraph", async (_label, inner) => {
      document.body.innerHTML = `<main><p id="target">The tide${inner}came in slowly</p></main>`;

      await translate(KOBO_READER);

      expect(requestTexts()).toEqual(["The tide", "came in slowly"]);
    });

    describe("in an XHTML chapter", () => {
      const XHTML_NS = "http://www.w3.org/1999/xhtml";
      let documentImpl;
      let savedMode;

      // 同 translator.xmlDocument.test.js：把測試文件切成 XML 解析模式，tagName 是小寫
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
        createHostRelayout.mockImplementation(() => fakeHostRelayout());
      });

      afterEach(() => {
        documentImpl._parsingMode = savedMode.parsingMode;
        documentImpl.contentType = savedMode.contentType;
      });

      test("the heading is sent in one piece", async () => {
        // 句子標記的 id 不帶點：jsdom 的選擇器引擎（nwsapi）拿 Kobo 規則的 a:has(code) 比對 id 帶點的元素
        // （kobo.3.1）時會丟語法錯誤、記進 kissLog（瀏覽器不會，修改前也一樣）。
        // 這裡要確認整條路上沒有記錄任何錯誤，所以避開它
        document.body.innerHTML = `<main xmlns="${XHTML_NS}"><h2 id="target"><span class="koboSpan" id="kobo-3-1">Th</span><a aria-hidden="true" id="anchor-7"/><span class="koboSpan" id="kobo-3-2">e Quiet Harbor</span></h2></main>`;
        const target = document.getElementById("target");
        expect(target.tagName).toBe("h2");
        expect(document.getElementById("anchor-7").tagName).toBe("a");

        await translate(KOBO_READER);

        expect(requestTexts()).toEqual(["The Quiet Harbor"]);
        expect(innersOf(target)).toHaveLength(1);
        expect(kissLog).not.toHaveBeenCalled();
      });
    });
  });

  describe("on other sites (global rule)", () => {
    test("an empty aria-hidden anchor was never ignored there and stays inside the sentence", async () => {
      document.body.innerHTML =
        '<main><h2 id="target">Th<a aria-hidden="true" id="anchor-7"></a>e Quiet Harbor</h2></main>';

      await translate(OTHER_SITE);

      // 全域規則沒有忽略它：照舊當成一個占位符跟著整句送出
      expect(requestTexts()).toEqual(["Th{1}e Quiet Harbor"]);
    });

    test.each([
      ["text in an ignored element", "<mark>marked words</mark>"],
      ["an empty button", "<button></button>"],
      ["an svg icon", '<svg><circle r="1"></circle></svg>'],
      ["an svg image", '<img src="icon.svg" alt="">'],
    ])("%s still splits the paragraph", async (_label, inner) => {
      document.body.innerHTML = `<main><p id="target">Press here ${inner} to continue</p></main>`;

      await translate(OTHER_SITE);

      expect(requestTexts()).toEqual(["Press here", "to continue"]);
    });
  });
});
