import {
  CAPTION_ZOOMS,
  formatCaptionZoom,
  normalizeCaptionZoom,
  stepCaptionZoom,
  toCssZoom,
} from "./captionZoom";
import {
  debouncePutSubtitlePos,
  getSubtitlePos,
  putSubtitlePos,
} from "../libs/storage";

// webextension-polyfill 在非擴充功能環境載入會丟錯；這裡走 localStorage，不需要真的 browser API
jest.mock("webextension-polyfill", () => ({}));

describe("字幕大小的倍率", () => {
  test("固定的幾格，寫成百分比", () => {
    expect(CAPTION_ZOOMS.map(formatCaptionZoom)).toEqual([
      "90%",
      "100%",
      "115%",
      "130%",
      "150%",
      "175%",
      "200%",
    ]);
  });

  test("一次走一格，到頂、到底就沒有下一格", () => {
    expect(stepCaptionZoom(1, 1)).toBe(1.15);
    expect(stepCaptionZoom(1, -1)).toBe(0.9);
    expect(stepCaptionZoom(2, 1)).toBeNull();
    expect(stepCaptionZoom(0.9, -1)).toBeNull();
  });

  test.each([
    ["沒存過", undefined],
    ["null", null],
    ["文字", "1.5"],
    ["不在這幾格裡", 1.2],
    ["NaN", NaN],
    ["物件", { zoom: 1.5 }],
  ])("讀到不認得的值（%s）當成沒調過", (_, value) => {
    expect(normalizeCaptionZoom(value)).toBe(1);
    expect(formatCaptionZoom(value)).toBe("100%");
    expect(stepCaptionZoom(value, 1)).toBe(1.15);
  });
});

describe("套在字幕框上的 CSS zoom", () => {
  test.each([
    ["沒寫過", "", 1.15, "1.15"],
    ["1.5 倍", "1.5", 1.15, "1.725"],
    ["150%", "150%", 1.3, "1.95"],
    ["0.8 倍", "0.8", 0.9, "0.72"],
    ["normal", "normal", 1.3, "1.3"],
    ["看不出是幾倍", "var(--big)", 1.3, "1.3"],
    ["0（瀏覽器當成 1）", "0", 1.3, "1.3"],
  ])("自訂樣式的 zoom %s：以它為準再放大", (_, custom, zoom, expected) => {
    expect(toCssZoom(zoom, custom)).toBe(expected);
  });

  test("100% 時照自訂樣式寫的，一個字都不動；沒寫就不加", () => {
    expect(toCssZoom(1, "150%")).toBe("150%");
    expect(toCssZoom(1, "")).toBe("");
  });
});

// 大小和位置存在同一筆。位置等 300 毫秒才寫，大小馬上寫：先後做的兩件事都要留著
describe("大小和拖好的位置存在一起", () => {
  const flush = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  beforeEach(() => {
    window.localStorage.clear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("剛拖完字幕就改大小：兩個都存到", async () => {
    debouncePutSubtitlePos({ bottomRatio: 0.25 });
    putSubtitlePos({ zoom: 1.3 });
    await flush();
    jest.advanceTimersByTime(300);
    await flush();

    await expect(getSubtitlePos()).resolves.toEqual({
      bottomRatio: 0.25,
      zoom: 1.3,
    });
  });
});
