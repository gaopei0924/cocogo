/**
 * 翻譯框開著連查好幾個字：字典的標題、複製與收藏都要跟著目前這個字。
 * 以前查到一個字、再查一個查不到的字，標題還是上一個字，愛心與複製也作用在上一個字上。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import DictCont from "./DictCont";
import { apiMicrosoftDict, apiYoudaoDict } from "../../apis";
import { kissLog } from "../../libs/log";
import { OPT_DICT_BING, OPT_DICT_YOUDAO } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiMicrosoftDict: jest.fn(),
  apiYoudaoDict: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => {
  const { I18N } = jest.requireActual("../../config/i18n");
  return {
    useI18n:
      () =>
      (key, defaultText = "") =>
        I18N[key]?.zh_TW ?? defaultText,
  };
});

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

// 收藏、複製、發音按鈕換成看得到參數的替身
jest.mock("./FavBtn", () => {
  const { createElement } = require("react");
  return ({ word }) =>
    createElement("button", { "data-fav-word": word }, "fav");
});
jest.mock("./CopyBtn", () => {
  const { createElement } = require("react");
  return ({ text }) =>
    createElement("button", { "data-copy-text": text }, "copy");
});
jest.mock("./AudioBtn", () => ({
  AudioBtn: () => null,
  BrowserTtsBtn: () => null,
}));

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const bingEntry = (word) => ({
  word,
  trs: [{ pos: "n.", def: `${word} 的解釋` }],
  aus: [],
  sentences: [],
});

describe("DictCont", () => {
  let container;
  let root;

  const render = (text) => {
    act(() => {
      root.render(<DictCont text={text} enDict={OPT_DICT_BING} />);
    });
  };
  const flush = () => act(async () => {});

  const title = () =>
    container.querySelector("h6, .MuiTypography-subtitle1")?.textContent;
  const favWord = () =>
    container.querySelector("[data-fav-word]")?.getAttribute("data-fav-word");
  const copyText = () =>
    container.querySelector("[data-copy-text]")?.getAttribute("data-copy-text");

  beforeEach(() => {
    apiMicrosoftDict.mockReset();
    kissLog.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test("查到的字：標題、收藏與複製都是這個字", async () => {
    apiMicrosoftDict.mockResolvedValueOnce(bingEntry("apple"));

    render("apple");
    await flush();

    expect(title()).toBe("apple");
    expect(favWord()).toBe("apple");
    expect(copyText()).toBe("apple\n[n.] apple 的解釋");
  });

  test("先查到一個字、再查一個查不到的字：標題、收藏與複製都換成新的字", async () => {
    apiMicrosoftDict
      .mockResolvedValueOnce(bingEntry("apple"))
      .mockResolvedValueOnce(null);

    render("apple");
    await flush();
    render("qwxz");
    await flush();

    expect(title()).toBe("qwxz");
    expect(favWord()).toBe("qwxz");
    expect(copyText()).toBe("qwxz");
    expect(container.textContent).toContain("查不到這個字。");
    expect(container.textContent).not.toContain("Not found");
    expect(container.textContent).not.toContain("apple");
  });

  test("先查的字比較慢回來：不會蓋掉後查的字", async () => {
    const slow = deferred();
    apiMicrosoftDict
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(bingEntry("banana"));

    render("apple");
    render("banana");
    await flush();
    await act(async () => {
      slow.resolve(bingEntry("apple"));
    });

    expect(title()).toBe("banana");
    expect(favWord()).toBe("banana");
    expect(container.textContent).toContain("banana 的解釋");
    expect(container.textContent).not.toContain("apple 的解釋");
  });

  const retryButton = () =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent.includes("重試")
    );

  test("查詢失敗：說是哪一個字典，按重試再查一次；原始錯誤寫進 kissLog", async () => {
    apiMicrosoftDict
      .mockRejectedValueOnce(
        new Error("fetch https://www.bing.com/dict?q=apple failed")
      )
      .mockResolvedValueOnce(bingEntry("apple"));

    render("apple");
    await flush();

    expect(container.querySelector('[role="alert"]').textContent).toBe(
      "Bing 字典查詢失敗。"
    );
    // 同時有翻譯、AI 字典的「重試」時，螢幕閱讀器才分得出是哪一個
    expect(retryButton().getAttribute("aria-label")).toBe("重試 · Bing 字典");
    expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);

    act(() => retryButton().click());
    expect(retryButton()).toBeUndefined();
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    await flush();

    expect(apiMicrosoftDict.mock.calls).toEqual([["apple"], ["apple"]]);
    expect(container.textContent).toContain("apple 的解釋");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain("bing.com");
    expect(kissLog).toHaveBeenCalledWith(
      "dict lookup error: ",
      expect.stringContaining("bing.com")
    );
  });

  test("用有道字典時失敗說明寫的是有道", async () => {
    apiYoudaoDict.mockRejectedValueOnce(new Error("offline"));

    act(() => {
      root.render(<DictCont text="apple" enDict={OPT_DICT_YOUDAO} />);
    });
    await flush();

    expect(container.querySelector('[role="alert"]').textContent).toBe(
      "有道字典查詢失敗。"
    );
  });

  test("查不到這個字不是失敗：沒有重試", async () => {
    apiMicrosoftDict.mockResolvedValueOnce(null);

    render("qwxz");
    await flush();

    expect(container.textContent).toContain("查不到這個字。");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(retryButton()).toBeUndefined();
  });
});
