/**
 * 「重新翻譯畫面上的段落」（retranslateVisible）與批次佇列的急件判斷（isUrgent）。
 *
 * 1. 重新翻譯：只重送真的在畫面上、已經翻好的段落，請求帶 refreshCache（不讀快取）；
 *    一般網頁 rootMargin 多看的上下一大段不算，閱讀器的章節 iframe 只看目前這一頁（#viewNodes）；
 *    還在等回應的段落跳過；只剩重試圖示的段落照失敗紀錄重送；關著翻譯、凍結之後什麼都不做。
 * 2. 急件判斷：交給 apiTranslate 的 isUrgent 在組批的當下回答這一段在不在畫面上；
 *    翻走、捲走、關掉翻譯、凍結之後回答不急。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true：預設回傳 undefined（一般網頁），要當章節 iframe 時在測試裡設定
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
// 語言偵測：只有原文語言設成「自動偵測」的測試會用到
jest.mock("./detect", () => ({ tryDetectLang: jest.fn() }));
// 🔒 重試圖示只認瀏覽器發出的真實事件；帶 mockTrusted 標記的事件視為真實事件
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
const { tryDetectLang } = require("./detect");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-retranslate",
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
// 看段落的觀察者回報哪些段落在範圍內（一般網頁含 rootMargin 多看的一段；章節 iframe 是目前這一頁）
let inRange = () => true;

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const host = (name) => document.getElementById(name);
const nameOf = ({ args }) => args.text.split(" ")[0];
const sentSince = (from) => requests.slice(from).map(nameOf);
const lastRequestFor = (name) =>
  requests.filter((request) => nameOf(request) === name).pop();

const wrappersOf = (target) =>
  [...target.children].filter((child) =>
    child.classList.contains(Translator.KISS_CLASS.warpper)
  );
const translationOf = (name) =>
  wrappersOf(host(name))
    .map(
      (wrapper) =>
        wrapper.querySelector(`.${Translator.KISS_CLASS.inner}`)?.textContent
    )
    .join("|");
const retryIconOf = (target) =>
  target.querySelector(`.${Translator.KISS_CLASS.retry}`);

const settle = async (names, answer = (name) => `${name} 譯文`) => {
  names.forEach((name) => {
    const request = lastRequestFor(name);
    request.settled = true;
    request.resolve({ trText: answer(name), isSame: false });
  });
  await flushAsync();
};
const settleAll = (answer) =>
  settle(requests.filter((request) => !request.settled).map(nameOf), answer);
const httpError = (status) =>
  new Error(
    JSON.stringify({
      status,
      statusText: "",
      response: { error: { message: "Something went wrong." } },
    })
  );
const failWith = async (names, makeError) => {
  names.forEach((name) => {
    const request = lastRequestFor(name);
    request.settled = true;
    request.reject(makeError());
  });
  await flushAsync();
};

// 段落在真正的視窗裡的位置（jsdom 不排版，getBoundingClientRect 一律是 0）
const VIEWPORT = 768; // jsdom 的 window.innerHeight
const placeAt = (name, top) => {
  host(name).getBoundingClientRect = () => ({
    top,
    bottom: top + 40,
    left: 0,
    right: 600,
    width: 600,
    height: 40,
  });
};
const ABOVE = -200; // rootMargin 多看的上方一段
const ON_SCREEN = 200;
const BELOW = VIEWPORT + 200; // rootMargin 多看的下方一段

const PARAGRAPHS = ["Alpha", "Bravo", "Charlie", "Delta"];
const buildPage = (names = PARAGRAPHS) => {
  document.body.innerHTML = `<main id="root">${names
    .map((name) => `<p id="${name}">${name} paragraph of the story</p>`)
    .join("")}</main>`;
};

const createTranslator = (api = baseApi, rule = {}, setting = {}) =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "true",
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
      rootMargin: 2000,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [api],
      ...setting,
    },
  });

const isParagraphObserver = (io) => io.options?.rootMargin !== undefined;
const paragraphObserver = () => observers.filter(isParagraphObserver).pop();
const leaveRange = (...names) =>
  paragraphObserver().callback(
    names.map((name) => ({ target: host(name), isIntersecting: false }))
  );
const enterRange = (...names) =>
  paragraphObserver().callback(
    names.map((name) => ({ target: host(name), isIntersecting: true }))
  );

describe("Translator re-translates the paragraphs on screen", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    requests = [];
    observers = [];
    inRange = () => true;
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
        observers.push(this);
      }
      observe(target) {
        this.callback([
          {
            target,
            isIntersecting: isParagraphObserver(this) ? inRange(target) : true,
          },
        ]);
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

  // 一般網頁：四段都在 rootMargin 範圍內，真正在畫面上的只有 Bravo、Charlie
  const startOrdinaryPage = async (api, rule) => {
    buildPage();
    placeAt("Alpha", ABOVE);
    placeAt("Bravo", ON_SCREEN);
    placeAt("Charlie", ON_SCREEN + 100);
    placeAt("Delta", BELOW);
    const translator = createTranslator(api, rule);
    await flushAsync();
    expect(requests.map(nameOf).sort()).toEqual([...PARAGRAPHS].sort());
    return translator;
  };

  describe("retranslateVisible", () => {
    test("an ordinary page re-sends only the paragraphs in the real viewport, skipping the cache", async () => {
      const translator = await startOrdinaryPage();
      // 第一次翻譯是一般請求，不帶 refreshCache
      requests.forEach(({ args }) => expect(args.refreshCache).toBeUndefined());
      await settleAll();

      const sentBefore = requests.length;
      expect(translator.retranslateVisible()).toBe(2);
      await flushAsync();

      expect(sentSince(sentBefore)).toEqual(["Bravo", "Charlie"]);
      requests
        .slice(sentBefore)
        .forEach(({ args }) => expect(args.refreshCache).toBe(true));

      await settle(["Bravo", "Charlie"], (name) => `${name} 新譯文`);
      // 畫面上的兩段換成新的譯文，各只有一份；rootMargin 多看的上下兩段不動
      expect(translationOf("Bravo")).toBe("Bravo 新譯文");
      expect(translationOf("Charlie")).toBe("Charlie 新譯文");
      expect(translationOf("Alpha")).toBe("Alpha 譯文");
      expect(translationOf("Delta")).toBe("Delta 譯文");
      expect(requests).toHaveLength(sentBefore + 2);
    });

    test("a reader chapter frame re-sends only the current page, not the pages read ahead", async () => {
      createHostRelayout.mockImplementation(() => fakeHostRelayout());
      const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
      buildPage(names);
      // 章節 iframe 裡量位置看不出讀者看到哪一頁（外殼移的是整個 iframe）：
      // 這裡故意讓每一段量起來都在 iframe 的視窗外，要照 #viewNodes（目前這一頁）判斷
      names.forEach((name) => placeAt(name, BELOW));
      const page = new Set([host("Alpha"), host("Bravo")]);
      inRange = (target) => page.has(target);
      const translator = createTranslator();
      await flushAsync();
      // 先翻的下一頁也送出了
      expect(requests.length).toBeGreaterThan(2);
      await settleAll();

      const sentBefore = requests.length;
      expect(translator.retranslateVisible()).toBe(2);
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Alpha", "Bravo"]);
      requests
        .slice(sentBefore)
        .forEach(({ args }) => expect(args.refreshCache).toBe(true));
      await settleAll((name) => `${name} 新譯文`);

      // 翻到下一頁：換成那一頁的段落
      leaveRange("Alpha", "Bravo");
      enterRange("Charlie", "Delta");
      await flushAsync();
      await settleAll();
      const turnedAt = requests.length;
      expect(translator.retranslateVisible()).toBe(2);
      await flushAsync();
      expect(sentSince(turnedAt)).toEqual(["Charlie", "Delta"]);
    });

    // 「隱藏原文」是讀 Kobo 電子書最常用的模式：原文收在譯文容器的備份裡（template），
    // 重翻時要從備份放回原文再整段重送，不能把原文弄丟、也不能讓原文重新露出來
    describe("in a reader chapter frame with “Hide Original”", () => {
      const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
      const backupOf = (name) =>
        wrappersOf(host(name))
          .map(
            (wrapper) =>
              wrapper.querySelector(
                `:scope > template.${Translator.KISS_CLASS.backup}`
              )?.content.textContent
          )
          .join("|");
      // 段落裡譯文容器以外的文字，也就是畫面上看得到的原文
      const visibleOriginalOf = (name) =>
        [...host(name).childNodes]
          .filter(
            (node) => !node.classList?.contains(Translator.KISS_CLASS.warpper)
          )
          .map((node) => node.textContent)
          .join("")
          .trim();
      const innerOf = (name) =>
        wrappersOf(host(name))[0].querySelector(
          `:scope > .${Translator.KISS_CLASS.inner}`
        );

      const startHideOriginalChapter = async (rule = {}) => {
        createHostRelayout.mockImplementation(() => fakeHostRelayout());
        buildPage(NAMES);
        // 章節 iframe 量位置看不出哪一頁在畫面上，照 #viewNodes（目前這一頁）判斷
        NAMES.forEach((name) => placeAt(name, BELOW));
        const page = new Set([host("Alpha"), host("Bravo")]);
        inRange = (target) => page.has(target);
        const translator = createTranslator(baseApi, {
          transOnly: "true",
          ...rule,
        });
        await flushAsync();
        await settleAll();
        // 先翻的下一頁也翻好了；每一段都只剩譯文，原文收在備份裡
        const translated = NAMES.filter((name) => translationOf(name));
        expect(translated.length).toBeGreaterThan(2);
        translated.forEach((name) => {
          expect(visibleOriginalOf(name)).toBe("");
          expect(backupOf(name)).toBe(`${name} paragraph of the story`);
        });
        return { translator, translated };
      };

      test("re-sends only the current page once each; the originals stay hidden in the backup", async () => {
        const { translator, translated } = await startHideOriginalChapter();

        const sentBefore = requests.length;
        expect(translator.retranslateVisible()).toBe(2);
        await flushAsync();
        expect(sentSince(sentBefore)).toEqual(["Alpha", "Bravo"]);
        requests
          .slice(sentBefore)
          .forEach(({ args }) => expect(args.refreshCache).toBe(true));

        await settleAll((name) => `${name} 新譯文`);
        ["Alpha", "Bravo"].forEach((name) => {
          expect(translationOf(name)).toBe(`${name} 新譯文`);
          expect(wrappersOf(host(name))).toHaveLength(1);
          // 原文沒有露出來，也沒有弄丟：還在新的容器的備份裡
          expect(visibleOriginalOf(name)).toBe("");
          expect(backupOf(name)).toBe(`${name} paragraph of the story`);
        });
        // 其他頁（先翻好的下一頁）的譯文不動、沒有重送
        translated
          .filter((name) => !["Alpha", "Bravo"].includes(name))
          .forEach((name) => {
            expect(translationOf(name)).toBe(`${name} 譯文`);
            expect(visibleOriginalOf(name)).toBe("");
          });
        expect(requests).toHaveLength(sentBefore + 2);
      });

      test("while the pointer shows a paragraph's original, it is still replaced and the new translation shows after the pointer leaves", async () => {
        const { translator } = await startHideOriginalChapter({
          transOnlyRevert: "true",
        });
        const alpha = host("Alpha");
        // 滑鼠移進 Alpha 的譯文、停 0.5 秒（規則預設的 transOnlyRevertDelay）：原文出現、譯文藏起來
        const inner = innerOf("Alpha");
        inner.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        inner.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
        jest.advanceTimersByTime(500);
        expect(visibleOriginalOf("Alpha")).toBe("Alpha paragraph of the story");
        expect(inner.style.display).toBe("none");

        const sentBefore = requests.length;
        expect(translator.retranslateVisible()).toBe(2);
        await flushAsync();
        expect(sentSince(sentBefore)).toEqual(["Alpha", "Bravo"]);
        await settleAll((name) => `${name} 新譯文`);

        // 譯文照樣換新，只有一個容器，原文收回備份、沒有留一份在段落裡
        expect(translationOf("Alpha")).toBe("Alpha 新譯文");
        expect(wrappersOf(alpha)).toHaveLength(1);
        expect(backupOf("Alpha")).toBe("Alpha paragraph of the story");

        // 滑鼠移開：看到的是新的譯文，不是原文
        alpha.dispatchEvent(
          new MouseEvent("mouseout", {
            bubbles: true,
            relatedTarget: document.body,
          })
        );
        expect(visibleOriginalOf("Alpha")).toBe("");
        expect(innerOf("Alpha").style.display).not.toBe("none");
        expect(innerOf("Alpha").textContent).toBe("Alpha 新譯文");

        // 之後再停到新的譯文上，原文一樣會出現（重翻沒有弄壞懸停顯示原文）
        const newInner = innerOf("Alpha");
        newInner.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        newInner.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
        jest.advanceTimersByTime(500);
        expect(visibleOriginalOf("Alpha")).toBe("Alpha paragraph of the story");
        expect(newInner.style.display).toBe("none");
        expect(requests).toHaveLength(sentBefore + 2);
      });
    });

    test("does nothing while translation is off", async () => {
      const translator = await startOrdinaryPage();
      await settleAll();
      translator.disable();
      const sentBefore = requests.length;

      expect(translator.retranslateVisible()).toBe(0);
      await flushAsync();
      expect(requests).toHaveLength(sentBefore);
    });

    test("does nothing after the page is frozen, and the translations stay", async () => {
      const translator = await startOrdinaryPage();
      await settleAll();
      translator.freeze();
      const sentBefore = requests.length;

      expect(translator.retranslateVisible()).toBe(0);
      await flushAsync();
      expect(requests).toHaveLength(sentBefore);
      expect(translationOf("Bravo")).toBe("Bravo 譯文");
    });

    test("paragraphs still waiting for an answer are skipped and keep their own answer", async () => {
      const translator = await startOrdinaryPage();
      await settle(["Alpha", "Bravo", "Delta"]);

      const sentBefore = requests.length;
      expect(translator.retranslateVisible()).toBe(1);
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo"]);

      await settle(["Charlie", "Bravo"]);
      expect(translationOf("Charlie")).toBe("Charlie 譯文");
      expect(requests.filter((r) => nameOf(r) === "Charlie")).toHaveLength(1);
    });

    test("a paragraph left with only a retry icon is re-sent from its failed record", async () => {
      tryDetectLang.mockResolvedValue("en");
      const translator = await startOrdinaryPage(baseApi, { fromLang: "auto" });
      await settle(["Alpha", "Charlie", "Delta"]);
      // 金鑰錯誤（401）不會自動補翻，只剩重試圖示
      await failWith(["Bravo"], () => httpError(401));
      expect(retryIconOf(host("Bravo"))).not.toBeNull();

      const sentBefore = requests.length;
      expect(translator.retranslateVisible()).toBe(2);
      await flushAsync();
      expect(sentSince(sentBefore).sort()).toEqual(["Bravo", "Charlie"]);
      requests
        .slice(sentBefore)
        .forEach(({ args }) => expect(args.refreshCache).toBe(true));
      expect(retryIconOf(host("Bravo"))).toBeNull();
      // 失敗的一組照紀錄重送（同按重試圖示），不重新偵測語言；有譯文的 Charlie 整段重翻
      const detected = tryDetectLang.mock.calls.map(
        ([text]) => text.split(" ")[0]
      );
      expect(detected.filter((name) => name === "Bravo")).toHaveLength(1);
      expect(detected.filter((name) => name === "Charlie")).toHaveLength(2);

      await settleAll((name) => `${name} 新譯文`);
      expect(translationOf("Bravo")).toBe("Bravo 新譯文");
      expect(wrappersOf(host("Bravo"))).toHaveLength(1);
    });

    test("retrying a failed re-translation still skips the cache", async () => {
      const translator = await startOrdinaryPage();
      await settleAll();
      translator.retranslateVisible();
      await flushAsync();
      await failWith(["Bravo"], () => httpError(401));
      await settle(["Charlie"]);
      const icon = retryIconOf(host("Bravo"));
      expect(icon).not.toBeNull();

      const sentBefore = requests.length;
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      click.mockTrusted = true;
      icon.dispatchEvent(click);
      await flushAsync();

      // 否則拿回來的是快取裡原本想換掉的舊譯文
      expect(sentSince(sentBefore)).toEqual(["Bravo"]);
      expect(requests[sentBefore].args.refreshCache).toBe(true);
    });

    // 回覆拿掉圖片之後沒有字。這份回覆已經在快取裡：找不到這一段、或重送時又讀快取，都會一直翻不出來
    test.each(["the button", "its retry icon"])(
      "a paragraph whose reply had nothing to show is re-sent without the cache: %s",
      async (way) => {
        const translator = await startOrdinaryPage();
        await settle(["Alpha", "Charlie", "Delta"]);
        await settle(["Bravo"], () => '<img src="https://pics.test/a.png">');
        const icon = retryIconOf(host("Bravo"));
        expect(icon).not.toBeNull();

        const sentBefore = requests.length;
        if (way === "the button") {
          expect(translator.retranslateVisible()).toBe(2);
        } else {
          const click = new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
          });
          click.mockTrusted = true;
          icon.dispatchEvent(click);
        }
        await flushAsync();
        expect(sentSince(sentBefore).sort()).toEqual(
          way === "the button" ? ["Bravo", "Charlie"] : ["Bravo"]
        );
        requests
          .slice(sentBefore)
          .forEach(({ args }) => expect(args.refreshCache).toBe(true));

        await settleAll((name) => `${name} 新譯文`);
        expect(translationOf("Bravo")).toBe("Bravo 新譯文");
        expect(wrappersOf(host("Bravo"))).toHaveLength(1);
      }
    );

    test("a paragraph whose translation was dropped (same as the original) is not re-sent", async () => {
      const translator = await startOrdinaryPage();
      await settle(["Alpha", "Charlie", "Delta"]);
      // 譯文和原文一樣（人名、數字、短標籤）：容器被拿掉，畫面上看不出差別，不必再計費一次
      const bravo = lastRequestFor("Bravo");
      bravo.settled = true;
      bravo.resolve({ trText: "Bravo paragraph of the story", isSame: true });
      await flushAsync();
      expect(wrappersOf(host("Bravo"))).toHaveLength(0);

      const sentBefore = requests.length;
      expect(translator.retranslateVisible()).toBe(1);
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Charlie"]);
    });

    test("a paragraph forced with the hover key keeps being forced and does not lose its translation", async () => {
      // 只有漢字的日文短詞被猜成譯文的語言：整頁翻譯跳過，使用者按懸停快捷鍵指定要翻
      tryDetectLang.mockResolvedValue("zh-CN");
      document.body.innerHTML = '<main id="root"><p id="Kanji">歴史</p></main>';
      placeAt("Kanji", ON_SCREEN);
      const translator = createTranslator(
        baseApi,
        { fromLang: "auto" },
        {
          mouseHoverSetting: {
            useMouseHover: true,
            mouseHoverKey: ["ControlLeft"],
            mouseHoverKey2: [],
          },
        }
      );
      await flushAsync();
      expect(requests).toHaveLength(0);

      const move = new MouseEvent("mousemove", {
        bubbles: true,
        clientX: 20,
        clientY: 20,
      });
      move.mockTrusted = true;
      host("Kanji").dispatchEvent(move);
      jest.advanceTimersByTime(100);
      await Promise.resolve();
      translator.toggleHoverNode();
      await flushAsync();
      expect(requests).toHaveLength(1);
      await settleAll(() => "歷史（舊）");
      expect(translationOf("Kanji")).toBe("歷史（舊）");

      // 重新翻譯時語言偵測照樣猜成中文：要帶著 force，否則舊譯文清掉後什麼都不送、譯文不見
      expect(translator.retranslateVisible()).toBe(1);
      await flushAsync();
      expect(requests).toHaveLength(2);
      expect(requests[1].args.refreshCache).toBe(true);
      await settleAll(() => "歷史（新）");
      expect(translationOf("Kanji")).toBe("歷史（新）");
    });

    test("inside a same-origin iframe that is off screen, nothing is re-sent", async () => {
      const translator = await startOrdinaryPage();
      await settleAll();
      // 這個 frame 自己的視窗裡 Bravo、Charlie 在畫面上，但 iframe 本身在外層視窗的下方
      // （還在 rootMargin 範圍內，所以段落已經翻好了）
      let frameTop = VIEWPORT + 300;
      const descriptor = Object.getOwnPropertyDescriptor(
        window,
        "frameElement"
      );
      Object.defineProperty(window, "frameElement", {
        configurable: true,
        get: () => ({
          getBoundingClientRect: () => ({
            top: frameTop,
            bottom: frameTop + VIEWPORT,
            left: 0,
            right: 1024,
          }),
          clientTop: 0,
          clientLeft: 0,
          ownerDocument: {
            defaultView: { innerHeight: VIEWPORT, innerWidth: 1024 },
          },
        }),
      });
      try {
        const sentBefore = requests.length;
        expect(translator.retranslateVisible()).toBe(0);
        await flushAsync();
        expect(requests).toHaveLength(sentBefore);

        // iframe 只露出上面一小段：Bravo（iframe 裡 200 處）還在外層視窗下方
        frameTop = VIEWPORT - 100;
        expect(translator.retranslateVisible()).toBe(0);

        // 捲到 iframe 整個在畫面上：跟頂層的頁面一樣，只重送畫面上的兩段
        frameTop = 0;
        expect(translator.retranslateVisible()).toBe(2);
        await flushAsync();
        expect(sentSince(sentBefore)).toEqual(["Bravo", "Charlie"]);
      } finally {
        Object.defineProperty(window, "frameElement", descriptor);
      }
    });

    test("with “translate all paragraphs now” the on-screen paragraphs are found from their translations", async () => {
      const api = { ...baseApi, transAllnow: true };
      const translator = await startOrdinaryPage(api);
      await settleAll();

      const sentBefore = requests.length;
      expect(translator.retranslateVisible()).toBe(2);
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo", "Charlie"]);
    });

    // 設定頁即時關掉「立即翻譯全部段落」（見 updateSetting）：這一頁的段落還是當初直接翻的，
    // 沒有在觀察。以前按了什麼都沒送，Popup 卻說「已要求」
    test("after “translate all paragraphs now” is turned off in Options, the on-screen paragraphs are still found", async () => {
      const api = { ...baseApi, transAllnow: true };
      const translator = await startOrdinaryPage(api);
      await settleAll();
      translator.updateSetting({
        transApis: [{ ...api, transAllnow: false }],
      });

      const sentBefore = requests.length;
      expect(translator.retranslateVisible()).toBe(2);
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo", "Charlie"]);
    });

    // 跨來源的子 iframe 量不到自己在外層視窗的位置（frameElement 讀不到）：整個 iframe 在畫面外時，
    // 它自己的視窗裡照樣「看得到」這些段落。「立即翻譯全部段落」的段落沒有經過可見性觀察，
    // 分不出來就不重送，免得按一下把整個 iframe 重新送出、再計費一次
    test("with “translate all paragraphs now”, a cross-origin child frame re-sends nothing it cannot place", async () => {
      const api = { ...baseApi, transAllnow: true };
      const translator = await startOrdinaryPage(api);
      await settleAll();
      // 自動長高的嵌入框（留言區）：iframe 自己的視窗很高，四段都在它的視窗裡
      placeAt("Alpha", 100);
      placeAt("Delta", 4000);
      const heights = Object.getOwnPropertyDescriptor(window, "innerHeight");
      const parent = Object.getOwnPropertyDescriptor(window, "parent");
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        get: () => 5000,
      });
      // 外層是別的網站：parent 存在，frameElement 讀不到（jsdom 預設就是 null）
      Object.defineProperty(window, "parent", {
        configurable: true,
        get: () => ({}),
      });
      try {
        const sentBefore = requests.length;
        expect(translator.retranslateVisible()).toBe(0);
        await flushAsync();
        expect(requests).toHaveLength(sentBefore);
      } finally {
        Object.defineProperty(window, "innerHeight", heights);
        Object.defineProperty(window, "parent", parent);
      }
      // 換回頂層的頁面：照常只重送畫面上的段落
      placeAt("Alpha", ABOVE);
      placeAt("Delta", BELOW);
      const sentBefore = requests.length;
      expect(translator.retranslateVisible()).toBe(2);
      await flushAsync();
      expect(sentSince(sentBefore)).toEqual(["Bravo", "Charlie"]);
    });
  });

  describe("urgency handed to the batch queue", () => {
    const urgencyOf = (name) => lastRequestFor(name).args.isUrgent();

    test("an ordinary page counts only the real viewport as urgent", async () => {
      await startOrdinaryPage();
      expect(typeof lastRequestFor("Bravo").args.isUrgent).toBe("function");
      expect(PARAGRAPHS.map(urgencyOf)).toEqual([false, true, true, false]);

      // 捲到下面：Delta 進到畫面上、Bravo 捲出 rootMargin 的範圍
      placeAt("Delta", ON_SCREEN);
      leaveRange("Bravo");
      expect(urgencyOf("Delta")).toBe(true);
      expect(urgencyOf("Bravo")).toBe(false);
    });

    test("a reader chapter frame counts the current page as urgent", async () => {
      createHostRelayout.mockImplementation(() => fakeHostRelayout());
      const names = ["Alpha", "Bravo", "Charlie", "Delta"];
      buildPage(names);
      names.forEach((name) => placeAt(name, BELOW));
      const page = new Set([host("Alpha")]);
      inRange = (target) => page.has(target);
      createTranslator();
      await flushAsync();
      expect(urgencyOf("Alpha")).toBe(true);
      // 先翻的下一頁還不急
      const ahead = requests.map(nameOf).filter((name) => name !== "Alpha");
      expect(ahead.length).toBeGreaterThan(0);
      ahead.forEach((name) => expect(urgencyOf(name)).toBe(false));

      // 讀者翻到下一頁，還在排隊的那幾段變成急件
      leaveRange("Alpha");
      enterRange(ahead[0]);
      expect(urgencyOf("Alpha")).toBe(false);
      expect(urgencyOf(ahead[0])).toBe(true);
    });

    test("nothing is urgent after translation is turned off or the page is frozen", async () => {
      const translator = await startOrdinaryPage();
      expect(urgencyOf("Bravo")).toBe(true);
      translator.freeze();
      expect(urgencyOf("Bravo")).toBe(false);

      jest.clearAllMocks();
      requests = [];
      const second = await startOrdinaryPage();
      expect(urgencyOf("Bravo")).toBe(true);
      second.disable();
      expect(urgencyOf("Bravo")).toBe(false);
    });
  });
});
