/**
 * 閱讀器的章節 iframe（有版面監看的 frame，例如 Kobo）：畫面上的段落處理完，
 * 照文件順序再先翻後面差不多一個畫面的段落，翻到下一頁時譯文已經在了。
 * 一般網頁（沒有版面監看）照舊只翻畫面上的段落。挑哪些段落的細節在 readAhead.test.js 測。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true，每個測試前會清掉 mock 的實作，所以在 beforeEach 裡重設
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));

const { apiTranslate } = require("../apis");
const { createHostRelayout } = require("./hostRelayout");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");
const { READ_AHEAD_MIN_CHARS } = require("./readAhead");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-read-ahead",
};

// 每段剛好 200 個字，READ_AHEAD_MIN_CHARS（600）是三段
const PARAGRAPH_CHARS = 200;
const COUNT = 10;
const paragraphText = (n) =>
  `Paragraph ${n} ${"of the story ".repeat(20)}`.slice(0, PARAGRAPH_CHARS);

const flushAsync = async () => {
  for (let round = 0; round < 3; round += 1) {
    jest.runOnlyPendingTimers();
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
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

describe("Translator reads ahead in reader chapter frames", () => {
  let requests;
  let io;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  const paragraph = (n) => document.getElementById(`p${n}`);
  // 送出翻譯的是哪幾段（照送出的順序）
  const requested = () =>
    requests.map(({ args }) => Number(/^Paragraph (\d+)/.exec(args.text)?.[1]));
  const report = (isIntersecting, numbers) =>
    io.callback(numbers.map((n) => ({ target: paragraph(n), isIntersecting })));
  const show = (...numbers) => report(true, numbers);
  const hide = (...numbers) => report(false, numbers);

  const buildChapter = (count) => {
    document.body.innerHTML = `<main id="root">${Array.from(
      { length: count },
      (_, i) => `<p id="p${i + 1}">${paragraphText(i + 1)}</p>`
    ).join("")}</main>`;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    buildChapter(COUNT);
    requests = [];
    apiTranslate.mockImplementation((args) => {
      requests.push({ args });
      return new Promise(() => {}); // 譯文一直沒回來：段落停在「翻譯中」
    });

    originalIntersectionObserver = global.IntersectionObserver;
    // 由測試決定哪些段落「看得到」，不像一般的替身一 observe 就全部回報
    global.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
        io = this;
      }
      observe() {}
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

  const startInReader = async (rule) => {
    createHostRelayout.mockImplementation(() => ({
      schedule: jest.fn(),
      stop: jest.fn(),
    }));
    createTranslator(rule);
    await flushAsync();
    expect(requests).toHaveLength(0);
  };

  // 「僅顯示譯文」：譯文一回來，原文就收進譯文容器的備份裡（不在段落的 textContent 裡了）
  const startTranslationOnly = async (rule = {}) => {
    buildChapter(16);
    apiTranslate.mockImplementation((args) => {
      requests.push({ args });
      return Promise.resolve({ trText: "譯文", isSame: false });
    });
    await startInReader({ transOnly: "true", ...rule });
  };

  test("translates the screen and then about one screen ahead", async () => {
    await startInReader();

    show(1, 2);
    await flushAsync();

    // 畫面上兩段 400 字，不到下限，先翻後面 READ_AHEAD_MIN_CHARS 字（三段）
    const ahead = READ_AHEAD_MIN_CHARS / PARAGRAPH_CHARS;
    expect(requested()).toEqual([
      1,
      2,
      ...Array.from({ length: ahead }, (_, i) => 3 + i),
    ]);
  });

  test("keeps the same distance ahead after a page turn, without asking again for what is in flight", async () => {
    await startInReader();
    show(1, 2);
    await flushAsync();
    requests.length = 0;

    // 翻到下一頁：3、4 已經先翻了；往後的份量把還在翻的 5 也算進去，只多翻 6、7
    hide(1, 2);
    show(3, 4);
    await flushAsync();
    expect(requested()).toEqual([6, 7]);

    // 看得到的段落再回報一次（例如譯文寫進去版面動了），不會重送，也不會一路往後翻
    requests.length = 0;
    show(3, 4);
    await flushAsync();
    expect(requested()).toEqual([]);
  });

  test("stops at the end of the chapter", async () => {
    await startInReader();

    show(COUNT - 1, COUNT);
    await flushAsync();

    expect(requested()).toEqual([COUNT - 1, COUNT]);
  });

  test("translation-only: hidden originals still count, so the lead stays one screen", async () => {
    await startTranslationOnly();

    // 畫面上四段 800 字，先翻後面 800 字（四段）；譯文都回來了，原文收起來
    show(1, 2, 3, 4);
    await flushAsync();
    expect(requested()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(paragraph(5).textContent).not.toContain("Paragraph 5");
    expect(paragraph(5).textContent).toContain("譯文");

    // 翻到下一頁：畫面上四段都只剩譯文，份量還是照收起來的原文算 800 字，往後翻四段
    // （算成 0 個字的話只會翻下限的三段）
    requests.length = 0;
    hide(1, 2, 3, 4);
    show(5, 6, 7, 8);
    await flushAsync();
    expect(requested()).toEqual([9, 10, 11, 12]);

    // 再回報一次：後面翻好的四段也算進份量，不會每回報一次就再往後翻
    requests.length = 0;
    show(5, 6, 7, 8);
    await flushAsync();
    expect(requested()).toEqual([]);
  });

  test("translation-only: an original shown again on hover is not counted twice", async () => {
    await startTranslationOnly({
      transOnlyRevert: "true",
      transOnlyRevertDelay: "0.1",
    });
    show(1, 2, 3, 4);
    await flushAsync();
    requests.length = 0;

    // 滑鼠停在第 5 段的譯文上：原文暫時放回段落裡（備份是空的），這一段仍只算一次
    const wrapper = paragraph(5).querySelector(
      `.${Translator.KISS_CLASS.warpper}`
    );
    wrapper.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    // 滑鼠真的移動了才開始計時（內容從靜止的滑鼠底下換過去時不算）
    wrapper.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    jest.advanceTimersByTime(200);
    expect(paragraph(5).textContent).toContain("Paragraph 5");

    hide(1, 2, 3, 4);
    show(5, 6, 7, 8);
    await flushAsync();
    expect(requested()).toEqual([9, 10, 11, 12]);
  });

  test("ordinary pages still translate only what is on screen", async () => {
    createHostRelayout.mockImplementation(() => null);
    createTranslator();
    await flushAsync();

    show(1, 2);
    await flushAsync();

    expect(requested()).toEqual([1, 2]);
  });
});
