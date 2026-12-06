/**
 * 內容腳本經由 Port 讓背景代發串流請求。背景（service worker）中途消失時，
 * Port 會斷開但不一定有 runtime.lastError；串流要以錯誤結束，不能一直轉圈、佔住請求池的名額。
 */
import { requestStream } from "./requestStream";
import { fetchStream } from "./fetch";
import { getFetchPool } from "./pool";

jest.mock("webextension-polyfill", () => ({
  get runtime() {
    if (mockRuntimeThrows) {
      throw new Error("Extension context invalidated.");
    }
    return mockRuntime;
  },
}));
jest.mock("./client", () => ({ isExt: true, isGm: false }));
jest.mock("./browser", () => ({ isBg: () => false }));
jest.mock("./storage", () => ({
  getSettingWithDefault: () => Promise.resolve({ httpTimeout: 30 }),
}));
jest.mock("./cache", () => ({
  getHttpCachePolyfill: () => Promise.resolve(null),
}));
jest.mock("@streamparser/json", () => ({
  JSONParser: function JSONParser() {},
}));

let mockRuntime;
let mockRuntimeThrows;

const API_URL = "https://api.example.test/v1/chat/completions";
const OPTS = { httpTimeout: 30 };

const flush = async () => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

const advance = async (ms, step = 10) => {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    await flush();
    jest.advanceTimersByTime(Math.min(step, ms - elapsed));
  }
  await flush();
};

// 把整條串流讀完，記下讀到的資料與結果；沒結束也不會卡住測試
const collect = (iterable) => {
  const state = { values: [], status: "pending", error: undefined };
  (async () => {
    try {
      for await (const value of iterable) {
        state.values.push(value);
      }
      state.status = "done";
    } catch (error) {
      state.status = "rejected";
      state.error = error;
    }
  })();
  return state;
};

// 假的 Port：emit 模擬背景送來的訊息，drop 模擬背景那端斷線
const createFakePort = () => {
  const messageListeners = [];
  const disconnectListeners = [];
  // 和瀏覽器的事件分派一樣：監聽器丟錯不會傳回觸發的一方，這裡記下來給測試檢查
  const listenerErrors = [];
  return {
    postMessage: jest.fn(),
    disconnect: jest.fn(),
    onMessage: { addListener: (listener) => messageListeners.push(listener) },
    onDisconnect: {
      addListener: (listener) => disconnectListeners.push(listener),
    },
    listenerErrors,
    emit: (message) =>
      messageListeners.forEach((listener) => listener(message)),
    drop: () =>
      disconnectListeners.forEach((listener) => {
        try {
          listener();
        } catch (error) {
          listenerErrors.push(error);
        }
      }),
  };
};

let port;

beforeEach(() => {
  port = createFakePort();
  mockRuntimeThrows = false;
  mockRuntime = {
    id: "cocogo-test-extension-id",
    lastError: undefined,
    connect: jest.fn(() => port),
  };
});

