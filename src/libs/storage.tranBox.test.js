/**
 * 翻譯框位置與大小的寫入。同時開著好幾個分頁時，比較早打開的那一頁不知道使用者後來在別頁放過框、
 * 拉過大小：在那裡只動了其中一樣，以前會連另一樣的舊值一起寫回去，剛調好的就不見了。
 */
import { STOKEY_TRANBOX } from "../config";
import { debouncePutTranBox, getTranBox, putTranBox } from "./storage";

jest.mock("webextension-polyfill", () => ({}));

const PLACED = { w: 800, h: 600, x: 624, y: 149, vh: 790, own: true };

const store = (record) =>
  window.localStorage.setItem(STOKEY_TRANBOX, JSON.stringify(record));

beforeEach(() => window.localStorage.clear());

test("沒存過：照寫", async () => {
  await putTranBox({ w: 500, h: 300, own: false });
  expect(await getTranBox()).toEqual({ w: 500, h: 300, own: false });
});

test("只改大小、位置沒有給：存著的位置不變", async () => {
  store(PLACED);
  await putTranBox({ w: 740, h: 600, own: true });
  expect(await getTranBox()).toEqual({ ...PLACED, w: 740 });
});

test("只拖了位置：別的分頁剛拉好的大小不變", async () => {
  store({ w: 500, h: 300, own: false });
  await putTranBox({ x: 20, y: 30, vh: 790, own: true });
  expect(await getTranBox()).toEqual({
    w: 500,
    h: 300,
    x: 20,
    y: 30,
    vh: 790,
    own: true,
  });
});

test("使用者自己放過的位置：別的分頁裡沒放過的框只寫得進大小", async () => {
  store(PLACED);
  await putTranBox({ w: 740, h: 600, own: false });
  expect(await getTranBox()).toEqual({ ...PLACED, w: 740 });

  // 拉左邊時位置也會跟著變，一樣是從預設的地方算的
  await putTranBox({ w: 760, h: 500, x: 40, y: 69, vh: 790, own: false });
  expect(await getTranBox()).toEqual({ ...PLACED, w: 760, h: 500 });
});

test("在這一頁自己放過：以最後放的為準", async () => {
  store(PLACED);
  const moved = { w: 800, h: 600, x: 20, y: 30, vh: 500, own: true };
  await putTranBox(moved);
  expect(await getTranBox()).toEqual(moved);
});

// 2.3.2 以前的紀錄沒有 own
test("舊版存的紀錄：補上是不是自己放的", async () => {
  store({ w: 784, h: 448, x: 0, y: 0 });
  await putTranBox({ w: 700, h: 448, own: false });
  expect(await getTranBox()).toEqual({
    w: 700,
    h: 448,
    x: 0,
    y: 0,
    own: false,
  });
});

// 拖動時一路上會呼叫很多次，停下來 0.3 秒才寫
describe("延遲寫入", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const after = async (ms) => {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  test("拖完馬上拉大小：兩樣都存到，而且只寫一次", async () => {
    const write = jest.spyOn(Storage.prototype, "setItem");
    debouncePutTranBox({ x: 24, y: 30, vh: 790, own: true });
    await after(100);
    debouncePutTranBox({ x: 20, y: 30, vh: 790, own: true });
    await after(200);
    debouncePutTranBox({ w: 500, h: 300, own: true });
    await after(299);
    expect(write).not.toHaveBeenCalled();
    await after(1);

    expect(write).toHaveBeenCalledTimes(1);
    write.mockRestore();
    expect(await getTranBox()).toEqual({
      w: 500,
      h: 300,
      x: 20,
      y: 30,
      vh: 790,
      own: true,
    });
  });

  test("寫過的不再重寫：之後只拉大小，別的分頁新放的位置不變", async () => {
    debouncePutTranBox({ x: 20, y: 30, vh: 790, own: true });
    await after(300);
    store(PLACED);

    debouncePutTranBox({ w: 500, h: 300, own: true });
    await after(300);

    expect(await getTranBox()).toEqual({ ...PLACED, w: 500, h: 300 });
  });
});
