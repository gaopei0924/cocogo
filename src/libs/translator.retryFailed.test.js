/**
 * 翻譯失敗、只剩重試圖示的段落：
 * 1. 按任何一個重試圖示（真實的點擊或 Enter／空白鍵），這個 frame 失敗的組全部重送，各送一次，
 *    翻好的組不動；關閉翻譯、重新掃描、段落被移除之後，舊的失敗紀錄不能再被重送。
 * 2. 暫時性的失敗（逾時、連不上、5xx、不是額度用完的 429）在重試圖示進到畫面上、網路恢復、
 *    回到分頁時自動補翻，每一組只補一次；金鑰、額度、其他 4xx、擴充功能失效一律不自動送。
 * 3. 圖示有名稱、浮層說明按了會怎樣、複製按鈕顯示「已複製」。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true，每個測試前會清掉 mock 的實作：預設回傳 undefined（一般網頁），
// 要當成閱讀器的章節 iframe 時在測試裡另外設定
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
// 🔒 重試圖示與「網路恢復」只認瀏覽器發出的真實事件；jsdom 無法把事件設成 isTrusted，
// 帶 mockTrusted 標記的事件視為真實事件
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
const { Translator } = require("./translator");
const {
  DEFAULT_API_LIST,
  I18N,
  BRAND_COLOR_STRONG,
  SURFACE_DARK,
} = require("../config");
const {
  MISSING_API_KEY_ERROR,
  MODEL_UNAVAILABLE_ERROR,
} = require("./httpError");
const { CONTEXT_INVALIDATED_MESSAGE } = require("./extContext");

const testApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === "Gemini"),
  key: "sk-test-retry-failed",
};
// 不是 AI 的引擎（逾時可以自動補翻一次；AI 服務的逾時不行，見 isTransientTranslateError）
const machineApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === "DeepL"),
  key: "test-retry-failed-deepl",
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
// 重試圖示剛出現時在不在畫面上（先翻的下一頁失敗時不在）
let failedIconInView = true;

const requestsFor = (snippet) =>
  requests.filter(({ args }) => args.text.includes(snippet));

const lastRequestFor = (snippet) => {
  const matched = requestsFor(snippet);
  return matched[matched.length - 1];
};

// 從第 from 個請求開始，各送了哪些段落（照送出的順序）
const sentSince = (from) =>
  requests.slice(from).map(({ args }) => args.text.split(" ")[0]);

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const httpError = (status, error = { message: "Something went wrong." }) =>
  new Error(JSON.stringify({ status, statusText: "", response: { error } }));
const networkError = () => new TypeError("Failed to fetch");
const timeoutError = () =>
  new DOMException("The operation timed out.", "TimeoutError");
const namedError = (name, message) =>
  Object.assign(new Error(message), { name });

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

const retryIconOf = (host) =>
  host.querySelector(`.${Translator.KISS_CLASS.retry}`);

const allRetryIcons = () =>
  document.querySelectorAll(`.${Translator.KISS_CLASS.retry}`);

const trusted = (event) => {
  event.mockTrusted = true;
  return event;
};
const realClick = () =>
  trusted(new MouseEvent("click", { bubbles: true, cancelable: true }));
const realKey = (key) =>
  trusted(new KeyboardEvent("keydown", { key, bubbles: true }));

// 兩個觀察者：看段落的（帶 rootMargin，決定要翻哪些段落）與看重試圖示的（不帶，決定要不要自動補翻）
const isParagraphObserver = (io) => io.options?.rootMargin !== undefined;
const paragraphObserver = () => observers.filter(isParagraphObserver).pop();
const iconObserver = () => observers.find((io) => !isParagraphObserver(io));
// 觀察者看的是包著重試圖示的那個小容器
const iconBoxOf = (target) => retryIconOf(target).parentElement;
const reportIcons = (targets, isIntersecting) =>
  iconObserver().callback(
    targets.map((target) => ({ target: iconBoxOf(target), isIntersecting }))
  );
// 重試圖示進到畫面上（翻到那一頁、捲到那一段）
const comeIntoView = (...targets) => reportIcons(targets, true);
// 捲出畫面再捲回來（或翻頁翻走再翻回來）
const leaveAndReturn = (...targets) => {
  reportIcons(targets, false);
  reportIcons(targets, true);
};

// 段落離開、進到看段落的觀察者的範圍（閱讀器翻頁、一般網頁捲得夠遠）
const leaveParagraphRange = (target) =>
  paragraphObserver().callback([{ target, isIntersecting: false }]);
const enterParagraphRange = (target) =>
  paragraphObserver().callback([{ target, isIntersecting: true }]);

const setVisibility = (state) =>
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
const setOnline = (online) =>
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });

// 瀏覽器發出的「網路恢復」「分頁看得到了」，以及之後等待的那一小段時間
const fireOnline = () => window.dispatchEvent(trusted(new Event("online")));
const fireVisible = () =>
  document.dispatchEvent(trusted(new Event("visibilitychange")));
const waitForAutoRetry = async () => {
  jest.advanceTimersByTime(Translator.AUTO_RETRY_DELAY);
  await flushAsync();
};

const PARAGRAPHS = ["Alpha", "Bravo", "Charlie", "Delta"];
const host = (name) => document.getElementById(name);
const buildPage = (names = PARAGRAPHS) => {
  document.body.innerHTML = `<main id="root">${names
    .map((name) => `<p id="${name}">${name} paragraph of the story</p>`)
    .join("")}</main>`;
};

// 讓指定段落目前等回應的請求失敗
const fail = async (names, makeError = networkError) => {
  names.forEach((name) => lastRequestFor(name).reject(makeError()));
  await flushAsync();
};
const succeed = async (names) => {
  names.forEach((name) =>
    lastRequestFor(name).resolve({ trText: `${name} 譯文`, isSame: false })
  );
  await flushAsync();
};

describe("Translator failed groups", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    requests = [];
    observers = [];
    apiTranslate.mockImplementation((args) => {
      const request = { args, ...deferred() };
      requests.push(request);
      return request.promise;
    });
    setVisibility("visible");
    setOnline(true);

    originalIntersectionObserver = global.IntersectionObserver;
    failedIconInView = true;
    global.IntersectionObserver = class {
      constructor(callback, options) {
        this.callback = callback;
        this.options = options;
        this.targets = new Set();
        observers.push(this);
      }
      observe(target) {
        this.targets.add(target);
        this.callback([
          {
            target,
            isIntersecting: isParagraphObserver(this) || failedIconInView,
          },
        ]);
      }
      unobserve(target) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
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
    delete document.visibilityState;
    delete navigator.onLine;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  const start = async (names) => {
    buildPage(names);
    const translator = createTranslator();
    await flushAsync();
    expect(requests).toHaveLength((names || PARAGRAPHS).length);
    return translator;
  };

  describe("one click retries every failed group", () => {
    test("a real click resends each failed group once and leaves finished ones alone", async () => {
      await start();
      await succeed(["Delta"]);
      await fail(["Alpha", "Bravo", "Charlie"]);
      expect(allRetryIcons()).toHaveLength(3);

      const sentBefore = requests.length;
      retryIconOf(host("Bravo")).dispatchEvent(realClick());
      await flushAsync();

      // 被按的那一組排最前面，其他失敗的組跟著送；翻好的 Delta 不重送
      expect(sentSince(sentBefore)).toEqual(["Bravo", "Alpha", "Charlie"]);
      expect(allRetryIcons()).toHaveLength(0);

      await succeed(["Alpha", "Bravo", "Charlie"]);
      PARAGRAPHS.forEach((name) => {
        const wrappers = wrappersOf(host(name));
        expect([name, wrappers.length]).toEqual([name, 1]);
        expect(innerOf(wrappers[0]).textContent).toBe(`${name} 譯文`);
      });
      expect(requests).toHaveLength(sentBefore + 3);
    });

    test("Enter and Space work like a click; page-forged events send nothing", async () => {
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"], () => httpError(401));
      const sentBefore = requests.length;

      // 🔒 網頁找得到圖示（在網頁 DOM 裡），偽造的點擊與按鍵不能觸發整批重送
      const icon = retryIconOf(host("Alpha"));
      icon.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true })
      );
      icon.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      icon.dispatchEvent(realKey("a"));
      await flushAsync();
      expect(requests).toHaveLength(sentBefore);

      icon.dispatchEvent(realKey("Enter"));
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Alpha", "Bravo"]);

      await fail(["Alpha", "Bravo"], () => httpError(401));
      const sentAgain = requests.length;
      retryIconOf(host("Bravo")).dispatchEvent(realKey(" "));
      await flushAsync();
      expect(sentSince(sentAgain)).toEqual(["Bravo", "Alpha"]);
    });

    test("a group that succeeded on retry is not sent again by a later click", async () => {
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"]);

      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();
      await succeed(["Alpha"]);
      await fail(["Bravo"]);

      const sentBefore = requests.length;
      retryIconOf(host("Bravo")).dispatchEvent(realClick());
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo"]);
      expect(wrappersOf(host("Alpha"))).toHaveLength(1);
    });

    test("a paragraph the page removed is dropped from the failed groups", async () => {
      await start(["Alpha", "Bravo", "Charlie"]);
      await fail(["Alpha", "Bravo", "Charlie"]);

      host("Charlie").remove();
      const sentBefore = requests.length;
      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();

      expect(sentSince(sentBefore)).toEqual(["Alpha", "Bravo"]);
    });

    test("after disable() and enable(), a stale icon sends nothing and adds no second translation", async () => {
      const translator = await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"]);
      const staleIcon = retryIconOf(host("Alpha"));

      translator.disable();
      translator.enable();
      await flushAsync();
      const sentBefore = requests.length;
      expect(wrappersOf(host("Alpha"))).toHaveLength(1);

      staleIcon.dispatchEvent(realClick());
      await flushAsync();

      expect(requests).toHaveLength(sentBefore);
      expect(wrappersOf(host("Alpha"))).toHaveLength(1);
      expect(wrappersOf(host("Bravo"))).toHaveLength(1);
    });

    test("after rescan(), only failures of the new run are retried", async () => {
      const translator = await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"]);

      translator.rescan();
      await flushAsync();
      // 新一輪：Alpha 又失敗，Bravo 還在等回應
      await fail(["Alpha"]);
      const sentBefore = requests.length;

      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();

      expect(sentSince(sentBefore)).toEqual(["Alpha"]);
      expect(wrappersOf(host("Bravo"))).toHaveLength(1);
    });

    test("a failed paragraph waiting for a full re-translation is left out of retry-all", async () => {
      const translator = await start(["Alpha", "Bravo"]);
      leaveParagraphRange(host("Bravo"));
      await fail(["Alpha", "Bravo"], () => httpError(401));

      // 換語言：觀察範圍內的 Alpha 馬上整段重翻（又失敗），範圍外的 Bravo 要等進到畫面才重翻
      translator.updateRule({ toLang: "ja" });
      await flushAsync();
      await fail(["Alpha"], () => httpError(401));
      const sentBefore = requests.length;

      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();
      // Bravo 現在跟著重送的話，進到畫面時又會整段再送一次
      expect(sentSince(sentBefore)).toEqual(["Alpha"]);

      enterParagraphRange(host("Bravo"));
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Alpha", "Bravo"]);
      expect(lastRequestFor("Bravo").args.toLang).toBe("ja");

      // 按它自己的圖示還是會重送
      await fail(["Bravo"], () => httpError(401));
      retryIconOf(host("Bravo")).dispatchEvent(realClick());
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Alpha", "Bravo", "Bravo"]);
    });

    test("in a reader chapter the whole batch asks for one relayout", async () => {
      const schedule = jest.fn();
      createHostRelayout.mockImplementation(() =>
        fakeHostRelayout({ schedule })
      );
      await start(["Alpha", "Bravo", "Charlie"]);
      await fail(["Alpha", "Bravo", "Charlie"], () => httpError(401));
      schedule.mockClear();

      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();

      expect(requests).toHaveLength(6);
      expect(schedule).toHaveBeenCalledTimes(1);
    });
  });

  describe("automatic retry of transient failures", () => {
    test("a paragraph that failed off screen is retried when its icon comes into view", async () => {
      // 閱讀器先翻的下一頁：失敗時圖示不在畫面上，翻過去才看得到
      failedIconInView = false;
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"]);
      const sentBefore = requests.length;

      comeIntoView(host("Bravo"));
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo"]);
      expect(retryIconOf(host("Alpha"))).not.toBeNull();

      // 補翻又失敗：新的圖示再進畫面也不會再自動送
      await fail(["Bravo"]);
      comeIntoView(host("Bravo"));
      await flushAsync();
      expect(requestsFor("Bravo")).toHaveLength(2);
    });

    test("only the icon coming into view counts, not the paragraph entering the pre-translate range", async () => {
      failedIconInView = false;
      await start(["Alpha"]);
      await fail(["Alpha"]);
      const sentBefore = requests.length;

      // 段落（或跨頁段落的前半段）進到看段落的觀察者的範圍：圖示還看不到，不補翻
      const io = paragraphObserver();
      io.callback([{ target: host("Alpha"), isIntersecting: false }]);
      io.callback([{ target: host("Alpha"), isIntersecting: true }]);
      await flushAsync();
      expect(requests).toHaveLength(sentBefore);

      comeIntoView(host("Alpha"));
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Alpha"]);
    });

    test("a failed paragraph that comes back into view is retried once, and only once", async () => {
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"]);
      const sentBefore = requests.length;

      leaveAndReturn(host("Alpha"));
      await flushAsync();
      // 只補回到畫面的那一段，另一段留著
      expect(sentSince(sentBefore)).toEqual(["Alpha"]);
      expect(retryIconOf(host("Bravo"))).not.toBeNull();

      // 補翻又失敗：之後不管再進畫面幾次、網路恢復幾次，都不再自動送
      await fail(["Alpha"]);
      const sentAfterAuto = requests.length;
      leaveAndReturn(host("Alpha"));
      await flushAsync();
      leaveAndReturn(host("Alpha"));
      await flushAsync();
      expect(requestsFor("Alpha")).toHaveLength(2);

      // Bravo 還沒補過，網路恢復時補它；Alpha 仍然不送
      fireOnline();
      await waitForAutoRetry();
      expect(sentSince(sentAfterAuto)).toEqual(["Bravo"]);

      // 手動重試不受影響
      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();
      expect(requestsFor("Alpha")).toHaveLength(3);
    });

    test("a manual retry that fails again does not get a second automatic retry", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"]);
      leaveAndReturn(host("Alpha"));
      await flushAsync();
      await fail(["Alpha"]);

      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();
      await fail(["Alpha"]);
      const sentBefore = requests.length;

      leaveAndReturn(host("Alpha"));
      fireOnline();
      await waitForAutoRetry();
      expect(requests).toHaveLength(sentBefore);
      expect(retryIconOf(host("Alpha"))).not.toBeNull();
    });

    test("a failure in front of the reader is not retried until it leaves the view and returns", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"]);
      const sentBefore = requests.length;

      // 失敗時就在畫面上：服務多半還沒恢復，不馬上重送；之後再回報「看得到」
      // （切換樣式時段落被重新觀察）也一樣
      comeIntoView(host("Alpha"));
      paragraphObserver().callback([
        { target: host("Alpha"), isIntersecting: true },
      ]);
      await flushAsync();
      expect(requests).toHaveLength(sentBefore);

      leaveAndReturn(host("Alpha"));
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Alpha"]);
    });

    test("icons are watched only while their group is failed", async () => {
      const translator = await start(["Alpha", "Bravo", "Charlie"]);
      await fail(["Alpha", "Bravo", "Charlie"]);
      const io = iconObserver();
      const staleIcon = iconBoxOf(host("Charlie"));
      expect(io.targets.size).toBe(3);

      // 重試之後換成新的容器：舊圖示不再觀察，舊圖示遲到的回報也不會送出任何東西
      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();
      expect(io.targets.size).toBe(0);
      await succeed(["Alpha", "Bravo"]);
      await fail(["Charlie"]);
      expect(io.targets.size).toBe(1);
      const sentBefore = requests.length;
      io.callback([{ target: staleIcon, isIntersecting: false }]);
      io.callback([{ target: staleIcon, isIntersecting: true }]);
      await flushAsync();
      expect(requests).toHaveLength(sentBefore);

      translator.disable();
      expect(io.targets.size).toBe(0);
    });

    test("online: waits a moment, retries every transient failure once, ignores forged events", async () => {
      await start(["Alpha", "Bravo", "Charlie"]);
      await fail(["Alpha"], networkError);
      await fail(["Bravo"], () => httpError(500));
      await fail(["Charlie"], () => httpError(401));
      const sentBefore = requests.length;

      // 🔒 網頁對 window 派送的假 online 不算
      window.dispatchEvent(new Event("online"));
      await waitForAutoRetry();
      expect(requests).toHaveLength(sentBefore);

      // 不是馬上送：剛連上時連線常常還沒好，等 AUTO_RETRY_DELAY
      fireOnline();
      jest.advanceTimersByTime(Translator.AUTO_RETRY_DELAY - 1);
      await Promise.resolve();
      expect(requests).toHaveLength(sentBefore);
      jest.advanceTimersByTime(1);
      await flushAsync();
      // 金鑰錯誤的 Charlie 不自動送
      expect(sentSince(sentBefore)).toEqual(["Alpha", "Bravo"]);

      await fail(["Alpha"], networkError);
      await succeed(["Bravo"]);
      const sentAfterAuto = requests.length;
      fireOnline();
      await waitForAutoRetry();
      expect(requests).toHaveLength(sentAfterAuto);
    });

    test("coming back to the tab retries; nothing is sent while the tab is hidden", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"]);
      const sentBefore = requests.length;

      // 分頁在背景時網路恢復：先不送，也不用掉那一次機會
      setVisibility("hidden");
      fireVisible();
      fireOnline();
      await waitForAutoRetry();
      expect(requests).toHaveLength(sentBefore);

      setVisibility("visible");
      fireVisible();
      await waitForAutoRetry();
      expect(sentSince(sentBefore)).toEqual(["Alpha"]);
    });

    test("while the browser reports offline nothing is sent and the one attempt is kept", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"]);
      const sentBefore = requests.length;

      setOnline(false);
      leaveAndReturn(host("Alpha"));
      await flushAsync();
      expect(requests).toHaveLength(sentBefore);

      setOnline(true);
      fireOnline();
      await waitForAutoRetry();
      expect(sentSince(sentBefore)).toEqual(["Alpha"]);
    });

    test("several triggers at the same moment send one request per group", async () => {
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"]);
      const sentBefore = requests.length;

      fireOnline();
      fireVisible();
      fireOnline();
      leaveAndReturn(host("Alpha"), host("Bravo"));
      await waitForAutoRetry();
      await waitForAutoRetry();

      expect(sentSince(sentBefore).sort()).toEqual(["Alpha", "Bravo"]);
    });

    test.each([
      ["the icon observer reports first", true],
      ["the paragraph observer reports first", false],
    ])(
      "after a language or service switch a paragraph coming into view is sent once (%s)",
      async (_label, iconFirst) => {
        // 閱讀器先翻的下一頁失敗後，讀者換了翻譯服務或語言，再翻到那一頁：
        // 看段落的觀察者會把它整段清掉重翻，看圖示的觀察者不能在同一刻再補送一次
        failedIconInView = false;
        const translator = await start(["Alpha", "Bravo"]);
        leaveParagraphRange(host("Bravo"));
        await fail(["Alpha", "Bravo"]);

        translator.updateRule({ toLang: "ja" });
        await flushAsync();
        const sentBefore = requests.length;

        if (iconFirst) {
          comeIntoView(host("Bravo"));
          enterParagraphRange(host("Bravo"));
        } else {
          enterParagraphRange(host("Bravo"));
          // 圖示所在的容器可能已經被換掉：照瀏覽器會回報的那個舊圖示回報
          const staleIconBox = iconBoxOf(host("Bravo"));
          await flushAsync();
          iconObserver().callback([
            { target: staleIconBox, isIntersecting: true },
          ]);
        }
        await flushAsync();

        expect(sentSince(sentBefore)).toEqual(["Bravo"]);
        expect(lastRequestFor("Bravo").args.toLang).toBe("ja");
        expect(wrappersOf(host("Bravo"))).toHaveLength(1);
      }
    );

    test("online does not resend a paragraph that is waiting for a full re-translation, and keeps its one attempt", async () => {
      failedIconInView = false;
      const translator = await start(["Alpha", "Bravo"]);
      leaveParagraphRange(host("Bravo"));
      await fail(["Alpha", "Bravo"]);

      translator.updateRule({ toLang: "ja" });
      await flushAsync();
      await succeed(["Alpha"]);
      const sentBefore = requests.length;

      fireOnline();
      await waitForAutoRetry();
      expect(requests).toHaveLength(sentBefore);
      expect(retryIconOf(host("Bravo"))).not.toBeNull();

      // 進到畫面時整段重翻（一次）；這一次又失敗的話，還有一次自動補翻的機會
      enterParagraphRange(host("Bravo"));
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo"]);
      await fail(["Bravo"]);
      leaveAndReturn(host("Bravo"));
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo", "Bravo"]);
    });

    test.each([
      ["a network error", networkError],
      ["HTTP 500", () => httpError(500)],
      ["HTTP 503", () => httpError(503)],
      ["HTTP 429 rate limit", () => httpError(429)],
    ])("%s is retried automatically", async (_label, makeError) => {
      await start(["Alpha"]);
      await fail(["Alpha"], makeError);

      leaveAndReturn(host("Alpha"));
      await flushAsync();

      expect(requestsFor("Alpha")).toHaveLength(2);
    });

    test("a timeout on a non-AI engine is retried automatically", async () => {
      buildPage(["Alpha"]);
      createTranslator(
        { apiSlug: machineApi.apiSlug },
        { transApis: [machineApi] }
      );
      await flushAsync();
      expect(requests).toHaveLength(1);
      await fail(["Alpha"], timeoutError);

      leaveAndReturn(host("Alpha"));
      await flushAsync();

      expect(requestsFor("Alpha")).toHaveLength(2);
    });

    test("an AI timeout is never resent automatically, but a click still resends it", async () => {
      // AI 服務逾時時服務商可能已經在產生、照樣計費：請求池不重試，這裡也不自動補送
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha"], timeoutError);
      await fail(["Bravo"], () => httpError(503));
      const sentBefore = requests.length;

      leaveAndReturn(host("Alpha"), host("Bravo"));
      fireOnline();
      fireVisible();
      await waitForAutoRetry();

      // 同一頁 AI 的 503 照舊自動補一次，逾時的那一段不送
      expect(sentSince(sentBefore)).toEqual(["Bravo"]);
      expect(retryIconOf(host("Alpha"))).not.toBeNull();

      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo", "Alpha"]);
    });

    test.each([
      ["HTTP 401 (wrong key)", () => httpError(401)],
      ["HTTP 402 (payment)", () => httpError(402)],
      ["HTTP 403", () => httpError(403)],
      ["HTTP 400", () => httpError(400)],
      ["HTTP 404", () => httpError(404)],
      [
        "HTTP 429 with the quota used up",
        () => httpError(429, { code: "insufficient_quota", message: "Quota" }),
      ],
      [
        "a missing API key",
        () => namedError(MISSING_API_KEY_ERROR, "No API key"),
      ],
      [
        "a retired model",
        () => namedError(MODEL_UNAVAILABLE_ERROR, "Model retired"),
      ],
      [
        "an invalidated extension context",
        () => new Error(CONTEXT_INVALIDATED_MESSAGE),
      ],
      [
        "an error we cannot classify",
        () => new Error("No response for item at index 1"),
      ],
    ])("%s is never retried automatically", async (_label, makeError) => {
      await start(["Alpha"]);
      await fail(["Alpha"], makeError);
      const sentBefore = requests.length;

      leaveAndReturn(host("Alpha"));
      fireOnline();
      fireVisible();
      await waitForAutoRetry();

      expect(requests).toHaveLength(sentBefore);
      expect(retryIconOf(host("Alpha"))).not.toBeNull();
    });

    test("listens for recovery only while something has failed, and stop() removes the listeners", async () => {
      const added = jest.spyOn(window, "addEventListener");
      const removed = jest.spyOn(window, "removeEventListener");
      const onlineCalls = (spy) =>
        spy.mock.calls.filter(([type]) => type === "online").length;

      const translator = await start(["Alpha", "Bravo"]);
      expect(onlineCalls(added)).toBe(0);

      await fail(["Alpha", "Bravo"]);
      expect(onlineCalls(added)).toBe(1);
      expect(onlineCalls(removed)).toBe(0);

      // 都重試成功、沒有失敗的組了：不再監聽
      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();
      expect(onlineCalls(removed)).toBe(1);
      await fail(["Alpha", "Bravo"]);
      expect(onlineCalls(added)).toBe(2);

      const sentBefore = requests.length;
      fireOnline();
      translator.stop();
      expect(onlineCalls(removed)).toBe(2);
      // 停止前排好的補翻也取消，停止後的事件不再有反應
      fireOnline();
      fireVisible();
      await waitForAutoRetry();
      expect(requests).toHaveLength(sentBefore);
    });

    test("disable() cancels a scheduled automatic retry", async () => {
      const translator = await start(["Alpha"]);
      await fail(["Alpha"]);
      const sentBefore = requests.length;

      fireOnline();
      translator.disable();
      await waitForAutoRetry();

      expect(requests).toHaveLength(sentBefore);
      expect(wrappersOf(host("Alpha"))).toHaveLength(0);
    });
  });

  describe("retry icon and error panel", () => {
    const openPanel = (name) => {
      retryIconOf(host(name)).parentElement.dispatchEvent(
        new MouseEvent("mouseenter")
      );
      const panel = [...document.body.children].find(
        (el) => el.getAttribute("translate") === "no"
      );
      expect(panel).toBeDefined();
      return panel;
    };

    test("the icon has an accessible name and adds no text to the paragraph", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"]);

      const icon = retryIconOf(host("Alpha"));
      expect(icon.getAttribute("role")).toBe("button");
      expect(icon.getAttribute("aria-label")).toBe(I18N.page_retry_label.en);
      // 不放 <title>：它的文字會算進段落的 textContent（語言偵測、原文字數都會讀到）
      expect(icon.querySelector("title")).toBeNull();
      expect(host("Alpha").textContent.trim()).toBe(
        "Alpha paragraph of the story"
      );
    });

    test("the icon is solid red: no transparency that fades it on a white or a dark page", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"]);

      const icon = retryIconOf(host("Alpha"));
      // 原本 #F44336 加 0.7 透明度，白底只有 2.61:1；#d32f2f 不透明是白底 4.98:1、黑底 4.22:1
      expect(icon.querySelector("path").getAttribute("fill")).toBe("#d32f2f");
      expect(icon.getAttribute("style")).not.toContain("opacity");
      icon.dispatchEvent(new MouseEvent("mouseenter"));
      icon.dispatchEvent(new MouseEvent("mouseleave"));
      expect(icon.getAttribute("style")).not.toContain("opacity");
    });

    test.each([
      ["light", "#ffffff", BRAND_COLOR_STRONG],
      ["dark", SURFACE_DARK, "#67E8F9"],
    ])(
      "%s panel: brand surface, and copy-button text that is readable on it",
      async (darkMode, background, buttonText) => {
        buildPage(["Alpha"]);
        createTranslator({}, { darkMode });
        await flushAsync();
        await fail(["Alpha"]);

        const panel = openPanel("Alpha");
        const sameColor = (value) => {
          const probe = document.createElement("span");
          probe.style.color = value;
          return probe.style.color;
        };
        expect(panel.style.background).toBe(sameColor(background));
        // 品牌主色 #0891B2 在白底只有 3.68:1，按鈕文字不能用它
        expect(panel.querySelector("button").style.color).toBe(
          sameColor(buttonText)
        );
        expect(panel.querySelector("button").style.color).not.toBe(
          sameColor("#0891B2")
        );
      }
    );

    test("the icon label follows the UI language", async () => {
      buildPage(["Alpha"]);
      createTranslator({}, { uiLang: "zh_TW" });
      await flushAsync();
      await fail(["Alpha"]);

      expect(retryIconOf(host("Alpha")).getAttribute("aria-label")).toBe(
        I18N.page_retry_label.zh_TW
      );
    });

    test("the panel says what a click does, after the error message", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"], () => httpError(500));

      const panel = openPanel("Alpha");
      const [message, hint, actions] = panel.children;
      expect(message.textContent).toContain("Translation failed (HTTP 500)");
      expect(hint.textContent).toBe(I18N.page_retry_hint.en);
      expect(actions.querySelector("button").textContent).toBe(I18N.copy.en);
    });

    test("with several failures the panel says one click retries all of them", async () => {
      await start(["Alpha", "Bravo", "Charlie", "Delta"]);
      await fail(["Alpha", "Bravo", "Charlie"]);
      await succeed(["Delta"]);

      const panel = openPanel("Bravo");
      expect(panel.children[1].textContent).toBe(
        "3 paragraphs failed. Click any retry icon to translate all of them again."
      );
    });

    test("the count leaves out paragraphs that a click would not resend", async () => {
      const translator = await start(["Alpha", "Bravo", "Charlie"]);
      leaveParagraphRange(host("Charlie"));
      await fail(["Alpha", "Bravo", "Charlie"], () => httpError(500));
      translator.updateRule({ toLang: "ja" });
      await flushAsync();
      await fail(["Alpha", "Bravo"], () => httpError(500));

      // Charlie 等進到畫面時整段重翻，按圖示不會帶到它
      const panel = openPanel("Alpha");
      expect(panel.children[1].textContent).toBe(
        "2 paragraphs failed. Click any retry icon to translate all of them again."
      );
    });

    // 不先處理好，按幾次都一樣：不能叫人一直按
    test.each([
      ["a wrong key (HTTP 401)", () => httpError(401)],
      ["an unpaid account (HTTP 402)", () => httpError(402)],
      ["a wrong address or model (HTTP 404)", () => httpError(404)],
      [
        "a used-up quota",
        () => httpError(429, { code: "insufficient_quota", message: "Quota" }),
      ],
      [
        "a missing API key",
        () => namedError(MISSING_API_KEY_ERROR, "No API key"),
      ],
      [
        "a retired model",
        () => namedError(MODEL_UNAVAILABLE_ERROR, "Model retired"),
      ],
    ])(
      "with %s the panel says to fix it first, whether one or several paragraphs failed",
      async (_label, makeError) => {
        await start(["Alpha", "Bravo"]);
        await fail(["Alpha"], makeError);
        expect(openPanel("Alpha").children[1].textContent).toBe(
          I18N.page_retry_hint_after_fix.en
        );

        await fail(["Bravo"], makeError);
        const text = openPanel("Alpha").children[1].textContent;
        expect(text).toBe(I18N.page_retry_hint_after_fix.en);
        expect(text).not.toMatch(/\d+ paragraphs failed/);
      }
    );

    test.each([
      ["a rate limit", () => httpError(429)],
      ["a server error", () => httpError(503)],
      ["no connection", networkError],
    ])(
      "with %s a click may well help, so the panel keeps saying so",
      async (_label, makeError) => {
        await start(["Alpha"]);
        await fail(["Alpha"], makeError);
        expect(openPanel("Alpha").children[1].textContent).toBe(
          I18N.page_retry_hint.en
        );
      }
    );

    test("an automatic retry closes the panel of the icon it replaces", async () => {
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"]);
      const removed = jest.spyOn(window, "removeEventListener");

      // 讀者正停在圖示上看錯誤原因，網路恢復後圖示被換成載入中
      const panel = openPanel("Alpha");
      expect(panel.style.display).toBe("block");
      fireOnline();
      await waitForAutoRetry();

      expect(allRetryIcons()).toHaveLength(0);
      expect(panel.isConnected).toBe(false);
      expect(panel.style.display).toBe("none");
      // 浮層跟著捲動調整位置的監聽也拿掉
      expect(removed.mock.calls.map(([type]) => type)).toEqual(
        expect.arrayContaining(["scroll", "resize"])
      );
    });

    test("retry-all closes a panel left open on another icon", async () => {
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"], () => httpError(401));

      // Bravo 的浮層開著（鍵盤焦點停在它上面），讀者用滑鼠按了 Alpha 的圖示
      const panel = openPanel("Bravo");
      retryIconOf(host("Alpha")).dispatchEvent(realClick());
      await flushAsync();

      expect(allRetryIcons()).toHaveLength(0);
      expect(panel.isConnected).toBe(false);
    });

    test.each([
      ["disable()", (translator) => translator.disable()],
      ["rescan()", (translator) => translator.rescan()],
      ["the page removing the paragraph", () => host("Alpha").remove()],
    ])("%s closes an open panel", async (_label, act) => {
      const translator = await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"], () => httpError(401));

      const panel = openPanel("Alpha");
      act(translator);
      // 段落被網頁拿掉時沒有事件通知我們：下一次用到失敗紀錄（這裡是打開另一個浮層）時清掉
      if (host("Bravo") && retryIconOf(host("Bravo"))) {
        retryIconOf(host("Bravo")).parentElement.dispatchEvent(
          new MouseEvent("mouseenter")
        );
      }
      await flushAsync();

      expect(panel.isConnected).toBe(false);
    });

    test("no retry hint when the extension context is gone (retrying cannot help)", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"], () => new Error(CONTEXT_INVALIDATED_MESSAGE));

      const panel = openPanel("Alpha");
      expect(panel.children).toHaveLength(2);
      expect(panel.textContent).not.toContain(I18N.page_retry_hint.en);
    });

    test("the copy button says Copied, or that copying failed", async () => {
      const writeText = jest.fn(() => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      await start(["Alpha"]);
      await fail(["Alpha"]);

      const button = openPanel("Alpha").querySelector("button");
      button.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(button.textContent).toBe(I18N.copied.en);
      jest.advanceTimersByTime(800);
      expect(button.textContent).toBe(I18N.copy.en);

      writeText.mockImplementation(() => Promise.reject(new Error("denied")));
      button.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(button.textContent).toBe(I18N.copy_failed.en);
      delete navigator.clipboard;
    });
  });
});
