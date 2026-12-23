/**
 * 擴充功能重新載入或更新之後（執行環境失效）翻譯器要「凍結」：
 * 1. freeze()：已經翻好的譯文留著，載入中的容器拿掉，之後不再送請求、不再因為頁面變動清掉譯文。
 * 2. 翻譯請求因為執行環境失效而失敗時，不再每一段各畫一個按不動的重試圖示：
 *    拿掉自己這組的容器、凍結，並回報給管理器（由它在頁面上方提示重新整理）。
 *    只是錯誤訊息長得像、擴充功能其實還活著時，照舊顯示重試圖示。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true：預設回傳 undefined（一般網頁），要當成章節 iframe 時在測試裡設定
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
jest.mock("./readerPage", () => ({
  ...jest.requireActual("./readerPage"),
  watchPageShown: jest.fn(),
}));
// 擴充功能的 runtime：id 有值是還活著，沒有就是已失效（見 libs/extContext.js）
jest.mock("./browser", () => ({
  get browser() {
    return mockBrowser;
  },
}));
// 🔒 重試圖示只認真實的點擊；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實操作
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const { createHostRelayout } = require("./hostRelayout");
const { fakeHostRelayout } = require("./hostRelayout.testUtils");
const { watchPageShown } = require("./readerPage");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST } = require("../config");
const { CONTEXT_INVALIDATED_MESSAGE, onContextLost } = require("./extContext");

let mockBrowser;
const alive = () => {
  mockBrowser = { runtime: { id: "cocogo-test-extension-id" } };
};
const lose = () => {
  mockBrowser = { runtime: {} };
};

const testApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === "Gemini"),
  key: "sk-test-freeze",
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
let cleanups = [];

const lastRequestFor = (snippet) => {
  const matched = requests.filter(({ args }) => args.text.includes(snippet));
  return matched[matched.length - 1];
};

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = (rule = {}, setting = {}, extra = {}) =>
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
    ...extra,
  });

const wrappersOf = (host) =>
  [...host.children].filter((child) =>
    child.classList.contains(Translator.KISS_CLASS.warpper)
  );
const innerOf = (wrapper) =>
  wrapper.querySelector(`.${Translator.KISS_CLASS.inner}`);
const allRetryIcons = () =>
  document.querySelectorAll(`.${Translator.KISS_CLASS.retry}`);
const busyCount = () => document.querySelectorAll('[aria-busy="true"]').length;

const PARAGRAPHS = ["Alpha", "Bravo", "Charlie"];
const host = (name) => document.getElementById(name);
const buildPage = (names = PARAGRAPHS) => {
  document.body.innerHTML = `<main id="root">${names
    .map((name) => `<p id="${name}">${name} paragraph of the story</p>`)
    .join("")}</main>`;
};
const succeed = async (names) => {
  names.forEach((name) =>
    lastRequestFor(name).resolve({ trText: `${name} 譯文`, isSame: false })
  );
  await flushAsync();
};
const fail = async (names, makeError) => {
  names.forEach((name) => lastRequestFor(name).reject(makeError()));
  await flushAsync();
};
const contextError = () => new Error(CONTEXT_INVALIDATED_MESSAGE);

const paragraphObserver = () =>
  observers.filter((io) => io.options?.rootMargin !== undefined).pop();

const realClick = () => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  event.mockTrusted = true;
  return event;
};

const listenForLoss = () => {
  const listener = jest.fn();
  cleanups.push(onContextLost(listener));
  return listener;
};

describe("Translator after the extension context is lost", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    alive();
    document.documentElement.innerHTML = "<head></head><body></body>";
    requests = [];
    observers = [];
    cleanups = [];
    apiTranslate.mockImplementation((args) => {
      const request = { args, ...deferred() };
      requests.push(request);
      return request.promise;
    });

    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      constructor(callback, options) {
        this.callback = callback;
        this.options = options;
        this.connected = true;
        observers.push(this);
      }
      observe(target) {
        this.connected = true;
        this.callback([{ target, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {
        this.connected = false;
      }
    };
    originalCSSStyleSheet = global.CSSStyleSheet;
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
    window.scrollBy = jest.fn();
  });

  afterEach(() => {
    cleanups.forEach((cleanup) => cleanup());
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  const start = async (rule, names) => {
    buildPage(names);
    const translator = createTranslator(rule);
    await flushAsync();
    expect(requests).toHaveLength((names || PARAGRAPHS).length);
    return translator;
  };

  describe("freeze()", () => {
    test("keeps finished translations and removes only the loading ones", async () => {
      const translator = await start();
      await succeed(["Alpha"]);
      expect(busyCount()).toBe(2);

      translator.freeze();

      expect(innerOf(wrappersOf(host("Alpha"))[0]).textContent).toBe(
        "Alpha 譯文"
      );
      expect(wrappersOf(host("Bravo"))).toHaveLength(0);
      expect(wrappersOf(host("Charlie"))).toHaveLength(0);
      expect(busyCount()).toBe(0);
      // 原文都還在
      PARAGRAPHS.forEach((name) =>
        expect(host(name).textContent).toContain(`${name} paragraph`)
      );
    });

    test("a late answer is not written and a late failure draws no retry icon", async () => {
      const translator = await start();
      await succeed(["Alpha"]);
      translator.freeze();

      await succeed(["Bravo"]);
      await fail(["Charlie"], () => new TypeError("Failed to fetch"));

      expect(wrappersOf(host("Bravo"))).toHaveLength(0);
      expect(wrappersOf(host("Charlie"))).toHaveLength(0);
      expect(allRetryIcons()).toHaveLength(0);
    });

    test("translation-only: finished paragraphs stay translated, loading ones show the original again", async () => {
      const translator = await start({ transOnly: "true" });
      await succeed(["Alpha"]);

      translator.freeze();

      // 翻好的那一段：原文仍收在譯文容器裡，畫面上只有譯文
      const alpha = host("Alpha");
      expect(alpha.textContent).toContain("Alpha 譯文");
      expect(
        [...alpha.childNodes].some(
          (node) =>
            node.nodeType === Node.TEXT_NODE &&
            node.nodeValue.includes("Alpha paragraph")
        )
      ).toBe(false);
      // 等不到譯文的段落：容器拿掉，原文原樣留在畫面上，不會變成空白
      expect(host("Bravo").textContent).toBe("Bravo paragraph of the story");
      expect(host("Charlie").textContent).toBe(
        "Charlie paragraph of the story"
      );
    });

    test("stops watching the page: new paragraphs and page changes send nothing and remove nothing", async () => {
      const translator = await start();
      await succeed(PARAGRAPHS);
      const sent = requests.length;
      const io = paragraphObserver();

      translator.freeze();
      expect(io.connected).toBe(false);

      // 網頁自己加了一段、改了已翻好那一段的文字：凍結前會重新掃描（先清掉譯文再重翻）
      const added = document.createElement("p");
      added.id = "Delta";
      added.textContent = "Delta paragraph of the story";
      document.getElementById("root").appendChild(added);
      host("Alpha").firstChild.nodeValue = "Alpha paragraph was edited";
      // 觀察者晚一步才回報的段落
      io.callback([{ target: added, isIntersecting: true }]);
      jest.advanceTimersByTime(1000);
      await flushAsync();

      expect(requests).toHaveLength(sent);
      expect(wrappersOf(added)).toHaveLength(0);
      expect(wrappersOf(host("Alpha"))).toHaveLength(1);
      expect(wrappersOf(host("Bravo"))).toHaveLength(1);
    });

    test("the public switches no longer start anything", async () => {
      const translator = await start({ transOpen: "false" }, ["Alpha"]).catch(
        () => null
      );
      // transOpen 是 false 時一開始不會送請求，上面的 start 會因為請求數不符而丟錯；這裡自己建立
      expect(translator).toBeNull();
      buildPage(["Alpha"]);
      requests = [];
      const idle = createTranslator({ transOpen: "false" });
      await flushAsync();
      idle.freeze();

      idle.enable();
      idle.toggle();
      idle.toggleTransOnly();
      idle.updateRule({ toLang: "ja" });
      idle.rescan();
      await flushAsync();

      expect(requests).toHaveLength(0);
      expect(idle.rule.transOpen).toBe("false");
      expect(idle.rule.toLang).toBe("zh-TW");
    });

    // 章節 iframe：拿掉載入中的容器後章節變短，要請閱讀器重排一次；監看不能停，譯文還在頁面上。
    // 看翻頁的也不能停：不知道讀者翻到哪裡，重排之後會被帶到別的一頁
    test("asks the reader to re-measure once and keeps the layout watch alive", async () => {
      const relayout = fakeHostRelayout();
      const stopPageWatch = jest.fn();
      createHostRelayout.mockReturnValue(relayout);
      watchPageShown.mockReturnValue(stopPageWatch);
      const translator = await start();
      await succeed(["Alpha"]);
      relayout.schedule.mockClear();

      translator.freeze();

      expect(relayout.schedule).toHaveBeenCalledTimes(1);
      expect(relayout.stop).not.toHaveBeenCalled();
      expect(stopPageWatch).not.toHaveBeenCalled();

      translator.stop();
      expect(relayout.stop).toHaveBeenCalledTimes(1);
      expect(stopPageWatch).toHaveBeenCalledTimes(1);
    });

    test("a retry icon left on the page asks for the reload hint instead of resending", async () => {
      const translator = await start();
      await succeed(["Alpha"]);
      await fail(["Bravo"], () => new TypeError("Failed to fetch"));
      await succeed(["Charlie"]);
      expect(allRetryIcons()).toHaveLength(1);
      const sent = requests.length;
      const listener = listenForLoss();

      lose();
      translator.freeze();
      allRetryIcons()[0].dispatchEvent(realClick());
      await flushAsync();

      expect(requests).toHaveLength(sent);
      expect(allRetryIcons()).toHaveLength(1);
      expect(listener).toHaveBeenCalledWith({ inUse: true });
    });
  });

  describe("a request that fails because the context is gone", () => {
    test("draws no retry icons, drops the loading containers and reports it", async () => {
      await start();
      await succeed(["Alpha"]);
      const listener = listenForLoss();

      lose();
      await fail(["Bravo"], contextError);

      // 以前：Bravo 與 Charlie 各一個重試圖示，文字都是「請重新整理分頁」，按了也沒用
      expect(allRetryIcons()).toHaveLength(0);
      expect(wrappersOf(host("Bravo"))).toHaveLength(0);
      // 同一個翻譯器其他還在載入中的段落也一起收掉（已經凍結）
      expect(wrappersOf(host("Charlie"))).toHaveLength(0);
      expect(busyCount()).toBe(0);
      expect(innerOf(wrappersOf(host("Alpha"))[0]).textContent).toBe(
        "Alpha 譯文"
      );
      expect(listener).toHaveBeenCalledWith({ inUse: true });
    });

    // Chrome 失效後常見的是「讀不到 undefined 的屬性」而不是那一句固定的訊息
    test("any error counts once runtime.id is gone", async () => {
      await start();
      lose();

      await fail(
        ["Alpha"],
        () =>
          new TypeError("Cannot read properties of undefined (reading 'local')")
      );

      expect(allRetryIcons()).toHaveLength(0);
      expect(busyCount()).toBe(0);
    });

    test("nothing is sent afterwards, not even for the stale-run resend", async () => {
      const translator = await start();
      const sent = requests.length;

      // 關閉再開啟：舊一輪的請求還沒回來，新一輪又送了一次
      translator.disable();
      translator.enable();
      await flushAsync();
      const afterToggle = requests.length;
      expect(afterToggle).toBeGreaterThan(sent);

      lose();
      requests.forEach((request) => request.reject(contextError()));
      await flushAsync();

      expect(requests).toHaveLength(afterToggle);
      expect(allRetryIcons()).toHaveLength(0);
      expect(busyCount()).toBe(0);
    });

    // 只是訊息長得像（例如串流連線中斷時我們自己丟的同一句），擴充功能其實還活著：照舊可以重試
    test("a look-alike message while the extension is alive still gets a retry icon", async () => {
      await start();
      const listener = listenForLoss();

      await fail(["Alpha"], contextError);

      expect(allRetryIcons()).toHaveLength(1);
      expect(wrappersOf(host("Alpha"))).toHaveLength(1);
      expect(listener).not.toHaveBeenCalled();
      // 沒有凍結：其他段落照常翻完
      await succeed(["Bravo"]);
      expect(innerOf(wrappersOf(host("Bravo"))[0]).textContent).toBe(
        "Bravo 譯文"
      );
    });
  });
});

/**
 * 讀者啟動後實際改過的規則欄位（runtimeOverrides）：頂層 frame 靠這份紀錄告訴之後才建立的子 frame
 * 「這個分頁改過什麼」（Kobo 換了翻譯服務或樣式後翻到新的一章，見 libs/frameState.js）。
 */
