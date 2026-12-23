/**
 * 閱讀器章節（Kobo 的多欄分頁）裡，某個橫向位置落在哪一頁。
 * 劃詞翻譯框靠它把位置與寬度收在選取文字所在的那一頁（章節的固定座標是整章的座標）。
 *
 * jsdom 沒有排版，用假的章節 window 測：頁寬 600（column-width 560 + column-gap 40），
 * body 左右各留 20（照閱讀器的多欄樣式，與 hostRelayout.test.js 相同）。
 */
import {
  createPassingCheck,
  getReaderPageBounds,
  getReaderVisibleArea,
  isReaderSite,
  watchPageShown,
} from "./readerPage";

const KOBO = "https://readnow.kobo.com";

describe("isReaderSite", () => {
  test.each([
    ["Kobo 閱讀器", KOBO, true],
    ["Kobo 商店", "https://www.kobo.com", false],
    ["網域長得像的別的網站", "https://readnow.kobo.com.example.com", false],
    ["沒有加密的連線", "http://readnow.kobo.com", false],
  ])("%s", (_, origin, expected) => {
    expect(isReaderSite({ location: { origin } })).toBe(expected);
  });

  test("沒有指定視窗時看目前的頁面", () => {
    expect(isReaderSite()).toBe(false);
  });
});

const fakeChapterWindow = ({
  parentOrigin = KOBO,
  scrolling = "no",
  columnWidth = "560px",
  columnGap = "40px",
  bodyLeft = 20,
} = {}) => {
  const win = {
    parent: { location: { origin: parentOrigin } },
    frameElement: {
      getAttribute: (name) => (name === "scrolling" ? scrolling : null),
    },
    document: {
      body: { getBoundingClientRect: () => ({ left: bodyLeft }) },
    },
    getComputedStyle: () => ({ columnWidth, columnGap }),
  };
  return win;
};

describe("getReaderPageBounds", () => {
  test.each([
    ["第一頁", 300, 0],
    ["第一頁的左緣", 0, 0],
    ["第一頁的最右邊", 599.5, 0],
    ["第二頁的左緣", 600, 600],
    ["第三頁", 1300, 1200],
    ["第十頁", 5999, 5400],
  ])("%s：回傳那一頁的左緣與頁寬", (_, x, left) => {
    expect(getReaderPageBounds(x, fakeChapterWindow())).toEqual({
      left,
      width: 600,
    });
  });

  test("由右往左排的書，各頁在第一頁的左邊（頁碼是負的）", () => {
    const win = fakeChapterWindow();

    expect(getReaderPageBounds(-100, win)).toEqual({ left: -600, width: 600 });
    expect(getReaderPageBounds(-700, win)).toEqual({ left: -1200, width: 600 });
  });

  test("沒有欄距時，頁寬就是欄寬、第一頁從 body 左緣開始", () => {
    const win = fakeChapterWindow({ columnGap: "normal", bodyLeft: 0 });

    expect(getReaderPageBounds(1300, win)).toEqual({ left: 1120, width: 560 });
  });

  test.each([
    ["上層來源不在名單內", { parentOrigin: "https://example.com" }],
    ["不是 scrolling=no 的 iframe", { scrolling: "auto" }],
    ["章節不是多欄分頁（垂直捲動模式）", { columnWidth: "auto" }],
  ])("%s：回傳 null（照一般網頁處理）", (_, options) => {
    expect(getReaderPageBounds(1300, fakeChapterWindow(options))).toBeNull();
  });

  test("一般網頁（頂層視窗）回傳 null", () => {
    expect(getReaderPageBounds(300)).toBeNull();
    expect(getReaderPageBounds(300, window)).toBeNull();
  });

  test("位置不是數字、沒有 body、或量的時候出錯：回傳 null", () => {
    expect(getReaderPageBounds(NaN, fakeChapterWindow())).toBeNull();
    expect(getReaderPageBounds(undefined, fakeChapterWindow())).toBeNull();

    const noBody = fakeChapterWindow();
    noBody.document.body = null;
    expect(getReaderPageBounds(300, noBody)).toBeNull();

    const broken = fakeChapterWindow();
    broken.getComputedStyle = () => {
      throw new Error("detached");
    };
    expect(getReaderPageBounds(300, broken)).toBeNull();
  });
});

