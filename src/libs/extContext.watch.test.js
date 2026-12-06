/**
 * 擴充功能重新載入或更新之後，舊分頁裡的內容腳本要自己發現、安靜下來：
 * - watchExtContext：回到分頁、頁面重新顯示、取得焦點、按下滑鼠、定時檢查，發現失效只通知一次觸發點就拆掉；
 * - reportContextLost：別處的 catch 回報時，真的失效才通知；
 * - installContextLostFilter：沒人接住的錯誤只在執行環境已失效時攔下來，還活著時完全不碰；
 * - runDetached：沒人等結果的呼叫，失效時安靜略過，還活著時錯誤原樣丟出。
 */
import {
  CONTEXT_CHECK_INTERVAL,
  CONTEXT_CHECK_POINTER_THROTTLE,
  CONTEXT_LOST_EVENT,
  installContextLostFilter,
  notifyTopFrameContextLost,
  onContextLost,
  reportContextLost,
  runDetached,
  watchExtContext,
} from "./extContext";

jest.mock("./browser", () => ({
  get browser() {
    return mockBrowser;
  },
}));
// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為瀏覽器自己發的
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

let mockBrowser;
let cleanups = [];

const alive = () => {
  mockBrowser = { runtime: { id: "cocogo-test-extension-id" } };
};
// 失效後 runtime 還在，但 id 變成 undefined
const lose = () => {
  mockBrowser = { runtime: {} };
};

const watch = (options = {}) => {
  const onLost = jest.fn();
  const stop = watchExtContext({ onLost, ...options });
  cleanups.push(stop);
  return { onLost, stop };
};

const setVisibility = (state) =>
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });

const trusted = (event) => {
  event.mockTrusted = true;
  return event;
};

beforeEach(() => {
  jest.useFakeTimers();
  alive();
  cleanups = [];
  setVisibility("visible");
});

afterEach(() => {
  cleanups.forEach((cleanup) => cleanup());
  delete document.visibilityState;
  jest.useRealTimers();
});

