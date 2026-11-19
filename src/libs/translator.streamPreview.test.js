/**
 * 回歸測試：AI 串流翻譯時，畫面上的暫時譯文不能露出占位標籤（<i1>…</i1>）、
 * 占位符（{1}）或 HTML 實體（&amp;）。暫時譯文仍只寫成純文字節點，
 * 完成後才由原本的流程還原連結、粗體等格式。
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

const streamApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-stream-preview",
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
      apiSlug: streamApi.apiSlug,
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [streamApi],
    },
  });

const innerOf = () => document.querySelector(`.${Translator.KISS_CLASS.inner}`);

const RICH_PARAGRAPH =
  '<main id="root"><p id="target">Read the <a href="#r">full report</a> on <b>Tom &amp; Jerry</b> today</p></main>';

describe("Translator streaming preview", () => {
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

  const startStream = async (html) => {
    document.body.innerHTML = html;
    createTranslator();
    await flushAsync();
    expect(requests).toHaveLength(1);
    expect(typeof requests[0].args.onStreamChunk).toBe("function");
    return requests[0];
  };

  const sendChunk = async (request, text, isComplete = false) => {
    request.args.onStreamChunk({ text, isComplete });
    await flushAsync();
  };

  test("partial text hides placeholder tags and decodes entities", async () => {
    const request = await startStream(RICH_PARAGRAPH);
    expect(request.args.text).toBe(
      "Read the <i1>full report</i1> on <i2>Tom &amp; Jerry</i2> today"
    );

    await sendChunk(request, "今天請閱讀<i2>湯姆 &amp; 傑利</i2>的<i1>完整報");

    const inner = innerOf();
    expect(inner.textContent).not.toContain("<i");
    expect(inner.textContent).not.toContain("</i");
    expect(inner.textContent).not.toContain("&amp;");
    expect(inner.textContent).toBe("今天請閱讀湯姆 & 傑利的完整報");
    // 暫時譯文仍是純文字節點，不會解析成 HTML
    expect(inner.children).toHaveLength(0);
  });

  test("an unfinished tag or entity at the end of a chunk is not shown", async () => {
    const request = await startStream(RICH_PARAGRAPH);

    await sendChunk(request, "今天請閱讀<i2>湯姆 &am");
    expect(innerOf().textContent).toBe("今天請閱讀湯姆 ");

    await sendChunk(request, "今天請閱讀<i2>湯姆 &amp; 傑利</i2>的<i");
    expect(innerOf().textContent).toBe("今天請閱讀湯姆 & 傑利的");

    await sendChunk(request, "今天請閱讀<i2>湯姆 &amp; 傑利</i");
    expect(innerOf().textContent).toBe("今天請閱讀湯姆 & 傑利");
  });

  test("{n} placeholders show the plain text of the original element, images show nothing", async () => {
    const request = await startStream(
      '<main id="root"><p id="target">Run <code>npm test &amp; lint</code> then look at <img src="a.png"> twice</p></main>'
    );
    expect(request.args.text).toBe("Run {1} then look at {2} twice");

    await sendChunk(request, "執行 {1} 後看 {2} 兩次");
    expect(innerOf().textContent).toBe("執行 npm test & lint 後看  兩次");

    await sendChunk(request, "執行 {1} 後看 {");
    expect(innerOf().textContent).toBe("執行 npm test & lint 後看 ");
  });

  test("a complete chunk is cleaned too, and the final result restores the markup", async () => {
    const request = await startStream(RICH_PARAGRAPH);
    const finalText = "今天請閱讀<i2>湯姆 &amp; 傑利</i2>的<i1>完整報告</i1>";

    await sendChunk(request, finalText, true);
    expect(innerOf().textContent).toBe("今天請閱讀湯姆 & 傑利的完整報告");

    request.resolve({ trText: finalText, isSame: false });
    await flushAsync();

    const inner = innerOf();
    const link = inner.querySelector('a[href="#r"]');
    expect(link).not.toBeNull();
    expect(link.textContent).toBe("完整報告");
    expect(inner.querySelector("b").textContent).toBe("湯姆 & 傑利");
  });

  test("a request that fails within a frame of a partial chunk keeps its retry icon", async () => {
    const request = await startStream(RICH_PARAGRAPH);

    // 部分譯文排進下一個畫格後，請求在同一個畫格內就失敗
    request.args.onStreamChunk({ text: "今天請閱讀", isComplete: false });
    request.reject(new Error("stream broke"));
    // 先讓失敗處理完、畫出重試圖示，再讓排好的畫格執行
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    const wrapper = document.querySelector(`.${Translator.KISS_CLASS.warpper}`);
    expect(
      wrapper.querySelector(`.${Translator.KISS_CLASS.retry}`)
    ).not.toBeNull();
    await flushAsync();

    // 畫格不能把重試圖示清掉、換回暫時譯文
    expect(
      wrapper.querySelector(`.${Translator.KISS_CLASS.retry}`)
    ).not.toBeNull();
    expect(wrapper.textContent).not.toContain("今天請閱讀");
  });
});