/**
 * 外殼露出章節的哪一塊。照 Kobo 的外殼搭：章節 iframe 是整章那麼寬，放在絕對定位的 .ReadingItem 裡，
 * 閱讀器移動整排章節來翻頁，最外面的框（#BookView）用 overflow: hidden 裁成一頁。
 */
describe("getReaderVisibleArea", () => {
  const PAGE = 600;
  const rect = (left, top, width, height) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });

  const shell = ({
    page = 0,
    pages = 5,
    spread = 1,
    scale = 1,
    border = 0,
    clip = true,
    viewport = [1280, 800],
    bodyOverflow = "visible",
    between = null,
  } = {}) => {
    const styles = new Map();
    const element = (box, style, parentElement) => {
      const el = { getBoundingClientRect: () => box, parentElement };
      styles.set(el, { position: "static", overflow: "visible", ...style });
      return el;
    };
    const html = element(rect(0, 0, 10, 10), {}, null);
    const body = element(rect(0, 0, 10, 10), { overflow: bodyOverflow }, html);
    // 書頁在視窗裡的位置：左邊空 100，上面空 50（工具列）
    const view = element(
      rect(100, 50, PAGE * spread, 640),
      { position: "relative", overflow: clip ? "hidden" : "visible" },
      body
    );
    const middle = between ? element(between.box, between.style, view) : view;
    const chapter = rect(
      100 - page * PAGE * scale,
      50,
      pages * PAGE * scale,
      640 * scale
    );
    const item = element(
      chapter,
      { position: "absolute", overflow: "hidden" },
      middle
    );
    item.offsetParent = view;
    const frame = element(chapter, { position: "absolute" }, item);
    Object.assign(frame, {
      offsetParent: item,
      offsetWidth: pages * PAGE,
      offsetHeight: 640,
      clientLeft: border,
      clientTop: border,
      ownerDocument: {
        body,
        documentElement: html,
        defaultView: {
          innerWidth: viewport[0],
          innerHeight: viewport[1],
          getComputedStyle: (el) => styles.get(el),
        },
      },
    });
    return { frameElement: frame };
  };

  test.each([
    ["第一頁", { page: 0 }, { left: 0, right: 600 }],
    ["第三頁", { page: 2 }, { left: 1200, right: 1800 }],
    [
      "雙頁並排",
      { page: 2, spread: 2, viewport: [1440, 800] },
      { left: 1200, right: 2400 },
    ],
    // 翻頁有動畫：移到一半時兩頁各露出一部分
    ["翻到一半", { page: 1.5 }, { left: 900, right: 1500 }],
  ])("%s：換成章節自己的座標", (_, options, expected) => {
    expect(getReaderVisibleArea(shell(options))).toEqual({
      ...expected,
      top: 0,
      bottom: 640,
    });
  });

  test("iframe 整個縮小、或有邊框時，還是章節裡的位置", () => {
    // 縮成一半：露出來的 600 是章節裡的 1200
    expect(getReaderVisibleArea(shell({ page: 2, scale: 0.5 }))).toMatchObject({
      left: 1200,
      right: 2400,
    });
    expect(getReaderVisibleArea(shell({ page: 1, border: 4 }))).toEqual({
      left: 596,
      right: 1196,
      top: -4,
      bottom: 636,
    });
  });

  test("外殼沒有裁切的框時，以視窗為界", () => {
    expect(
      getReaderVisibleArea(
        shell({ page: 1, clip: false, viewport: [900, 400] })
      )
    ).toEqual({ left: 500, right: 1400, top: 0, bottom: 350 });
    // <body> 的 overflow 是整個視窗的，它自己的框裁不到內容
    expect(
      getReaderVisibleArea(shell({ page: 1, bodyOverflow: "hidden" }))
    ).toMatchObject({ left: 600, right: 1200 });
  });

  test("中間沒有定位的外層裁不到絕對定位的章節", () => {
    const between = {
      box: rect(100, 50, 600, 0),
      style: { overflow: "hidden" },
    };
    expect(getReaderVisibleArea(shell({ page: 1, between }))).toMatchObject({
      left: 600,
      right: 1200,
    });
  });

  test.each([
    ["還沒翻到的下一章", { page: -1 }],
    ["已經翻過去的上一章", { page: 5 }],
  ])("%s：回傳 null", (_, options) => {
    expect(getReaderVisibleArea(shell(options))).toBeNull();
  });

  test("一般網頁、讀不到外層，或量的時候出錯：回傳 null", () => {
    expect(getReaderVisibleArea()).toBeNull();
    expect(getReaderVisibleArea({ frameElement: null })).toBeNull();
    expect(
      getReaderVisibleArea({
        get frameElement() {
          throw new Error("cross-origin");
        },
      })
    ).toBeNull();
  });
});