describe("fetchStreamViaPort", () => {
  test("starts the stream through the background port", async () => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    port.emit({ type: "delta", data: "one" });
    port.emit({ type: "done" });
    await flush();

    expect(mockRuntime.connect).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ action: "start" })
    );
    expect(state).toMatchObject({ status: "done", values: ["one"] });
  });

  test("fails when the background disconnects without lastError", async () => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    port.emit({ type: "delta", data: "one" });
    port.drop();
    await flush();

    expect(state.values).toEqual(["one"]);
    expect(state.status).toBe("rejected");
    expect(state.error.message).toBe(
      "Background disconnected before the stream finished"
    );
  });

  test("finishes normally when the port closes after done", async () => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    port.emit({ type: "delta", data: "one" });
    port.emit({ type: "done" });
    port.drop();
    await flush();

    expect(state).toMatchObject({ status: "done", values: ["one"] });
  });

  test("keeps the background error when the port closes afterwards", async () => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    port.emit({ type: "error", error: "upstream failed" });
    port.drop();
    await flush();

    expect(state.status).toBe("rejected");
    expect(state.error.message).toBe("upstream failed");
  });

  // 背景把錯誤名稱一起送過來：閒置逾時要還原成 TimeoutError，上層才不會再用一般請求重送
  test("restores the error name sent by the background", async () => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    port.emit({
      type: "error",
      error: "Stream idle timeout",
      name: "TimeoutError",
    });
    await flush();

    expect(state.status).toBe("rejected");
    expect(state.error).toBeInstanceOf(Error);
    expect(state.error.name).toBe("TimeoutError");
    expect(state.error.message).toBe("Stream idle timeout");
  });

  // 分頁開著時擴充功能更新：舊背景不帶 name，照舊是一般的 Error
  test.each([
    ["no name", undefined, "Error"],
    ["a plain Error", "Error", "Error"],
    ["something that is not an error name", "constructor", "Error"],
    ["a non-string", { toString: () => "TimeoutError" }, "Error"],
    // 取消只能由前台自己發起，別人轉來的不能被當成取消
    ["AbortError", "AbortError", "Error"],
    ["TypeError", "TypeError", "TypeError"],
  ])("error message with %s", async (_label, name, expected) => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    port.emit({ type: "error", error: "upstream failed", name });
    await flush();

    expect(state.status).toBe("rejected");
    expect(state.error.name).toBe(expected);
    expect(state.error.message).toBe("upstream failed");
  });

  test("keeps the lastError message", async () => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    mockRuntime.lastError = {
      message: "Could not establish connection. Receiving end does not exist.",
    };
    port.drop();
    await flush();

    expect(state.status).toBe("rejected");
    expect(state.error.message).toBe(
      "Could not establish connection. Receiving end does not exist."
    );
  });

  // 擴充功能重新載入後，舊分頁的 runtime.id 會變成 undefined
  test("reports an invalidated extension context when runtime.id is gone", async () => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    delete mockRuntime.id;
    port.drop();
    await flush();

    expect(state.status).toBe("rejected");
    expect(state.error.message).toContain("Extension context invalidated");
  });

  // 失效的執行環境（例如 Firefox 的失效物件）連讀 runtime 都會丟錯；
  // 斷線監聽器不能因此丟錯，否則串流會永遠等下去
  test("still fails the stream when reading the runtime throws", async () => {
    const state = collect(requestStream(API_URL, {}, OPTS));
    await flush();
    mockRuntimeThrows = true;
    port.drop();
    await flush();

    expect(port.listenerErrors).toEqual([]);
    expect(state.status).toBe("rejected");
    expect(state.error.message).toBe("Extension context invalidated.");
  });

  test("does not turn a cancellation into a disconnect error", async () => {
    const controller = new AbortController();
    const state = collect(
      requestStream(API_URL, {}, { ...OPTS, signal: controller.signal })
    );
    await flush();
    controller.abort();
    port.drop();
    await flush();

    expect(state.status).toBe("rejected");
    expect(state.error.name).toBe("AbortError");
    expect(port.disconnect).toHaveBeenCalled();
  });
});

describe("pooled stream over a port", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test("frees its pool slot when the background disconnects", async () => {
    const poolOpts = {
      ...OPTS,
      usePool: true,
      fetchInterval: 0,
      fetchLimit: 1,
    };
    const state = collect(fetchStream(API_URL, {}, poolOpts));
    await advance(50);
    expect(mockRuntime.connect).toHaveBeenCalledTimes(1);

    const next = jest.fn(() => Promise.resolve("next"));
    getFetchPool(0, 1).push(next);
    await advance(50);
    expect(next).not.toHaveBeenCalled();

    port.drop();
    await advance(50);

    expect(state.status).toBe("rejected");
    expect(next).toHaveBeenCalledTimes(1);
  });
});
