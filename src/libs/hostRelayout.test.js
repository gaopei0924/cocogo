/**
 * Kobo 閱讀器把章節放進不能捲動的 iframe，載入時量一次頁數、把 iframe 定成「頁數 x 頁寬」。
 * 譯文把章節撐長之後，超出的部分（章節最後幾段）看不到，閱讀器翻到量好的最後一頁就換下一章。
 * hostRelayout 在頁數對不上時對閱讀器外殼送 resize，請它重新量（查證紀錄見 config/rules.js）。
 *
 * jsdom 沒有排版，measureChapterLayout 用假的文件物件測量法；
 * createHostRelayout 用假的 window 與假計時器測時序：防抖、等載入、看有沒有回應、失敗上限。
 */
import {
  HOST_RELAYOUT_DEBOUNCE,
  HOST_RELAYOUT_MAX_FAILURES,
  HOST_RELAYOUT_SETTLE_TIMEOUT,
  canRelayoutHost,
  createHostRelayout,
  measureChapterLayout,
} from "./hostRelayout";
import { HOST_RELAYOUT_ORIGINS } from "../config/rules";

jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const KOBO = "https://readnow.kobo.com";

// 頁寬 600：column-width 560 + column-gap 40，body 左右各留 20（照閱讀器的多欄樣式）
const rect = (left, right) => ({ left, right, top: 0, bottom: 20 });

const fakeChapter = ({
  frameWidth = 1800,
  columnWidth = "560px",
  columnGap = "40px",
  bodyLeft = 20,
  bodyWidth = 560,
  rects = [],
  hasClientRects = true,
} = {}) => ({
  documentElement: { clientWidth: frameWidth },
  body: {
    getBoundingClientRect: () => ({
      left: bodyLeft,
      right: bodyLeft + bodyWidth,
      top: 0,
      bottom: 400,
    }),
  },
  defaultView: { getComputedStyle: () => ({ columnWidth, columnGap }) },
  createRange: () => ({
    selectNodeContents: jest.fn(),
    ...(hasClientRects ? { getClientRects: () => rects } : {}),
  }),
});

describe("measureChapterLayout", () => {
  test("內容剛好排滿量好的三頁：不用重排", () => {
    const layout = measureChapterLayout(
      fakeChapter({ rects: [rect(20, 580), rect(620, 1180), rect(1220, 1780)] })
    );

    expect(layout).toEqual({
      pageWidth: 600,
      pages: 3,
      framePages: 3,
      overflow: false,
      underflow: false,
    });
  });

  test("譯文把內容推到第四欄：頁數不夠", () => {
    const layout = measureChapterLayout(
      fakeChapter({ rects: [rect(20, 580), rect(1820, 1900)] })
    );

    expect(layout.pages).toBe(4);
    expect(layout.overflow).toBe(true);
  });

  test("高度 0 的方塊也算（閱讀器的量法）", () => {
    const layout = measureChapterLayout(
      fakeChapter({ rects: [rect(20, 580), rect(1830, 1830)] })
    );

    expect(layout.overflow).toBe(true);
  });

  test("邊界多出不到 2px 的小數誤差不算超出", () => {
    // 右邊界 1822 - body 左緣 20 = 1802，扣掉 2px 誤差剛好三頁
    const layout = measureChapterLayout(
      fakeChapter({ rects: [rect(20, 580), rect(1220, 1822)] })
    );

    expect(layout.pages).toBe(3);
    expect(layout.overflow).toBe(false);
  });

  test("內容比 iframe 少兩頁以上：請閱讀器縮回", () => {
    const layout = measureChapterLayout(
      fakeChapter({ frameWidth: 3000, rects: [rect(1220, 1780)] })
    );

    expect(layout).toMatchObject({ pages: 3, framePages: 5, underflow: true });
  });

  test("只多一頁不縮回：雙頁並排時閱讀器會把頁數補成偶數", () => {
    const layout = measureChapterLayout(
      fakeChapter({ frameWidth: 2400, rects: [rect(1220, 1780)] })
    );

    expect(layout).toMatchObject({ pages: 3, framePages: 4, underflow: false });
  });

  test("由右往左排的書看最左邊界", () => {
    const layout = measureChapterLayout(
      fakeChapter({
        frameWidth: 1200,
        rects: [rect(20, 580), rect(-1180, -620)],
      })
    );

    expect(layout).toMatchObject({ pages: 3, framePages: 2, overflow: true });
  });

  test.each([
    ["不是多欄分頁（垂直捲動模式）", { columnWidth: "auto" }],
    ["iframe 還沒有寬度", { frameWidth: 0 }],
    ["量不到內容的方塊", { hasClientRects: false }],
  ])("%s：回傳 null", (_, options) => {
    expect(measureChapterLayout(fakeChapter(options))).toBeNull();
  });

  test("沒有文件或 body、或量的時候出錯：回傳 null", () => {
    expect(measureChapterLayout(undefined)).toBeNull();
    expect(measureChapterLayout({ ...fakeChapter(), body: null })).toBeNull();

    const broken = fakeChapter();
    broken.defaultView.getComputedStyle = () => {
      throw new Error("detached");
    };
    expect(measureChapterLayout(broken)).toBeNull();
  });
});