// 從目錄、書籤跳到同一章的別的地方時，中間每一頁都會閃過去
describe("createPassingCheck", () => {
  const SCREEN = 1000; // 視窗的寬度；一頁 600
  const xOf = (page) => `translateX(${-page * 600}px)`;
  const slideTo = (page, transitionProperty = "transform") => ({
    transitionProperty,
    effect: {
      getKeyframes: () => [{ transform: xOf(0) }, { transform: xOf(page) }],
    },
  });
  // 章節在兩層外層裡，at 是現在滑到第幾頁；animations 是每一層正在跑的動畫（從裡到外）
  const chapterIn = (at, ...animations) => {
    const defaultView = {
      innerWidth: SCREEN,
      getComputedStyle: () => ({ transform: xOf(at) }),
      DOMMatrix: class {
        constructor(transform) {
          this.m41 = Number(/translateX\((.*)px\)/.exec(transform)[1]);
        }
      },
    };
    const parentElement = animations.reduceRight(
      (outer, list) => ({
        parentElement: outer,
        ownerDocument: { defaultView },
        getAnimations: () => list,
      }),
      null
    );
    return { frameElement: { parentElement } };
  };

  const check = (win) => createPassingCheck(win)();

  test.each([
    ["剛開始滑，要到第九頁", 0.1, 9, true],
    ["往回跳", 9, 2, true],
    ["只翻一頁", 0, 1, false],
  ])("%s", (_, at, page, expected) => {
    expect(check(chapterIn(at, [], [slideTo(page)]))).toBe(expected);
    expect(check(chapterIn(at, [slideTo(page)], []))).toBe(expected);
  });

  test("一頁和視窗一樣寬、量出來多一點點：還是翻一頁", () => {
    expect(check(chapterIn(0, [slideTo(1.7)]))).toBe(false); // 1020 像素
    expect(check(chapterIn(0, [slideTo(2)]))).toBe(true);
  });

  // 快停好時，前一頁還露著一部分
  test("滑過好幾頁時，到完全停好為止都是；下一次只翻一頁就不是", () => {
    const win = {};
    const isPassing = createPassingCheck(win);
    const at = (page, ...animations) => {
      Object.assign(win, chapterIn(page, ...animations));
      return isPassing();
    };
    expect(at(0.1, [slideTo(9)])).toBe(true);
    expect(at(8.2, [slideTo(9)])).toBe(true);
    expect(at(9, [])).toBe(false);
    expect(at(9.1, [slideTo(10)])).toBe(false);
  });

  test("沒有在滑：換頁沒有動畫、用淡入的，或用手指拖", () => {
    expect(check(chapterIn(0, [], []))).toBe(false);
    expect(check(chapterIn(0, [slideTo(9, "opacity")]))).toBe(false);
  });

  test("一般網頁，或量不到（沒有那個功能、寫法認不得）：不是", () => {
    expect(check({ frameElement: null })).toBe(false);
    expect(check({ frameElement: { parentElement: {} } })).toBe(false);
    const odd = { ...slideTo(9), effect: { getKeyframes: () => [{}] } };
    expect(check(chapterIn(0, [odd]))).toBe(false);
  });
});

