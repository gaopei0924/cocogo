/**
 * 無障礙回歸測試：載入中的三個點是 aria-hidden（svg.js），螢幕閱讀器看不到。
 * 改在譯文的 inner 上標 aria-busy="true"，讓報讀軟體知道這段還在載入；
 * 譯文寫好、或改顯示重試圖示時就拿掉。串流的暫時譯文還不是最終結果，要一直標到完成。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// 🔒 重試圖示只認真實的點擊；jsdom 無法把事件設成 isTrusted，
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
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-aria-busy",
};

const streamApi = {
  ...baseApi,
  useStream: true,
  streamRenderMode: "realtime",
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

let requests = [];

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = (api = baseApi, rule = {}) =>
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
      apiSlug: api.apiSlug,
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [api],
    },
  });

const innerOf = () => document.querySelector(`.${Translator.KISS_CLASS.inner}`);
const retryIconOf = () =>
  document.querySelector(`.${Translator.KISS_CLASS.retry}`);

const PARAGRAPH = '<main id="root"><p id="target">Hello world</p></main>';

describe("Translator aria-busy while a translation is loading", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;
  let originalRaf;
  let originalCancelRaf;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    requests = [];
    apiTranslate.mockImplementation((args) => {
      const request = { args, ...deferred() };
      requests.push(request);
      return request.promise;
    });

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
    // 下一個畫格改用假計時器排程，flushAsync 時一起執行
    originalRaf = global.requestAnimationFrame;
    originalCancelRaf = global.cancelAnimationFrame;
    global.requestAnimationFrame = (callback) => setTimeout(callback, 0);
    global.cancelAnimationFrame = (id) => clearTimeout(id);
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    global.requestAnimationFrame = originalRaf;
    global.cancelAnimationFrame = originalCancelRaf;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  const startTranslation = async (api = baseApi, rule = {}) => {
    document.body.innerHTML = PARAGRAPH;
    createTranslator(api, rule);
    await flushAsync();
    expect(requests).toHaveLength(1);
    return requests[0];
  };

  test("a pending translation is marked aria-busy, and the loading dots stay hidden", async () => {
    await startTranslation();

    const inner = innerOf();
    expect(inner).not.toBeNull();
    expect(inner.getAttribute("aria-busy")).toBe("true");
    const loading = inner.querySelector("svg");
    expect(loading).not.toBeNull();
    expect(loading.getAttribute("aria-hidden")).toBe("true");
  });

  test("aria-busy is removed once the translation is written", async () => {
    const request = await startTranslation();

    request.resolve({ trText: "你好世界", isSame: false });
    await flushAsync();

    const inner = innerOf();
    expect(inner.textContent).toBe("你好世界");
    expect(inner.hasAttribute("aria-busy")).toBe(false);
  });

  test("aria-busy is removed in translation-only mode too", async () => {
    const request = await startTranslation(baseApi, { transOnly: "true" });

    request.resolve({ trText: "你好世界", isSame: false });
    await flushAsync();

    const inner = innerOf();
    expect(inner.textContent).toBe("你好世界");
    expect(inner.hasAttribute("aria-busy")).toBe(false);
  });

  test("aria-busy is removed when the retry icon is shown", async () => {
    const request = await startTranslation();

    request.reject(new Error("network down"));
    await flushAsync();

    expect(retryIconOf()).not.toBeNull();
    expect(innerOf().hasAttribute("aria-busy")).toBe(false);
  });

  test("a retried request is marked aria-busy again until it finishes", async () => {
    const request = await startTranslation();
    request.reject(new Error("network down"));
    await flushAsync();

    const realClick = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    realClick.mockTrusted = true;
    retryIconOf().dispatchEvent(realClick);
    await flushAsync();

    expect(requests).toHaveLength(2);
    expect(innerOf().getAttribute("aria-busy")).toBe("true");

    requests[1].resolve({ trText: "你好世界", isSame: false });
    await flushAsync();
    expect(innerOf().textContent).toBe("你好世界");
    expect(innerOf().hasAttribute("aria-busy")).toBe(false);
  });

  test("streaming preview chunks keep aria-busy until the final result", async () => {
    const request = await startTranslation(streamApi);
    expect(typeof request.args.onStreamChunk).toBe("function");

    request.args.onStreamChunk({ text: "你好", isComplete: false });
    await flushAsync();
    expect(innerOf().textContent).toBe("你好");
    expect(innerOf().getAttribute("aria-busy")).toBe("true");

    // 串流的最後一塊仍是暫時譯文，要等請求完成寫入最終譯文才算載入完
    request.args.onStreamChunk({ text: "你好世界", isComplete: true });
    await flushAsync();
    expect(innerOf().getAttribute("aria-busy")).toBe("true");

    request.resolve({ trText: "你好世界", isSame: false });
    await flushAsync();
    expect(innerOf().textContent).toBe("你好世界");
    expect(innerOf().hasAttribute("aria-busy")).toBe(false);
  });

  test("a stream that fails after a partial chunk drops aria-busy with the retry icon", async () => {
    const request = await startTranslation(streamApi);

    request.args.onStreamChunk({ text: "你好", isComplete: false });
    await flushAsync();
    request.reject(new Error("stream broke"));
    await flushAsync();

    expect(retryIconOf()).not.toBeNull();
    expect(innerOf().hasAttribute("aria-busy")).toBe(false);
  });
});