describe("Translator runtimeOverrides", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    alive();
    document.documentElement.innerHTML = "<head></head><body></body>";
    buildPage(["Alpha"]);
    apiTranslate.mockImplementation(() => new Promise(() => {}));
    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      observe() {}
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

  test("starts empty: fields that only come from the stored rule are not overrides", () => {
    const translator = createTranslator({ transOpen: "false" });
    expect(translator.runtimeOverrides).toEqual({});
  });

  test("records the fields a rule update actually changed, with their latest value", () => {
    const translator = createTranslator({
      transOpen: "false",
      textStyle: "under_line",
    });

    translator.updateRule({ toLang: "ja", textStyle: "under_line" });
    translator.updateRule({ apiSlug: "SecondService" });
    translator.updateRule({ toLang: "ko" });

    // textStyle 送來的值和原本一樣，不算改過
    expect(translator.runtimeOverrides).toEqual({
      toLang: "ko",
      apiSlug: "SecondService",
    });
  });

  test("changing a field back keeps it recorded, so later frames follow the latest choice", () => {
    const translator = createTranslator({ transOpen: "false" });

    translator.updateRule({ toLang: "ja" });
    translator.updateRule({ toLang: "zh-TW" });

    expect(translator.runtimeOverrides).toEqual({ toLang: "zh-TW" });
  });

  test("ignores fields outside the runtime whitelist and invalid values", () => {
    const translator = createTranslator({ transOpen: "false" });

    translator.updateRule({
      selector: "script",
      injectCss: "body{display:none}",
      transOpen: "true",
      autoScan: "yes",
      toLang: 42,
    });

    expect(translator.runtimeOverrides).toEqual({});
  });

  test("the style shortcut counts as an override", () => {
    const translator = createTranslator({ transOpen: "false" });
    translator.toggleStyle();
    expect(translator.runtimeOverrides).toEqual({
      textStyle: translator.rule.textStyle,
    });
  });

  // SPA 換頁時管理器重建翻譯器，把上一個實例的紀錄交接過來
  test("can be handed over to a new instance, validated again", () => {
    const translator = createTranslator(
      { transOpen: "false", toLang: "ja" },
      {},
      {
        runtimeOverrides: {
          toLang: "ja",
          injectCss: "body{display:none}",
          apiSlug: { not: "a string" },
        },
      }
    );

    expect(translator.runtimeOverrides).toEqual({ toLang: "ja" });
  });

  test("the getter returns a copy", () => {
    const translator = createTranslator({ transOpen: "false" });
    translator.updateRule({ toLang: "ja" });

    translator.runtimeOverrides.toLang = "tampered";
    expect(translator.runtimeOverrides).toEqual({ toLang: "ja" });
  });
});
