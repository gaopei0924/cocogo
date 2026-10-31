/**
 * 生詞通道：查到的生詞只經模組內通道送到 YouTube 字幕清單，網頁派送的 kiss-add-word 事件碰不到它。
 */
import fs from "fs";
import path from "path";
import { publishAddWord, subscribeAddWord } from "./addWordChannel";
import { publishInnerAction } from "./innerChannel";

jest.mock("./log", () => ({ kissLog: jest.fn() }));

const SRC = path.resolve(__dirname, "..");
const unsubscribers = [];

const subscribe = (listener) => {
  const unsubscribe = subscribeAddWord(listener);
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

describe("add-word channel", () => {
  test("delivers the published word detail to subscribers", () => {
    const listener = jest.fn();
    subscribe(listener);

    const detail = { word: "ready", definition: "adj. 準備好的" };
    publishAddWord(detail);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(detail);
  });

  test("ignores other inner actions", () => {
    const listener = jest.fn();
    subscribe(listener);

    publishInnerAction({ action: "open_tranbox", args: { text: "hello" } });

    expect(listener).not.toHaveBeenCalled();
  });

  test("an unsubscribed listener no longer receives words", () => {
    const listener = jest.fn();
    const unsubscribe = subscribe(listener);

    unsubscribe();
    publishAddWord({ word: "ready" });

    expect(listener).not.toHaveBeenCalled();
  });

  test("rejects a listener that is not a function", () => {
    expect(() => subscribeAddWord(null)).toThrow(TypeError);
  });

  test("publishing never touches the page DOM", () => {
    const documentDispatch = jest.spyOn(document, "dispatchEvent");
    subscribe(jest.fn());

    publishAddWord({ word: "ready" });

    expect(documentDispatch).not.toHaveBeenCalled();
    documentDispatch.mockRestore();
  });

  test("a page-dispatched kiss-add-word DOM event reaches no subscriber", () => {
    const listener = jest.fn();
    subscribe(listener);

    document.dispatchEvent(
      new CustomEvent("kiss-add-word", { detail: { word: "forged" } })
    );

    expect(listener).not.toHaveBeenCalled();
  });
});

// 防止日後有人又把生詞改回 document 上的 DOM 事件
describe("no DOM event for added words", () => {
  test("no source file uses the old kiss-add-word event", () => {
    // 只抓字串常值；註解裡提到事件名稱不算
    const usage = /["'`]kiss-add-word["'`]/;
    const offenders = listSourceFiles(SRC)
      .filter((file) => usage.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(SRC, file));

    expect(offenders).toEqual([]);
  });
});
