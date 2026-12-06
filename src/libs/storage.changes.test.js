/**
 * libs/storage.js 的兩個基礎工具：
 * - onStorageKeyChanged：訂閱某個儲存鍵的變動（擴充功能才有）
 * - storage.updateObj：先讀儲存裡目前的值再寫回（開了很久的畫面不把舊資料整份寫回去）
 */
import { storage, onStorageKeyChanged } from "./storage";
import {
  emitRaw,
  fakeControl,
  flushEvents,
  listenerCount,
  peekStored,
  resetFakeStorage,
  seedStored,
  subscribeCount,
  writeElsewhere,
  removeElsewhere,
  writesTo,
} from "./fakeExtStorage.testUtils";

jest.mock(
  "webextension-polyfill",
  () => require("./fakeExtStorage.testUtils").fakeBrowser
);
jest.mock("./client", () => ({ isExt: true, isGm: false }));
// config 會讀 log.js 的 LogLevel，所以只換掉 kissLog（不把預期中的錯誤印到測試輸出）
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const KEY = "test_key";

beforeEach(() => {
  resetFakeStorage();
});

describe("onStorageKeyChanged", () => {
  test("別處寫入這個鍵時收到新舊兩個原始值", () => {
    seedStored(KEY, { a: 1 });
    const callback = jest.fn();
    onStorageKeyChanged(KEY, callback);

    writeElsewhere(KEY, { a: 2 });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({
      newValue: JSON.stringify({ a: 2 }),
      oldValue: JSON.stringify({ a: 1 }),
    });
  });

  test("鍵被刪除時 newValue 是 undefined", () => {
    seedStored(KEY, { a: 1 });
    const callback = jest.fn();
    onStorageKeyChanged(KEY, callback);

    removeElsewhere(KEY);

    expect(callback).toHaveBeenCalledWith({
      newValue: undefined,
      oldValue: JSON.stringify({ a: 1 }),
    });
  });

  test("別的鍵、別的儲存區（sync、session）不通知", () => {
    const callback = jest.fn();
    onStorageKeyChanged(KEY, callback);

    writeElsewhere("another_key", { a: 1 });
    emitRaw({ [KEY]: { newValue: "{}" } }, "sync");
    emitRaw({ [KEY]: { newValue: "{}" } }, "session");
    emitRaw(undefined, "local");

    expect(callback).not.toHaveBeenCalled();
  });

  test("鍵名是 constructor 這類字時，不會把別的鍵的變動當成它的", () => {
    const callback = jest.fn();
    onStorageKeyChanged("constructor", callback);

    writeElsewhere("another_key", { a: 1 });

    expect(callback).not.toHaveBeenCalled();
  });

  test("取消訂閱之後不再通知，監聽函式也拿掉了", () => {
    const callback = jest.fn();
    const unsubscribe = onStorageKeyChanged(KEY, callback);
    expect(listenerCount()).toBe(1);

    unsubscribe();
    writeElsewhere(KEY, { a: 1 });

    expect(listenerCount()).toBe(0);
    expect(callback).not.toHaveBeenCalled();
  });

  test("callback 丟錯不會往外傳（不影響同一個事件的其他監聽函式）", () => {
    const other = jest.fn();
    onStorageKeyChanged(KEY, () => {
      throw new Error("boom");
    });
    onStorageKeyChanged(KEY, other);

    expect(() => writeElsewhere(KEY, { a: 1 })).not.toThrow();
    expect(other).toHaveBeenCalledTimes(1);
  });

  test("執行環境已失效（擴充功能重新載入後的舊分頁）：訂閱與取消都不丟錯", () => {
    const dead = new Error("Extension context invalidated.");
    fakeControl.failAddListener = dead;

    let unsubscribe;
    expect(() => {
      unsubscribe = onStorageKeyChanged(KEY, jest.fn());
    }).not.toThrow();
    expect(typeof unsubscribe).toBe("function");
    expect(() => unsubscribe()).not.toThrow();

    // 訂閱成功、之後環境才失效：取消時 removeListener 丟錯也要接住
    fakeControl.failAddListener = null;
    const unsubscribeLater = onStorageKeyChanged(KEY, jest.fn());
    fakeControl.failRemoveListener = dead;
    expect(() => unsubscribeLater()).not.toThrow();
  });
});

