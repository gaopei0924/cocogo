/**
 * 回歸測試：譯文還沒回來時切換「僅顯示譯文」。
 * 切換只處理得到已經完成的譯文；還在等回應的段落原本照送出請求當時的設定寫回，
 * 結果同一頁有的段落只剩譯文、有的還是雙語，而且原文與譯文中間的換行已被藏起來，兩者黏在同一行。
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
  key: "sk-test-trans-only-pending",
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
      transOnly: "false",
      apiSlug: testApi.apiSlug,
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      // 長度超過 newlineLength 的段落，原文與譯文之間用 <br> 分隔
      newlineLength: 5,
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

const backupOf = (wrapper) =>
  wrapper.querySelector(`:scope > template.${Translator.KISS_CLASS.backup}`);

// 原文與譯文之間的分隔（長段落是 <br>，短段落是空白）
const separatorOf = (wrapper) =>
  wrapper.querySelector(
    `:scope > br, :scope > span.${Translator.KISS_CLASS.space}`
  );

// 段落裡看得到的原文：直接掛在段落底下的文字節點（收進備份範本的不算）
const visibleOriginal = (host) =>
  [...host.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.nodeValue)
    .join("");

const requestFor = (text) =>
  requests.find((request) => request.args.text.includes(text));

describe("Translator: switching translation-only while a result is pending", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    requests = [];
    trackRequests();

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

  test("turned on while loading: the late result hides the original too", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello pending world</p></main>';
    const host = document.getElementById("target");

    const translator = createTranslator();
    await flushAsync();
    expect(requests).toHaveLength(1);

    translator.toggleTransOnly();
    await flushAsync();
    requests[0].resolve({ trText: "晚到的譯文", isSame: false });
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("晚到的譯文");
    // 原文收進備份範本，頁面上只剩譯文；分隔也跟著藏起來
    expect(visibleOriginal(host)).toBe("");
    expect(backupOf(wrappers[0]).content.textContent).toBe(
      "Hello pending world"
    );
    expect(separatorOf(wrappers[0]).hidden).toBe(true);
    expect(requests).toHaveLength(1);

    // 之後切回雙語，原文要能從備份放回來
    translator.toggleTransOnly();
    await flushAsync();
    expect(visibleOriginal(host)).toBe("Hello pending world");
    expect(separatorOf(wrappersOf(host)[0]).hidden).toBe(false);
  });

  test("turned off while loading: the late result keeps the original and its line break", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello pending world</p></main>';
    const host = document.getElementById("target");

    const translator = createTranslator({ transOnly: "true" });
    await flushAsync();
    expect(requests).toHaveLength(1);

    translator.toggleTransOnly();
    await flushAsync();
    requests[0].resolve({ trText: "晚到的譯文", isSame: false });
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("晚到的譯文");
    expect(visibleOriginal(host)).toBe("Hello pending world");
    expect(backupOf(wrappers[0])).toBeNull();
    expect(separatorOf(wrappers[0]).hidden).toBe(false);
  });

  test("one paragraph finished and one still loading: both end up translation-only", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="first">First finished paragraph</p>' +
      '<p id="second">Second pending paragraph</p></main>';
    const first = document.getElementById("first");
    const second = document.getElementById("second");

    const translator = createTranslator();
    await flushAsync();
    expect(requests).toHaveLength(2);

    requestFor("First finished").resolve({ trText: "第一段", isSame: false });
    await flushAsync();
    translator.toggleTransOnly();
    await flushAsync();
    requestFor("Second pending").resolve({ trText: "第二段", isSame: false });
    await flushAsync();

    [first, second].forEach((host) => {
      const [wrapper] = wrappersOf(host);
      expect(visibleOriginal(host)).toBe("");
      expect(backupOf(wrapper)).not.toBeNull();
      expect(separatorOf(wrapper).hidden).toBe(true);
    });
    expect(innerOf(wrappersOf(first)[0]).textContent).toBe("第一段");
    expect(innerOf(wrappersOf(second)[0]).textContent).toBe("第二段");
  });

  test("a request that fails after the switch shows its retry icon, and the retry follows the new mode", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello pending world</p></main>';
    const host = document.getElementById("target");

    const translator = createTranslator();
    await flushAsync();
    translator.toggleTransOnly();
    await flushAsync();
    requests[0].reject(new Error("network down"));
    await flushAsync();

    const [failed] = wrappersOf(host);
    const retryIcon = failed.querySelector(`.${Translator.KISS_CLASS.retry}`);
    expect(retryIcon).not.toBeNull();
    // 失敗時原文還在頁面上
    expect(visibleOriginal(host)).toBe("Hello pending world");

    const click = new MouseEvent("click", { bubbles: true });
    click.mockTrusted = true;
    retryIcon.dispatchEvent(click);
    await flushAsync();
    expect(requests).toHaveLength(2);
    requests[1].resolve({ trText: "重試的譯文", isSame: false });
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("重試的譯文");
    expect(visibleOriginal(host)).toBe("");
    expect(backupOf(wrappers[0]).content.textContent).toBe(
      "Hello pending world"
    );
  });

  test("a hover translation still loading at the switch is not removed by the next mouse move", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello hover world</p></main>';
    const host = document.getElementById("target");

    const translator = createTranslator(
      { transOpen: "false" },
      {
        preInit: true,
        mouseHoverSetting: {
          useMouseHover: true,
          mouseHoverKey: [],
          mouseHoverKey2: [],
        },
      }
    );
    await flushAsync();
    await hoverNode(host);
    expect(requests).toHaveLength(1);

    translator.updateRule({ transOnly: "true" });
    await flushAsync();
    // 沒設懸停快捷鍵時，每次防抖後的滑鼠移動都會再切換一次；還在等回應的譯文不能被當成已完成而移除
    await hoverNode(host);
    expect(wrappersOf(host)).toHaveLength(1);

    requests[0].resolve({ trText: "懸停譯文", isSame: false });
    await flushAsync();

    const wrappers = wrappersOf(host);
    expect(wrappers).toHaveLength(1);
    expect(innerOf(wrappers[0]).textContent).toBe("懸停譯文");
    expect(visibleOriginal(host)).toBe("");
    expect(requests).toHaveLength(1);
  });
});
