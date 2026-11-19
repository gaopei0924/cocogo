/**
 * 回歸測試：過期的翻譯結果（關閉再開啟翻譯、懸停再觸發）不能刪掉新的譯文，
 * 也不能在「僅顯示譯文」模式下把原文搬進已移除的容器，讓整段文字消失。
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
const { Translator } = require("./translator");
const { DEFAULT_API_LIST } = require("../config");

const testApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === "Gemini"),
  key: "sk-test-stale-result",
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

const trackRequests = () => {
  apiTranslate.mockImplementation((args) => {
    const request = { args, ...deferred() };
    requests.push(request);
    return request.promise;
  });
};

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const mouseMove = () => {
  const event = new MouseEvent("mousemove", {
    bubbles: true,
    clientX: 20,
    clientY: 20,
  });
  event.mockTrusted = true;
  return event;
};

// 真實滑鼠移到段落上，等懸停的防抖時間過去
const hoverNode = async (node) => {
  node.dispatchEvent(mouseMove());
  jest.advanceTimersByTime(100);
  await Promise.resolve();
  await Promise.resolve();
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

const createHoverTranslator = (rule = {}) =>
  createTranslator(
    { transOpen: "false", ...rule },
    {
      preInit: true,
      mouseHoverSetting: {
        useMouseHover: true,
        mouseHoverKey: [],
        mouseHoverKey2: [],
      },
    }
  );

const wrappersOf = (host) =>
  [...host.children].filter((child) =>
    child.classList.contains(Translator.KISS_CLASS.warpper)
  );

const innerOf = (wrapper) =>
  wrapper.querySelector(`.${Translator.KISS_CLASS.inner}`);

const backupOf = (wrapper) =>
  wrapper.querySelector(`:scope > template.${Translator.KISS_CLASS.backup}`);

const PARAGRAPH = '<main id="root"><p id="target">Hello stale world</p></main>';

describe("Translator stale results", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    requests = [];
    observers = [];
    trackRequests();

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

  test("bilingual: an old response arriving after the new one leaves the new translation in place", async () => {
    document.body.innerHTML = PARAGRAPH;
    const host = document.getElementById("target");

    const translator = createTranslator();
    await flushAsync();
    const [staleRequest] = requests;

    translator.disable();
    translator.enable();
    await flushAsync();
    expect(requests).toHaveLength(2);
    const freshRequest = requests[1];

    freshRequest.resolve({ trText: "新的譯文", isSame: false });
    await flushAsync();
    staleRequest.resolve({ trText: "舊的譯文", isSame: false });
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("新的譯文");
    expect(host.textContent).toContain("Hello stale world");
  });

  test("translation-only: a stale response never empties the paragraph", async () => {
    document.body.innerHTML = PARAGRAPH;
    const host = document.getElementById("target");

    const translator = createTranslator({ transOnly: "true" });
    await flushAsync();
    const [staleRequest] = requests;

    translator.disable();
    translator.enable();
    await flushAsync();
    const freshRequest = requests[1];

    staleRequest.resolve({ trText: "舊的譯文", isSame: false });
    await flushAsync();
    expect(host.textContent).toContain("Hello stale world");

    freshRequest.resolve({ trText: "新的譯文", isSame: false });
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("新的譯文");
    // 原文收進這個 wrapper 的備份範本，之後關閉翻譯還能還原
    const backup = backupOf(wrappers[0]);
    expect(backup).not.toBeNull();
    expect(backup.content.textContent).toBe("Hello stale world");
  });

  test("translation-only: a page edit that rescans the paragraph mid-request keeps the original text", async () => {
    document.body.innerHTML = PARAGRAPH;
    const host = document.getElementById("target");

    createTranslator({ transOnly: "true" });
    await flushAsync();
    expect(requests).toHaveLength(1);

    // 網頁自己改了段落文字：同一輪（執行輪次不變）重新掃描，舊 wrapper 被移除後再送一次
    host.firstChild.nodeValue = "Hello stale world!";
    for (let i = 0; i < 5; i += 1) {
      await flushAsync();
    }
    expect(requests).toHaveLength(2);

    requests[1].resolve({ trText: "新的譯文", isSame: false });
    await flushAsync();
    // 舊請求最後才回來：不能把原文從新 wrapper 的備份搬進已移除的舊 wrapper
    requests[0].resolve({ trText: "舊的譯文", isSame: false });
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("新的譯文");
    expect(backupOf(wrappers[0]).content.textContent).toBe(
      "Hello stale world!"
    );
  });

  test("a hover translation still pending when page translation is turned on ends up translated", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello hover world</p></main>';
    const host = document.getElementById("target");

    const translator = createHoverTranslator();
    await flushAsync();
    await hoverNode(host);
    expect(requests).toHaveLength(1);

    // 回應回來前才開啟整頁翻譯：執行輪次換了，但這個 wrapper 沒被清掉，
    // 新一輪也因為段落已標記為已處理而跳過它
    translator.enable();
    await flushAsync();
    requests[0].resolve({ trText: "舊一輪的譯文", isSame: false });
    await flushAsync();

    // 用新一輪重送同一組，段落不能停在「已處理但沒有譯文」
    expect(requests).toHaveLength(2);
    expect(requests[1].args.text).toContain("Hello hover world");
    requests[1].resolve({ trText: "懸停譯文", isSame: false });
    await flushAsync();

    expect(wrappersOf(host)).toHaveLength(1);
    expect(innerOf(wrappersOf(host)[0]).textContent).toBe("懸停譯文");

    // 捲出畫面再捲回來不會再翻一次
    const io = observers[observers.length - 1];
    io.callback([{ target: host, isIntersecting: false }]);
    io.callback([{ target: host, isIntersecting: true }]);
    await flushAsync();
    expect(requests).toHaveLength(2);
    expect(wrappersOf(host)).toHaveLength(1);
  });

  test("turning page translation on mid-request re-sends only the group that was still pending", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">First hover line<br>Second hover line</p></main>';
    const host = document.getElementById("target");
    const requestFor = (snippet) =>
      requests.filter(({ args }) => args.text.includes(snippet));

    const translator = createHoverTranslator();
    await flushAsync();
    await hoverNode(host);
    expect(requests).toHaveLength(2);

    requestFor("First hover")[0].resolve({ trText: "第一行", isSame: false });
    await flushAsync();
    translator.enable();
    await flushAsync();
    requestFor("Second hover")[0].resolve({
      trText: "舊一輪的第二行",
      isSame: false,
    });
    await flushAsync();

    // 已完成的第一行不重送，只重送還在等回應的第二行
    expect(requestFor("First hover")).toHaveLength(1);
    expect(requestFor("Second hover")).toHaveLength(2);
    requestFor("Second hover")[1].resolve({ trText: "第二行", isSame: false });
    await flushAsync();

    expect(
      wrappersOf(host).map((wrapper) => innerOf(wrapper).textContent)
    ).toEqual(["第一行", "第二行"]);
  });

  test("a hover request that fails after page translation is turned on ends with a retry icon", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello hover world</p></main>';
    const host = document.getElementById("target");

    const translator = createHoverTranslator();
    await flushAsync();
    await hoverNode(host);
    translator.enable();
    await flushAsync();
    requests[0].reject(new Error("network down"));
    await flushAsync();

    // 舊一輪的失敗不畫錯誤，改用新一輪重送；重送也失敗才顯示重試圖示
    expect(requests).toHaveLength(2);
    requests[1].reject(new Error("network down"));
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(
      wrappers[0].querySelector(`.${Translator.KISS_CLASS.retry}`)
    ).not.toBeNull();
  });

  test("hover retrigger while a translation-only request is pending keeps the paragraph", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello hover world</p></main>';
    const host = document.getElementById("target");

    createHoverTranslator({ transOnly: "true" });
    await flushAsync();
    await hoverNode(host);
    expect(requests).toHaveLength(1);
    expect(wrappersOf(host)).toHaveLength(1);

    // 沒設懸停快捷鍵時，每次防抖後的滑鼠移動都會再切換一次
    await hoverNode(host);
    requests[0].resolve({ trText: "懸停譯文", isSame: false });
    await flushAsync();

    expect(host.innerHTML).not.toBe("");
    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("懸停譯文");
    expect(backupOf(wrappers[0]).content.textContent).toBe("Hello hover world");
    expect(requests).toHaveLength(1);
  });

  test("a failed translation (retry icon) can still be removed by a hover retrigger", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello hover world</p></main>';
    const host = document.getElementById("target");

    createHoverTranslator();
    await flushAsync();
    await hoverNode(host);
    requests[0].reject(new Error("network down"));
    await flushAsync();
    const [failed] = wrappersOf(host);
    expect(
      failed.querySelector(`.${Translator.KISS_CLASS.retry}`)
    ).not.toBeNull();

    await hoverNode(host);

    expect(wrappersOf(host)).toHaveLength(0);
    expect(host.textContent).toBe("Hello hover world");
  });
});
