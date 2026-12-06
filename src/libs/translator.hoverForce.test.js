/**
 * 按懸停快捷鍵指定的段落，不再被自動的語言判斷擋住。
 *
 * 整頁翻譯偵測到「已經是譯文的語言」（只有漢字的日文常被猜成中文）或在「不翻譯的語言」裡時，
 * 段落被跳過、但留著「處理過」的記號。以前游標移上去按快捷鍵只會去清譯文，沒有譯文可清，
 * 記號也拿不掉，按幾次都沒反應。現在按快捷鍵就照使用者的意思翻（原文語言交給翻譯服務判斷），
 * 再按一次照舊收起來。沒設快捷鍵、滑鼠移過去就翻的模式不這樣做，否則游標經過的每一段
 * 自己語言的文字都會被送出去。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./detect", () => ({ tryDetectLang: jest.fn() }));
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const { tryDetectLang } = require("./detect");
const { Translator } = require("./translator");
const { OPT_MOUSE_HOVER_DISPLAY_BUBBLE } = require("../config");

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const HOVER_KEY = {
  useMouseHover: true,
  mouseHoverKey: ["ControlLeft"],
  mouseHoverKey2: [],
};

const createTranslator = (rule = {}, setting = {}) =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      fromLang: "auto",
      toLang: "zh-TW",
      autoScan: "false",
      selector: "p",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      hasRichText: "true",
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      preInit: true,
      // 每次給新的物件：關閉懸停翻譯時會改寫設定物件
      mouseHoverSetting: { ...HOVER_KEY },
      customStyles: [],
      transApis: [],
      // 清單是空的，規則選的服務找不到：要同意使用第三方服務，才會用預設的 Google 翻譯
      // （沒同意就不送出，見 libs/missingService.js）
      thirdPartyConsent: "granted",
      ...setting,
    },
  });

const byId = (id) => document.getElementById(id);
const wrappersOf = (host) =>
  host.querySelectorAll(`:scope > .${Translator.KISS_CLASS.warpper}`);

// 真實的滑鼠移動，等過防抖
const moveOver = async (node) => {
  const event = new MouseEvent("mousemove", {
    bubbles: true,
    clientX: 20,
    clientY: 20,
  });
  event.mockTrusted = true;
  node.dispatchEvent(event);
  jest.advanceTimersByTime(100);
  await Promise.resolve();
  await Promise.resolve();
};

describe("Translator: the hover key overrides the automatic language skip", () => {
  let translator;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML =
      '<main id="root"><p id="target">歴史</p><p id="other">概要</p></main>';
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯：${text}`, isSame: false })
    );
    // 偵測猜成和譯文相同的語言
    tryDetectLang.mockResolvedValue("zh-CN");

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
    translator?.stop();
    translator = undefined;
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test("a paragraph skipped by page translation is translated on a key press, and a second press hides it", async () => {
    translator = createTranslator();
    await flushAsync();
    // 整頁翻譯照舊跳過
    expect(tryDetectLang).toHaveBeenCalled();
    expect(apiTranslate).not.toHaveBeenCalled();

    await moveOver(byId("target"));
    translator.toggleHoverNode();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    // 猜錯的偵測結果不當原文語言，交給翻譯服務判斷
    expect(apiTranslate.mock.calls[0][0]).toEqual(
      expect.objectContaining({ text: "歴史", fromLang: "auto" })
    );
    expect(wrappersOf(byId("target"))).toHaveLength(1);
    expect(wrappersOf(byId("target"))[0].textContent).toContain("譯：歴史");
    // 只有指定的那一段
    expect(wrappersOf(byId("other"))).toHaveLength(0);

    translator.toggleHoverNode();
    await flushAsync();

    expect(wrappersOf(byId("target"))).toHaveLength(0);
    expect(apiTranslate).toHaveBeenCalledTimes(1);
  });

  test("a language in the skip list is translated on a key press too", async () => {
    tryDetectLang.mockResolvedValue("ja");
    translator = createTranslator({}, { skipLangs: ["ja"] });
    await flushAsync();
    expect(apiTranslate).not.toHaveBeenCalled();

    await moveOver(byId("target"));
    translator.toggleHoverNode();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(wrappersOf(byId("target"))).toHaveLength(1);
  });

  test("with page translation off, the first key press on a misdetected paragraph translates it", async () => {
    translator = createTranslator({ transOpen: "false" });
    await flushAsync();

    await moveOver(byId("target"));
    translator.toggleHoverNode();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(wrappersOf(byId("target"))).toHaveLength(1);
  });

  test("without a hover key (translate on hover), crossing own-language paragraphs sends nothing", async () => {
    translator = createTranslator(
      { transOpen: "false" },
      { mouseHoverSetting: { ...HOVER_KEY, mouseHoverKey: [] } }
    );
    await flushAsync();

    await moveOver(byId("target"));
    await flushAsync();
    await moveOver(byId("other"));
    await flushAsync();
    await moveOver(byId("target"));
    await flushAsync();

    expect(tryDetectLang).toHaveBeenCalled();
    expect(apiTranslate).not.toHaveBeenCalled();
  });

  test("a key press while detection is still pending gives one translation, not two", async () => {
    const pending = [];
    tryDetectLang.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        })
    );
    translator = createTranslator();
    await flushAsync();
    expect(pending.length).toBeGreaterThan(0);

    await moveOver(byId("target"));
    translator.toggleHoverNode();
    await flushAsync();
    pending.forEach((resolve) => resolve("zh-CN"));
    await flushAsync();

    expect(
      apiTranslate.mock.calls.filter(([args]) => args.text === "歴史")
    ).toHaveLength(1);
    expect(wrappersOf(byId("target"))).toHaveLength(1);
  });

  test("a key press shows the result even when the service returns the original unchanged", async () => {
    // 真的 AI 把「歴史」「關於我們」翻成中文常常一字不改；整頁翻譯會拿掉這種結果，按快捷鍵指定的不拿掉
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: text, isSame: false })
    );
    translator = createTranslator();
    await flushAsync();

    await moveOver(byId("target"));
    translator.toggleHoverNode();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(wrappersOf(byId("target"))).toHaveLength(1);
    expect(wrappersOf(byId("target"))[0].textContent).toContain("歴史");

    // 再按一次照舊收起來，不會再送一次
    translator.toggleHoverNode();
    await flushAsync();
    expect(wrappersOf(byId("target"))).toHaveLength(0);
    expect(apiTranslate).toHaveBeenCalledTimes(1);
  });

  test("a key press shows the result even when the service reports the same language", async () => {
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: text, isSame: true })
    );
    translator = createTranslator();
    await flushAsync();

    await moveOver(byId("target"));
    translator.toggleHoverNode();
    await flushAsync();

    expect(wrappersOf(byId("target"))).toHaveLength(1);
  });

  describe("a forced paragraph that failed keeps the hover-key override when it is sent again", () => {
    const trusted = (event) => {
      event.mockTrusted = true;
      return event;
    };
    const retryIconOf = (node) =>
      node.querySelector(`.${Translator.KISS_CLASS.retry}`);
    // 第一次失敗，之後的請求回原文（或回報同一種語言）
    const failThenEcho = (error, isSame) => {
      apiTranslate
        .mockImplementationOnce(() => Promise.reject(error))
        .mockImplementation(({ text }) =>
          Promise.resolve({ trText: text, isSame })
        );
    };
    const timeoutError = () =>
      new DOMException("The operation timed out.", "TimeoutError");

    beforeEach(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        get: () => true,
      });
    });

    afterEach(() => {
      delete document.visibilityState;
      delete navigator.onLine;
    });

    const pressAndFail = async () => {
      translator = createTranslator();
      await flushAsync();
      await moveOver(byId("target"));
      translator.toggleHoverNode();
      await flushAsync();
      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(retryIconOf(byId("target"))).not.toBeNull();
    };

    test.each([
      ["an unchanged result", false],
      ["a same-language report", true],
    ])("a retry click shows %s", async (_label, isSame) => {
      failThenEcho(timeoutError(), isSame);
      await pressAndFail();

      retryIconOf(byId("target")).dispatchEvent(
        trusted(new MouseEvent("click", { bubbles: true, cancelable: true }))
      );
      await flushAsync();

      expect(apiTranslate).toHaveBeenCalledTimes(2);
      expect(apiTranslate.mock.calls[1][0]).toEqual(
        expect.objectContaining({ text: "歴史", fromLang: "auto" })
      );
      expect(wrappersOf(byId("target"))).toHaveLength(1);
      expect(retryIconOf(byId("target"))).toBeNull();
      expect(wrappersOf(byId("target"))[0].textContent).toContain("歴史");
    });

    test("a forced request answered after page translation was turned on is sent again with the override", async () => {
      // 關閉整頁翻譯時按快捷鍵，回應前才開啟整頁翻譯：舊一輪的結果作廢、重送這一組
      let answerFirst;
      apiTranslate
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answerFirst = resolve;
            })
        )
        .mockImplementation(({ text }) =>
          Promise.resolve({ trText: text, isSame: true })
        );
      translator = createTranslator({ transOpen: "false" });
      await flushAsync();
      await moveOver(byId("target"));
      translator.toggleHoverNode();
      await flushAsync();
      expect(apiTranslate).toHaveBeenCalledTimes(1);

      translator.enable();
      await flushAsync();
      answerFirst({ trText: "歴史", isSame: true });
      await flushAsync();

      expect(
        apiTranslate.mock.calls.filter(([args]) => args.text === "歴史")
      ).toHaveLength(2);
      expect(wrappersOf(byId("target"))).toHaveLength(1);
    });

    test("the automatic retry when the network is back shows it too", async () => {
      failThenEcho(new TypeError("Failed to fetch"), true);
      await pressAndFail();

      window.dispatchEvent(trusted(new Event("online")));
      jest.advanceTimersByTime(Translator.AUTO_RETRY_DELAY);
      await flushAsync();

      expect(apiTranslate).toHaveBeenCalledTimes(2);
      expect(wrappersOf(byId("target"))).toHaveLength(1);
      expect(retryIconOf(byId("target"))).toBeNull();
    });
  });

  test("bubble mode: the key press shows the translation instead of nothing", async () => {
    translator = createTranslator(
      { transOpen: "false" },
      {
        mouseHoverSetting: {
          ...HOVER_KEY,
          displayMode: OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
        },
      }
    );
    await flushAsync();

    await moveOver(byId("target"));
    translator.toggleHoverNode();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].fromLang).toBe("auto");
    expect(
      document.querySelector(`.${Translator.KISS_CLASS.hoverBubble}`)
        .textContent
    ).toBe("譯：歴史");
  });

  test("bubble mode: a key press shows an unchanged result too", async () => {
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: text, isSame: true })
    );
    translator = createTranslator(
      { transOpen: "false" },
      {
        mouseHoverSetting: {
          ...HOVER_KEY,
          displayMode: OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
        },
      }
    );
    await flushAsync();

    await moveOver(byId("target"));
    translator.toggleHoverNode();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector(`.${Translator.KISS_CLASS.hoverBubble}`)
        .textContent
    ).toBe("歴史");
  });
});
