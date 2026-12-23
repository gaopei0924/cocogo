/**
 * 視口錨點（#withViewportAnchor）每量一次都會強迫瀏覽器重新排版：
 * 抓錨點用 elementFromPoint 與 getBoundingClientRect，還原時再讀一次位置。
 * 一次改很多段（關閉翻譯清掉整頁譯文、切換「僅顯示譯文」、網頁改動後整批重掃）要共用一次錨點，
 * 不能每段各量一次。這裡數 elementFromPoint 被叫了幾次：每次抓錨點，第一個點就抓得到。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { Translator } = require("./translator");
const { APP_CONSTS, DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-viewport-anchor",
};

const PARAGRAPHS = ["One", "Two", "Three", "Four", "Five"];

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
      // 指定來源語言：不必等語言偵測，進入畫面的段落在同一批裡放上載入中的容器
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

const wrappers = () => document.querySelectorAll("cocogo-t");
// 段落看得到的文字（譯文容器裡的分隔空白也算在 textContent 裡，這裡合併掉）
const textOf = (i) =>
  document.getElementById(`p${i}`).textContent.replace(/\s+/g, " ").trim();

describe("Translator measures the viewport once per batch of changes", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML = `<div id="anchor">viewport</div><main id="root">${PARAGRAPHS.map(
      (text, i) => `<p id="p${i}">${text}</p>`
    ).join("")}</main>`;
    // jsdom 沒有排版：讓視口中央固定是翻譯範圍外的這個元素，量得到大小，抓一次就成功
    const anchor = document.getElementById("anchor");
    anchor.getBoundingClientRect = () => ({ top: 10, width: 100, height: 20 });
    document.elementFromPoint = jest.fn(() => anchor);
    window.scrollBy = jest.fn();
    // 已經往下捲了一段：停在最上面時不量（見最後一組測試）
    document.documentElement.scrollTop = 500;

    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯文 ${text}`, isSame: false })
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
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    delete document.elementFromPoint;
    document.documentElement.scrollTop = 0;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  const translateAll = async (rule) => {
    const translator = createTranslator(rule);
    await flushAsync();
    expect(wrappers()).toHaveLength(PARAGRAPHS.length);
    expect(textOf(0)).toBe("One 譯文 One");
    document.elementFromPoint.mockClear();
    return translator;
  };

  test("關閉翻譯、清掉整頁譯文：只量一次", async () => {
    const translator = await translateAll();

    translator.disable();

    expect(wrappers()).toHaveLength(0);
    expect(textOf(0)).toBe("One");
    expect(document.elementFromPoint).toHaveBeenCalledTimes(1);
  });

  test("切換「僅顯示譯文」：所有段落一起切換，只量一次", async () => {
    const translator = await translateAll();

    translator.toggleTransOnly();
    await flushAsync();

    PARAGRAPHS.forEach((text, i) => {
      expect(textOf(i)).toBe(`譯文 ${text}`);
    });
    expect(document.elementFromPoint).toHaveBeenCalledTimes(1);

    document.elementFromPoint.mockClear();
    translator.toggleTransOnly();
    await flushAsync();

    expect(textOf(0)).toBe("One 譯文 One");
    expect(document.elementFromPoint).toHaveBeenCalledTimes(1);
  });

  test("網頁改動後整批重掃：清掉舊譯文與放上載入中的容器各量一次，不是每段各量", async () => {
    await translateAll();
    // 重掃後的請求先不回來，只看清掉與放上容器這兩步
    apiTranslate.mockImplementation(() => new Promise(() => {}));

    PARAGRAPHS.forEach((text, i) => {
      document.getElementById(`p${i}`).firstChild.data = `${text} changed`;
    });
    await flushAsync();
    jest.advanceTimersByTime(100);
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Five changed" })
    );
    expect(wrappers()).toHaveLength(PARAGRAPHS.length);
    expect(document.elementFromPoint.mock.calls.length).toBeGreaterThan(0);
    expect(document.elementFromPoint.mock.calls.length).toBeLessThanOrEqual(2);
  });

  test("「僅顯示譯文」寫入譯文與收起原文：同一段只量一次", async () => {
    document.body.querySelectorAll("p:not(#p0)").forEach((p) => p.remove());
    let resolve;
    apiTranslate.mockImplementation(
      () =>
        new Promise((res) => {
          resolve = res;
        })
    );
    createTranslator({ transOnly: "true" });
    await flushAsync();
    expect(wrappers()).toHaveLength(1);
    document.elementFromPoint.mockClear();

    resolve({ trText: "譯文 One", isSame: false });
    await flushAsync();

    expect(textOf(0)).toBe("譯文 One");
    expect(document.elementFromPoint).toHaveBeenCalledTimes(1);
  });

  // 這個元素（沒給就是畫面中間的段落）被前面的譯文往下推了多少
  const pushDown = (distance, element = document.getElementById("anchor")) => {
    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 5000,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "clientHeight", {
      value: 600,
      configurable: true,
    });
    element.getBoundingClientRect = () => ({
      top: 300 + (wrappers().length ? distance : 0),
      width: 100,
      height: 20,
    });
  };

  afterEach(() => {
    delete document.documentElement.scrollHeight;
    delete document.documentElement.clientHeight;
  });

  describe("停在網頁最上面（剛打開就翻譯）", () => {
    test("不捲動，標題留在畫面上", async () => {
      document.documentElement.scrollTop = 0;
      pushDown(180);

      createTranslator();
      await flushAsync();

      expect(wrappers()).toHaveLength(PARAGRAPHS.length);
      expect(window.scrollBy).not.toHaveBeenCalled();
      expect(document.elementFromPoint).not.toHaveBeenCalled();
    });

    test("往下捲過之後才翻譯：照舊把正在讀的那一段留在原位", async () => {
      document.documentElement.scrollTop = 500;
      pushDown(180);

      createTranslator();
      await flushAsync();

      expect(wrappers()).toHaveLength(PARAGRAPHS.length);
      // 馬上到位：網頁設了平滑捲動時，照網頁的設定捲會打斷讀者正在捲的那一下
      expect(window.scrollBy.mock.calls).toEqual([
        [{ top: 180, behavior: "instant" }],
      ]);
    });

    test("頂端被拉過頭（觸控板回彈，位置是負的）也算在最上面", async () => {
      document.documentElement.scrollTop = -20;
      pushDown(180);

      createTranslator();
      await flushAsync();

      expect(window.scrollBy).not.toHaveBeenCalled();
    });
  });

  // 窄視窗裡面板會蓋住畫面正中央。它的 host 排在網頁最底下，整頁多了多少譯文它就移多少：
  // 拿它當基準的話，讀到一半按「翻譯」「隱藏原文」，頁面會自己跳走好幾段
  describe("Cocogo 自己的介面蓋在畫面正中央", () => {
    const cover = (id) => {
      const host = document.createElement("div");
      host.id = id;
      document.body.appendChild(host);
      pushDown(180);
      pushDown(4388, host);
      return host;
    };
    const anchorEl = () => document.getElementById("anchor");

    afterEach(() => {
      delete document.elementsFromPoint;
    });

    test.each([
      ["面板", APP_CONSTS.popupID],
      ["懸浮球", APP_CONSTS.fabID],
      ["翻譯框", APP_CONSTS.boxID],
    ])("%s：照底下正在讀的那一段補償", async (_, id) => {
      const host = cover(id);
      document.elementFromPoint.mockImplementation(() => host);
      document.elementsFromPoint = jest.fn(() => [
        host,
        anchorEl(),
        document.body,
      ]);

      createTranslator();
      await flushAsync();

      expect(wrappers()).toHaveLength(PARAGRAPHS.length);
      expect(window.scrollBy.mock.calls).toEqual([
        [{ top: 180, behavior: "instant" }],
      ]);
    });

    test.each([
      ["底下沒有網頁的元素", (host) => jest.fn(() => [host])],
      ["瀏覽器沒有 elementsFromPoint", () => undefined],
    ])("%s：換下一個點，不拿自己的介面當基準", async (_, listAt) => {
      const host = cover(APP_CONSTS.popupID);
      const center = Math.floor(window.innerHeight * 0.5);
      document.elementFromPoint.mockImplementation((x, y) =>
        y === center ? host : anchorEl()
      );
      document.elementsFromPoint = listAt(host);

      createTranslator();
      await flushAsync();

      expect(window.scrollBy.mock.calls).toEqual([
        [{ top: 180, behavior: "instant" }],
      ]);
    });

    test("沒被蓋住時和以前一樣，每次只問一個元素", async () => {
      cover(APP_CONSTS.popupID);
      document.elementsFromPoint = jest.fn(() => []);

      createTranslator();
      await flushAsync();

      expect(window.scrollBy.mock.calls).toEqual([
        [{ top: 180, behavior: "instant" }],
      ]);
      expect(document.elementsFromPoint).not.toHaveBeenCalled();
    });
  });

  test("整批工作裡沒有任何變動就完全不量", async () => {
    const translator = await translateAll();
    translator.disable();
    document.elementFromPoint.mockClear();

    // 已經沒有譯文可清；重新掃描後進入畫面的段落也不翻（翻譯已關閉）
    translator.rescan();
    await flushAsync();

    expect(wrappers()).toHaveLength(0);
    expect(document.elementFromPoint).not.toHaveBeenCalled();
  });
});
