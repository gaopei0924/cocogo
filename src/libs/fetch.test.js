/**
 * fetch.js 的請求池接線：進池的串流任務在開始前被 clear() 時，消費端不能一直等；
 * 串流遇到限流時，請求池要先冷卻，非串流的重送才不會馬上又打一次。
 */
jest.mock("./log", () => ({ kissLog: () => {} }));
jest.mock("../config", () => ({
  DEFAULT_FETCH_INTERVAL: 100,
  DEFAULT_FETCH_LIMIT: 10,
}));
jest.mock("./cache", () => ({
  getHttpCachePolyfill: () => Promise.resolve(null),
}));
jest.mock("./requestStream", () => ({
  fetchStreamNative: () => {},
  requestStream: (...args) => mockRequestStream(...args),
}));
jest.mock("./request", () => ({
  fetchGM: () => {},
  fetchPatcher: () => {},
  fetchHandle: () => {},
  fnPolyfill: (...args) => mockFnPolyfill(...args),
  mergeAbortSignals: (signals) => signals.filter(Boolean).pop(),
}));

let mockRequestStream;
let mockFnPolyfill;

const API_URL = "https://api.example.test/v1/chat/completions";
const POOL_OPTS = { usePool: true, fetchInterval: 0, fetchLimit: 1 };

const load = () => {
  let modules;
  jest.isolateModules(() => {
    modules = { ...require("./pool"), ...require("./fetch") };
  });
  return modules;
};

const flush = async () => {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const advance = async (ms, step = 50) => {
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

const track = (promise) => {
  const state = { status: "pending", value: undefined, error: undefined };
  promise.then(
    (value) => Object.assign(state, { status: "resolved", value }),
    (error) => Object.assign(state, { status: "rejected", error })
  );
  return state;
};

async function* streamOf(chunks, error) {
  for (const chunk of chunks) {
    yield chunk;
  }
  if (error) {
    throw error;
  }
}

const httpError = (status, extra = {}) =>
  new Error(
    JSON.stringify({ url: "", status, statusText: "", response: "", ...extra })
  );

beforeEach(() => {
  jest.useFakeTimers();
  mockRequestStream = jest.fn(() => streamOf(["one"]));
  mockFnPolyfill = jest.fn(() => Promise.resolve({ ok: true }));
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("fetchStream through the pool", () => {
  test("streams the chunks of a pooled request", async () => {
    const { fetchStream } = load();

    const state = collect(fetchStream(API_URL, {}, POOL_OPTS));
    await advance(100);

    expect(state).toMatchObject({ status: "done", values: ["one"] });
  });

  test("rejects the consumer when the pool is cleared before the stream starts", async () => {
    const { fetchStream, getFetchPool, clearFetchPool } = load();
    // 唯一的名額被佔住，串流任務只能排隊
    getFetchPool(0, 1).push(() => new Promise(() => {}));
    await advance(10);

    const state = collect(fetchStream(API_URL, {}, POOL_OPTS));
    await advance(10);
    clearFetchPool();
    await advance(10);

    expect(mockRequestStream).not.toHaveBeenCalled();
    expect(state.status).toBe("rejected");
    expect(state.error.name).toBe("AbortError");
  });
});

// 串流任務自己接住錯誤，請求池看不到串流的 429；fetch.js 要替它記下冷卻
describe("rate limit on a pooled stream", () => {
  // 和 trans.js 一樣：串流失敗就改用非串流重送
  const streamThenFallback = (fetchStream, fetchData) =>
    track(
      (async () => {
        try {
          for await (const chunk of fetchStream(API_URL, {}, POOL_OPTS)) {
            return chunk;
          }
        } catch {
          return fetchData(API_URL, {}, POOL_OPTS);
        }
        return null;
      })()
    );

  test("the non-stream fallback waits for the Retry-After cooldown", async () => {
    mockRequestStream = jest.fn(() =>
      streamOf([], httpError(429, { retryAfter: 3 }))
    );
    const { fetchStream, fetchData } = load();

    const state = streamThenFallback(fetchStream, fetchData);
    await advance(2900);
    expect(mockRequestStream).toHaveBeenCalledTimes(1);
    expect(mockFnPolyfill).not.toHaveBeenCalled();

    await advance(300);
    expect(mockFnPolyfill).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({ status: "resolved", value: { ok: true } });
  });

  test("the fallback after an ordinary stream error starts right away", async () => {
    mockRequestStream = jest.fn(() => streamOf([], httpError(500)));
    const { fetchStream, fetchData } = load();

    streamThenFallback(fetchStream, fetchData);
    await advance(100);

    expect(mockFnPolyfill).toHaveBeenCalledTimes(1);
  });
});
