/**
 * 影片字幕框位置與大小的存取：只存在這台裝置、自己一個鍵，不放進會同步的設定。
 */
import { STOKEY_SUBTITLE_POS, STOKEY_SETTING } from "../config";
import {
  debouncePutSubtitlePos,
  getSubtitlePos,
  putSubtitlePos,
} from "./storage";

// webextension-polyfill 在非擴充功能環境載入會丟錯；這裡走 localStorage，不需要真的 browser API
jest.mock("webextension-polyfill", () => ({}));

const readStored = () =>
  JSON.parse(window.localStorage.getItem(STOKEY_SUBTITLE_POS));

// 讓排進去的寫入（先讀再寫，都是 async）跑完
const flush = async () => {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

describe("subtitle caption position storage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("nothing saved yet reads as null", async () => {
    await expect(getSubtitlePos()).resolves.toBeNull();
  });

  test("a saved position reads back, under its own key", async () => {
    await putSubtitlePos({ bottomRatio: 0.25 });

    await expect(getSubtitlePos()).resolves.toEqual({ bottomRatio: 0.25 });
    expect(Object.keys(window.localStorage)).toEqual([STOKEY_SUBTITLE_POS]);
    // 不寫進設定物件（設定會同步、會匯出）
    expect(window.localStorage.getItem(STOKEY_SETTING)).toBeNull();
  });

  test("broken stored text reads as null instead of throwing", async () => {
    window.localStorage.setItem(STOKEY_SUBTITLE_POS, "{not json");

    await expect(getSubtitlePos()).resolves.toBeNull();
  });

  test("several quick saves end up as one write with the last position", async () => {
    jest.useFakeTimers();
    const setItem = jest.spyOn(Storage.prototype, "setItem");

    debouncePutSubtitlePos({ bottomRatio: 0.1 });
    debouncePutSubtitlePos({ bottomRatio: 0.2 });
    debouncePutSubtitlePos({ bottomRatio: 0.3 });
    jest.advanceTimersByTime(299);
    await flush();
    expect(setItem).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    await flush();

    expect(setItem).toHaveBeenCalledTimes(1);
    expect(readStored()).toEqual({ bottomRatio: 0.3 });
  });

  // 大小和位置存在同一筆，各寫各的：同時讀到舊的那一份再寫回去的話，先寫的那一項就不見了
  test("dragging and changing the size right after each other keeps both", async () => {
    await Promise.all([
      putSubtitlePos({ bottomRatio: 0.35 }),
      putSubtitlePos({ zoom: 1.15 }),
      putSubtitlePos({ zoom: 1.3 }),
    ]);

    expect(readStored()).toEqual({ bottomRatio: 0.35, zoom: 1.3 });
  });

  // 擴充功能更新後，舊分頁寫儲存空間會丟錯：位置沒存到不影響看影片，不能冒出沒人接的錯誤
  test("a failed write is swallowed", async () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Extension context invalidated.");
    });

    await expect(
      putSubtitlePos({ bottomRatio: 0.25 })
    ).resolves.toBeUndefined();
  });
});
