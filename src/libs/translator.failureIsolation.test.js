/**
 * 回歸測試：翻譯請求失敗或過期時，只能處理「自己這一組」的譯文容器（wrapper）。
 * 一個段落常被 <br> 切成好幾組，各組各自送請求；某組失敗不能把重試圖示畫到別組、
 * 不能清掉別組已完成的譯文，也不能讓自己那組一直轉圈。
 * 關閉再開啟翻譯或重新掃描後，舊請求的成功或失敗都不能動到新一輪的 wrapper。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// 序列化時會呼叫 escapeHTML；測試用它在建立 wrapper 之前丟錯
jest.mock("./html", () => {
  const actual = jest.requireActual("./html");
  return { ...actual, escapeHTML: jest.fn(actual.escapeHTML) };
});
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
const { kissLog } = require("./log");
const { escapeHTML } = require("./html");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST } = require("../config");

const realEscapeHTML = jest.requireActual("./html").escapeHTML;

const testApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === "Gemini"),
  key: "sk-test-failure-isolation",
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
let observers = [];

// 每個 apiTranslate 呼叫都回傳一個由測試決定何時完成的 promise
const trackRequests = () => {
  apiTranslate.mockImplementation((args) => {
    const request = { args, ...deferred() };
    requests.push(request);
    return request.promise;
  });
};

const requestsFor = (snippet) =>
  requests.filter(({ args }) => args.text.includes(snippet));

const lastRequestFor = (snippet) => {
  const matched = requestsFor(snippet);
  return matched[matched.length - 1];
};

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const httpError = () =>
  new Error(
    JSON.stringify({
      status: 429,
      statusText: "Too Many Requests",
      response: { error: { message: "Rate limit reached." } },
    })
  );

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
      apiSlug: testApi.apiSlug,
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [testApi],
      ...setting,
    },
  });

const wrappersOf = (host) =>
  [...host.children].filter((child) =>
    child.classList.contains(Translator.KISS_CLASS.warpper)
  );

const innerOf = (wrapper) =>
  wrapper.querySelector(`.${Translator.KISS_CLASS.inner}`);

const retryIconOf = (wrapper) =>
  wrapper.querySelector(`.${Translator.KISS_CLASS.retry}`);

// 載入動畫以 svg 元素判斷（不依賴 SMIL 或 WAAPI 的實作），排除重試圖示本身也是 svg
const hasLoader = (wrapper) =>
  [...wrapper.querySelectorAll("svg")].some(
    (svg) => !svg.classList.contains(Translator.KISS_CLASS.retry)
  );

// 捲出畫面再捲回來：IntersectionObserver 再次回報這個段落進入視窗
const reIntersect = (target) => {
  const io = observers[observers.length - 1];
  io.callback([{ target, isIntersecting: false }]);
  io.callback([{ target, isIntersecting: true }]);
};

const realClick = () => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  event.mockTrusted = true;
  return event;
};

const TWO_GROUPS =
  '<main id="root"><p id="target">First line here<br>Second line here</p></main>';

describe("Translator failure isolation", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    requests = [];
    observers = [];
    trackRequests();
    escapeHTML.mockImplementation(realEscapeHTML);

    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
        observers.push(this);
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

  test("both groups rejected: each wrapper gets its own retry icon and none keeps spinning", async () => {
    document.body.innerHTML = TWO_GROUPS;
    const host = document.getElementById("target");

    createTranslator();
    await flushAsync();
    expect(wrappersOf(host)).toHaveLength(2);

    lastRequestFor("First line").reject(httpError());
    lastRequestFor("Second line").reject(httpError());
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(2);
    wrappers.forEach((wrapper) => {
      expect(retryIconOf(wrapper)).not.toBeNull();
      expect(hasLoader(wrapper)).toBe(false);
    });
  });

  test("a late failure of the first group keeps the second group's translation", async () => {
    document.body.innerHTML = TWO_GROUPS;
    const host = document.getElementById("target");

    createTranslator();
    await flushAsync();

    lastRequestFor("Second line").resolve({
      trText: "第二行譯文",
      isSame: false,
    });
    await flushAsync();
    lastRequestFor("First line").reject(httpError());
    await flushAsync();

    const [first, second] = wrappersOf(host);
    expect(innerOf(second).textContent).toBe("第二行譯文");
    expect(retryIconOf(second)).toBeNull();
    expect(retryIconOf(first)).not.toBeNull();
    expect(hasLoader(first)).toBe(false);
  });

  test("a real click on the first group's retry icon re-sends only that group", async () => {
    document.body.innerHTML = TWO_GROUPS;
    const host = document.getElementById("target");

    createTranslator();
    await flushAsync();
    lastRequestFor("Second line").resolve({
      trText: "第二行譯文",
      isSame: false,
    });
    lastRequestFor("First line").reject(httpError());
    await flushAsync();

    const sentBefore = requests.length;
    retryIconOf(wrappersOf(host)[0]).dispatchEvent(realClick());
    await flushAsync();

    expect(requests).toHaveLength(sentBefore + 1);
    expect(requests[requests.length - 1].args.text).toContain("First line");
    expect(wrappersOf(host)).toHaveLength(2);

    lastRequestFor("First line").resolve({
      trText: "第一行譯文",
      isSame: false,
    });
    await flushAsync();

    const texts = wrappersOf(host).map(
      (wrapper) => innerOf(wrapper).textContent
    );
    expect(texts).toEqual(["第一行譯文", "第二行譯文"]);
  });

  test("after a successful retry, scrolling back does not translate the paragraph again", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello world again</p></main>';
    const host = document.getElementById("target");

    createTranslator();
    await flushAsync();
    lastRequestFor("Hello world").reject(httpError());
    await flushAsync();

    retryIconOf(wrappersOf(host)[0]).dispatchEvent(realClick());
    await flushAsync();
    lastRequestFor("Hello world").resolve({
      trText: "你好世界",
      isSame: false,
    });
    await flushAsync();
    const sentAfterRetry = requests.length;

    reIntersect(host);
    await flushAsync();

    expect(requests).toHaveLength(sentAfterRetry);
    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("你好世界");
  });

  test("a failure before the group's wrapper exists leaves the sibling group alone", async () => {
    escapeHTML.mockImplementation((text) => {
      if (String(text).includes("Broken")) {
        throw new Error("serialize failed");
      }
      return realEscapeHTML(text);
    });
    document.body.innerHTML =
      '<main id="root"><p id="target">Healthy line here<br>Broken line here</p></main>';
    const host = document.getElementById("target");

    createTranslator();
    await flushAsync();

    // 失敗的那組還沒建立 wrapper，只記錄錯誤；另一組的 wrapper 仍在等回應
    expect(kissLog).toHaveBeenCalledWith(
      "translate group error: ",
      expect.stringContaining("serialize failed")
    );
    let wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(retryIconOf(wrappers[0])).toBeNull();
    expect(hasLoader(wrappers[0])).toBe(true);

    lastRequestFor("Healthy line").resolve({
      trText: "正常的一行",
      isSame: false,
    });
    await flushAsync();

    wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("正常的一行");

    // 序列化失敗每次都會重演：捲出再捲回來不能把已翻好的那組再翻一次
    reIntersect(host);
    await flushAsync();
    expect(requests).toHaveLength(1);
    expect(wrappersOf(host)).toHaveLength(1);
  });

  test("a failure before the first group's wrapper exists does not re-translate the later group", async () => {
    escapeHTML.mockImplementation((text) => {
      if (String(text).includes("Broken")) {
        throw new Error("serialize failed");
      }
      return realEscapeHTML(text);
    });
    // 失敗的那組在前面：它的 catch 執行時，後面那組的 wrapper 還沒建立
    document.body.innerHTML =
      '<main id="root"><p id="target">Broken line here<br>Healthy line here</p></main>';
    const host = document.getElementById("target");

    createTranslator();
    await flushAsync();
    lastRequestFor("Healthy line").resolve({
      trText: "正常的一行",
      isSame: false,
    });
    await flushAsync();

    for (let i = 0; i < 3; i += 1) {
      reIntersect(host);
      await flushAsync();
    }

    expect(requests).toHaveLength(1);
    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("正常的一行");
  });

  test("a stale success after disable/enable does not remove the new run's wrapper", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello stale world</p></main>';
    const host = document.getElementById("target");

    const translator = createTranslator();
    await flushAsync();
    const staleRequest = lastRequestFor("Hello stale");

    translator.disable();
    translator.enable();
    await flushAsync();
    const freshRequest = lastRequestFor("Hello stale");
    expect(freshRequest).not.toBe(staleRequest);

    staleRequest.resolve({ trText: "舊的譯文", isSame: false });
    await flushAsync();
    freshRequest.resolve({ trText: "新的譯文", isSame: false });
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("新的譯文");
  });

  test("a stale failure after disable/enable draws no retry icon into the new wrapper", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello stale world</p></main>';
    const host = document.getElementById("target");

    const translator = createTranslator();
    await flushAsync();
    const staleRequest = lastRequestFor("Hello stale");

    translator.disable();
    translator.enable();
    await flushAsync();
    const freshRequest = lastRequestFor("Hello stale");

    staleRequest.reject(new Error("Queue instance was destroyed."));
    await flushAsync();

    let wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(retryIconOf(wrappers[0])).toBeNull();
    expect(hasLoader(wrappers[0])).toBe(true);

    freshRequest.resolve({ trText: "新的譯文", isSame: false });
    await flushAsync();
    wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("新的譯文");
  });

  test("rejections of the old run arriving after rescan() draw no error into the new wrappers", async () => {
    document.body.innerHTML = TWO_GROUPS;
    const host = document.getElementById("target");

    const translator = createTranslator();
    await flushAsync();
    const staleRequests = [...requests];
    expect(staleRequests).toHaveLength(2);

    translator.rescan();
    await flushAsync();
    expect(wrappersOf(host)).toHaveLength(2);

    // 佇列與請求池被清空後，舊任務才非同步地被拒絕（訊息內容不影響判斷）
    staleRequests[0].reject(
      new DOMException("The task pool was cleared.", "AbortError")
    );
    staleRequests[1].reject("the task pool was cleared");
    await flushAsync();

    // 先確認新一輪的兩個 wrapper 都還在，下面的逐一檢查才有意義
    expect(wrappersOf(host)).toHaveLength(2);
    wrappersOf(host).forEach((wrapper) => {
      expect(retryIconOf(wrapper)).toBeNull();
      expect(hasLoader(wrapper)).toBe(true);
    });
  });
});
