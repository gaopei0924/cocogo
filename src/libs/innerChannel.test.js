/**
 * 內容腳本內部的指令通道：只有同一份腳本裡的模組能發送與接收，網頁派送的 DOM 事件碰不到它。
 */
import fs from "fs";
import path from "path";
import { publishInnerAction, subscribeInnerAction } from "./innerChannel";
import { kissLog } from "./log";

jest.mock("./log", () => ({ kissLog: jest.fn() }));

const SRC = path.resolve(__dirname, "..");
const unsubscribers = [];

const subscribe = (listener) => {
  const unsubscribe = subscribeInnerAction(listener);
  unsubscribers.push(unsubscribe);
  return unsubscribe;
};

afterEach(() => {
  unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
});

/**
 * 列出 src 底下所有非測試的原始碼檔。
 * @param {string} dir
 * @returns {string[]}
 */
const listSourceFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.jsx?$/.test(entry.name) && !/\.test\.jsx?$/.test(entry.name)
      ? [full]
      : [];
  });

describe("inner action channel", () => {
  test("delivers a published action to every subscriber", () => {
    const first = jest.fn();
    const second = jest.fn();
    subscribe(first);
    subscribe(second);

    const message = { action: "open_tranbox", args: { text: "hello" } };
    publishInnerAction(message);

    expect(first).toHaveBeenCalledWith(message);
    expect(second).toHaveBeenCalledWith(message);
  });

  test("an unsubscribed listener no longer receives actions", () => {
    const listener = jest.fn();
    const unsubscribe = subscribe(listener);

    unsubscribe();
    unsubscribe();
    publishInnerAction({ action: "popup_toggle" });

    expect(listener).not.toHaveBeenCalled();
  });

  test("a failing listener is logged and does not stop the others", () => {
    const error = new Error("boom");
    const after = jest.fn();
    subscribe(() => {
      throw error;
    });
    subscribe(after);

    expect(() => publishInnerAction({ action: "popup_toggle" })).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(kissLog).toHaveBeenCalledWith("inner action listener", error);
  });

  test("unsubscribing during delivery does not skip the remaining listeners", () => {
    const later = jest.fn();
    let unsubscribeSelf;
    unsubscribeSelf = subscribe(() => unsubscribeSelf());
    subscribe(later);

    publishInnerAction({ action: "popup_toggle" });

    expect(later).toHaveBeenCalledTimes(1);
  });

  test("rejects a listener that is not a function", () => {
    expect(() => subscribeInnerAction(null)).toThrow(TypeError);
  });

  // 「打開翻譯框」靠回傳值知道這個 frame 有沒有接手（見 libs/tranboxRouting.js）
  test("reports whether a subscriber handled the action", () => {
    expect(publishInnerAction({ action: "open_tranbox" })).toBe(false);

    subscribe(() => false);
    subscribe(() => undefined);
    expect(publishInnerAction({ action: "open_tranbox" })).toBe(false);

    const later = jest.fn(() => false);
    subscribe(() => true);
    subscribe(later);
    expect(publishInnerAction({ action: "open_tranbox" })).toBe(true);
    // 有人接手之後，其餘訂閱者照樣收得到
    expect(later).toHaveBeenCalledTimes(1);
  });

  test("only a literal true counts as handled; a failing listener does not", () => {
    subscribe(() => "yes");
    subscribe(() => 1);
    subscribe(() => ({ handled: true }));
    subscribe(() => {
      throw new Error("boom");
    });

    expect(publishInnerAction({ action: "open_tranbox" })).toBe(false);
  });

  test("publishing never touches the page DOM", () => {
    const documentDispatch = jest.spyOn(document, "dispatchEvent");
    const windowDispatch = jest.spyOn(window, "dispatchEvent");
    subscribe(jest.fn());

    publishInnerAction({ action: "open_tranbox", args: { text: "secret" } });

    expect(documentDispatch).not.toHaveBeenCalled();
    expect(windowDispatch).not.toHaveBeenCalled();
    documentDispatch.mockRestore();
    windowDispatch.mockRestore();
  });

  test("a page-dispatched cocogo_inner DOM event reaches no subscriber", () => {
    const listener = jest.fn();
    subscribe(listener);

    const detail = { action: "open_tranbox", args: { text: "quota" } };
    document.dispatchEvent(new CustomEvent("cocogo_inner", { detail }));
    window.dispatchEvent(new CustomEvent("cocogo_inner", { detail }));

    expect(listener).not.toHaveBeenCalled();
  });
});

// 防止日後有人又把內部指令改回 document 上的 DOM 事件
describe("no DOM event for internal actions", () => {
  test("no source file uses the old cocogo_inner event", () => {
    // 只抓字串常值與舊常數名稱；註解裡提到事件名稱不算
    const usage = /["'`]cocogo_inner["'`]|EVENT_KISS_INNER/;
    const offenders = listSourceFiles(SRC)
      .filter((file) => usage.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(SRC, file));

    expect(offenders).toEqual([]);
  });
});
