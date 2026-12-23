/**
 * 安全回歸測試：翻譯失敗的錯誤文字寫在網頁 DOM（重試浮層掛在 document.body、懸停氣泡），
 * 網頁腳本可用 MutationObserver 讀到。頁面上只能有狀態碼、一句說明與服務商的簡短訊息，
 * 不能有請求網址、原始回應、錯誤名稱或堆疊；完整細節只進 kissLog，而且金鑰要先遮掉。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// 🔒 懸停翻譯只認真實的滑鼠移動；jsdom 無法把事件設成 isTrusted，
// 帶 mockTrusted 標記的事件視為真實操作
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const { kissLog } = require("./log");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST } = require("../config");
const { MODEL_UNAVAILABLE_ERROR } = require("./httpError");

const GEMINI_KEY = "AIzaSyD-FAKE-DOM-KEY-0123456789abcdef";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`;

const geminiApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === "Gemini"),
  key: GEMINI_KEY,
};

// 模擬未遮掉的請求層錯誤：網址帶 ?key=，401 回應也回顯同一把金鑰
const leakyHttpError = () =>
  new Error(
    JSON.stringify({
      url: GEMINI_URL,
      status: 401,
      statusText: "Unauthorized",
      response: {
        error: { code: 401, message: `API key ${GEMINI_KEY} is invalid.` },
      },
    })
  );

const modelUnavailableError = () =>
  Object.assign(
    new Error(
      "Model gemini-1.0-pro has been retired or does not exist. Please choose another model in Settings > API Settings."
    ),
    { name: MODEL_UNAVAILABLE_ERROR, cause: leakyHttpError() }
  );

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
};

// 使用者真實的滑鼠移動（見上方 trustedEvent 替身）
const realMouseMove = () => {
  const event = new MouseEvent("mousemove", {
    bubbles: true,
    clientX: 20,
    clientY: 20,
  });
  event.mockTrusted = true;
  return event;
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
      apiSlug: geminiApi.apiSlug,
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [geminiApi],
      ...setting,
    },
  });

const expectNoLeak = (text) => {
  expect(text).not.toContain(GEMINI_KEY);
  expect(text).not.toContain("generativelanguage.googleapis.com");
  expect(text).not.toMatch(/\bat\s+\S+\s+\(/); // 堆疊的 "at fn (file:line)"
  expect(text).not.toContain("[Error]");
  expect(text).not.toContain(`[${MODEL_UNAVAILABLE_ERROR}]`);
};

describe("Translator error display", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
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

  const openRetryPanel = () => {
    const retryIcon = document.querySelector(`.${Translator.KISS_CLASS.retry}`);
    expect(retryIcon).not.toBeNull();
    retryIcon.parentElement.dispatchEvent(new MouseEvent("mouseenter"));
    const panel = [...document.body.children].find(
      (el) => el.getAttribute("translate") === "no"
    );
    expect(panel).toBeDefined();
    return panel;
  };

  test("retry panel shows only status and provider message for a leaky HTTP error", async () => {
    apiTranslate.mockRejectedValue(leakyHttpError());
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello world</p></main>';

    createTranslator();
    await flushAsync();

    const panel = openRetryPanel();
    const message = panel.firstElementChild.textContent;
    expect(message).toBe(
      "Translation failed (HTTP 401)\nThe API key is wrong or no longer valid. Check it under “API Settings” on the options page.\nProvider message: API key [REDACTED] is invalid."
    );
    expectNoLeak(document.body.innerHTML);
  });

  test("full detail goes to kissLog, redacted", async () => {
    apiTranslate.mockRejectedValue(leakyHttpError());
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello world</p></main>';

    createTranslator();
    await flushAsync();

    const [, detail] = kissLog.mock.calls.find(
      ([label]) => label === "translate group error: "
    );
    expect(detail).toContain("generativelanguage.googleapis.com");
    expect(detail).toContain('"status":401');
    expect(detail).toMatch(/\bat\s/);
    expect(detail).not.toContain(GEMINI_KEY);
  });

  test("the retry icon ignores page-forged clicks and Enter presses, and retries on real ones", async () => {
    apiTranslate.mockRejectedValue(leakyHttpError());
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello world</p></main>';

    createTranslator();
    await flushAsync();
    const retryIcon = document.querySelector(`.${Translator.KISS_CLASS.retry}`);
    const callsAfterError = apiTranslate.mock.calls.length;
    expect(callsAfterError).toBeGreaterThan(0);

    // 🔒 網頁能找到重試圖示（在網頁 DOM 裡）並反覆派送 click，每次都會送出新的翻譯請求
    retryIcon.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true })
    );
    retryIcon.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    await flushAsync();
    expect(apiTranslate).toHaveBeenCalledTimes(callsAfterError);

    const realClick = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    realClick.mockTrusted = true;
    retryIcon.dispatchEvent(realClick);
    await flushAsync();
    expect(apiTranslate.mock.calls.length).toBeGreaterThan(callsAfterError);

    const afterClick = apiTranslate.mock.calls.length;
    const nextIcon = document.querySelector(`.${Translator.KISS_CLASS.retry}`);
    const realEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
    });
    realEnter.mockTrusted = true;
    nextIcon.dispatchEvent(realEnter);
    await flushAsync();
    expect(apiTranslate.mock.calls.length).toBeGreaterThan(afterClick);
  });

  test("copy button copies the same page-safe text", async () => {
    const writeText = jest.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    apiTranslate.mockRejectedValue(leakyHttpError());
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello world</p></main>';

    createTranslator();
    await flushAsync();
    const panel = openRetryPanel();
    // 金鑰不對時「複製」前面還有一顆「打開 API 設定」
    [...panel.querySelectorAll("button")].pop().click();
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledWith(
      "Translation failed (HTTP 401)\nThe API key is wrong or no longer valid. Check it under “API Settings” on the options page.\nProvider message: API key [REDACTED] is invalid."
    );
    delete navigator.clipboard;
  });

  test("retry panel shows the friendly model-unavailable message without name or stack", async () => {
    const error = modelUnavailableError();
    apiTranslate.mockRejectedValue(error);
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello world</p></main>';

    createTranslator();
    await flushAsync();

    const panel = openRetryPanel();
    expect(panel.firstElementChild.textContent).toBe(error.message);
    expectNoLeak(document.body.innerHTML);
  });

  test("hover bubble shows the friendly message without [ErrorName] and stack", async () => {
    const error = modelUnavailableError();
    apiTranslate.mockRejectedValue(error);
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello hover</p></main>';

    createTranslator(
      { transOpen: "false" },
      {
        preInit: true,
        mouseHoverSetting: {
          useMouseHover: true,
          mouseHoverKey: [],
          mouseHoverKey2: [],
          displayMode: "bubble",
        },
      }
    );
    document.getElementById("target").dispatchEvent(realMouseMove());
    jest.advanceTimersByTime(100);
    await flushAsync();

    const bubble = document.querySelector(
      `.${Translator.KISS_CLASS.hoverBubble}`
    );
    expect(bubble).not.toBeNull();
    expect(bubble.dataset.state).toBe("error");
    expect(bubble.textContent).toBe(error.message);
    expectNoLeak(document.body.innerHTML);
    expect(kissLog).toHaveBeenCalledWith(
      "hover bubble translate error: ",
      expect.stringContaining(`[${MODEL_UNAVAILABLE_ERROR}]`)
    );
  });

  test("hover bubble shows only status and provider message for a leaky HTTP error", async () => {
    apiTranslate.mockRejectedValue(leakyHttpError());
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello hover</p></main>';

    createTranslator(
      { transOpen: "false" },
      {
        preInit: true,
        mouseHoverSetting: {
          useMouseHover: true,
          mouseHoverKey: [],
          mouseHoverKey2: [],
          displayMode: "bubble",
        },
      }
    );
    document.getElementById("target").dispatchEvent(realMouseMove());
    jest.advanceTimersByTime(100);
    await flushAsync();

    const bubble = document.querySelector(
      `.${Translator.KISS_CLASS.hoverBubble}`
    );
    expect(bubble.textContent).toBe(
      "Translation failed (HTTP 401)\nThe API key is wrong or no longer valid. Check it under “API Settings” on the options page.\nProvider message: API key [REDACTED] is invalid."
    );
    expectNoLeak(document.body.innerHTML);
  });
});
