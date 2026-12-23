/**
 * 規則只改了顯示方式（僅顯示譯文、譯文樣式）時，已經翻好的段落整頁一次同步完，
 * 不等它們各自捲進畫面，也不重新送出請求。
 *
 * 以前只同步畫面上的段落：往回捲時前面的內容邊捲邊縮；閱讀器（Kobo）裡先翻好的下一頁，
 * 翻過去才從舊的樣子跳成新的。閱讀器的章節 iframe 另有限制：只同步畫面上第一段以後的段落，
 * 前面幾頁一起變短的話，目前這一頁的內容會整個移走。
 *
 * IntersectionObserver 換成由測試決定哪些段落「看得到」的替身。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// CRA 的 Jest 設定 resetMocks: true，每個測試前會清掉 mock 的實作，所以在 beforeEach 裡重設
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
const mockSchedule = jest.fn();

const { apiTranslate } = require("../apis");
const { createHostRelayout } = require("./hostRelayout");
const { fakeHostRelayout } = require("./hostRelayout.testUtils");
const { Translator } = require("./translator");
const { genTextClass } = require("./style");
const {
  DEFAULT_API_LIST,
  OPT_TRANS_OPENAI,
  OPT_STYLE_FUZZY,
} = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-sync-display",
};

const PARAGRAPHS = ["One", "Two", "Three", "Four", "Five"];
const ALL = PARAGRAPHS.map((_, i) => i + 1);

const flushAsync = async () => {
  for (let round = 0; round < 3; round += 1) {
    jest.runOnlyPendingTimers();
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  }
};

const createTranslator = (rule = {}, api = baseApi) =>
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

const paragraph = (n) => document.getElementById(`p${n}`);
const wrapperOf = (n) => paragraph(n).querySelector(":scope > cocogo-t");
const innerOf = (n) => wrapperOf(n).querySelector(":scope > .cocogo-inner");
// 段落看得到的文字（譯文容器裡的分隔空白也算在 textContent 裡，這裡合併掉）
const textOf = (n) => paragraph(n).textContent.replace(/\s+/g, " ").trim();
const bilingual = (n) => `${PARAGRAPHS[n - 1]} 譯文 ${PARAGRAPHS[n - 1]}`;
const translationOnly = (n) => `譯文 ${PARAGRAPHS[n - 1]}`;

describe("Translator syncs display-only rule changes across the page", () => {
  let io;
  let autoReport;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  const report = (isIntersecting, numbers) =>
    io.callback(numbers.map((n) => ({ target: paragraph(n), isIntersecting })));
  const show = (...numbers) => report(true, numbers);
  const hide = (...numbers) => report(false, numbers);

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML = `<div id="anchor">viewport</div><main id="root">${PARAGRAPHS.map(
      (text, i) => `<p id="p${i + 1}">${text}</p>`
    ).join("")}</main>`;
    // jsdom 沒有排版：讓視口中央固定是翻譯範圍外的這個元素，量得到大小，抓一次就成功
    const anchor = document.getElementById("anchor");
    anchor.getBoundingClientRect = () => ({ top: 10, width: 100, height: 20 });
    document.elementFromPoint = jest.fn(() => anchor);
    window.scrollBy = jest.fn();
    // 已經往下捲了一段：停在最上面時不量（見 translator.viewportAnchor.test.js）
    document.documentElement.scrollTop = 1000;

    createHostRelayout.mockImplementation(() => null);
    apiTranslate.mockImplementation(({ text, toLang }) =>
      Promise.resolve({
        trText: `${toLang === "ja" ? "訳文" : "譯文"} ${text}`,
        isSame: false,
      })
    );

    autoReport = false;
    originalIntersectionObserver = global.IntersectionObserver;
    // 預設由測試回報哪些段落看得到；autoReport 打開時一觀察就回報「看得到」
    global.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
        io = this;
      }
      observe(target) {
        if (autoReport) this.callback([{ target, isIntersecting: true }]);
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

  // 五段都翻好（雙語），之後只剩 visible 這幾段還在畫面上
  const translateAll = async ({ rule, api, visible = [1] } = {}) => {
    const translator = createTranslator(rule, api);
    await flushAsync();
    show(...ALL);
    await flushAsync();
    ALL.forEach((n) => expect(wrapperOf(n)).not.toBeNull());
    hide(...ALL.filter((n) => !visible.includes(n)));
    await flushAsync();
    apiTranslate.mockClear();
    document.elementFromPoint.mockClear();
    mockSchedule.mockClear();
    return translator;
  };

  describe("一般網頁", () => {
    test("切換「僅顯示譯文」：不在畫面上的段落也一起切換，只量一次版面", async () => {
      const translator = await translateAll();
      ALL.forEach((n) => expect(textOf(n)).toBe(bilingual(n)));

      translator.toggleTransOnly();

      // 同步是當場做完的，不必等觀察者回報
      ALL.forEach((n) => expect(textOf(n)).toBe(translationOnly(n)));
      expect(document.elementFromPoint).toHaveBeenCalledTimes(1);

      await flushAsync();
      document.elementFromPoint.mockClear();
      translator.toggleTransOnly();

      ALL.forEach((n) => expect(textOf(n)).toBe(bilingual(n)));
      expect(document.elementFromPoint).toHaveBeenCalledTimes(1);
      await flushAsync();
      expect(apiTranslate).not.toHaveBeenCalled();
    });

    // 整頁切換時畫面上方的內容會差很多，要靠畫面上的某一段當基準把頁面捲回去
    describe("捲動位置的基準", () => {
      const VIEWPORT = 700;
      // 給段落假的版面：第 3 段在畫面中間附近，前面的段落收起原文後它往上移 200
      const layout = (shifted) => {
        const top = (n) => (n - 3) * 150 + 300 - (shifted() ? 200 : 0);
        ALL.forEach((n) => {
          paragraph(n).getBoundingClientRect = () => ({
            top: top(n),
            bottom: top(n) + 50,
            width: 600,
            height: 50,
          });
        });
      };

      beforeEach(() => {
        Object.defineProperty(window, "innerHeight", {
          value: VIEWPORT,
          configurable: true,
        });
        Object.defineProperty(document.documentElement, "scrollHeight", {
          value: 5000,
          configurable: true,
        });
        Object.defineProperty(document.documentElement, "clientHeight", {
          value: VIEWPORT,
          configurable: true,
        });
      });

      afterEach(() => {
        delete document.documentElement.scrollHeight;
        delete document.documentElement.clientHeight;
      });

      test("畫面正中間是段落之間的空白（拿到的是 body）：改用離中間最近的段落，照它移動的距離捲回去", async () => {
        const translator = await translateAll({ visible: [2, 3, 4] });
        // 第 1 段收起原文之後，就是前面的內容變短了
        layout(() => textOf(1) === translationOnly(1));
        // body 的開頭在畫面上方，裡面的段落怎麼變它都不動
        document.body.getBoundingClientRect = () => ({
          top: -1000,
          bottom: 4000,
          width: 1000,
          height: 5000,
        });
        document.elementFromPoint = jest.fn(() => document.body);

        translator.toggleTransOnly();

        ALL.forEach((n) => expect(textOf(n)).toBe(translationOnly(n)));
        expect(document.elementFromPoint).toHaveBeenCalledTimes(1);
        // 第 3 段（離中間最近）從 300 移到 100：往回捲 200，它就留在原位
        expect(window.scrollBy).toHaveBeenCalledWith({
          top: -200,
          behavior: "instant",
        });
      });

      test("畫面正中間就是內文以外的元素（圖片、廣告）：照舊用它當基準", async () => {
        const translator = await translateAll({ visible: [2, 3, 4] });
        layout(() => false);
        const anchor = document.getElementById("anchor");

        translator.toggleTransOnly();

        expect(document.elementFromPoint).toHaveBeenCalledTimes(1);
        expect(document.elementFromPoint.mock.results[0].value).toBe(anchor);
        // 它沒有移動，不用捲
        expect(window.scrollBy).not.toHaveBeenCalled();
      });

      test("換成行高不同的譯文樣式，前面的段落變矮了：正在看的那一段留在原位", async () => {
        const translator = await translateAll({ visible: [2, 3, 4] });
        const before = innerOf(1).className;
        layout(() => innerOf(1).className !== before);
        document.elementFromPoint = jest.fn(() => paragraph(3));

        translator.toggleStyle();

        ALL.forEach((n) => expect(innerOf(n).className).not.toBe(before));
        expect(document.elementFromPoint).toHaveBeenCalledTimes(1);
        expect(window.scrollBy).toHaveBeenCalledWith({
          top: -200,
          behavior: "instant",
        });
      });
    });

    test("切換譯文樣式：不在畫面上的段落也換成新樣式", async () => {
      const translator = await translateAll();
      const [textClass] = genTextClass([]);
      const fuzzy = textClass[OPT_STYLE_FUZZY];
      ALL.forEach((n) =>
        expect(innerOf(n).classList.contains(fuzzy)).toBe(false)
      );

      translator.toggleStyle();

      ALL.forEach((n) =>
        expect(innerOf(n).classList.contains(fuzzy)).toBe(true)
      );
      await flushAsync();
      expect(apiTranslate).not.toHaveBeenCalled();
    });

    test("先改過翻譯語言再切換：畫面外的段落只換顯示方式，不會整頁一起重送請求", async () => {
      const translator = await translateAll();
      const before = ALL.map((n) => wrapperOf(n));

      // 改語言照舊只在段落進入畫面時才重翻
      translator.updateRule({ toLang: "ja" });
      await flushAsync();
      translator.toggleTransOnly();
      await flushAsync();

      expect(apiTranslate).not.toHaveBeenCalled();
      ALL.forEach((n) => {
        expect(wrapperOf(n)).toBe(before[n - 1]);
        expect(textOf(n)).toBe(translationOnly(n));
      });

      // 捲進畫面時才用新的語言重翻，而且直接是「僅顯示譯文」
      show(4);
      await flushAsync();

      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(apiTranslate).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Four", toLang: "ja" })
      );
      expect(textOf(4)).toBe("訳文 Four");
      expect(wrapperOf(5)).toBe(before[4]);
    });

    test("「譯文在上」切回雙語：放回去的原文不會被當成網頁的新文字而重翻", async () => {
      autoReport = true;
      const translator = createTranslator({ transOrder: "translation-first" });
      await flushAsync();
      const before = ALL.map((n) => wrapperOf(n));
      expect(textOf(1)).toBe("譯文 One One");

      translator.toggleTransOnly();
      await flushAsync();
      ALL.forEach((n) => expect(textOf(n)).toBe(translationOnly(n)));
      apiTranslate.mockClear();

      translator.toggleTransOnly();
      await flushAsync();
      jest.advanceTimersByTime(100);
      await flushAsync();

      expect(apiTranslate).not.toHaveBeenCalled();
      ALL.forEach((n) => {
        expect(wrapperOf(n)).toBe(before[n - 1]);
        expect(textOf(n)).toBe(
          `譯文 ${PARAGRAPHS[n - 1]} ${PARAGRAPHS[n - 1]}`
        );
      });
    });

    test("「譯文在上」時網頁自己在譯文後面加文字：照樣重翻那一段", async () => {
      autoReport = true;
      createTranslator({ transOrder: "translation-first" });
      await flushAsync();
      const before = wrapperOf(1);
      apiTranslate.mockClear();

      before.after(document.createTextNode("Extra "));
      await flushAsync();
      jest.advanceTimersByTime(100);
      await flushAsync();

      expect(before.isConnected).toBe(false);
      expect(apiTranslate).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Extra One" })
      );
    });

    test("開著「立即翻譯全部段落」時切換：不清掉重翻", async () => {
      autoReport = true;
      const api = { ...baseApi, transAllnow: true };
      const translator = createTranslator({}, api);
      await flushAsync();
      const before = ALL.map((n) => wrapperOf(n));
      ALL.forEach((n) => expect(textOf(n)).toBe(bilingual(n)));
      apiTranslate.mockClear();

      translator.toggleTransOnly();
      await flushAsync();

      expect(apiTranslate).not.toHaveBeenCalled();
      ALL.forEach((n) => {
        expect(wrapperOf(n)).toBe(before[n - 1]);
        expect(textOf(n)).toBe(translationOnly(n));
      });
    });

    test("懸停時暫時顯示著原文就切回雙語：原文留在頁面上、譯文也看得到", async () => {
      const translator = await translateAll({
        rule: { transOnly: "true", transOnlyRevert: "true" },
      });
      expect(textOf(1)).toBe(translationOnly(1));
      wrapperOf(1).dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true })
      );
      // 滑鼠真的移動了才開始計時（內容從靜止的滑鼠底下換過去時不算）
      wrapperOf(1).dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true })
      );
      jest.advanceTimersByTime(1000);
      expect(textOf(1)).toContain("One 譯文 One");
      expect(innerOf(1).style.display).toBe("none");

      translator.toggleTransOnly();
      await flushAsync();

      ALL.forEach((n) => expect(textOf(n)).toBe(bilingual(n)));
      expect(innerOf(1).style.display).toBe("");
    });

    test("還沒翻的段落不會因為切換而開始翻譯", async () => {
      const translator = createTranslator();
      await flushAsync();
      show(1);
      await flushAsync();
      expect(wrapperOf(1)).not.toBeNull();
      apiTranslate.mockClear();

      translator.toggleTransOnly();
      await flushAsync();

      expect(apiTranslate).not.toHaveBeenCalled();
      expect(textOf(1)).toBe(translationOnly(1));
      [2, 3, 4, 5].forEach((n) => {
        expect(wrapperOf(n)).toBeNull();
        expect(textOf(n)).toBe(PARAGRAPHS[n - 1]);
      });
    });
  });

  describe("閱讀器的章節 iframe（有版面監看）", () => {
    beforeEach(() => {
      createHostRelayout.mockImplementation(() =>
        fakeHostRelayout({ schedule: mockSchedule })
      );
    });

    test("只同步畫面上第一段和後面的段落，只請閱讀器重排一次；前面的等翻回去才同步", async () => {
      const translator = await translateAll({ visible: [3] });

      translator.toggleTransOnly();

      // 前面兩段不動：它們變短的話，目前這一頁的內容會整個往前移
      [1, 2].forEach((n) => expect(textOf(n)).toBe(bilingual(n)));
      [3, 4, 5].forEach((n) => expect(textOf(n)).toBe(translationOnly(n)));
      expect(mockSchedule).toHaveBeenCalledTimes(1);
      // 章節 iframe 不能捲動，不量視口錨點
      expect(document.elementFromPoint).not.toHaveBeenCalled();

      // 翻回前一頁：那一頁的段落這時才切換
      await flushAsync();
      hide(3);
      show(2);
      await flushAsync();

      expect(textOf(2)).toBe(translationOnly(2));
      expect(textOf(1)).toBe(bilingual(1));
      expect(apiTranslate).not.toHaveBeenCalled();
    });

    // 有的樣式行高不同，有的多了框線：頁數變了沒有量的話，這一章最後的內容可能翻不到
    test("換譯文樣式：請閱讀器重新量一次頁數；翻回前一頁才換的也要，沒有要換的就不用", async () => {
      const translator = await translateAll({ visible: [3] });
      const before = innerOf(1).className;
      const changed = () => ALL.filter((n) => innerOf(n).className !== before);

      translator.toggleStyle();
      expect(changed()).toEqual([3, 4, 5]);
      expect(mockSchedule).toHaveBeenCalledTimes(1);
      await flushAsync();

      mockSchedule.mockClear();
      hide(3);
      show(2);
      await flushAsync();
      expect(changed()).toEqual([2, 3, 4, 5]);
      expect(mockSchedule).toHaveBeenCalledTimes(1);

      mockSchedule.mockClear();
      hide(2);
      show(3);
      await flushAsync();
      expect(mockSchedule).not.toHaveBeenCalled();
    });

    test("畫面上有好幾段：從文件順序最前面的那一段開始同步", async () => {
      const translator = await translateAll({ visible: [4, 2, 3] });

      translator.toggleTransOnly();

      expect(textOf(1)).toBe(bilingual(1));
      [2, 3, 4, 5].forEach((n) => expect(textOf(n)).toBe(translationOnly(n)));
    });

    test("畫面上沒有段落（不是正在讀的章節）：整章照舊，等翻到才同步", async () => {
      const translator = await translateAll({ visible: [] });

      translator.toggleTransOnly();
      await flushAsync();

      ALL.forEach((n) => expect(textOf(n)).toBe(bilingual(n)));
      expect(mockSchedule).not.toHaveBeenCalled();

      show(5);
      await flushAsync();
      expect(textOf(5)).toBe(translationOnly(5));
    });

    // 開著「立即翻譯全部段落」時段落不經過可見性觀察：沒有「畫面上第一段」，也不會有翻回去才同步的機會。
    // 只同步畫面上第一段以後的話，整章都不會變，開關切了等於沒切
    test("開著「立即翻譯全部段落」：整章一次同步，不重送請求，只請閱讀器重排一次", async () => {
      const observed = [];
      const observe = global.IntersectionObserver.prototype.observe;
      global.IntersectionObserver.prototype.observe = function (target) {
        observed.push(target);
        observe.call(this, target);
      };
      const api = { ...baseApi, transAllnow: true };
      const translator = createTranslator({}, api);
      await flushAsync();
      // 沒有任何段落被觀察（觀察 <html> 是看整章什麼時候翻到畫面上）：之後不會有回呼替它們同步
      expect(observed.filter((el) => el.localName === "p")).toHaveLength(0);
      const before = ALL.map((n) => wrapperOf(n));
      ALL.forEach((n) => expect(textOf(n)).toBe(bilingual(n)));
      apiTranslate.mockClear();
      mockSchedule.mockClear();

      translator.toggleTransOnly();
      await flushAsync();

      ALL.forEach((n) => {
        expect(wrapperOf(n)).toBe(before[n - 1]);
        expect(textOf(n)).toBe(translationOnly(n));
      });
      expect(apiTranslate).not.toHaveBeenCalled();
      expect(mockSchedule).toHaveBeenCalledTimes(1);

      // 切回雙語也一樣
      translator.toggleTransOnly();
      await flushAsync();

      ALL.forEach((n) => expect(textOf(n)).toBe(bilingual(n)));
      expect(apiTranslate).not.toHaveBeenCalled();
    });

    // 設定頁即時把「立即翻譯全部段落」關掉（Translator.updateSetting）：這一章的段落還是當初直接翻的，
    // 沒有「畫面上第一段」。以前切換「僅顯示譯文」整章都不變，要等下一章或重新整理
    test("「立即翻譯全部段落」翻好之後在設定頁關掉：切換「僅顯示譯文」照樣整章同步，不重送請求", async () => {
      const api = { ...baseApi, transAllnow: true };
      const translator = createTranslator({}, api);
      await flushAsync();
      ALL.forEach((n) => expect(textOf(n)).toBe(bilingual(n)));
      translator.updateSetting({ transApis: [{ ...api, transAllnow: false }] });
      apiTranslate.mockClear();
      mockSchedule.mockClear();

      translator.toggleTransOnly();
      await flushAsync();

      ALL.forEach((n) => expect(textOf(n)).toBe(translationOnly(n)));
      expect(apiTranslate).not.toHaveBeenCalled();
      expect(mockSchedule).toHaveBeenCalledTimes(1);
    });
  });
});