describe("storage.updateObj", () => {
  test("以儲存裡目前的值為準：只動 updater 改的欄位", async () => {
    seedStored(KEY, { key: "sk-new", darkMode: "light" });

    const result = await storage.updateObj(KEY, (cur) => ({
      ...cur,
      darkMode: "dark",
    }));

    expect(result).toEqual({
      value: { key: "sk-new", darkMode: "dark" },
      changed: true,
    });
    expect(peekStored(KEY)).toEqual({ key: "sk-new", darkMode: "dark" });
    expect(writesTo(KEY)).toHaveLength(1);
  });

  test("儲存裡沒有值時 updater 收到 null", async () => {
    const updater = jest.fn(() => ({ a: 1 }));

    const result = await storage.updateObj(KEY, updater);

    expect(updater).toHaveBeenCalledWith(null);
    expect(result).toEqual({ value: { a: 1 }, changed: true });
    expect(peekStored(KEY)).toEqual({ a: 1 });
  });

  test("內容沒變、或 updater 回傳 undefined 時不寫入", async () => {
    seedStored(KEY, { a: 1 });

    const same = await storage.updateObj(KEY, (cur) => ({ ...cur }));
    const skipped = await storage.updateObj(KEY, () => undefined);

    expect(same).toEqual({ value: { a: 1 }, changed: false });
    expect(skipped).toEqual({ value: { a: 1 }, changed: false });
    expect(writesTo(KEY)).toHaveLength(0);
  });

  test("同一個鍵接連兩次修改會排隊：第二次讀到的是第一次寫完的結果", async () => {
    seedStored(KEY, { list: [] });
    // 讀取慢一拍：不排隊的話兩次都會讀到空清單，後寫的蓋掉先寫的
    fakeControl.beforeGet = () => new Promise((r) => setTimeout(r, 5));

    const first = storage.updateObj(KEY, (cur) => ({
      list: [...cur.list, "a"],
    }));
    const second = storage.updateObj(KEY, (cur) => ({
      list: [...cur.list, "b"],
    }));
    await Promise.all([first, second]);

    expect(peekStored(KEY)).toEqual({ list: ["a", "b"] });
  });

  test("不同的鍵不互相等待", async () => {
    seedStored(KEY, { n: 0 });
    seedStored("other_key", { n: 0 });
    let releaseFirst;
    const gate = new Promise((r) => {
      releaseFirst = r;
    });
    let calls = 0;
    // 只卡住第一個讀取
    fakeControl.beforeGet = () => {
      calls += 1;
      return calls === 1 ? gate : Promise.resolve();
    };

    const slow = storage.updateObj(KEY, () => ({ n: 1 }));
    await storage.updateObj("other_key", () => ({ n: 2 }));

    expect(peekStored("other_key")).toEqual({ n: 2 });
    expect(peekStored(KEY)).toEqual({ n: 0 });
    releaseFirst();
    await slow;
    expect(peekStored(KEY)).toEqual({ n: 1 });
  });

  test("讀寫失敗時把錯誤交回呼叫端、不寫入，排在後面的修改照常執行", async () => {
    seedStored(KEY, { a: 1 });
    fakeControl.failWith = new Error("Extension context invalidated.");

    await expect(
      storage.updateObj(KEY, (cur) => ({ ...cur, b: 2 }))
    ).rejects.toThrow("Extension context invalidated.");
    expect(peekStored(KEY)).toEqual({ a: 1 });

    fakeControl.failWith = null;
    await storage.updateObj(KEY, (cur) => ({ ...cur, c: 3 }));
    expect(peekStored(KEY)).toEqual({ a: 1, c: 3 });
  });

  test("updater 丟錯時不寫入，排在後面的修改照常執行", async () => {
    seedStored(KEY, { a: 1 });

    await expect(
      storage.updateObj(KEY, () => {
        throw new Error("bad updater");
      })
    ).rejects.toThrow("bad updater");
    await storage.updateObj(KEY, (cur) => ({ ...cur, b: 2 }));

    expect(peekStored(KEY)).toEqual({ a: 1, b: 2 });
  });

  test("寫入會通知訂閱這個鍵的畫面（包括自己）", async () => {
    seedStored(KEY, { a: 1 });
    fakeControl.holdEvents = true;
    const callback = jest.fn();
    onStorageKeyChanged(KEY, callback);

    await storage.updateObj(KEY, (cur) => ({ ...cur, b: 2 }));
    expect(callback).not.toHaveBeenCalled();
    flushEvents();

    expect(callback).toHaveBeenCalledWith({
      newValue: JSON.stringify({ a: 1, b: 2 }),
      oldValue: JSON.stringify({ a: 1 }),
    });
  });
});

// 放在最後：這裡會清掉模組快取、用油猴的設定重新載入 storage.js，
// 檔案開頭 import 進來的那一份不受影響
describe("onStorageKeyChanged（非擴充功能）", () => {
  afterEach(() => {
    jest.doMock("./client", () => ({ isExt: true, isGm: false }));
  });

  test("油猴腳本與網頁版沒有這個事件：不訂閱，回傳的取消函式什麼都不做", () => {
    jest.resetModules();
    jest.doMock("./client", () => ({ isExt: false, isGm: true }));
    const gmStorage = require("./storage");
    const fake = require("./fakeExtStorage.testUtils");

    const callback = jest.fn();
    const unsubscribe = gmStorage.onStorageKeyChanged(KEY, callback);
    fake.writeElsewhere(KEY, { a: 1 });

    expect(fake.subscribeCount()).toBe(0);
    expect(callback).not.toHaveBeenCalled();
    expect(() => unsubscribe()).not.toThrow();
  });
});