/**
 * 假的章節 window：上層是閱讀器外殼，iframe 寬度可以改，fireResize 模擬閱讀器改了 iframe 的大小。
 */
const createFakeFrame = ({
  origin = KOBO,
  scrolling = "no",
  frameWidth = 1800,
  hasFrameElement = true,
  parentLocationThrows = false,
} = {}) => {
  const listeners = new Map();
  const parent = { dispatchEvent: jest.fn(() => true) };
  Object.defineProperty(parent, "location", {
    get() {
      if (parentLocationThrows) {
        throw Object.assign(new Error("cross-origin"), {
          name: "SecurityError",
        });
      }
      return { origin };
    },
  });
  const doc = {
    documentElement: { clientWidth: frameWidth },
    querySelector: jest.fn(() => null),
  };
  return {
    parent,
    document: doc,
    frameElement: hasFrameElement
      ? { getAttribute: (name) => (name === "scrolling" ? scrolling : null) }
      : null,
    Event: class FakeEvent {
      constructor(type) {
        this.type = type;
      }
    },
    setTimeout: (callback, delay) => setTimeout(callback, delay),
    clearTimeout: (id) => clearTimeout(id),
    addEventListener: jest.fn((type, listener) =>
      listeners.set(type, listener)
    ),
    removeEventListener: jest.fn((type, listener) => {
      if (listeners.get(type) === listener) listeners.delete(type);
    }),
    hasResizeListener: () => listeners.has("resize"),
    fireResize(width) {
      doc.documentElement.clientWidth = width;
      listeners.get("resize")?.();
    },
  };
};

describe("canRelayoutHost", () => {
  test("Kobo 閱讀器裡不能捲動的章節 iframe：要盯", () => {
    expect(canRelayoutHost(createFakeFrame())).toBe(true);
    expect(canRelayoutHost(createFakeFrame({ scrolling: "NO" }))).toBe(true);
  });

  test("名單只有查證過的閱讀器", () => {
    expect(HOST_RELAYOUT_ORIGINS).toEqual([KOBO]);
  });

  test.each([
    ["頂層頁面", (win) => Object.assign(win, { parent: win })],
    [
      "跨源 iframe（frameElement 是 null）",
      () => createFakeFrame({ hasFrameElement: false }),
    ],
    ["可以捲動的 iframe", () => createFakeFrame({ scrolling: null })],
    ["scrolling 是 yes", () => createFakeFrame({ scrolling: "yes" })],
    ["嵌在其他網站", () => createFakeFrame({ origin: "https://www.kobo.com" })],
    ["讀不到上層網址", () => createFakeFrame({ parentLocationThrows: true })],
  ])("%s：不盯", (_, build) => {
    expect(canRelayoutHost(build(createFakeFrame()))).toBe(false);
  });

  test("沒有 window：不盯", () => {
    expect(canRelayoutHost(undefined)).toBe(false);
  });

  test("可以換掉名單", () => {
    const win = createFakeFrame({ origin: "https://reader.example" });
    expect(canRelayoutHost(win, ["https://reader.example"])).toBe(true);
  });
});

