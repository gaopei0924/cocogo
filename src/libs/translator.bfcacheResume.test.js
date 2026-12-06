/**
 * 按「上一頁」「下一頁」從往返快取回到讀過的網頁（Translator.resume）：
 * 1. 翻好的譯文原封不動（同一個節點、不清掉重翻、不重送請求），「僅顯示譯文」時原文也不會閃出來。
 * 2. 只補離開當下沒翻完的：暫時性失敗的組（重試圖示）照自動補翻的規則補一次；AI 服務的逾時、金鑰錯誤
 *    這些照舊等讀者自己按，已經自動補過一次的也不再送；還在等回應的組不動，晚到的結果照常寫入。
 * 3. 關著翻譯、已凍結（擴充功能已更新）時什麼都不做。
 * 另外 Turbo 載入完一個 frame 時只重掃那一塊（Translator.rescanSubtree），其他段落的譯文不動。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true：預設回傳 undefined（一般網頁）
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));

const { apiTranslate } = require("../apis");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST } = require("../config");

const testApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === "Gemini"),
  key: "sk-test-bfcache",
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

const requestsFor = (snippet) =>
  requests.filter(({ args }) => args.text.includes(snippet));
const lastRequestFor = (snippet) => {
  const matched = requestsFor(snippet);
  return matched[matched.length - 1];
};
const sentSince = (from) =>
  requests.slice(from).map(({ args }) => args.text.split(" ")[0]);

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
    },
  });

const host = (id) => document.getElementById(id);
const wrappersOf = (el) =>
  [...el.children].filter((child) =>
    child.classList.contains(Translator.KISS_CLASS.warpper)
  );
const retryIconOf = (el) => el.querySelector(`.${Translator.KISS_CLASS.retry}`);
const isBusy = (el) => !!el.querySelector('[aria-busy="true"]');

const succeed = async (names) => {
  names.forEach((name) =>
    lastRequestFor(name).resolve({ trText: `${name} 譯文`, isSame: false })
  );
  await flushAsync();
};
const fail = async (
  names,
  makeError = () => new TypeError("Failed to fetch")
) => {
  names.forEach((name) => lastRequestFor(name).reject(makeError()));
  await flushAsync();
};
const timeoutError = () =>
  new DOMException("The operation timed out.", "TimeoutError");
const unauthorized = () =>
  new Error(
    JSON.stringify({
      status: 401,
      statusText: "",
      response: { error: { message: "API key not valid." } },
    })
  );

const setVisibility = (state) =>
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });

const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];
const buildPage = (names = NAMES) => {
  document.body.innerHTML = `<main id="root">${names
    .map((name) => `<p id="${name}">${name} paragraph of the story</p>`)
    .join("")}</main>`;
};

describe("Translator back/forward cache resume", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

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
    setVisibility("visible");
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    delete document.visibilityState;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  // 離開時：三段翻好、一段還在等回應、一段失敗（重試圖示）
  const leaveWithMixedState = async (rule) => {
    buildPage();
    const translator = createTranslator(rule);
    await flushAsync();
    expect(requests).toHaveLength(NAMES.length);
    await succeed(["Alpha", "Bravo", "Charlie"]);
    await fail(["Echo"]);
    expect(retryIconOf(host("Echo"))).not.toBeNull();
    expect(isBusy(host("Delta"))).toBe(true);
    return translator;
  };

  test("finished translations stay as they are; only the failed group is resent", async () => {
    const translator = await leaveWithMixedState();
    const finished = ["Alpha", "Bravo", "Charlie"].map(
      (name) => wrappersOf(host(name))[0]
    );

    const sentBefore = requests.length;
    translator.resume();
    await flushAsync();

    // 翻好的三段：同一個譯文容器、還在頁面上，沒有重送
    ["Alpha", "Bravo", "Charlie"].forEach((name, index) => {
      const wrappers = wrappersOf(host(name));
      expect(wrappers).toEqual([finished[index]]);
      expect(wrappers[0].isConnected).toBe(true);
      expect(wrappers[0].textContent).toContain(`${name} 譯文`);
    });
    // 只重送失敗的那一組；還在等回應的 Delta 不重送
    expect(sentSince(sentBefore)).toEqual(["Echo"]);
    expect(retryIconOf(host("Echo"))).toBeNull();

    // 離開前就在路上的請求回來：照常寫入（resume 不換執行輪次）
    await succeed(["Delta", "Echo"]);
    ["Delta", "Echo"].forEach((name) => {
      const wrappers = wrappersOf(host(name));
      expect(wrappers).toHaveLength(1);
      expect(wrappers[0].textContent).toContain(`${name} 譯文`);
    });
    expect(requests).toHaveLength(sentBefore + 1);
  });

  // 同網路恢復、回到分頁的自動補翻：重送也沒用或可能重複計費的失敗，照舊等讀者自己按重試圖示
  test("an AI timeout or a rejected key keeps its retry icon and is not resent", async () => {
    buildPage(["Alpha", "Bravo", "Charlie"]);
    const translator = createTranslator();
    await flushAsync();
    await succeed(["Alpha"]);
    await fail(["Bravo"], timeoutError);
    await fail(["Charlie"], unauthorized);
    expect(retryIconOf(host("Bravo"))).not.toBeNull();
    expect(retryIconOf(host("Charlie"))).not.toBeNull();

    const sentBefore = requests.length;
    translator.resume();
    await flushAsync();

    expect(requests).toHaveLength(sentBefore);
    expect(retryIconOf(host("Bravo"))).not.toBeNull();
    expect(retryIconOf(host("Charlie"))).not.toBeNull();
    expect(wrappersOf(host("Alpha"))[0].textContent).toContain("Alpha 譯文");
  });

  // 每一組只自動補一次：上次回來補翻又失敗，再回來一次也不再自動送
  test("a group already resent once on an earlier return is not resent again", async () => {
    buildPage(["Alpha", "Bravo"]);
    const translator = createTranslator();
    await flushAsync();
    await succeed(["Alpha"]);
    await fail(["Bravo"]);

    let sentBefore = requests.length;
    translator.resume();
    await flushAsync();
    expect(sentSince(sentBefore)).toEqual(["Bravo"]);
    await fail(["Bravo"]);
    expect(retryIconOf(host("Bravo"))).not.toBeNull();

    sentBefore = requests.length;
    translator.resume();
    await flushAsync();
    expect(requests).toHaveLength(sentBefore);
    expect(retryIconOf(host("Bravo"))).not.toBeNull();
  });

  // 以前走 rescan()：整頁譯文清掉、原文先放回來，再全部重新送出
  test("in translation-only mode the originals stay hidden and nothing is resent", async () => {
    buildPage(["Alpha", "Bravo"]);
    const translator = createTranslator({ transOnly: "true" });
    await flushAsync();
    await succeed(["Alpha", "Bravo"]);
    const before = wrappersOf(host("Alpha"))[0];
    expect(host("Alpha").textContent).not.toContain("paragraph of the story");

    const sentBefore = requests.length;
    translator.resume();
    await flushAsync();

    expect(requests).toHaveLength(sentBefore);
    expect(wrappersOf(host("Alpha"))).toEqual([before]);
    expect(host("Alpha").textContent).not.toContain("paragraph of the story");
    expect(host("Alpha").textContent).toContain("Alpha 譯文");
  });

  test("does nothing while translation is off", async () => {
    const translator = await leaveWithMixedState();
    translator.disable();
    const sentBefore = requests.length;

    translator.resume();
    await flushAsync();

    expect(requests).toHaveLength(sentBefore);
  });

  // 在往返快取裡的期間擴充功能更新了：翻譯器已凍結，譯文與重試圖示都留著，不送任何請求
  test("does nothing once frozen", async () => {
    const translator = await leaveWithMixedState();
    translator.freeze();
    const sentBefore = requests.length;

    translator.resume();
    await flushAsync();

    expect(requests).toHaveLength(sentBefore);
    expect(retryIconOf(host("Echo"))).not.toBeNull();
    expect(wrappersOf(host("Alpha"))[0].textContent).toContain("Alpha 譯文");
  });

  describe("rescanSubtree (a Turbo frame finished loading)", () => {
    const buildFramedPage = () => {
      document.body.innerHTML = `<main id="root">
        <section id="outside"><p id="Alpha">Alpha paragraph of the story</p><p id="Bravo">Bravo paragraph of the story</p></section>
        <div id="frame"><p id="Charlie">Charlie paragraph of the story</p></div>
      </main>`;
    };

    test("only the frame is cleared and translated again", async () => {
      buildFramedPage();
      const translator = createTranslator();
      await flushAsync();
      await succeed(["Alpha", "Bravo", "Charlie"]);
      const alpha = wrappersOf(host("Alpha"))[0];
      const bravo = wrappersOf(host("Bravo"))[0];

      const sentBefore = requests.length;
      translator.rescanSubtree(host("frame"));
      await flushAsync();

      expect(sentSince(sentBefore)).toEqual(["Charlie"]);
      expect(wrappersOf(host("Alpha"))).toEqual([alpha]);
      expect(wrappersOf(host("Bravo"))).toEqual([bravo]);

      await succeed(["Charlie"]);
      expect(wrappersOf(host("Charlie"))).toHaveLength(1);
      expect(wrappersOf(host("Charlie"))[0].textContent).toContain(
        "Charlie 譯文"
      );
    });

    // 真的 <turbo-frame> 是自訂元素，網站沒設樣式時是 inline（jsdom 不照這個預設，用 style 重現）：
    // 還是只重掃 frame，不往上找到外層區塊
    test("an inline <turbo-frame> is rescanned on its own, not its block parent", async () => {
      document.body.innerHTML = `<main id="root">
        <section id="outer"><p id="Alpha">Alpha paragraph of the story</p><turbo-frame id="frame" style="display: inline"><p id="Charlie">Charlie paragraph of the story</p></turbo-frame></section>
      </main>`;
      const translator = createTranslator();
      await flushAsync();
      await succeed(["Alpha", "Charlie"]);
      const alpha = wrappersOf(host("Alpha"))[0];
      expect(Translator.isBlockNode(host("frame"))).toBe(false);

      const sentBefore = requests.length;
      translator.rescanSubtree(host("frame"));
      await flushAsync();

      expect(sentSince(sentBefore)).toEqual(["Charlie"]);
      expect(wrappersOf(host("Alpha"))).toEqual([alpha]);
    });

    test("a frozen translator does not rescan (that would only clear the translations)", async () => {
      buildFramedPage();
      const translator = createTranslator();
      await flushAsync();
      await succeed(["Alpha", "Bravo", "Charlie"]);
      translator.freeze();
      const sentBefore = requests.length;

      translator.rescanSubtree(host("frame"));
      await flushAsync();

      expect(requests).toHaveLength(sentBefore);
      expect(wrappersOf(host("Charlie"))[0].textContent).toContain(
        "Charlie 譯文"
      );
    });
  });
});
