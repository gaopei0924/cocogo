/**
 * useAsyncNow 是劃詞翻譯框字典與聯想詞的查詢 hook：翻譯框開著連查好幾個字時，
 * 每次回傳的都要是「目前這個字」的結果，不能先拿上一個字的資料渲染，也不能被較慢回來的舊查詢蓋掉。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useAsyncNow, useGet } from "./Fetch";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 可以從外面決定什麼時候回來的查詢
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("useAsyncNow", () => {
  let container;
  let root;
  let renders;

  function Probe({ fn, arg }) {
    const state = useAsyncNow(fn, arg);
    renders.push({ arg, ...state });
    return null;
  }

  const render = (props) => {
    act(() => {
      root.render(<Probe {...props} />);
    });
  };

  const last = () => renders[renders.length - 1];

  beforeEach(() => {
    renders = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test("回傳這次查詢的結果，形狀仍是 data／loading／error", async () => {
    const lookup = jest.fn(async (word) => ({ word }));

    render({ fn: lookup, arg: "apple" });
    expect(last()).toMatchObject({ data: null, loading: true, error: null });

    await act(async () => {});
    expect(lookup).toHaveBeenCalledWith("apple");
    expect(last()).toMatchObject({
      data: { word: "apple" },
      loading: false,
      error: null,
    });
  });

  test("換字後一渲染就是載入中，不先拿上一個字的資料", async () => {
    const lookup = jest.fn(async (word) => ({ word }));
    render({ fn: lookup, arg: "apple" });
    await act(async () => {});

    render({ fn: lookup, arg: "qwxz" });

    const firstForNewWord = renders.find((state) => state.arg === "qwxz");
    expect(firstForNewWord).toMatchObject({ data: null, loading: true });
    expect(
      renders.filter(
        (state) => state.arg === "qwxz" && state.data?.word === "apple"
      )
    ).toEqual([]);
  });

  test("比較慢回來的舊查詢不會蓋掉新的結果", async () => {
    const slow = deferred();
    const lookup = jest.fn((word) =>
      word === "apple" ? slow.promise : Promise.resolve({ word })
    );

    render({ fn: lookup, arg: "apple" });
    render({ fn: lookup, arg: "banana" });
    await act(async () => {});
    expect(last().data).toEqual({ word: "banana" });

    await act(async () => {
      slow.resolve({ word: "apple" });
    });
    expect(last()).toMatchObject({ data: { word: "banana" }, loading: false });
  });

  test("查詢失敗時回傳錯誤訊息；較慢失敗的舊查詢也不會蓋掉新的結果", async () => {
    const slow = deferred();
    const lookup = jest.fn((word) =>
      word === "apple" ? slow.promise : Promise.reject(new Error("boom"))
    );

    render({ fn: lookup, arg: "apple" });
    render({ fn: lookup, arg: "banana" });
    await act(async () => {});
    expect(last()).toMatchObject({ data: null, loading: false, error: "boom" });

    await act(async () => {
      slow.resolve({ word: "apple" });
    });
    expect(last()).toMatchObject({ data: null, error: "boom" });
  });

  test("沒有查詢函式時什麼都不做", () => {
    render({ fn: null, arg: "apple" });
    expect(last()).toMatchObject({ data: null, loading: false, error: null });
  });

  describe("重試", () => {
    // 依序回應：字串是失敗的訊息，其他是查到的資料
    const lookupWith = (...answers) =>
      jest.fn(() => {
        const answer = answers.shift();
        return typeof answer === "string"
          ? Promise.reject(new Error(answer))
          : Promise.resolve(answer);
      });

    test("失敗後不會自己再送；按了先變載入中，再送一次同樣的查詢", async () => {
      const lookup = lookupWith("boom", { word: "apple" });
      render({ fn: lookup, arg: "apple" });
      await act(async () => {});
      render({ fn: lookup, arg: "apple" });
      await act(async () => {});
      expect(lookup).toHaveBeenCalledTimes(1);

      act(() => last().retry());
      expect(last()).toMatchObject({ data: null, loading: true, error: null });

      await act(async () => {});
      expect(lookup.mock.calls).toEqual([["apple"], ["apple"]]);
      expect(last()).toMatchObject({
        data: { word: "apple" },
        loading: false,
        error: null,
      });
    });

    test("又失敗時可以再按；連按兩下只送一次，查詢中或查到之後按也不會多送", async () => {
      const lookup = lookupWith("boom", "again", { word: "apple" });
      render({ fn: lookup, arg: "apple" });
      const { retry } = last();
      act(() => retry());
      expect(lookup).toHaveBeenCalledTimes(1);
      await act(async () => {});

      act(() => {
        retry();
        retry();
      });
      act(() => retry());
      expect(lookup).toHaveBeenCalledTimes(2);
      await act(async () => {});
      expect(last().error).toBe("again");

      act(() => retry());
      await act(async () => {});
      expect(last().data).toEqual({ word: "apple" });
      act(() => retry());
      await act(async () => {});
      expect(lookup).toHaveBeenCalledTimes(3);
    });

    test("重試還沒回來就換字：舊的結果不會蓋掉新的，舊的「重試」也不會再送", async () => {
      const slow = deferred();
      const lookup = jest
        .fn()
        .mockRejectedValueOnce(new Error("boom"))
        .mockReturnValueOnce(slow.promise)
        .mockRejectedValueOnce(new Error("banana failed"));
      render({ fn: lookup, arg: "apple" });
      await act(async () => {});
      const { retry } = last();
      act(() => retry());

      render({ fn: lookup, arg: "banana" });
      await act(async () => {});
      await act(async () => {
        slow.resolve({ word: "apple" });
      });
      expect(last()).toMatchObject({ data: null, error: "banana failed" });

      act(() => retry());
      expect(lookup).toHaveBeenCalledTimes(3);
    });
  });
});

describe("useGet（設定頁「關於」下載說明文件）", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test("下載時不附 Cookie", async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => "text/plain" },
        text: () => Promise.resolve("# Cocogo"),
      })
    );
    const container = document.createElement("div");
    const root = createRoot(container);
    let state;
    function Probe() {
      state = useGet("https://example.test/README.md");
      return null;
    }

    await act(async () => {
      root.render(<Probe />);
    });

    expect(global.fetch.mock.calls).toEqual([
      [
        "https://example.test/README.md",
        { method: "GET", credentials: "omit" },
      ],
    ]);
    expect(state.data).toBe("# Cocogo");
    act(() => root.unmount());
  });
});
