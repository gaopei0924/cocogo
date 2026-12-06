/**
 * 翻譯框的位置與寬度範圍：一般網頁是整個視窗；閱讀器章節裡給了那一頁的範圍，就只在那一頁裡。
 */
import {
  getDefaultTranBoxSize,
  getMaxTranBoxContentWidth,
  getMaxTranBoxX,
  getMinTranBoxX,
  getTranBoxPageBounds,
} from "./tranboxPosition";
import { getReaderPageBounds } from "./readerPage";

jest.mock("./readerPage", () => ({ getReaderPageBounds: jest.fn() }));

// 章節的第三頁：左緣 1200、頁寬 600
const PAGE = { left: 1200, width: 600 };

const setViewport = (width, height) => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: height,
  });
};

describe("tranbox horizontal range", () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    setViewport(800, 500);
  });

  afterEach(() => {
    setViewport(originalInnerWidth, originalInnerHeight);
  });

  test("沒給範圍時照整個視窗算（和原本一樣）", () => {
    expect(getMinTranBoxX()).toBe(0);
    expect(getMinTranBoxX(null)).toBe(0);
    // 800 - (320 + 左右拉伸區 16)
    expect(getMaxTranBoxX(320)).toBe(464);
    expect(getMaxTranBoxX(320, null)).toBe(464);
    expect(getMaxTranBoxContentWidth()).toBe(784);
    // 框比視窗寬時不會算出負的
    expect(getMaxTranBoxX(900)).toBe(0);
  });

  test("給了某一頁的範圍：左右只在那一頁裡", () => {
    expect(getMinTranBoxX(PAGE)).toBe(1200);
    // 1200 + 600 - (320 + 16)
    expect(getMaxTranBoxX(320, PAGE)).toBe(1464);
    expect(getMaxTranBoxContentWidth(PAGE)).toBe(584);
  });

  test("框比那一頁寬時貼齊那一頁的左緣", () => {
    expect(getMaxTranBoxX(900, PAGE)).toBe(1200);
  });

  test("getTranBoxPageBounds 用框的中心點找它所在的那一頁", () => {
    getReaderPageBounds.mockReturnValue(PAGE);

    const bounds = getTranBoxPageBounds({ x: 1250, y: 40 }, { w: 320, h: 240 });

    // 1250 + (320 + 16) / 2
    expect(getReaderPageBounds).toHaveBeenCalledWith(1418);
    expect(bounds).toBe(PAGE);
  });

  test("一般網頁沒有頁面範圍", () => {
    getReaderPageBounds.mockReturnValue(null);

    expect(
      getTranBoxPageBounds({ x: 10, y: 10 }, { w: 320, h: 240 })
    ).toBeNull();
  });

  describe("getDefaultTranBoxSize", () => {
    test("一般樣式：寬高跟著視窗，不超出能放的範圍", () => {
      // 寬 800 - 左右拉伸區 16；高 500 - 標題列與上下拉伸區 52
      expect(getDefaultTranBoxSize(false)).toEqual({ w: 784, h: 448 });

      setViewport(1600, 1000);
      expect(getDefaultTranBoxSize(false)).toEqual({ w: 800, h: 600 });
    });

    test("精簡樣式（或行動裝置）：400x200", () => {
      expect(getDefaultTranBoxSize(true)).toEqual({ w: 400, h: 200 });
    });

    test("視窗很小時縮到放得下", () => {
      setViewport(300, 150);

      expect(getDefaultTranBoxSize(false)).toEqual({ w: 284, h: 98 });
      expect(getDefaultTranBoxSize(true)).toEqual({ w: 284, h: 98 });
    });

    test("閱讀器章節：寬度照那一頁算，不是整章的寬度", () => {
      // 章節 iframe 有五頁寬
      setViewport(3000, 500);

      expect(getDefaultTranBoxSize(false)).toEqual({ w: 800, h: 448 });
      expect(getDefaultTranBoxSize(false, PAGE)).toEqual({ w: 584, h: 448 });
      expect(getDefaultTranBoxSize(true, PAGE)).toEqual({ w: 400, h: 200 });
    });
  });
});