// 翻到的那一頁可能沒有任何段落是從那裡開始的，只能看外殼翻到了哪裡
describe("watchPageShown", () => {
  let at; // 外殼翻到章節的第幾頁（0 起算）；null 是整章都不在畫面上
  let chapter; // 看整章有沒有進到畫面上的觀察者
  let shell; // 看外殼有沒有移動書頁的觀察者
  let listeners;
  let frames; // 分頁在背景時畫面不更新，排好的工作不會跑
  let paused;
  let onShown;
  let onMove;
  let onAway;
  let chapterWindow;
  let stop;

  const report = (isIntersecting) =>
    chapter.callback([{ target: chapter.target, isIntersecting }]);
  // 外殼移動書頁：改外層元素的樣式
  const move = (page) => {
    at = page;
    shell.callback([{ type: "attributes", attributeName: "style" }]);
  };
  // 從 from 滑到 to：樣式只改一次，之後每個畫面的位置都不一樣
  const slide = (from, to, ms = 500) => {
    move(from);
    for (let spent = 0; spent < ms; spent += 50) {
      at = from + ((to - from) * spent) / ms;
      jest.advanceTimersByTime(50);
    }
    at = to;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    at = null;
    paused = false;
    listeners = {};
    frames = new Map();
    onShown = jest.fn();
    onMove = jest.fn();
    onAway = jest.fn();
    const documentElement = {};
    const html = { name: "html", parentElement: null };
    const body = { name: "body", parentElement: html };
    const view = { name: "view", parentElement: body };
    const frame = {
      getBoundingClientRect: () => {
        const left = at === null ? 5000 : -at * 600;
        return {
          left,
          right: left + 3000,
          width: 3000,
          top: 0,
          bottom: 640,
          height: 640,
        };
      },
      offsetWidth: 3000,
      offsetHeight: 640,
      clientLeft: 0,
      clientTop: 0,
      parentElement: view,
      ownerDocument: {
        body,
        documentElement: html,
        defaultView: {
          innerWidth: 600,
          innerHeight: 640,
          getComputedStyle: () => ({
            position: "static",
            overflow: "visible",
          }),
        },
      },
    };
    class FakeObserver {
      constructor(callback, options) {
        Object.assign(this, { callback, options, connected: true });
      }
      disconnect() {
        this.connected = false;
      }
    }
    chapterWindow = {
      document: { documentElement },
      frameElement: frame,
      IntersectionObserver: class extends FakeObserver {
        observe(target) {
          this.target = target;
          chapter = this;
        }
      },
      MutationObserver: class extends FakeObserver {
        targets = [];
        observe(target, options) {
          this.targets.push([target.name, options]);
          shell = this;
        }
      },
      requestAnimationFrame: (callback) => {
        const id = setTimeout(() => {
          if (paused) frames.set(id, callback);
          else callback();
        }, 16);
        return id;
      },
      cancelAnimationFrame: (id) => {
        clearTimeout(id);
        frames.delete(id);
      },
      addEventListener: (type, listener) => {
        listeners[type] = listener;
      },
      removeEventListener: (type, listener) => {
        if (listeners[type] === listener) delete listeners[type];
      },
    };
    stop = watchPageShown(onShown, chapterWindow, { onMove, onAway });
    expect(chapter.target).toBe(documentElement);
  });

  afterEach(() => {
    stop();
    jest.useRealTimers();
  });

  test("整章翻到畫面上：翻頁有動畫時，等停好了才通知，只通知一次", () => {
    at = 4.95;
    report(true);
    for (let i = 0; i < 9; i += 1) {
      at -= 0.1;
      jest.advanceTimersByTime(50);
    }
    at = 4;
    jest.advanceTimersByTime(140);
    expect(onShown).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(1);
    // 停好之後不再一直量
    expect(jest.getTimerCount()).toBe(0);
  });

  test("還沒停好又翻走了就不通知；再翻回來才通知", () => {
    at = 4.5;
    report(true);
    jest.advanceTimersByTime(50);
    at = null;
    report(false);
    jest.advanceTimersByTime(1000);
    expect(onShown).not.toHaveBeenCalled();

    at = 4;
    report(true);
    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(1);
  });

  // 在同一章裡翻頁，整章一直都在畫面上：只有外殼的樣式會變
  test("在同一章裡翻頁：每翻一頁，停好了通知一次", () => {
    move(3);
    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(1);

    slide(3, 2);
    expect(onShown).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  // 停在原地的那一下量幾次都一樣，當成停好的話，真的滑過去之後就沒有人說了
  test("滑動晚一點才開始：等滑完才通知，那時量到的是翻到的那一頁", () => {
    const { parentElement } = chapterWindow.frameElement;
    const { defaultView } = chapterWindow.frameElement.ownerDocument;
    const xOf = (page) => `translateX(${-page * 600}px)`;
    let slides = [
      {
        transitionProperty: "transform",
        effect: { getKeyframes: () => [{}, { transform: xOf(2) }] },
      },
    ];
    parentElement.ownerDocument = { defaultView };
    parentElement.getAnimations = () => slides;
    defaultView.getComputedStyle = () => ({
      position: "static",
      overflow: "visible",
      transform: xOf(at),
    });
    defaultView.DOMMatrix = class {
      constructor(transform) {
        this.m41 = Number(/translateX\((.*)px\)/.exec(transform)[1]);
      }
    };

    move(3);
    jest.advanceTimersByTime(1000);
    expect(onShown).not.toHaveBeenCalled();

    at = 2;
    slides = [];
    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("連翻好幾頁：中間經過的不通知，只通知最後停下來的那一頁", () => {
    for (let page = 4; page > 0; page -= 1) {
      move(page);
      jest.advanceTimersByTime(100);
    }
    expect(onShown).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(1);
  });

  test("外殼移動的是別的一章（這一章不在畫面上）：不通知翻到了，也不會一直量", () => {
    move(null);
    jest.advanceTimersByTime(1000);
    expect(onShown).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  // 開始移動當下就要知道：停好之前內容會變，閱讀器記下的是變之前的樣子
  test("外殼一動就通知開始移動；停好之後說這一章在不在畫面上", () => {
    move(3);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onAway).not.toHaveBeenCalled();

    // 還沒停好又翻下一頁：再通知一次開始，停好只通知一次
    jest.advanceTimersByTime(50);
    move(4);
    expect(onMove).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(1);
    expect(onAway).not.toHaveBeenCalled();

    move(null);
    expect(onMove).toHaveBeenCalledTimes(3);
    expect(onAway).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(onAway).toHaveBeenCalledTimes(1);
    expect(onShown).toHaveBeenCalledTimes(1);
  });

  test("從這一章滑到別的一章：滑完才說離開了", () => {
    move(3);
    jest.advanceTimersByTime(1000);
    onMove.mockClear();

    // 往旁邊滑：整章一格一格移出畫面
    move(3);
    for (let i = 0; i < 9; i += 1) {
      at += 0.4;
      jest.advanceTimersByTime(50);
    }
    at = null;
    expect(onAway).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onAway).toHaveBeenCalledTimes(1);
  });

  test("沒有要知道的就不用給", () => {
    stop();
    stop = watchPageShown(onShown, chapterWindow);
    move(null);
    jest.advanceTimersByTime(1000);
    move(2);
    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(1);
  });

  // 分頁切到背景、電腦忙不過來時，動畫沒有往前走：量幾次都在同一個地方，不代表停好了
  test("畫面沒有更新時不量", () => {
    paused = true;
    move(3);
    jest.advanceTimersByTime(5000);
    expect(onShown).not.toHaveBeenCalled();

    paused = false;
    [...frames.values()].forEach((callback) => callback());
    jest.advanceTimersByTime(1000);
    expect(onShown).toHaveBeenCalledTimes(1);
  });

  test("看的是章節 iframe 的每一層外層，而且只看行內樣式", () => {
    expect(shell.targets.map(([name]) => name)).toEqual([
      "view",
      "body",
      "html",
    ]);
    shell.targets.forEach(([, options]) =>
      expect(options).toEqual({ attributes: true, attributeFilter: ["style"] })
    );
  });

  // 前後兩章的邊緣剛好貼在一起：門檻是 0 時，貼著畫面就算露出來了，真的翻過去反而不會再通知
  test("門檻比 0 大，又小到幾百頁的一章只露出一頁也算", () => {
    expect(chapter.options.threshold).toBeGreaterThan(0);
    expect(chapter.options.threshold).toBeLessThan(1 / 1000);
  });

  test("還沒停好，閱讀器就把這一章拿掉了：什麼都不通知，也不出錯", () => {
    move(2);
    jest.advanceTimersByTime(20);
    chapterWindow.frameElement = null;
    expect(() => jest.advanceTimersByTime(1000)).not.toThrow();
    expect(onShown).not.toHaveBeenCalled();
    expect(onAway).not.toHaveBeenCalled();
  });

  test("停止之後不再通知，外殼也不再看了", () => {
    at = 4;
    report(true);
    stop();
    jest.advanceTimersByTime(1000);
    expect(onShown).not.toHaveBeenCalled();
    expect(chapter.connected).toBe(false);
    expect(shell.connected).toBe(false);
    expect(listeners).toEqual({});
  });

  // 看的是外殼的元素：閱讀器拿掉讀過的章節時不停下來，那一整章會一直留在記憶體裡
  test("閱讀器拿掉這一章時自己停下來；整個網頁只是暫時收起來時不停", () => {
    listeners.pagehide({ persisted: true });
    expect(shell.connected).toBe(true);

    listeners.pagehide({ persisted: false });
    expect(shell.connected).toBe(false);
    expect(chapter.connected).toBe(false);
    expect(listeners).toEqual({});
  });
});
