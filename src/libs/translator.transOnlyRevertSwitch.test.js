/**
 * Popup「隱藏原文」底下的「滑鼠停留時顯示原文」開關（規則的 transOnlyRevert，經 updateRule 送進來）：
 * 1. 執行期打開、關掉都會生效；只改這個開關不重翻、不重新掃描（開著「立即翻譯全部段落」也一樣）。
 * 2. 讀者翻頁時滑鼠常停在文字上：內容從靜止的滑鼠底下換過去，瀏覽器只送 mouseover、不送 mousemove。
 *    這時不能把底下那一段換成原文；滑鼠真的在那一段裡移動了才開始計時。
 * 懸停本身（不閃、換段、移出收起）在 translator.transOnlyRevert.test.js 測。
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
  key: "sk-test-trans-only-revert-switch",
};

const DELAY_MS = 500; // 規則預設的 transOnlyRevertDelay 是 0.5 秒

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
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "true",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      transOnly: "true",
      transOnlyRevert: "false",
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
      ...setting,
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

const over = (target) =>
  target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
const move = (target) =>
  target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
const out = (target, relatedTarget) =>
  target.dispatchEvent(
    new MouseEvent("mouseout", { bubbles: true, relatedTarget })
  );
// 真的把滑鼠移到譯文上停住：瀏覽器先送 mouseover，接著在同一個位置送 mousemove
const hover = (wrapper) => {
  over(innerOf(wrapper));
  move(innerOf(wrapper));
  jest.advanceTimersByTime(DELAY_MS);
};

describe("the hover-to-show-original switch from the Popup", () => {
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

  const start = async (rule, setting) => {
    document.body.innerHTML =
      '<main id="root"><p id="a">Alpha text</p><p id="b">Beta text</p></main>' +
      '<aside id="outside">outside</aside>';
    const translator = createTranslator(rule, setting);
    await flushAsync();
    return translator;
  };

  describe("turned on and off at runtime", () => {
    test("off at start: hovering does nothing until the Popup turns it on", async () => {
      const translator = await start();
      const a = byId("a");
      const [wrapper] = wrappersOf(a);

      hover(wrapper);
      expect(originalOf(a)).toBe("");

      translator.updateRule({ transOnlyRevert: "true" });
      out(innerOf(wrapper), byId("outside"));
      hover(wrapper);
      expect(originalOf(a)).toBe("Alpha text");
      // 記進執行期紀錄：之後才建立的章節 iframe 經頂層沿用（見 libs/frameState.js）
      expect(translator.runtimeOverrides).toEqual({ transOnlyRevert: "true" });
    });

    test("turning it off puts away the original that is showing and stops listening", async () => {
      const translator = await start({ transOnlyRevert: "true" });
      const a = byId("a");
      const [wrapper] = wrappersOf(a);
      hover(wrapper);
      expect(originalOf(a)).toBe("Alpha text");

      translator.updateRule({ transOnlyRevert: "false" });
      expect(originalOf(a)).toBe("");
      expect(innerOf(wrapper).style.display).toBe("");

      out(a, byId("outside"));
      hover(wrapper);
      expect(originalOf(a)).toBe("");
    });

    test("on while 隱藏原文 is off: nothing happens until 隱藏原文 is turned on", async () => {
      const translator = await start({ transOnly: "false" });
      const a = byId("a");
      const [wrapper] = wrappersOf(a);

      translator.updateRule({ transOnlyRevert: "true" });
      hover(wrapper);
      // 雙語對照：原文本來就在，譯文也不會被藏起來
      expect(innerOf(wrapper).style.display).toBe("");

      translator.updateRule({ transOnly: "true" });
      await flushAsync();
      expect(originalOf(a)).toBe("");
      out(innerOf(wrapper), byId("outside"));
      hover(wrapper);
      expect(originalOf(a)).toBe("Alpha text");
    });

    // 開著「立即翻譯全部段落」時，其他欄位的修改會整頁清掉重翻；這個開關只是開關監聽
    test.each([
      ["normal", {}],
      // 這個設定看翻譯服務自己的值（服務沒設定時才看全域設定）
      ["translate-all-now", { transApis: [{ ...baseApi, transAllnow: true }] }],
    ])(
      "changing only this switch neither re-translates nor rescans (%s)",
      async (_name, setting) => {
        const translator = await start({}, setting);
        const before = [...wrappersOf(byId("a")), ...wrappersOf(byId("b"))];
        expect(before).toHaveLength(2);
        const calls = apiTranslate.mock.calls.length;

        translator.updateRule({ transOnlyRevert: "true" });
        await flushAsync();
        translator.updateRule({ transOnlyRevert: "false" });
        await flushAsync();

        expect(apiTranslate.mock.calls.length).toBe(calls);
        expect([...wrappersOf(byId("a")), ...wrappersOf(byId("b"))]).toEqual(
          before
        );
      }
    );
  });

  describe("a resting pointer (turning pages with the keyboard)", () => {
    test("content moving under a still pointer does not show the original", async () => {
      await start({ transOnlyRevert: "true" });
      const a = byId("a");
      const [wrapper] = wrappersOf(a);

      // 翻頁：滑鼠沒動，底下換成這一段的譯文，瀏覽器只送 mouseover
      over(innerOf(wrapper));
      jest.advanceTimersByTime(DELAY_MS * 4);
      expect(originalOf(a)).toBe("");

      // 讀者動一下滑鼠：這時才開始計時
      move(innerOf(wrapper));
      jest.advanceTimersByTime(DELAY_MS - 1);
      expect(originalOf(a)).toBe("");
      jest.advanceTimersByTime(1);
      expect(originalOf(a)).toBe("Alpha text");
    });

    test("a page turn takes the pointer off a shown original: it closes and the next one waits for movement", async () => {
      await start({ transOnlyRevert: "true" });
      const a = byId("a");
      const b = byId("b");
      const [wrapperA] = wrappersOf(a);
      const [wrapperB] = wrappersOf(b);
      hover(wrapperA);
      expect(originalOf(a)).toBe("Alpha text");

      // 翻到下一頁：滑鼠底下換成 b 的譯文
      out(a, innerOf(wrapperB));
      over(innerOf(wrapperB));
      jest.advanceTimersByTime(DELAY_MS * 4);
      expect(originalOf(a)).toBe("");
      expect(originalOf(b)).toBe("");
    });

    test("movement over another paragraph does not open the one that was waiting", async () => {
      await start({ transOnlyRevert: "true" });
      const a = byId("a");
      const b = byId("b");
      const [wrapperA] = wrappersOf(a);

      over(innerOf(wrapperA));
      move(byId("outside"));
      move(b);
      jest.advanceTimersByTime(DELAY_MS * 4);
      expect(originalOf(a)).toBe("");
      expect(originalOf(b)).toBe("");
    });

    test("leaving before moving forgets the paragraph", async () => {
      await start({ transOnlyRevert: "true" });
      const a = byId("a");
      const [wrapperA] = wrappersOf(a);

      over(innerOf(wrapperA));
      out(innerOf(wrapperA), byId("outside"));
      // 之後滑鼠又剛好經過（例如事件順序錯亂時），沒有新的 mouseover 就不算
      move(innerOf(wrapperA));
      jest.advanceTimersByTime(DELAY_MS * 4);
      expect(originalOf(a)).toBe("");
    });
  });
});