describe("createHostRelayout", () => {
  const FITS = { overflow: false, underflow: false };
  const TOO_SHORT = { overflow: true, underflow: false };
  const TOO_LONG = { overflow: false, underflow: true };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const setup = (measureResults = [TOO_SHORT], options = {}) => {
    const win = createFakeFrame(options.frame);
    const results = [...measureResults];
    const measure = jest.fn(() =>
      results.length > 1 ? results.shift() : results[0]
    );
    const relayout = createHostRelayout({ win, measure, ...options.create });
    return { win, measure, relayout };
  };

  const resizeEvents = (win) =>
    win.parent.dispatchEvent.mock.calls.filter(
      ([event]) => event.type === "resize"
    ).length;

  test("不在名單內的頁面不建立", () => {
    const win = createFakeFrame({ origin: "https://example.com" });
    expect(createHostRelayout({ win })).toBeNull();
    expect(win.addEventListener).not.toHaveBeenCalled();
  });

  test("頁數對得上就不送 resize", () => {
    const { win, measure, relayout } = setup([FITS]);

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);

    expect(measure).toHaveBeenCalledTimes(1);
    expect(win.parent.dispatchEvent).not.toHaveBeenCalled();
  });

  test("同一頁的譯文陸續寫入：最後一次之後才量，只送一次 resize", () => {
    const { win, measure, relayout } = setup([TOO_SHORT]);

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE - 100);
    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE - 100);
    expect(measure).not.toHaveBeenCalled();

    jest.advanceTimersByTime(100);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(resizeEvents(win)).toBe(1);
  });

  test("內容少了兩頁以上也請閱讀器重排", () => {
    const { win, relayout } = setup([TOO_LONG]);

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);

    expect(resizeEvents(win)).toBe(1);
  });

  test("還有譯文在載入中就先不請，等載入完", () => {
    const { win, relayout } = setup([TOO_SHORT], {
      create: { busySelector: 'cocogo-t [aria-busy="true"]' },
    });
    win.document.querySelector.mockReturnValue({});

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 3);
    expect(win.document.querySelector).toHaveBeenCalledWith(
      'cocogo-t [aria-busy="true"]'
    );
    expect(resizeEvents(win)).toBe(0);

    win.document.querySelector.mockReturnValue(null);
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    expect(resizeEvents(win)).toBe(1);
  });

  test("一直有載入中的譯文：延後幾次之後照樣請", () => {
    const { win, relayout } = setup([TOO_SHORT], {
      create: { busySelector: "[aria-busy]", maxBusyWaits: 2 },
    });
    win.document.querySelector.mockReturnValue({});

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 2);
    expect(resizeEvents(win)).toBe(0);

    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    expect(resizeEvents(win)).toBe(1);
  });

  test("閱讀器改了 iframe 的寬度就算有回應，之後再量一次", () => {
    const { win, measure, relayout } = setup([TOO_SHORT, FITS]);

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    expect(resizeEvents(win)).toBe(1);

    // 閱讀器量完把 iframe 從三頁改成四頁
    jest.advanceTimersByTime(300);
    win.fireResize(2400);
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);

    expect(measure).toHaveBeenCalledTimes(2);
    expect(resizeEvents(win)).toBe(1);
  });

  test("有回應之後又寫進新的譯文、又不夠：可以再請", () => {
    const { win, relayout } = setup([TOO_SHORT]);

    for (let round = 1; round <= HOST_RELAYOUT_MAX_FAILURES + 2; round += 1) {
      relayout.schedule();
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
      expect(resizeEvents(win)).toBe(round);
      win.fireResize(1800 + round * 600);
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    }
  });

  test("閱讀器一直沒有回應：連續三次之後不再送", () => {
    const { win, relayout } = setup([TOO_SHORT]);

    relayout.schedule();
    jest.advanceTimersByTime(
      (HOST_RELAYOUT_DEBOUNCE + HOST_RELAYOUT_SETTLE_TIMEOUT) *
        (HOST_RELAYOUT_MAX_FAILURES + 2)
    );
    expect(resizeEvents(win)).toBe(HOST_RELAYOUT_MAX_FAILURES);
    expect(win.hasResizeListener()).toBe(false);

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 2);
    expect(resizeEvents(win)).toBe(HOST_RELAYOUT_MAX_FAILURES);
  });

  test("iframe 暫時改了寬度又改回原本的寬度：不算回應", () => {
    const { win, relayout } = setup([TOO_SHORT]);

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    win.fireResize(3000);
    win.fireResize(1800);
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    expect(resizeEvents(win)).toBe(1);

    // 算一次失敗，稍後再請
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    expect(resizeEvents(win)).toBe(2);
  });

  test("等結果的期間再寫入譯文：不重複送", () => {
    const { win, measure, relayout } = setup([TOO_SHORT]);

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);

    expect(measure).toHaveBeenCalledTimes(1);
    expect(resizeEvents(win)).toBe(1);
  });

  test("不是我們請的重排（例如改字級）也重新量一次", () => {
    const { measure, win } = setup([FITS]);

    win.fireResize(2400);
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);

    expect(measure).toHaveBeenCalledTimes(1);
  });

  test("stop 之後不再量、不再送，也拿掉 resize 監聽", () => {
    const { win, measure, relayout } = setup([TOO_SHORT]);

    relayout.schedule();
    relayout.stop();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 2);
    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 2);

    expect(measure).not.toHaveBeenCalled();
    expect(win.parent.dispatchEvent).not.toHaveBeenCalled();
    expect(win.hasResizeListener()).toBe(false);
  });

  test("對上層送事件出錯：停止，不再嘗試", () => {
    const { win, measure, relayout } = setup([TOO_SHORT]);
    win.parent.dispatchEvent.mockImplementation(() => {
      throw new Error("detached");
    });

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 2);

    expect(measure).toHaveBeenCalledTimes(1);
    expect(win.parent.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(win.hasResizeListener()).toBe(false);
  });

  // 閱讀器重排之後照它自己記的位置回去，不一定是讀者正在看的那一頁（見 libs/readerPlace.js）。
  // 這裡用假的閱讀位置，只看什麼時候問、照著回答做了什麼
  describe("先問會回到哪一頁", () => {
    const setupWithPlace = (answers, measureResults, create) => {
      const queue = [].concat(answers);
      const place = {
        moving: jest.fn(),
        beforeChange: jest.fn(),
        resized: jest.fn(),
        turned: jest.fn(),
        prepare: jest.fn(),
        isAtEnd: jest.fn(() => false),
        isEmptied: jest.fn(() => false),
        isUrgent: jest.fn(() => false),
        decide: jest.fn(() => (queue.length > 1 ? queue.shift() : queue[0])),
        settled: jest.fn(),
        release: jest.fn(),
        listen: jest.fn(),
        stop: jest.fn(),
      };
      const createPlace = jest.fn(() => place);
      return {
        ...setup(measureResults, { create: { createPlace, ...create } }),
        place,
        createPlace,
      };
    };
    const check = (relayout) => {
      relayout.schedule();
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    };
    const turnPage = (relayout, isShown = true) => {
      relayout.pageMoving();
      jest.advanceTimersByTime(500);
      relayout.pageStopped(isShown);
      jest.advanceTimersByTime(0);
    };

    test("在閱讀器裡才建立，一建立就記下現在這一頁", () => {
      const createPlace = jest.fn();
      createHostRelayout({
        win: createFakeFrame({ origin: "https://example.com" }),
        createPlace,
      });
      expect(createPlace).not.toHaveBeenCalled();

      const { place } = setupWithPlace("ask");
      expect(place.turned).toHaveBeenCalledTimes(1);
    });

    test("回得到讀者正在看的地方：請", () => {
      const { win, relayout, place } = setupWithPlace("ask");

      check(relayout);

      expect(place.decide).toHaveBeenCalledWith(TOO_SHORT);
      expect(resizeEvents(win)).toBe(1);
    });

    test("會被帶到別的一頁：先不請，每翻一頁再問一次，可以了才請", () => {
      const { win, relayout, place } = setupWithPlace(["wait", "wait", "ask"]);

      check(relayout);
      jest.advanceTimersByTime(60000);
      expect(place.decide).toHaveBeenCalledTimes(1);
      expect(resizeEvents(win)).toBe(0);

      turnPage(relayout);
      expect(place.decide).toHaveBeenCalledTimes(2);
      expect(resizeEvents(win)).toBe(0);

      turnPage(relayout);
      expect(resizeEvents(win)).toBe(1);
    });

    test("頁數已經對得上了就不用問，借用的標記也可以拿掉", () => {
      const { win, relayout, place } = setupWithPlace(
        ["wait"],
        [TOO_SHORT, FITS]
      );

      check(relayout);
      expect(place.release).not.toHaveBeenCalled();
      check(relayout);
      expect(place.release).toHaveBeenCalledTimes(1);
      expect(place.decide).toHaveBeenCalledTimes(1);

      // 不用再等了：翻頁時不再問
      turnPage(relayout);
      expect(place.decide).toHaveBeenCalledTimes(1);
      expect(resizeEvents(win)).toBe(0);
    });

    // 翻頁途中請的話，閱讀器會停在翻到一半的地方
    test("正在翻頁時不量也不請，停好馬上看", () => {
      const { win, measure, relayout } = setupWithPlace("ask");

      relayout.pageMoving();
      check(relayout);
      jest.advanceTimersByTime(5000);
      expect(measure).not.toHaveBeenCalled();

      relayout.pageStopped(true);
      jest.advanceTimersByTime(0);
      expect(resizeEvents(win)).toBe(1);
    });

    test("停好時沒有事情在等：不多量", () => {
      const { measure, relayout } = setupWithPlace("ask");

      turnPage(relayout);
      jest.advanceTimersByTime(5000);
      expect(measure).not.toHaveBeenCalled();
    });

    test("外殼每動一次、停好一次都告訴閱讀位置", () => {
      const { relayout, place } = setupWithPlace("ask");
      place.turned.mockClear();

      relayout.pageMoving();
      relayout.pageMoving();
      expect(place.moving).toHaveBeenCalledTimes(2);
      expect(place.turned).not.toHaveBeenCalled();

      relayout.pageStopped(true);
      expect(place.turned).toHaveBeenCalledTimes(1);
      expect(place.turned).toHaveBeenCalledWith({
        isRelayout: false,
        keepsMarks: false,
      });
    });

    // 等到量完才加標記的話，讀者可能已經翻到最後一頁了（見 readerPlace.js 的 prepare）
    test("內容一變就通知閱讀位置先準備；翻頁途中不動，停好時留著標記", () => {
      const { relayout, place } = setupWithPlace("ask", [FITS]);

      relayout.schedule();
      expect(place.prepare).toHaveBeenCalledTimes(1);

      relayout.pageMoving();
      relayout.schedule();
      expect(place.prepare).toHaveBeenCalledTimes(1);
      relayout.pageStopped(true);
      expect(place.turned).toHaveBeenLastCalledWith({
        isRelayout: false,
        keepsMarks: true,
      });

      // 量過、對得上：不用留了
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
      expect(place.release).toHaveBeenCalledTimes(1);
      turnPage(relayout);
      expect(place.turned).toHaveBeenLastCalledWith({
        isRelayout: false,
        keepsMarks: false,
      });
    });

    // 閱讀器一開始翻頁就記下位置：只有翻頁途中的變動才來不及，平常不用花力氣算
    test("翻頁途中要動內容時才通知", () => {
      const { relayout, place } = setupWithPlace("ask");

      relayout.beforeChange();
      expect(place.beforeChange).not.toHaveBeenCalled();

      relayout.pageMoving();
      relayout.beforeChange();
      expect(place.beforeChange).toHaveBeenCalledTimes(1);

      relayout.pageStopped(true);
      relayout.beforeChange();
      expect(place.beforeChange).toHaveBeenCalledTimes(1);
    });

    test("讀者改字級、視窗大小之後外殼動了：不是翻頁", () => {
      const { win, relayout, place } = setupWithPlace("ask", [FITS]);

      win.fireResize(2400);
      expect(place.resized).toHaveBeenCalledTimes(1);
      turnPage(relayout);
      expect(place.turned).toHaveBeenLastCalledWith({
        isRelayout: true,
        keepsMarks: true,
      });

      jest.advanceTimersByTime(HOST_RELAYOUT_SETTLE_TIMEOUT);
      turnPage(relayout);
      expect(place.turned).toHaveBeenLastCalledWith({
        isRelayout: false,
        keepsMarks: false,
      });
    });

    test("我們請的重排：等結果時標記先留著，有結果之後就不用了", () => {
      const { win, relayout, place } = setupWithPlace("ask", [TOO_SHORT, FITS]);

      check(relayout);
      jest.advanceTimersByTime(300);
      win.fireResize(2400);
      expect(place.resized).not.toHaveBeenCalled();
      turnPage(relayout);
      expect(place.turned).toHaveBeenLastCalledWith({
        isRelayout: false,
        keepsMarks: true,
      });

      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 2);
      turnPage(relayout);
      expect(place.turned).toHaveBeenLastCalledWith({
        isRelayout: false,
        keepsMarks: false,
      });
      expect(resizeEvents(win)).toBe(1);
    });

    test("交給畫面上的那一章：自己不送，不算失敗，之後對得上就不用了", () => {
      const { win, relayout, place, measure } = setupWithPlace("handed");

      for (let i = 0; i < HOST_RELAYOUT_MAX_FAILURES + 2; i += 1) {
        check(relayout);
        turnPage(relayout, false);
        jest.advanceTimersByTime(HOST_RELAYOUT_SETTLE_TIMEOUT);
      }
      expect(resizeEvents(win)).toBe(0);
      expect(win.hasResizeListener()).toBe(true);
      expect(place.release).not.toHaveBeenCalled();

      // 那一章請了，閱讀器把這一章也量好了
      measure.mockReturnValue(FITS);
      win.fireResize(2400);
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 2);
      expect(place.release).toHaveBeenCalledTimes(1);
      expect(resizeEvents(win)).toBe(0);
    });

    test("那一章請了，這一章一直沒有變寬：照樣算失敗，不會沒完沒了", () => {
      const { win, relayout, place } = setupWithPlace("handed");

      relayout.schedule();
      for (let i = 0; i < HOST_RELAYOUT_MAX_FAILURES; i += 1) {
        expect(win.hasResizeListener()).toBe(true);
        jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
        expect(place.decide).toHaveBeenCalledTimes(i + 1);
        win.fireResize(win.document.documentElement.clientWidth);
        jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
      }
      expect(win.hasResizeListener()).toBe(false);
    });

    // 記著「在等別章請」的話，會以為是自己請的重排
    test("交出去之後讀者翻到這一章、還不能請：這時改字級是讀者改的", () => {
      const { win, relayout, place } = setupWithPlace(["handed", "wait"]);

      turnPage(relayout, false);
      check(relayout);
      turnPage(relayout, true);
      expect(place.decide).toHaveBeenCalledTimes(2);

      win.fireResize(2400);
      expect(place.resized).toHaveBeenCalledTimes(1);
      turnPage(relayout, true);
      expect(place.turned).toHaveBeenLastCalledWith({
        isRelayout: true,
        keepsMarks: true,
      });
    });

    test("別章交過來的：自己的頁數對得上也請，沒有變不算失敗", () => {
      const { win, relayout, place } = setupWithPlace("ask", [FITS]);
      const [handOver] = place.listen.mock.calls[0];

      for (let i = 1; i <= HOST_RELAYOUT_MAX_FAILURES + 2; i += 1) {
        handOver();
        jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
        expect(place.decide).toHaveBeenCalledTimes(i);
        expect(resizeEvents(win)).toBe(i);
        jest.advanceTimersByTime(
          HOST_RELAYOUT_SETTLE_TIMEOUT + HOST_RELAYOUT_DEBOUNCE
        );
      }

      // 請過就好了，不會一直請
      check(relayout);
      expect(resizeEvents(win)).toBe(HOST_RELAYOUT_MAX_FAILURES + 2);
    });

    test("別章交過來時還不能請：等翻頁再看", () => {
      const { win, relayout, place } = setupWithPlace(["wait", "ask"], [FITS]);

      place.listen.mock.calls[0][0]();
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
      expect(resizeEvents(win)).toBe(0);

      turnPage(relayout);
      expect(resizeEvents(win)).toBe(1);
    });

    // 替別章請的，自己的寬度不變，要等到逾時才算有結果。等的時候讀者就翻到最後一頁了
    test("替別章請了還在等，自己的頁數又對不上：照樣請，不用等逾時", () => {
      const { win, relayout, place, measure } = setupWithPlace("ask", [FITS]);
      place.listen.mock.calls[0][0]();
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
      expect(resizeEvents(win)).toBe(1);

      // 對得上就不再請，借用的標記留著
      check(relayout);
      expect(resizeEvents(win)).toBe(1);
      expect(place.release).not.toHaveBeenCalled();

      measure.mockReturnValue(TOO_SHORT);
      check(relayout);
      expect(resizeEvents(win)).toBe(2);

      // 前一次的逾時不能算在這一次頭上
      jest.advanceTimersByTime(HOST_RELAYOUT_SETTLE_TIMEOUT - 1);
      expect(resizeEvents(win)).toBe(2);
    });

    // 兩章會一直互相交來交去：頁數都對了，還是每翻一頁就重排一次
    test("別章交過來之後讀者翻走了：自己的頁數對得上就不管了", () => {
      const { win, relayout, place } = setupWithPlace(["wait", "ask"], [FITS]);

      place.listen.mock.calls[0][0]();
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
      expect(place.decide).toHaveBeenCalledTimes(1);

      turnPage(relayout, false);
      turnPage(relayout, false);
      turnPage(relayout, true);
      expect(place.decide).toHaveBeenCalledTimes(1);
      expect(resizeEvents(win)).toBe(0);
    });

    // 在一章的最後按「隱藏原文」：內容退到前一頁，眼前變成空白
    test("只少了一頁：不用重排，除非眼前這一頁已經沒有字了", () => {
      const oneLess = { ...FITS, pages: 6, framePages: 7 };
      const { win, relayout, place } = setupWithPlace("ask", [oneLess]);

      check(relayout);
      expect(place.isEmptied).toHaveBeenLastCalledWith(oneLess);
      expect(place.release).toHaveBeenCalledTimes(1);
      expect(resizeEvents(win)).toBe(0);

      place.isEmptied.mockReturnValue(true);
      check(relayout);
      expect(place.decide).toHaveBeenCalledWith(oneLess);
      expect(resizeEvents(win)).toBe(1);
    });

    // 慢的服務一段要好幾秒：等譯文全部載入完，讀者早就翻到下一章了
    describe("還有譯文在載入中，不過不能等", () => {
      const setupBusy = (answers, measureResults) => {
        const all = setupWithPlace(answers, measureResults, {
          busySelector: "[aria-busy]",
        });
        all.win.document.querySelector.mockReturnValue({});
        return all;
      };

      test("已經在這一章的最後、後面還有內容，或停在空白的一頁：馬上請", () => {
        const { win, relayout, place } = setupBusy("ask", [TOO_SHORT]);
        place.isUrgent.mockReturnValue(true);

        check(relayout);
        expect(place.isUrgent).toHaveBeenCalledWith(TOO_SHORT);
        expect(resizeEvents(win)).toBe(1);
      });

      test("頁數對得上就沒有事情要急：照舊等", () => {
        const { relayout, place } = setupBusy("ask", [FITS]);
        place.isUrgent.mockReturnValue(true);

        check(relayout);
        expect(place.release).not.toHaveBeenCalled();
      });

      test("別章交過來的：讀者可能正要翻過去，馬上請", () => {
        const { win, place } = setupBusy("ask", [FITS]);
        place.listen.mock.calls[0][0]();
        jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
        expect(resizeEvents(win)).toBe(1);
      });

      // 邊翻邊顯示時一秒寫好幾次，每次都重新等的話一直輪不到
      test("在這一章的最後：譯文一直寫進來時也按時量", () => {
        const { win, relayout, place } = setupBusy("ask", [TOO_SHORT]);
        place.isUrgent.mockReturnValue(true);
        const write = (times) => {
          for (let i = 0; i < times; i += 1) {
            relayout.schedule();
            jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE / 8);
          }
        };

        write(16);
        expect(resizeEvents(win)).toBe(0);

        place.isAtEnd.mockReturnValue(true);
        write(8);
        expect(resizeEvents(win)).toBe(1);
      });

      test("翻到最後時還沒量過：停好馬上看", () => {
        const { win, relayout, place } = setupBusy("ask", [TOO_SHORT]);
        place.isAtEnd.mockReturnValue(true);
        place.isUrgent.mockReturnValue(true);

        relayout.schedule();
        turnPage(relayout);
        expect(resizeEvents(win)).toBe(1);
      });
    });

    // 之後外殼再動，就不是因為那一次重排（見 readerPlace.js 的 landings）
    test("有結果、或等到逾時的時候告訴閱讀位置", () => {
      const { win, relayout, place } = setupWithPlace("ask", [TOO_SHORT, FITS]);

      check(relayout);
      expect(place.settled).not.toHaveBeenCalled();
      win.fireResize(2400);
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
      expect(place.settled).toHaveBeenCalledTimes(1);

      place.listen.mock.calls[0][0]();
      jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
      jest.advanceTimersByTime(HOST_RELAYOUT_SETTLE_TIMEOUT);
      expect(place.settled).toHaveBeenCalledTimes(2);
    });

    test("算的時候出錯：照舊直接請，不擋", () => {
      const { win, relayout, place } = setupWithPlace("ask");
      Object.values(place).forEach((call) =>
        call.mockImplementation(() => {
          throw new Error("detached");
        })
      );
      place.stop.mockReset();

      relayout.pageMoving();
      relayout.beforeChange();
      relayout.pageStopped(true);
      check(relayout);
      expect(resizeEvents(win)).toBe(1);
    });

    test("停止時閱讀位置也停，之後翻頁不再通知", () => {
      const { relayout, place } = setupWithPlace("ask");
      relayout.stop();
      expect(place.stop).toHaveBeenCalledTimes(1);

      place.turned.mockClear();
      turnPage(relayout);
      relayout.pageMoving();
      relayout.beforeChange();
      relayout.schedule();
      expect(place.turned).not.toHaveBeenCalled();
      expect(place.moving).not.toHaveBeenCalled();
      expect(place.beforeChange).not.toHaveBeenCalled();
      expect(place.prepare).not.toHaveBeenCalled();
    });
  });
});
