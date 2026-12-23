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
const { fakeHostRelayout } = require("./hostRelayout.testUtils");
const { Translator } = require("./translator");
const {
  DEFAULT_API_LIST,
  OPT_STYLE_LINE,
  OPT_STYLE_NONE,
  OPT_TRANS_OPENAI,
} = require("../config");
const { READ_AHEAD_MIN_CHARS } = require("./readAhead");
const { STAND_IN_CLASS } = require("./readerPlace");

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

const createTranslator = (rule = {}, setting = {}) =>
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
      ...setting,
    },
  });

describe("Translator reads ahead in reader chapter frames", () => {
  let requests;
  let io;
  let chapterIo;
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

  // 每頁寬 600px。跨頁的段落觀察者只認開頭那一頁，所以翻到它延續的那一頁時回報「不在畫面上」
  const column = (n) => ({
    left: n * 600 + 20,
    right: n * 600 + 580,
    width: 560,
    top: 0,
    bottom: 100,
  });
  const lay = (n, ...columns) => {
    paragraph(n).getClientRects = () => columns.map(column);
  };

  // 外殼：章節 iframe 和整章一樣大，往左移來翻頁、一次露出 spread 頁；直向捲動的往上移 top。
  // at 是 null 時整章都不在畫面上
  const originalFrame = Object.getOwnPropertyDescriptor(window, "frameElement");
  const CHAPTER = { width: 60 * 600, height: 60 * 640 };
  let shell;
  // 外殼移動書頁時改的是外層元素的行內樣式（Kobo 改 --content-transform）
  const turnTo = (at) => {
    shell.at = at;
    shell.view.style.transform = `translate3d(${-at * 600}px, 0, 0)`;
  };
  const openShell = (at, { spread = 1, top = 0 } = {}) => {
    shell = { at, spread, top, view: document.createElement("div") };
    const outer = {
      innerHeight: 640,
      get innerWidth() {
        return 600 * shell.spread;
      },
      getComputedStyle: () => ({ position: "static", overflow: "visible" }),
    };
    const frame = {
      offsetWidth: CHAPTER.width,
      offsetHeight: CHAPTER.height,
      clientLeft: 0,
      clientTop: 0,
      parentElement: shell.view,
      ownerDocument: { defaultView: outer },
      getBoundingClientRect: () => {
        const left = shell.at === null ? 5000 : -shell.at * 600;
        return {
          left,
          right: left + CHAPTER.width,
          width: CHAPTER.width,
          top: -shell.top,
          bottom: CHAPTER.height - shell.top,
          height: CHAPTER.height,
        };
      },
    };
    Object.defineProperty(window, "frameElement", {
      configurable: true,
      get: () => frame,
    });
  };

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
      observe(target) {
        if (target === document.documentElement) chapterIo = this;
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
    Object.defineProperty(window, "frameElement", originalFrame);
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  const wait = async (ms) => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  const TAG = Translator.KISS_CLASS.warpper;
  const showsOriginal = (n) => {
    const copy = paragraph(n).cloneNode(true);
    copy.querySelectorAll(`.${TAG}`).forEach((el) => el.remove());
    return copy.textContent.includes(`Paragraph ${n} `);
  };
  const styleOf = (n) =>
    paragraph(n).querySelector(`.${Translator.KISS_CLASS.inner}`).className;

  const translateAtOnce = () =>
    apiTranslate.mockImplementation((args) => {
      requests.push({ args });
      return Promise.resolve({ trText: "譯文", isSame: false });
    });
  // 譯文等測試說好才回來
  const translateOnCue = () => {
    let waiting = [];
    apiTranslate.mockImplementation((args) => {
      requests.push({ args });
      return new Promise((resolve) => waiting.push(resolve));
    });
    return async () => {
      waiting.forEach((resolve) => resolve({ trText: "譯文", isSame: false }));
      waiting = [];
      await flushAsync();
    };
  };

  const startInReader = async (rule, setting) => {
    createHostRelayout.mockImplementation(() => fakeHostRelayout());
    const translator = createTranslator(rule, setting);
    await flushAsync();
    expect(requests).toHaveLength(0);
    return translator;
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

  describe("pages flipped past quickly", () => {
    // 每頁兩段。按住方向鍵連翻：每一頁只停留 40 毫秒，比 transInterval（100）短
    const page = (n) => [n * 2 - 1, n * 2];
    const flip = async (from, to) => {
      const step = to > from ? 1 : -1;
      for (let n = from; n !== to; n += step) {
        shell.at = n + step;
        hide(...page(n));
        show(...page(n + step));
        await wait(40);
      }
      await wait(200);
    };

    const openFirstPage = async () => {
      buildChapter(24);
      openShell(1);
      await startInReader({}, { transInterval: 100 });
      show(...page(1));
      await wait(200);
      // 畫面上的 1、2，加上先翻的三段
      expect(requested()).toEqual([1, 2, 3, 4, 5]);
      requests.length = 0;
    };

    test("only the page where the reader stops is sent, plus the read-ahead after it", async () => {
      await openFirstPage();

      await flip(1, 8);

      const sent = requested();
      // 停在第 8 頁（15、16），往後先翻三段
      expect(sent.slice(-5)).toEqual([15, 16, 17, 18, 19]);
      // 第 2 頁是第一次回報、馬上處理的；第 4 到第 7 頁只是翻過去
      expect(sent.filter((n) => n >= 9 && n <= 14)).toEqual([]);
    });

    test("a page that was flipped past is translated when the reader turns back to it, each paragraph once", async () => {
      await openFirstPage();
      await flip(1, 8);
      requests.length = 0;

      await flip(8, 6);
      expect(requested()).toEqual(expect.arrayContaining([11, 12]));
      await flip(6, 8);
      await flip(8, 6);

      const sent = requested();
      expect(new Set(sent).size).toBe(sent.length);
    });

    test("a paragraph that continues onto the page where the reader stops is sent too", async () => {
      await openFirstPage();
      // 第 14 段開頭在第 7 頁、結尾在第 8 頁的最上面；第 13 段整段都在第 7 頁
      lay(13, 7);
      lay(14, 7, 8);
      lay(15, 8);

      await flip(1, 8);

      const sent = requested();
      expect(sent.slice(-6)).toEqual([14, 15, 16, 17, 18, 19]);
      expect(sent).not.toContain(13);
    });

    // 從目錄、書籤跳過去時，外殼用滑的經過中間每一頁
    test("跳到同一章的別的地方：經過的段落不送也不動，停下來的那一頁照常", async () => {
      buildChapter(16);
      openShell(0);
      await startInReader();
      show(1, 2);
      await flushAsync();
      requests.length = 0;

      const slide = (from, to) => {
        shell.at = from;
        shell.view.getAnimations = () => [
          {
            transitionProperty: "transform",
            effect: {
              getKeyframes: () => [{ transform: `translateX(${-to * 600}px)` }],
            },
          },
        ];
        window.DOMMatrix = class {
          constructor(transform) {
            const x = /translateX\((.*)px\)/.exec(transform);
            this.m41 = x ? Number(x[1]) : -shell.at * 600;
          }
        };
      };
      // 第 6 段在要去的那一頁的前面，第 12 段才在那一頁
      slide(0.5, 5);
      hide(1, 2);
      show(6);
      await flushAsync();
      await flushAsync();
      expect(requested()).toEqual([]);
      expect(paragraph(6).querySelector("cocogo-t")).toBeNull();

      // 快停好了，前一頁的第 11 段還露著一部分
      slide(4.8, 5);
      hide(6);
      show(11, 12);
      await flushAsync();
      hide(11);
      await flushAsync();
      expect(requested()).toEqual([]);

      // 停好之後沒有別的段落進出，也會自己再看一次
      shell.at = 5;
      shell.view.getAnimations = () => [];
      await flushAsync();
      await flushAsync();
      expect(requested()).toEqual([12, 13, 14, 15]);
      expect(paragraph(6).querySelector("cocogo-t")).toBeNull();
      expect(paragraph(11).querySelector("cocogo-t")).toBeNull();
      delete window.DOMMatrix;
    });

    test("turning back to a page also covers the paragraph that continues onto it, sent once", async () => {
      await openFirstPage();
      lay(11, 6);
      lay(12, 6, 7);
      lay(13, 7);
      await flip(1, 9);
      expect(requested()).not.toContain(12);
      requests.length = 0;

      // 直接跳回第 7 頁（13、14）：第 12 段的開頭在第 6 頁，觀察者不會再回報它
      shell.at = 7;
      hide(...page(9));
      show(...page(7));
      await wait(200);
      expect(requested()).toEqual([12, 13, 14, 15, 16]);
      requests.length = 0;

      // 再翻到第 6 頁：第 12 段已經送過了
      shell.at = 6;
      hide(...page(7));
      show(...page(6));
      await wait(200);
      expect(requested()).toEqual([11]);
    });

    test("停得比 transInterval 短的一頁：翻頁停好了，還沒翻的也照樣不送", async () => {
      buildChapter(24);
      openShell(1);
      await startInReader({}, { transInterval: 1000 });
      show(...page(1));
      await wait(1200);
      const jump = async (from, to, ms) => {
        turnTo(to);
        hide(...page(from));
        show(...page(to));
        await wait(ms);
      };
      await jump(1, 6, 500); // 隔了一陣子的第一頁馬上處理
      requests.length = 0;

      await jump(6, 9, 500);
      expect(requested()).toEqual([]);
      await jump(9, 12, 1200);
      expect(requested()).toEqual([23, 24]);
    });

    test("still reads ahead when nothing in the batch is on the page any more", async () => {
      await startInReader({}, { transInterval: 1000 });
      // 第 1 段很長、跨了好幾頁，一直都在畫面上
      show(1);
      await wait(0);
      expect(requested()).toEqual([1, 2, 3, 4]);
      requests.length = 0;

      // 先翻好的第 2 段被換了文字，舊的譯文會清掉；它還沒進到畫面上，要靠先翻才會再翻
      paragraph(2).firstChild.nodeValue = paragraphText(2).replace(
        "story",
        "sequel"
      );
      await wait(300);
      expect(requested()).toEqual([]);

      // 翻到後面又馬上翻回來：這一批的段落都不在畫面上了，照樣要先翻第 2 段
      show(9);
      await wait(40);
      hide(9);
      await wait(1100);
      expect(requested()).toEqual([2]);
    });
  });

  describe("a paragraph that continues from the page before", () => {
    // 直接打開讀到一半的地方：第 5 段開頭在上一頁、延續到這一頁的最上面，第 4 段整段都在上一頁
    const openInTheMiddle = async (rule, setting) => {
      apiTranslate.mockImplementation((args) => {
        requests.push({ args });
        return Promise.resolve({ trText: "譯文", isSame: false });
      });
      buildChapter(16);
      openShell(2);
      const translator = await startInReader(rule, setting);
      lay(4, 1);
      lay(5, 1, 2);
      lay(6, 2);
      lay(7, 2);
      hide(1, 2, 3, 4, 5);
      show(6, 7);
      await flushAsync();
      return translator;
    };

    test("opening the book there translates it too, before the rest of the page", async () => {
      await openInTheMiddle();

      expect(requested()).toEqual([5, 6, 7, 8, 9, 10]);

      // 再回報一次（例如譯文寫進去版面動了）不會重送
      requests.length = 0;
      show(6, 7);
      await flushAsync();
      expect(requested()).toEqual([]);
    });

    test("translating the page again covers it, but not the paragraph that ended on the page before", async () => {
      const translator = await openInTheMiddle();
      // 翻回上一頁再翻過來：第 4 段也翻好了
      shell.at = 1;
      hide(6, 7);
      show(4, 5);
      await flushAsync();
      shell.at = 2;
      hide(4, 5);
      show(6, 7);
      await flushAsync();
      expect(requested()).toContain(4);
      requests.length = 0;

      expect(translator.retranslateVisible()).toBe(3);
      await flushAsync();
      expect(requested()).toEqual([5, 6, 7]);
    });

    // 它的開頭在上一頁：跟著收起來的話，這一頁的內容會整個往前移，讀到哪裡就找不到了
    test("隱藏原文從這一頁開始的第一段收起，延續過來的那一段和前面的頁不動", async () => {
      const translator = await openInTheMiddle();
      shell.at = 1;
      hide(6, 7);
      show(4, 5);
      await flushAsync();
      shell.at = 2;
      hide(4, 5);
      show(6, 7);
      await flushAsync();
      expect([4, 5, 6, 7].map(showsOriginal)).toEqual([true, true, true, true]);

      translator.updateRule({ transOnly: "true" });
      await flushAsync();
      expect([4, 5, 6, 7].map(showsOriginal)).toEqual([
        true,
        true,
        false,
        false,
      ]);
    });

    test("往回翻：這一頁開始的段落收起原文，延續過來的那一段等翻回它開頭的那一頁", async () => {
      const translator = await openInTheMiddle();
      // 讀到後面才隱藏原文：前面幾頁等翻回去才變
      shell.at = 3;
      hide(6, 7);
      show(8, 9);
      lay(8, 3);
      lay(7, 2);
      await flushAsync();
      translator.updateRule({ transOnly: "true" });
      await flushAsync();
      expect([5, 6, 7].map(showsOriginal)).toEqual([true, true, true]);
      requests.length = 0;

      shell.at = 2;
      hide(8, 9);
      show(6, 7);
      await flushAsync();
      expect([5, 6, 7].map(showsOriginal)).toEqual([true, false, false]);

      shell.at = 1;
      hide(6, 7);
      show(4, 5);
      await flushAsync();
      expect([5, 6, 7].map(showsOriginal)).toEqual([false, false, false]);
      expect(requested()).not.toContain(5);
    });

    // 滑到一半，段落一露出來觀察者就回報，那時它的開頭還在前面的頁；之後一直看得到，不會再回報
    test("往回翻還在滑就回報了：停好之後，從這一頁開始的段落收起原文", async () => {
      translateAtOnce();
      buildChapter(16);
      openShell(1);
      const translator = await startInReader();
      lay(4, 1);
      lay(5, 1, 2);
      [6, 7].forEach((n) => lay(n, 2));
      [8, 9].forEach((n) => lay(n, 3));
      show(4, 5);
      await wait(1000);
      turnTo(3);
      hide(4, 5);
      show(8, 9);
      await wait(1000);
      translator.updateRule({ transOnly: "true" });
      await wait(1000);
      expect([5, 6, 7].map(showsOriginal)).toEqual([true, true, true]);
      requests.length = 0;

      turnTo(2.4);
      show(5, 6, 7);
      await wait(100);
      hide(8, 9);
      turnTo(2);
      await wait(1000);
      expect([5, 6, 7].map(showsOriginal)).toEqual([true, false, false]);

      // 第 5 段一直都看得到
      turnTo(1.4);
      show(4);
      await wait(100);
      hide(6, 7);
      expect(showsOriginal(5)).toBe(true);
      turnTo(1);
      await wait(1000);
      expect([4, 5].map(showsOriginal)).toEqual([false, false]);
      [4, 5, 6, 7].forEach((n) => expect(requested()).not.toContain(n));
    });

    // 停好之後才回報（沒有動畫、瀏覽器慢了一點）也一樣
    test("停好之後才回報：照樣收起原文", async () => {
      const translator = await openInTheMiddle();
      turnTo(3);
      hide(6, 7);
      show(8, 9);
      [8, 9].forEach((n) => lay(n, 3));
      await wait(1000);
      translator.updateRule({ transOnly: "true" });
      await wait(1000);

      turnTo(2);
      await wait(1000);
      hide(8, 9);
      show(6, 7);
      await wait(1000);
      expect([5, 6, 7].map(showsOriginal)).toEqual([true, false, false]);
    });

    // 譯文回來時照當時的規則收起原文，這一段卻還沒有照新的規則改過
    test.each([
      ["隱藏原文", "顯示原文", {}, "true", "false"],
      ["顯示原文", "隱藏原文", { transOnly: "true" }, "false", "true"],
    ])(
      "還在載入時按了「%s」，譯文回來又按「%s」：翻回它開頭的那一頁，和別的段落一樣",
      async (_, __, rule, first, second) => {
        const answer = translateOnCue();
        buildChapter(16);
        openShell(2);
        const translator = await startInReader(rule);
        lay(4, 1);
        lay(5, 1, 2);
        [6, 7].forEach((n) => lay(n, 2));
        hide(1, 2, 3, 4, 5);
        show(6, 7);
        await flushAsync();
        expect(requested()).toContain(5);

        translator.updateRule({ transOnly: first });
        await answer();
        translator.updateRule({ transOnly: second });
        await flushAsync();
        const isShown = second === "false";
        expect([6, 7].map(showsOriginal)).toEqual([isShown, isShown]);

        turnTo(1);
        hide(6, 7);
        show(4, 5);
        await flushAsync();
        await answer();
        expect([4, 5].map(showsOriginal)).toEqual([isShown, isShown]);
      }
    );

    // 不等翻回開頭的那一頁：不然這一頁最上面像是按了沒有反應
    test.each([
      ["中英對照", {}],
      ["隱藏原文", { transOnly: "true" }],
    ])("%s時換譯文樣式：延續過來的那一段也一起換", async (_, rule) => {
      const translator = await openInTheMiddle({
        textStyle: OPT_STYLE_NONE,
        ...rule,
      });
      const before = [5, 6, 7].map(styleOf);
      const originals = [5, 6, 7].map(showsOriginal);

      translator.updateRule({ textStyle: OPT_STYLE_LINE });
      await flushAsync();
      const after = [5, 6, 7].map(styleOf);
      after.forEach((style, i) => expect(style).not.toBe(before[i]));
      expect(new Set(after).size).toBe(1);
      expect([5, 6, 7].map(showsOriginal)).toEqual(originals);
    });

    test("讀到後面才換譯文樣式：翻回來停好，延續過來的那一段也換了", async () => {
      const translator = await openInTheMiddle({ textStyle: OPT_STYLE_NONE });
      const before = styleOf(5);
      turnTo(3);
      hide(6, 7);
      show(8, 9);
      [8, 9].forEach((n) => lay(n, 3));
      await wait(1000);
      translator.updateRule({ textStyle: OPT_STYLE_LINE });
      await wait(1000);
      expect(styleOf(5)).toBe(before); // 不在眼前的先不動
      requests.length = 0;

      turnTo(2);
      hide(8, 9);
      show(6, 7);
      await wait(1000);
      expect(styleOf(5)).not.toBe(before);
      expect(styleOf(5)).toBe(styleOf(6));
      expect(requested()).toEqual([]);
    });

    // 只有一句話的段落翻到它延續的那一頁時，觀察者還當它看得到
    test("一句話的段落延續到這一頁：換譯文樣式時也一起換，不在眼前的先不動", async () => {
      translateAtOnce();
      buildChapter(16);
      openShell(1);
      const translator = await startInReader({ textStyle: OPT_STYLE_NONE });
      [3, 4].forEach((n) => lay(n, 1));
      lay(5, 1, 2);
      [6, 7].forEach((n) => lay(n, 2));
      show(3, 4, 5);
      await flushAsync();
      shell.at = 2;
      hide(3, 4);
      show(6, 7);
      await flushAsync();

      const before = styleOf(5);
      translator.updateRule({ textStyle: OPT_STYLE_LINE });
      await flushAsync();
      expect(styleOf(6)).not.toBe(before);
      expect(styleOf(5)).toBe(styleOf(6));
      expect(styleOf(4)).toBe(before);
    });

    // 譯文自成一塊只給還沒翻、又是從前面接過來的那一段（見 #separate）
    test("翻過它延續的那一頁，再回到開頭重新翻譯：譯文照常接在後面", async () => {
      translateAtOnce();
      buildChapter(16);
      openShell(1);
      const translator = await startInReader();
      lay(4, 1);
      lay(5, 1, 2);
      [6, 7].forEach((n) => lay(n, 2));
      show(4, 5);
      await wait(1000);
      turnTo(2);
      hide(4, 5);
      show(6, 7);
      await wait(1000);
      turnTo(1);
      hide(6, 7);
      show(4, 5);
      await wait(1000);

      const old = paragraph(5).querySelector(`.${TAG}`);
      translator.retranslateVisible();
      await wait(1000);
      const wrapper = paragraph(5).querySelector(`.${TAG}`);
      expect(wrapper).not.toBe(old);
      expect(wrapper.style.display).toBe("");
      expect(wrapper.querySelector("br").hidden).toBe(false);
    });

    // 換了語言（或翻譯服務）：眼前的譯文是舊的，延續過來的那一段也要重新翻
    test("往回翻時語言已經換了：延續過來的那一段也重新翻譯", async () => {
      const translator = await openInTheMiddle();
      shell.at = 3;
      hide(6, 7);
      show(8, 9);
      lay(8, 3);
      lay(7, 2);
      await flushAsync();
      translator.updateRule({ toLang: "ja" });
      await flushAsync();
      requests.length = 0;

      shell.at = 2;
      hide(8, 9);
      show(6, 7);
      await flushAsync();
      expect(requested().slice(0, 3)).toEqual([5, 6, 7]);
    });

    // 只有一句話的段落觀察的是行內元素，瀏覽器看的是每一行合起來的範圍：
    // 翻到它延續的那一頁時前後都看得到，不會再回報一次
    // 「隱藏原文」時照舊不動它：開頭在前一頁，跟著一變短，這一頁的內容會整個往前移
    test("一句話的段落延續到這一頁：它前面那一段已經結束在上一頁，不重送；原文等翻回去才收起來", async () => {
      apiTranslate.mockImplementation((args) => {
        requests.push({ args });
        return Promise.resolve({ trText: "譯文", isSame: false });
      });
      buildChapter(16);
      openShell(1);
      const translator = await startInReader();
      [3, 4].forEach((n) => lay(n, 1));
      lay(5, 1, 2);
      [6, 7].forEach((n) => lay(n, 2));
      show(3, 4, 5);
      await flushAsync();

      shell.at = 2;
      hide(3, 4);
      show(6, 7);
      await flushAsync();
      requests.length = 0;

      expect(translator.retranslateVisible()).toBe(3);
      await flushAsync();
      expect(requested()).toEqual([5, 6, 7]);

      translator.updateRule({ transOnly: "true" });
      await flushAsync();
      expect([4, 5, 6, 7].map(showsOriginal)).toEqual([
        true,
        true,
        false,
        false,
      ]);

      // 瀏覽器又回報一次（版面動了）也一樣
      show(5, 6);
      await flushAsync();
      expect(showsOriginal(5)).toBe(true);

      shell.at = 1;
      hide(6, 7);
      show(3, 4, 5);
      await flushAsync();
      expect([4, 5, 6].map(showsOriginal)).toEqual([false, false, false]);
    });

    // 直向捲動時整章是一欄：上面捲過去的段落左右位置都一樣，不能只看左右
    test("直向捲動的章節：上面捲過去的段落不送，也不收起原文", async () => {
      apiTranslate.mockImplementation((args) => {
        requests.push({ args });
        return Promise.resolve({ trText: "譯文", isSame: false });
      });
      buildChapter(16);
      // 每段高 200px，畫面高 640px：捲到第 5 段的一半，看得到第 5 到第 8 段
      openShell(0, { top: 900 });
      const translator = await startInReader();
      for (let n = 1; n <= 16; n += 1) {
        const top = (n - 1) * 200;
        const box = { ...column(0), top, bottom: top + 200 };
        paragraph(n).getClientRects = () => [box];
      }
      hide(1, 2, 3, 4);
      show(5, 6, 7, 8);
      await flushAsync();
      expect(requested().slice(0, 4)).toEqual([5, 6, 7, 8]);
      expect(requested()).not.toContain(4);

      // 往上捲一點讓第 4 段也翻好，再捲回來
      shell.top = 700;
      show(4);
      await flushAsync();
      shell.top = 900;
      hide(4);
      await flushAsync();
      requests.length = 0;

      expect(translator.retranslateVisible()).toBe(4);
      await flushAsync();
      expect(requested()).toEqual([5, 6, 7, 8]);

      translator.updateRule({ transOnly: "true" });
      await flushAsync();
      expect([4, 5].map(showsOriginal)).toEqual([true, false]);
    });

    // 翻頁有動畫時，觀察者在段落剛露出一條邊就回報，這時眼前量到的還是上一頁
    test("翻頁動畫剛開始就回報：正要翻到的那一頁最上面那一段，和那一頁的其他段落一起送", async () => {
      buildChapter(16);
      openShell(3);
      await startInReader();
      lay(3, 1);
      lay(4, 1, 2);
      // 第 5 段從第 2 頁開始、佔滿第 3 頁；打開書就停在第 3 頁
      lay(5, 2, 3, 4);
      hide(1, 2, 3, 4, 5);
      await flushAsync();
      expect(requested()).toEqual([5]);

      // 往回翻一頁：第 5 段的開頭一露出來就回報
      shell.at = 2.95;
      show(5);
      await flushAsync();
      expect(requested().filter((n) => n < 5)).toEqual([4]);

      // 停好了：不重送，也不多送上一頁的
      shell.at = 2;
      show(5);
      await flushAsync();
      expect(requested().filter((n) => n <= 5)).toEqual([5, 4]);
    });

    test("turning translation off and on again on the same page covers it", async () => {
      const translator = await openInTheMiddle();
      translator.disable();
      await flushAsync();
      requests.length = 0;

      translator.enable();
      await flushAsync();
      hide(1, 2, 3, 4, 5);
      show(6, 7);
      await flushAsync();
      expect(requested()).toEqual([5, 6, 7, 8, 9, 10]);
    });
  });

  // 觀察者只認段落開頭的那一頁。整頁都是同一段的中間時它一段都不回報，要靠外殼現在露出哪一頁來找
  describe("整頁都是同一段的中間", () => {
    const everyone = Array.from({ length: 16 }, (_, i) => i + 1);
    // 第 5 段從第 2 頁一路排到第 5 頁，第 3、4 頁整頁都是它的中間；第 6、7 段在第 5 頁的下半
    const open = async (at, { spread, rule, setting } = {}) => {
      apiTranslate.mockImplementation((args) => {
        requests.push({ args });
        return Promise.resolve({ trText: "譯文", isSame: false });
      });
      buildChapter(16);
      openShell(at, { spread });
      const translator = await startInReader(rule, setting);
      [1, 2].forEach((n) => lay(n, 0));
      [3, 4].forEach((n) => lay(n, 1));
      lay(5, 2, 3, 4, 5);
      [6, 7].forEach((n) => lay(n, 5));
      everyone.slice(7).forEach((n) => lay(n, 6));
      return translator;
    };

    // 沒有哪一段進來也沒有哪一段離開，看段落的觀察者什麼都不會說，只有整章進到畫面上
    test("從下一章翻回來停在這一頁：翻頁的動畫停好之後翻眼前這一段，只送它", async () => {
      await open(null);
      hide(...everyone);
      await wait(1000);
      expect(requested()).toEqual([]);

      const chapter = (isIntersecting) =>
        chapterIo.callback([
          { target: document.documentElement, isIntersecting },
        ]);
      shell.at = 3.6;
      chapter(true);
      await wait(100);
      shell.at = 3;
      await wait(1000);
      expect(requested()).toEqual([5]);

      // 翻回下一章再回來：已經翻好了，不重送
      shell.at = null;
      chapter(false);
      await wait(1000);
      shell.at = 3;
      chapter(true);
      await wait(1000);
      expect(requested()).toEqual([5]);
    });

    // 閱讀器記的是內容改變之前的樣子：先讓版面監看照規則記下讀到哪裡，再動這一頁的內容
    test("翻到那一頁停好：先告訴版面監看，再改內容", async () => {
      await open(null);
      hide(...everyone);
      await wait(1000);
      const { pageStopped } = createHostRelayout.mock.results[0].value;
      const translated = () => document.querySelectorAll(`.${TAG}`).length;
      const seen = [];
      pageStopped.mockImplementation((isShown) =>
        seen.push([isShown, translated()])
      );

      shell.at = 3;
      chapterIo.callback([
        { target: document.documentElement, isIntersecting: true },
      ]);
      await wait(1000);
      expect(seen).toEqual([[true, 0]]);
      expect(translated()).toBe(1);
    });

    // 瀏覽器至少讓一段的兩行排在同一頁：用換行接上譯文的話，眼前第一行會退回前一頁
    test("從前面的頁接過來的一段：譯文自成一塊；從這一頁開始的照舊換行", async () => {
      const translator = await open(3);
      show(6);
      hide(5);
      await flushAsync();
      const separated = (n) => {
        const wrapper = paragraph(n).querySelector(`.${TAG}`);
        return {
          block: wrapper.style.display === "block",
          br: !wrapper.querySelector("br").hidden,
        };
      };
      expect(separated(5)).toEqual({ block: true, br: false });
      expect(separated(6)).toEqual({ block: false, br: true });

      // 原文收起來時兩種都不用隔開，放回來時照原本的
      hide(6);
      shell.at = 2;
      show(5, 6);
      translator.updateRule({ transOnly: "true" });
      await flushAsync();
      expect([5, 6].map(showsOriginal)).toEqual([false, false]);
      expect([5, 6].map(separated)).toEqual([
        { block: false, br: false },
        { block: false, br: false },
      ]);
      translator.updateRule({ transOnly: "false" });
      await flushAsync();
      expect(separated(5)).toEqual({ block: true, br: false });
      expect(separated(6)).toEqual({ block: false, br: true });
    });

    // 隔著整頁的插圖（或程式碼）往回翻：離開的那一頁沒有段落開頭，翻到的也沒有，整章也一直在畫面上
    test("在同一章裡隔著插圖翻回這一頁：停好之後翻眼前這一段，只送它", async () => {
      const translator = await open(5);
      // 第 5 段到第 4 頁為止，第 5 頁是整頁的插圖，第 6 段從第 6 頁開始
      lay(5, 2, 3, 4);
      [6, 7].forEach((n) => lay(n, 6));
      hide(...everyone);
      await wait(1000);
      expect(requested()).toEqual([]);

      turnTo(4.6);
      await wait(100);
      shell.at = 4;
      await wait(1000);
      expect(requested()).toEqual([5]);

      // 再往回翻、又翻回來：已經翻好了，不重送
      turnTo(3);
      await wait(1000);
      turnTo(4);
      await wait(1000);
      expect(requested()).toEqual([5]);

      // 關掉翻譯之後翻頁：什麼都不送
      translator.disable();
      requests.length = 0;
      turnTo(3);
      await wait(1000);
      expect(requested()).toEqual([]);
    });

    // 從目錄跳到同一章很後面的地方：兩頁都整頁是同一段的中間，但不是同一段
    test("從一段的中間跳到另一段的中間：翻新的那一段", async () => {
      await open(3);
      everyone.slice(7).forEach((n) => lay(n, 9));
      lay(8, 6, 7, 8);
      hide(...everyone);
      await flushAsync();
      expect(requested()).toEqual([5]);

      turnTo(7);
      await wait(1000);
      expect(requested()).toEqual([5, 8]);
    });

    test("停止翻譯器之後翻頁：什麼都不送", async () => {
      const translator = await open(5);
      lay(5, 2, 3, 4);
      hide(...everyone);
      await wait(1000);
      translator.stop();
      turnTo(4);
      await wait(1000);
      expect(requested()).toEqual([]);
    });

    test("沒開翻譯時從下一章翻回來：什麼都不送", async () => {
      const translator = await open(null);
      translator.disable();
      shell.at = 3;
      chapterIo.callback([
        { target: document.documentElement, isIntersecting: true },
      ]);
      await wait(1000);
      expect(requested()).toEqual([]);
    });

    test("連翻後停在那一頁：只送眼前這一段，翻過去的和後面的都不送", async () => {
      buildChapter(24);
      openShell(0);
      await startInReader({}, { transInterval: 100 });
      // 前六頁每頁兩段；第 13 段從第 7 頁排到第 9 頁，第 8 頁整頁都是它的中間
      for (let n = 1; n <= 12; n += 1) lay(n, Math.floor((n - 1) / 2));
      lay(13, 6, 7, 8);
      for (let n = 14; n <= 24; n += 1) lay(n, 8);
      show(1, 2);
      await wait(200);
      requests.length = 0;

      for (let at = 1; at <= 7; at += 1) {
        hide(...(at === 7 ? [13] : [at * 2 - 1, at * 2]));
        shell.at = at;
        if (at < 6) show(at * 2 + 1, at * 2 + 2);
        if (at === 6) show(13);
        await wait(40);
      }
      await wait(200);

      const sent = requested();
      expect(sent.filter((n) => n === 13)).toHaveLength(1);
      // 翻過去的（第 5 段以前是一開始先翻的）和後面一頁的都沒有送
      expect(sent.filter((n) => n >= 9 && n !== 13)).toEqual([]);
    });

    test("打開書就停在那一頁：只送眼前這一段，前後頁都不送", async () => {
      await open(3);
      // 剛開始觀察時，每一段都會回報一次「不在畫面上」
      hide(...everyone);
      await flushAsync();
      expect(requested()).toEqual([5]);

      // 又回報一次（例如譯文寫進去版面動了）不會重送
      hide(4, 6);
      await flushAsync();
      expect(requested()).toEqual([5]);
    });

    test("雙頁並排，左頁整頁是它、右頁才開始下一段：左頁也翻", async () => {
      await open(4, { spread: 2 });
      // 第 5 段只排到左頁為止，右頁從第 6 段開始
      lay(5, 2, 3, 4);
      hide(1, 2, 3, 4, 5);
      show(6, 7);
      await flushAsync();

      expect(requested()).toEqual([5, 6, 7, 8, 9, 10]);
    });

    test("先載入、還沒翻到的一章：一段都不送", async () => {
      await open(null);
      hide(...everyone);
      await flushAsync();

      expect(requested()).toEqual([]);
    });

    test("沒開翻譯時不量也不送；在那一頁打開翻譯就翻這一段", async () => {
      const translator = await open(3, {
        rule: { transOpen: "false" },
        setting: { preInit: true },
      });
      const measured = jest.spyOn(paragraph(5), "getClientRects");
      hide(...everyone);
      await flushAsync();
      expect(requested()).toEqual([]);
      expect(measured).not.toHaveBeenCalled();

      const observed = [];
      io.observe = (el) => observed.push(el);
      translator.enable();
      // 重新觀察這一段，瀏覽器會再回報一次「不在畫面上」
      expect(observed).toEqual([paragraph(5)]);
      hide(5);
      await flushAsync();
      expect(requested()).toEqual([5]);
    });

    test("重新翻譯畫面上的段落：只重送眼前這一段", async () => {
      const translator = await open(3);
      hide(...everyone);
      await flushAsync();
      requests.length = 0;

      expect(translator.retranslateVisible()).toBe(1);
      await flushAsync();
      expect(requested()).toEqual([5]);
    });

    describe("隱藏原文", () => {
      // 第 5 段的原文排在這幾頁，譯文接在後面，到第 5 頁為止
      const layOriginal = (...columns) => {
        Range.prototype.getClientRects = function () {
          return paragraph(5).contains(this.startContainer)
            ? columns.map(column)
            : [];
        };
      };
      afterEach(() => {
        delete Range.prototype.getClientRects;
      });

      // 第 3 到第 7 段都翻好了，停在第 3 頁：第 5 段的中間
      const openTranslated = async () => {
        const translator = await open(1);
        show(3, 4);
        await flushAsync();
        hide(3, 4);
        shell.at = 3;
        await flushAsync();
        expect([3, 4, 5, 6, 7].map(showsOriginal)).toEqual(Array(5).fill(true));
        return translator;
      };

      test("這一段和後面的一起收起來，前面的頁不動", async () => {
        const translator = await openTranslated();
        layOriginal(2, 3);

        translator.updateRule({ transOnly: "true" });
        await flushAsync();
        expect([3, 4, 5, 6, 7].map(showsOriginal)).toEqual([
          true,
          true,
          false,
          false,
          false,
        ]);
      });

      // 原文都在前面的頁。收了之後譯文整個往前移，眼前這一頁會變成後面的內容，或整頁空白
      test("看得到的只有它的譯文：它不動，從下一段開始收；翻回它開頭那一頁才收", async () => {
        const translator = await openTranslated();
        layOriginal(2);

        translator.updateRule({ transOnly: "true" });
        await flushAsync();
        expect([3, 4, 5, 6, 7].map(showsOriginal)).toEqual([
          true,
          true,
          true,
          false,
          false,
        ]);

        shell.at = 2;
        show(5);
        await flushAsync();
        expect(showsOriginal(5)).toBe(false);

        // 又放回來：它有一部分在眼前，跟著放
        shell.at = 3;
        hide(5);
        await flushAsync();
        translator.updateRule({ transOnly: "false" });
        await flushAsync();
        expect([5, 6, 7].map(showsOriginal)).toEqual([true, true, true]);
      });
    });

    test("沒開翻譯時翻頁：不必找眼前是哪一段", async () => {
      const translator = await open(3);
      hide(...everyone);
      await wait(1000);
      translator.disable();
      const measured = jest.fn(() => []);
      everyone.forEach((n) => {
        paragraph(n).getClientRects = measured;
      });
      turnTo(4);
      await wait(1000);
      expect(measured).not.toHaveBeenCalled();
    });

    // 按了「隱藏原文」時它還沒翻好，沒有記下來；譯文回來時照那時的規則收起原文
    test("還在載入時按「隱藏原文」，譯文回來再按「顯示原文」：眼前這一段要有反應", async () => {
      const translator = await open(3);
      const answer = translateOnCue();
      Range.prototype.getClientRects = function () {
        return paragraph(5).contains(this.startContainer)
          ? [2, 3].map(column)
          : [];
      };
      hide(...everyone);
      await flushAsync();
      expect(requested()).toEqual([5]);

      translator.updateRule({ transOnly: "true" });
      await answer();
      expect(showsOriginal(5)).toBe(false);
      translator.updateRule({ transOnly: "false" });
      await flushAsync();
      expect(showsOriginal(5)).toBe(true);
      delete Range.prototype.getClientRects;
    });

    test("隱藏原文時整頁都是它的譯文：換譯文樣式看得到", async () => {
      const translator = await open(3, {
        rule: { transOnly: "true", textStyle: OPT_STYLE_NONE },
      });
      hide(...everyone);
      await flushAsync();
      const before = styleOf(5);
      translator.updateRule({ textStyle: OPT_STYLE_LINE });
      await flushAsync();
      expect(styleOf(5)).not.toBe(before);
      expect(showsOriginal(5)).toBe(false);
    });

    test("在那一頁換語言：重新翻譯眼前這一段", async () => {
      const translator = await open(3);
      hide(...everyone);
      await flushAsync();
      requests.length = 0;

      const observed = [];
      io.observe = (el) => observed.push(el);
      translator.updateRule({ toLang: "ja" });
      expect(observed).toEqual([paragraph(5)]);
      hide(5);
      await flushAsync();
      expect(requested()).toEqual([5]);
    });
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

  // 請閱讀器重排時會在譯文裡放看不見的替身（見 readerPlace.js）
  test("translation-only: stand-ins inside a translation do not change the lead", async () => {
    await startTranslationOnly();
    show(1, 2, 3, 4);
    await flushAsync();
    [5, 6, 7, 8].forEach((n) => {
      const standIn = document.createElement("cocogo-t");
      standIn.className = STAND_IN_CLASS;
      standIn.textContent = "\u200b".repeat(PARAGRAPH_CHARS);
      paragraph(n)
        .querySelector(`.${Translator.KISS_CLASS.inner}`)
        .append(standIn);
    });

    requests.length = 0;
    hide(1, 2, 3, 4);
    show(5, 6, 7, 8);
    await flushAsync();
    expect(requested()).toEqual([9, 10, 11, 12]);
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