describe("reportContextLost", () => {
  test("does nothing while the extension is alive", () => {
    const listener = jest.fn();
    cleanups.push(onContextLost(listener));

    expect(reportContextLost({ inUse: true })).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  test("notifies every subscriber with the detail once the context is gone", () => {
    const first = jest.fn();
    const second = jest.fn();
    cleanups.push(onContextLost(first), onContextLost(second));
    lose();

    expect(reportContextLost({ inUse: true })).toBe(true);
    expect(first).toHaveBeenCalledWith({ inUse: true });
    expect(second).toHaveBeenCalledWith({ inUse: true });
  });

  // 常常是在別人的 catch 裡被呼叫，訂閱端出錯不能再往外丟
  test("a throwing subscriber does not break the caller or the other subscribers", () => {
    const second = jest.fn();
    cleanups.push(
      onContextLost(() => {
        throw new Error("subscriber bug");
      }),
      onContextLost(second)
    );
    lose();

    expect(() => reportContextLost()).not.toThrow();
    expect(second).toHaveBeenCalledTimes(1);
  });

  test("an unsubscribed listener is no longer notified", () => {
    const listener = jest.fn();
    const unsubscribe = onContextLost(listener);
    unsubscribe();
    lose();

    reportContextLost();
    expect(listener).not.toHaveBeenCalled();
  });

  test("never reports outside the extension builds", () => {
    const listener = jest.fn();
    cleanups.push(onContextLost(listener));
    mockBrowser = undefined;

    expect(reportContextLost()).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("watchExtContext", () => {
  test.each([
    [
      "coming back to the tab",
      () => document.dispatchEvent(new Event("visibilitychange")),
    ],
    [
      "the page being shown again",
      () => window.dispatchEvent(new Event("pageshow")),
    ],
    [
      "the window getting focus",
      () => window.dispatchEvent(new Event("focus")),
    ],
    [
      "a press on the page",
      () =>
        document.body.dispatchEvent(
          new Event("pointerdown", { bubbles: true })
        ),
    ],
    // 在閱讀器裡用方向鍵翻頁的讀者不一定會點到頁面
    [
      "a key press",
      () =>
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
        ),
    ],
  ])("notices the lost context on %s", (_label, fire) => {
    const { onLost } = watch();

    fire();
    expect(onLost).not.toHaveBeenCalled();

    lose();
    // 按下的檢查有節流，隔開一點再按
    jest.advanceTimersByTime(CONTEXT_CHECK_POINTER_THROTTLE);
    fire();
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  test("does not check while the tab is hidden", () => {
    const { onLost } = watch();
    lose();
    setVisibility("hidden");

    document.dispatchEvent(new Event("visibilitychange"));
    expect(onLost).not.toHaveBeenCalled();
  });

  // 讀者一直停在同一個看得到的分頁讀書時，沒有任何事件，只能靠定時檢查
  test("the interval finds it while the reader stays on a visible tab", () => {
    const { onLost } = watch({ interval: CONTEXT_CHECK_INTERVAL });

    jest.advanceTimersByTime(CONTEXT_CHECK_INTERVAL * 2);
    expect(onLost).not.toHaveBeenCalled();

    lose();
    jest.advanceTimersByTime(CONTEXT_CHECK_INTERVAL);
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  test("without an interval (child frames) no timer is started", () => {
    watch();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("fires once, then removes its own triggers and timer", () => {
    const { onLost } = watch({ interval: CONTEXT_CHECK_INTERVAL });
    lose();

    window.dispatchEvent(new Event("focus"));
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    document.dispatchEvent(new Event("visibilitychange"));
    jest.advanceTimersByTime(CONTEXT_CHECK_INTERVAL * 3);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    document.body.dispatchEvent(new Event("keydown", { bubbles: true }));
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  // 翻譯請求失敗、按了重試圖示等等：別處回報時照樣通知，而且帶著 inUse
  test("a report from elsewhere reaches onLost and stops the checks too", () => {
    const { onLost } = watch({ interval: CONTEXT_CHECK_INTERVAL });
    lose();

    reportContextLost({ inUse: true });
    expect(onLost).toHaveBeenCalledWith({ inUse: true });
    expect(jest.getTimerCount()).toBe(0);

    // 之後的回報（讀者又按了一次）仍然通知，由訂閱端自己決定要不要再處理
    reportContextLost({ inUse: true });
    expect(onLost).toHaveBeenCalledTimes(2);
  });

  test("presses are checked at most once per throttle window", () => {
    const { onLost } = watch();
    const press = () =>
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));

    press(); // 還活著：這一次算進節流
    lose();
    press();
    expect(onLost).not.toHaveBeenCalled();

    jest.advanceTimersByTime(CONTEXT_CHECK_POINTER_THROTTLE);
    press();
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  test("stop() removes the triggers and the subscription", () => {
    const { onLost, stop } = watch({ interval: CONTEXT_CHECK_INTERVAL });
    stop();
    lose();

    window.dispatchEvent(new Event("focus"));
    jest.advanceTimersByTime(CONTEXT_CHECK_INTERVAL);
    reportContextLost({ inUse: true });
    expect(onLost).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe("installContextLostFilter", () => {
  const rejection = () =>
    Object.assign(new Event("unhandledrejection", { cancelable: true }), {
      reason: new Error("Extension context invalidated."),
    });
  const uncaught = () =>
    Object.assign(new Event("error", { cancelable: true }), {
      error: new TypeError(
        "Cannot read properties of undefined (reading 'local')"
      ),
    });

  test.each([
    ["an unhandled rejection", rejection],
    ["an uncaught error", uncaught],
  ])("swallows %s only after the context is gone", (_label, make) => {
    cleanups.push(installContextLostFilter());

    // 還活著：真正的程式錯誤要照樣看得到
    const whileAlive = trusted(make());
    window.dispatchEvent(whileAlive);
    expect(whileAlive.defaultPrevented).toBe(false);

    lose();
    const afterLoss = trusted(make());
    window.dispatchEvent(afterLoss);
    expect(afterLoss.defaultPrevented).toBe(true);
  });

  // 🔒 網頁自己 dispatchEvent 的 error 事件不是瀏覽器發的，不能被我們取消
  test("ignores events the browser did not fire itself", () => {
    cleanups.push(installContextLostFilter());
    lose();

    const forged = uncaught();
    window.dispatchEvent(forged);
    expect(forged.defaultPrevented).toBe(false);
  });

  test("tells the subscribers, so the manager can wind down", () => {
    const listener = jest.fn();
    cleanups.push(installContextLostFilter(), onContextLost(listener));
    lose();

    window.dispatchEvent(trusted(rejection()));
    expect(listener).toHaveBeenCalledTimes(1);
    // 沒人接住的錯誤不代表讀者正在用，不帶 inUse
    expect(listener).toHaveBeenCalledWith(undefined);
  });

  test("installs once per window", () => {
    const add = jest.spyOn(window, "addEventListener");
    cleanups.push(installContextLostFilter(), installContextLostFilter());

    expect(
      add.mock.calls.filter(([type]) => type === "unhandledrejection")
    ).toHaveLength(1);
    add.mockRestore();
  });

  test("is not installed outside the extension builds", () => {
    mockBrowser = undefined;
    const add = jest.spyOn(window, "addEventListener");
    cleanups.push(installContextLostFilter());

    expect(add).not.toHaveBeenCalled();
    add.mockRestore();
  });
});

describe("runDetached", () => {
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  };

  test("runs the call and ignores a result that is not a promise", () => {
    const fn = jest.fn(() => undefined);
    expect(() => runDetached(fn)).not.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("after the context is gone, a synchronous throw is swallowed and reported", () => {
    const listener = jest.fn();
    cleanups.push(onContextLost(listener));
    lose();

    expect(() =>
      runDetached(
        () => {
          throw new Error("Extension context invalidated.");
        },
        { inUse: true }
      )
    ).not.toThrow();
    expect(listener).toHaveBeenCalledWith({ inUse: true });
  });

  test("after the context is gone, a rejected promise is swallowed and reported", async () => {
    const listener = jest.fn();
    const unhandled = jest.fn();
    process.on("unhandledRejection", unhandled);
    cleanups.push(onContextLost(listener), () =>
      process.off("unhandledRejection", unhandled)
    );
    lose();

    runDetached(() =>
      Promise.reject(
        new TypeError("Cannot read properties of undefined (reading 'local')")
      )
    );
    await flush();

    expect(listener).toHaveBeenCalledWith(undefined);
    expect(unhandled).not.toHaveBeenCalled();
  });

  // 還活著的時候和沒包這一層一樣：真正的錯誤不能被吃掉
  test("while alive, a synchronous throw still reaches the caller", () => {
    const bug = new Error("real bug");
    expect(() =>
      runDetached(() => {
        throw bug;
      })
    ).toThrow(bug);
  });

  test("while alive, a rejection is passed on instead of being swallowed", async () => {
    const bug = new Error("real bug");
    const settled = jest.fn();
    const original = Promise.prototype.catch;
    // runDetached 接在 fn() 回傳的 Promise 後面的那一段：還活著時必須再丟出同一個錯誤
    const spy = jest
      .spyOn(Promise.prototype, "catch")
      .mockImplementation(function patched(handler) {
        return original.call(this, (err) => {
          try {
            handler(err);
            settled("swallowed");
          } catch (rethrown) {
            settled(rethrown);
          }
        });
      });

    runDetached(() => Promise.reject(bug));
    await flush();
    spy.mockRestore();

    expect(settled).toHaveBeenCalledWith(bug);
  });
});

describe("notifyTopFrameContextLost", () => {
  test("does nothing in the top frame", () => {
    const listener = jest.fn();
    window.addEventListener(CONTEXT_LOST_EVENT, listener);
    cleanups.push(() =>
      window.removeEventListener(CONTEXT_LOST_EVENT, listener)
    );

    expect(notifyTopFrameContextLost(window)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  test("a same-origin child frame pokes the top window", () => {
    const listener = jest.fn();
    window.addEventListener(CONTEXT_LOST_EVENT, listener);
    cleanups.push(() =>
      window.removeEventListener(CONTEXT_LOST_EVENT, listener)
    );
    const child = { top: window };

    expect(notifyTopFrameContextLost(child)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  // 跨源時連讀 top.Event 都會丟 SecurityError
  test("a cross-origin top is left alone without throwing", () => {
    const child = {
      get top() {
        return {
          get Event() {
            throw new DOMException("Blocked a frame", "SecurityError");
          },
        };
      },
    };

    expect(notifyTopFrameContextLost(child)).toBe(false);
  });
});
