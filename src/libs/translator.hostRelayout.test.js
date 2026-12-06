/**
 * Translator 寫入或移除譯文之後要通知章節 iframe 的版面監看（libs/hostRelayout.js），
 * Kobo 閱讀器才會在譯文把章節撐長之後重新量頁數。懸停時暫時顯示原文這類馬上會還原的變動不通知。
 * 版面監看本身的時序另外在 hostRelayout.test.js 測；這裡換成假的，只看 Translator 有沒有通知。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

// CRA 的 Jest 設定 resetMocks: true，每個測試前會清掉 mock 的實作，所以在 beforeEach 裡重設
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
const mockSchedule = jest.fn();
const mockStop = jest.fn();

const { apiTranslate } = require("../apis");
const { createHostRelayout } = require("./hostRelayout");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-host-relayout",
};

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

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

describe("Translator notifies the chapter layout watcher", () => {
  let requests;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello world</p></main>';
    requests = [];
    createHostRelayout.mockImplementation(() => ({
      schedule: mockSchedule,
      stop: mockStop,
    }));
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
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  const translateOnce = async (rule) => {
    const translator = createTranslator(rule);
    await flushAsync();
    expect(requests).toHaveLength(1);
    requests[0].resolve({ trText: "你好世界", isSame: false });
    await flushAsync();
    return translator;
  };

  test("建立時把「載入中的譯文」選擇器交給版面監看", () => {
    createTranslator();

    expect(createHostRelayout).toHaveBeenCalledWith({
      busySelector: 'cocogo-t [aria-busy="true"]',
    });
  });

  test("放進載入中的譯文容器、寫入譯文之後都會通知", async () => {
    createTranslator();
    await flushAsync();
    expect(mockSchedule).toHaveBeenCalled();

    mockSchedule.mockClear();
    requests[0].resolve({ trText: "你好世界", isSame: false });
    await flushAsync();

    expect(document.querySelector("cocogo-t").textContent).toContain(
      "你好世界"
    );
    expect(mockSchedule).toHaveBeenCalled();
  });

  test("關閉翻譯、移除譯文之後也會通知（章節變短，最後會多出空白頁）", async () => {
    const translator = await translateOnce();
    mockSchedule.mockClear();

    translator.disable();

    expect(document.querySelector("cocogo-t")).toBeNull();
    expect(mockSchedule).toHaveBeenCalled();
  });

  test("切換「僅顯示譯文」之後也會通知", async () => {
    const translator = await translateOnce();
    mockSchedule.mockClear();

    translator.toggleTransOnly();
    await flushAsync();

    expect(mockSchedule).toHaveBeenCalled();
  });

  test("懸停時暫時顯示原文、移開再藏起來：不通知", async () => {
    await translateOnce({ transOnly: "true", transOnlyRevert: "true" });
    const wrapper = document.querySelector("cocogo-t");
    // 「僅顯示譯文」把段落裡的原文節點收進備份，<p> 本身還在
    const originalShown = () =>
      document.getElementById("target").textContent.includes("Hello world");
    expect(originalShown()).toBe(false);
    mockSchedule.mockClear();

    wrapper.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    // 滑鼠真的移動了才開始計時（內容從靜止的滑鼠底下換過去時不算）
    wrapper.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    jest.advanceTimersByTime(1000);
    expect(originalShown()).toBe(true);

    wrapper.dispatchEvent(
      new MouseEvent("mouseout", {
        bubbles: true,
        relatedTarget: document.body,
      })
    );
    expect(originalShown()).toBe(false);

    expect(mockSchedule).not.toHaveBeenCalled();
  });

  test("停止翻譯器時停止版面監看", async () => {
    const translator = await translateOnce();

    translator.stop();

    expect(mockStop).toHaveBeenCalledTimes(1);
  });

  // 章節 iframe 不能捲動，量了視口錨點也補償不了，每段都量只是白白強迫重新排版
  test("章節 iframe 不量視口錨點，照樣通知版面監看", async () => {
    const anchor = document.createElement("div");
    anchor.getBoundingClientRect = () => ({ top: 10, width: 100, height: 20 });
    document.body.prepend(anchor);
    document.elementFromPoint = jest.fn(() => anchor);
    try {
      const translator = await translateOnce();
      translator.toggleTransOnly();
      await flushAsync();
      translator.disable();

      expect(document.querySelector("cocogo-t")).toBeNull();
      expect(mockSchedule).toHaveBeenCalled();
      expect(document.elementFromPoint).not.toHaveBeenCalled();
    } finally {
      delete document.elementFromPoint;
    }
  });
});
