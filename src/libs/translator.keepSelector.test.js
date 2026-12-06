/**
 * 回歸測試：同時符合 keepSelector 與忽略清單的行內元素（例如 Google 開發文件的
 * <code translate="no">）要保留在譯文裡，不能被悄悄丟掉。
 * 🔒 但 keepSelector 是規則資料（訂閱、使用者規則），不能拿它把 script、textarea
 * 這類非內容元素或擴充功能自己的 UI 帶進翻譯請求與譯文副本。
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
      autoScan: "true",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      hasRichText: "true",
      keepSelector: "code, cite",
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

const requestedTexts = () => apiTranslate.mock.calls.map(([args]) => args.text);

const wrappersIn = (host) =>
  [...host.querySelectorAll(`.${Translator.KISS_CLASS.warpper}`)].filter(
    (el) => el.parentElement === host
  );

describe("Translator keepSelector vs ignore list", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    // 原樣回傳請求文字，方便檢查占位符還原後的結果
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

  test("inline code marked translate=no is kept as a placeholder and restored", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Call <code translate="no" dir="ltr">chrome.runtime.sendMessage()</code> to send a single message to another part of your extension.</p></main>';
    const host = document.getElementById("target");

    createTranslator();
    await flushAsync();

    expect(requestedTexts()).toEqual([
      "Call {1} to send a single message to another part of your extension.",
    ]);
    const [wrapper] = wrappersIn(host);
    const code = wrapper.querySelector("code");
    expect(code).not.toBeNull();
    expect(code.textContent).toBe("chrome.runtime.sendMessage()");
  });

  test("an ignored .notranslate span that keepSelector does not match is still left out", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello there <span class="notranslate">SECRET_SPAN</span> my good friend</p></main>';

    createTranslator();
    await flushAsync();

    expect(requestedTexts().length).toBeGreaterThan(0);
    requestedTexts().forEach((text) => {
      expect(text).not.toContain("SECRET_SPAN");
    });
  });

  test("keepSelector cannot pull script or textarea markup into the request (autoScan)", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Alpha words <textarea>TEXTAREA_SRC</textarea> beta words <script>window.SCRIPT_SRC = 1;</script> gamma words</p></main>';
    const host = document.getElementById("target");

    createTranslator({ keepSelector: "code, script, textarea" });
    await flushAsync();

    const joined = requestedTexts().join("\n");
    expect(joined).toContain("Alpha words");
    expect(joined).not.toContain("TEXTAREA_SRC");
    expect(joined).not.toContain("SCRIPT_SRC");
    expect(joined).not.toMatch(/\{\d+\}/);
    wrappersIn(host).forEach((wrapper) => {
      expect(wrapper.querySelector("script, textarea")).toBeNull();
    });
  });

  test("keepSelector cannot pull a script into the request when the built-in ignore list is off", async () => {
    // autoScan 關閉（Kobo 規則就是這樣）時沒有內建忽略清單，非內容元素一樣不能送出
    document.body.innerHTML =
      '<main id="root"><p id="target">Alpha words <script>window.SCRIPT_SRC = 1;</script> beta words here</p></main>';

    createTranslator({
      autoScan: "false",
      selector: "p",
      keepSelector: "code, script",
    });
    await flushAsync();

    expect(requestedTexts()).toEqual(["Alpha words  beta words here"]);
  });

  test("form controls inside a translation-only paragraph stay on the page (autoScan off)", async () => {
    // autoScan 關閉時沒有內建忽略清單：表單控制項不能跟著原文收進「僅顯示譯文」的備份
    document.body.innerHTML =
      '<main id="root"><ul><li id="target"><input type="checkbox" checked> buy milk today <textarea>my note</textarea></li></ul></main>';
    const host = document.getElementById("target");

    createTranslator({ autoScan: "false", selector: "li", transOnly: "true" });
    await flushAsync();

    expect(requestedTexts()).toEqual(["buy milk today"]);
    const input = host.querySelector(":scope > input");
    expect(input).not.toBeNull();
    expect(input.checked).toBe(true);
    const textarea = host.querySelector(":scope > textarea");
    expect(textarea).not.toBeNull();
    expect(textarea.value).toBe("my note");

    const wrappers = wrappersIn(host);
    expect(wrappers).toHaveLength(1);
    expect(wrappers[0].textContent).toContain("譯：buy milk today");
    // 譯文裡沒有多一份控制項，備份範本裡也沒有
    expect(wrappers[0].querySelector("input, textarea")).toBeNull();
    const backup = wrappers[0].querySelector(
      `:scope > template.${Translator.KISS_CLASS.backup}`
    );
    expect(backup.content.querySelector("input, textarea")).toBeNull();
  });

  test("a kept element that carries the translation wrapper class is still left out", async () => {
    document.body.innerHTML = `<main id="root"><p id="target">Alpha words <em><code class="${Translator.KISS_CLASS.warpper}">KISS_UI_TEXT</code></em> beta words</p></main>`;

    createTranslator({ keepSelector: "code" });
    await flushAsync();

    const joined = requestedTexts().join("\n");
    expect(joined).toContain("Alpha words");
    expect(joined).not.toContain("KISS_UI_TEXT");
    expect(joined).not.toMatch(/\{\d+\}/);
  });
});
