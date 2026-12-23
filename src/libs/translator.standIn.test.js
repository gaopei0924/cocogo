/**
 * 請閱讀器重新排版時，Cocogo 會在頁面上放看不見的替身，帶它回到讀者正在看的地方（見 readerPlace.js）。
 * 替身不是書的內容：放進去、拿掉都不能讓那一段重新翻譯（會再計費一次），也不能混進送出去的文字裡。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));

const { apiTranslate } = require("../apis");
const { createHostRelayout } = require("./hostRelayout");
const { fakeHostRelayout } = require("./hostRelayout.testUtils");
const { STAND_IN_CLASS } = require("./readerPlace");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const api = {
  ...DEFAULT_API_LIST.find((one) => one.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-stand-in",
};
const TEXT = "They walked along the river until it was dark.";

const flushAsync = async () => {
  for (let round = 0; round < 3; round += 1) {
    jest.runOnlyPendingTimers();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  }
};

const createStandIn = (id) => {
  const el = document.createElement("cocogo-t");
  el.className = STAND_IN_CLASS;
  if (id) el.id = id;
  el.textContent = "\u200b".repeat(30);
  return el;
};

describe("閱讀位置的替身不算書的內容", () => {
  let relayout;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML = `<main id="root"><p id="target"><span class="koboSpan">${TEXT}</span></p></main>`;
    relayout = fakeHostRelayout();
    createHostRelayout.mockImplementation(() => relayout);
    apiTranslate.mockImplementation(() =>
      Promise.resolve({ trText: "他們沿著河走到天黑。", isSame: false })
    );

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

  const start = async (rule) => {
    const translator = new Translator({
      rule: {
        transOpen: "true",
        rootsSelector: "#root",
        fromLang: "en",
        toLang: "zh-TW",
        autoScan: "true",
        hasShadowroot: "false",
        scanAll: "false",
        transTitle: "false",
        apiSlug: api.apiSlug,
        ...rule,
      },
      setting: {
        uiLang: "en",
        transInterval: 0,
        rootMargin: 0,
        mouseHoverSetting: {},
        customStyles: [],
        transApis: [api],
      },
    });
    await flushAsync();
    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].text).toBe(TEXT);
    return translator;
  };

  // 三個地方：書的那一句裡面（原文的字不夠多時）、譯文裡面、<body> 後面
  const places = {
    書的那一句裡面: () => document.querySelector("#target span"),
    譯文裡面: () => document.querySelector(".cocogo-inner"),
    "<body> 後面": () => document.documentElement,
  };

  test.each(Object.entries(places))(
    "放在%s、改長短、再拿掉：不重新翻譯，也不當成內容變了",
    async (_name, find) => {
      await start();
      relayout.schedule.mockClear();
      relayout.beforeChange.mockClear();
      const { innerHTML } = document.getElementById("target");

      const standIn = createStandIn("kept");
      const looksInside = [
        jest.spyOn(standIn, "querySelector"),
        jest.spyOn(standIn, "querySelectorAll"),
      ];
      find().append(standIn);
      await flushAsync();
      standIn.textContent = "\u200b".repeat(80);
      await flushAsync();
      standIn.remove();
      await flushAsync();

      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(document.getElementById("target").innerHTML).toBe(innerHTML);
      expect(relayout.schedule).not.toHaveBeenCalled();
      expect(relayout.beforeChange).not.toHaveBeenCalled();
      looksInside.forEach((look) => expect(look).not.toHaveBeenCalled());
    }
  );

  // 送出去的文字也是快取的鍵：多一個看不見的字，翻過的段落就要再翻一次
  test.each(["false", "true"])(
    "替身還在的時候重新翻譯這一段：送的和第一次一模一樣（隱藏原文 %s）",
    async (transOnly) => {
      const translator = await start({ transOnly });
      if (transOnly === "false")
        places.書的那一句裡面().append(createStandIn());
      places.譯文裡面().append(createStandIn());
      await flushAsync();

      expect(translator.retranslateVisible()).toBe(1);
      await flushAsync();
      expect(apiTranslate).toHaveBeenCalledTimes(2);
      const [first, second] = apiTranslate.mock.calls.map(
        ([args]) => args.text
      );
      expect(second).toBe(first);
      expect(document.querySelectorAll(".cocogo-wrapper")).toHaveLength(1);
    }
  );
});
