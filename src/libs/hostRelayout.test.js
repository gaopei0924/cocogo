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

  test("還有譯文在載入中就先不量，等載入完", () => {
    const { win, measure, relayout } = setup([TOO_SHORT], {
      create: { busySelector: 'cocogo-t [aria-busy="true"]' },
    });
    win.document.querySelector.mockReturnValue({});

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 3);
    expect(win.document.querySelector).toHaveBeenCalledWith(
      'cocogo-t [aria-busy="true"]'
    );
    expect(measure).not.toHaveBeenCalled();

    win.document.querySelector.mockReturnValue(null);
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(resizeEvents(win)).toBe(1);
  });

  test("一直有載入中的譯文：延後幾次之後照樣量", () => {
    const { win, measure, relayout } = setup([TOO_SHORT], {
      create: { busySelector: "[aria-busy]", maxBusyWaits: 2 },
    });
    win.document.querySelector.mockReturnValue({});

    relayout.schedule();
    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE * 2);
    expect(measure).not.toHaveBeenCalled();

    jest.advanceTimersByTime(HOST_RELAYOUT_DEBOUNCE);
    expect(measure).toHaveBeenCalledTimes(1);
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
});
