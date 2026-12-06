/**
 * 「僅顯示譯文」加上「滑鼠懸停時顯示原文」：滑鼠停在譯文上一會兒，暫時把那一段的原文放回來。
 *
 * 以前原文一出現就被收回去：一般段落的原文是文字節點，收不到滑鼠事件，滑鼠底下的元素變成段落本身，
 * 而 mouseout 只認譯文容器和原文節點，於是馬上收起來、滑鼠又回到譯文上，每隔一段時間閃一次。
 * 現在滑鼠還在那一段裡就一直顯示，移到別段或移出去才收起來。
 * 暫時顯示不請閱讀器重排，那一項在 translator.hostRelayout.test.js 測。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-trans-only-revert",
};

const DELAY_MS = 500; // 規則預設的 transOnlyRevertDelay 是 0.5 秒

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
      transOnly: "true",
      transOnlyRevert: "true",
      apiSlug: baseApi.apiSlug,
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [baseApi],
    },
  });

const byId = (id) => document.getElementById(id);
const wrappersOf = (el) => Array.from(el.querySelectorAll(":scope > cocogo-t"));
const innerOf = (wrapper) => wrapper.querySelector(":scope > .cocogo-inner");
// 段落裡譯文容器以外的文字，也就是目前看得到的原文
const originalOf = (el) =>
  Array.from(el.childNodes)
    .filter((node) => node.nodeName.toLowerCase() !== "cocogo-t")
    .map((node) => node.textContent)
    .join("")
    .trim();
const translationHidden = (wrapper) =>
  innerOf(wrapper).style.display === "none";

const over = (target) =>
  target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
const move = (target) =>
  target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
const out = (target, relatedTarget) =>
  target.dispatchEvent(
    new MouseEvent("mouseout", { bubbles: true, relatedTarget })
  );
// 滑鼠移進譯文：真的移動時瀏覽器先送 mouseover，接著在同一個位置送 mousemove
const enter = (target) => {
  over(target);
  move(target);
};
// 滑鼠停在譯文上，等到原文出現
const hover = (wrapper) => {
  enter(innerOf(wrapper));
  jest.advanceTimersByTime(DELAY_MS);
};

describe("Translator shows the original while the pointer stays in the paragraph", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    window.scrollBy = jest.fn();
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯文 ${text}`, isSame: false })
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
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  const start = async (html, rule) => {
    document.body.innerHTML = `<main id="root">${html}</main><aside id="outside">outside</aside>`;
    const translator = createTranslator(rule);
    await flushAsync();
    return translator;
  };

  test("一般段落（原文是文字節點）：滑鼠落到段落本身，原文繼續顯示", async () => {
    await start('<p id="a">Hello world</p>');
    const a = byId("a");
    const [wrapper] = wrappersOf(a);
    expect(originalOf(a)).toBe("");

    hover(wrapper);
    expect(originalOf(a)).toBe("Hello world");
    expect(translationHidden(wrapper)).toBe(true);

    // 譯文藏起來之後，滑鼠底下的元素變成段落：瀏覽器對譯文送出 mouseout，relatedTarget 是段落
    out(innerOf(wrapper), a);
    over(a);
    jest.advanceTimersByTime(DELAY_MS * 4);

    expect(originalOf(a)).toBe("Hello world");
    expect(translationHidden(wrapper)).toBe(true);
  });

  test("暫時顯示與收起原文都不量畫面、不捲動頁面：滑鼠底下的段落不能被捲走", async () => {
    await start('<p id="a">Hello world</p><p id="b">Beta text</p>');
    const a = byId("a");
    const [wrapper] = wrappersOf(a);
    // 畫面中間是下面那一段：照它補償的話，上面這一段變高變矮都會把頁面捲動
    document.elementFromPoint = jest.fn(() => byId("b"));
    byId("b").getBoundingClientRect = () => ({
      top: 300,
      width: 100,
      height: 20,
    });

    hover(wrapper);
    expect(originalOf(a)).toBe("Hello world");
    out(a, byId("outside"));
    expect(originalOf(a)).toBe("");

    expect(document.elementFromPoint).not.toHaveBeenCalled();
    expect(window.scrollBy).not.toHaveBeenCalled();
    delete document.elementFromPoint;
  });

  test("滑鼠移出段落、或離開文件：收起原文", async () => {
    await start('<p id="a">Hello world</p>');
    const a = byId("a");
    const [wrapper] = wrappersOf(a);

    hover(wrapper);
    out(innerOf(wrapper), a);
    out(a, byId("outside"));
    expect(originalOf(a)).toBe("");
    expect(translationHidden(wrapper)).toBe(false);

    hover(wrapper);
    expect(originalOf(a)).toBe("Hello world");
    out(a, null);
    expect(originalOf(a)).toBe("");
    expect(translationHidden(wrapper)).toBe(false);
  });

  test("原文是元素（Kobo 每一句的 span）：在句子和段落空白之間移動都繼續顯示", async () => {
    // 照 Kobo 規則的做法用選擇器指定段落（jsdom 沒有樣式，自動掃描會把 span 也當成區塊）
    await start(
      '<p id="a"><span class="koboSpan" id="s1">First sentence. </span><span class="koboSpan" id="s2">Second sentence.</span></p>',
      { autoScan: "false", selector: "p" }
    );
    const a = byId("a");
    const [wrapper] = wrappersOf(a);
    expect(a.querySelector(".koboSpan")).toBeNull();

    hover(wrapper);
    expect(originalOf(a)).toBe("First sentence. Second sentence.");

    out(innerOf(wrapper), byId("s1"));
    out(byId("s1"), a); // 行與行之間、段落的留白
    out(a, byId("s2"));
    out(byId("s2"), a);

    expect(originalOf(a)).toBe("First sentence. Second sentence.");
    out(a, byId("outside"));
    expect(originalOf(a)).toBe("");
  });

  test("移到另一段的譯文：上一段馬上收起來，只有新的那一段會打開", async () => {
    await start('<p id="a">Alpha text</p><p id="b">Beta text</p>');
    const a = byId("a");
    const b = byId("b");
    const [wrapperA] = wrappersOf(a);
    const [wrapperB] = wrappersOf(b);

    hover(wrapperA);
    expect(originalOf(a)).toBe("Alpha text");

    // 沒有收到 mouseout（版面變動時瀏覽器不一定會送）就直接進了另一段譯文
    enter(innerOf(wrapperB));
    expect(originalOf(a)).toBe("");
    expect(translationHidden(wrapperA)).toBe(false);
    expect(originalOf(b)).toBe("");

    jest.advanceTimersByTime(DELAY_MS);
    expect(originalOf(b)).toBe("Beta text");
    expect(translationHidden(wrapperB)).toBe(true);
    expect(originalOf(a)).toBe("");
    expect(translationHidden(wrapperA)).toBe(false);
  });

  test("同一段裡用 <br> 分開的兩組：移到另一組的譯文就收起這一組", async () => {
    await start('<p id="a">First line of it<br>Second line of it</p>');
    const a = byId("a");
    const [first, second] = wrappersOf(a);
    expect(second).toBeDefined();

    hover(first);
    expect(originalOf(a)).toBe("First line of it");

    out(a, innerOf(second));
    expect(originalOf(a)).toBe("");
    expect(translationHidden(first)).toBe(false);
  });

  test("段落裡另外翻譯的子區塊不算這一段：移進去就收起來", async () => {
    await start(
      '<div id="host">Intro text of the block<p id="child">Child paragraph</p></div>'
    );
    const host = byId("host");
    const child = byId("child");
    const [wrapper] = wrappersOf(host);
    expect(wrappersOf(child)).toHaveLength(1);

    hover(wrapper);
    expect(originalOf(host)).toContain("Intro text of the block");
    expect(translationHidden(wrapper)).toBe(true);

    out(innerOf(wrapper), host);
    expect(translationHidden(wrapper)).toBe(true);

    out(host, child);
    expect(translationHidden(wrapper)).toBe(false);
    expect(originalOf(host)).not.toContain("Intro text of the block");
  });

  test("等計時的期間翻譯被關掉：計時到了不會留下收不回去的狀態", async () => {
    const translator = await start(
      '<p id="a">Alpha text</p><p id="b">Beta text</p>'
    );
    const [wrapperA] = wrappersOf(byId("a"));

    enter(innerOf(wrapperA));
    translator.disable();
    jest.advanceTimersByTime(DELAY_MS);
    expect(byId("a").textContent).toBe("Alpha text");

    translator.enable();
    await flushAsync();
    const b = byId("b");
    const [wrapperB] = wrappersOf(b);
    hover(wrapperB);
    expect(originalOf(b)).toBe("Beta text");
    out(b, byId("outside"));
    expect(originalOf(b)).toBe("");
  });
});
