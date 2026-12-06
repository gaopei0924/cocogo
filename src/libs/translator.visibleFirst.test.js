/**
 * 一般網頁：同一批進到觀察範圍的段落，先處理真正在畫面上的，再處理下方的，最後才是上方的；
 * 每一區裡面維持文件順序（同一批請求是一起交給 AI 的，連續的段落才有前後文）。
 * IntersectionObserver 的 rootMargin 會把畫面上下各一大段也算成「看得到」，照文件順序處理時，
 * 在文章中間才按下翻譯，畫面上方看不到的段落會先佔滿第一批請求，眼前的段落反而要等。
 * 送出的段落和次數不變，只有先後不同；閱讀器的章節 iframe 維持文件順序。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true：預設回傳 undefined（一般網頁），要當章節 iframe 時在測試裡設定
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));

const { apiTranslate } = require("../apis");
const { createHostRelayout } = require("./hostRelayout");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-visible-first",
};

const COUNT = 9;
const VIEWPORT = 768; // jsdom 的 window.innerHeight

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = () =>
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
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 2000,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [baseApi],
    },
  });

// 段落 1–3 在畫面上方、4–6 在畫面上、7–9 在畫面下方；數字越靠外離畫面越遠
const RECTS = {
  1: { top: -260, bottom: -210 },
  2: { top: -160, bottom: -110 },
  3: { top: -60, bottom: -10 },
  4: { top: 100, bottom: 150 },
  5: { top: 300, bottom: 350 },
  6: { top: 500, bottom: 550 },
  7: { top: VIEWPORT + 20, bottom: VIEWPORT + 70 },
  8: { top: VIEWPORT + 120, bottom: VIEWPORT + 170 },
  9: { top: VIEWPORT + 220, bottom: VIEWPORT + 270 },
};

describe("Translator handles on-screen paragraphs first", () => {
  let requests;
  let io;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  const paragraph = (n) => document.getElementById(`p${n}`);
  const requested = () =>
    requests.map((args) => Number(/^Paragraph (\d+)/.exec(args.text)?.[1]));
  const entry = (n, withRect = true) => ({
    target: paragraph(n),
    isIntersecting: true,
    ...(withRect ? { boundingClientRect: RECTS[n] } : {}),
  });
  const documentOrder = Array.from({ length: COUNT }, (_, i) => i + 1);

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML = `<main id="root">${documentOrder
      .map((n) => `<p id="p${n}">Paragraph ${n} of the long article</p>`)
      .join("")}</main>`;
    requests = [];
    apiTranslate.mockImplementation((args) => {
      requests.push(args);
      return new Promise(() => {});
    });

    originalIntersectionObserver = global.IntersectionObserver;
    // 由測試決定回報哪些段落、帶什麼位置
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

  test("ordinary page: on-screen first, then below, then above, each in document order", async () => {
    expect(window.innerHeight).toBe(VIEWPORT);
    createTranslator();
    await flushAsync();

    // 觀察者照文件順序回報 rootMargin 範圍內的九段
    io.callback(documentOrder.map((n) => entry(n)));
    await flushAsync();

    // 不照遠近上下交錯（3、7、2、8…）：那樣每一批請求裡的段落都不連續
    expect(requested()).toEqual([4, 5, 6, 7, 8, 9, 1, 2, 3]);
  });

  test("the same paragraphs are sent, each once", async () => {
    createTranslator();
    await flushAsync();

    io.callback(documentOrder.map((n) => entry(n)));
    await flushAsync();
    // 同一段再回報一次也不會重送
    io.callback([entry(1), entry(5)]);
    await flushAsync();

    expect(requested().sort((a, b) => a - b)).toEqual(documentOrder);
  });

  test("paragraphs reported in separate callbacks of the same batch are ordered together", async () => {
    createTranslator();
    await flushAsync();

    io.callback([entry(1), entry(2), entry(3)]);
    io.callback([entry(7), entry(8)]);
    io.callback([entry(4), entry(5)]);
    await flushAsync();

    expect(requested()).toEqual([4, 5, 7, 8, 1, 2, 3]);
  });

  test("paragraphs without a reported position keep the reported order", async () => {
    createTranslator();
    await flushAsync();

    // 沒帶位置（舊瀏覽器、測試替身）一律當成在畫面上：順序和以前一樣
    io.callback(documentOrder.map((n) => entry(n, false)));
    await flushAsync();

    expect(requested()).toEqual(documentOrder);
  });

  test("reader chapter frames keep document order", async () => {
    createHostRelayout.mockImplementation(() => ({
      schedule: jest.fn(),
      stop: jest.fn(),
    }));
    createTranslator();
    await flushAsync();

    io.callback(documentOrder.map((n) => entry(n)));
    await flushAsync();

    expect(requested()).toEqual(documentOrder);
  });
});
