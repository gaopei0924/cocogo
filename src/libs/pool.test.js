/**
 * 請求池（TaskPool）：並發上限、啟動間隔、失敗重試、取消與 clear()。
 * 每個測試都重新載入模組，拿到全新的單例請求池。
 */
jest.mock("./log", () => ({ kissLog: () => {} }));
jest.mock("../config", () => ({
  DEFAULT_FETCH_INTERVAL: 100,
  DEFAULT_FETCH_LIMIT: 10,
}));

const loadPool = () => {
  let poolModule;
  jest.isolateModules(() => {
    poolModule = require("./pool");
  });
  return poolModule;
};

const flush = async () => {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

// 一小段一小段往前推時間，每段之前和最後都讓 Promise 回呼跑完
const advance = async (ms, step = 50) => {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    await flush();
    jest.advanceTimersByTime(Math.min(step, ms - elapsed));
  }
  await flush();
};

// 記下 Promise 的結果，沒結束也不會卡住測試
const track = (promise) => {
  const state = { status: "pending", value: undefined, error: undefined };
  promise.then(
    (value) => Object.assign(state, { status: "resolved", value }),
    (error) => Object.assign(state, { status: "rejected", error })
  );
  return state;
};

// 和 createHttpError 一樣：message 是含狀態碼的 JSON
const httpError = (status, extra = {}) =>
  new Error(
    JSON.stringify({ url: "", status, statusText: "", response: "", ...extra })
  );

const abortError = () =>
  new DOMException("The operation was aborted.", "AbortError");

// 可以從外面決定何時結束的任務
const deferred = () => {
  const handle = {};
  handle.promise = new Promise((resolve, reject) => {
    handle.resolve = resolve;
    handle.reject = reject;
  });
  return handle;
};

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("TaskPool retries", () => {
  test("does not retry an AbortError", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const error = abortError();
    const fn = jest.fn(() => Promise.reject(error));

    const state = track(pool.push(fn));
    await advance(5000);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(state.status).toBe("rejected");
    expect(state.error).toBe(error);
  });

  test.each([400, 401, 402, 403, 404, 422])(
    "does not retry HTTP %i",
    async (status) => {
      const { getFetchPool } = loadPool();
      const pool = getFetchPool(0, 10);
      const error = httpError(status);
      const fn = jest.fn(() => Promise.reject(error));

      const state = track(pool.push(fn));
      await advance(5000);

      expect(fn).toHaveBeenCalledTimes(1);
      expect(state.status).toBe("rejected");
      expect(state.error).toBe(error);
    }
  );

  // 402：OpenRouter、DeepSeek 等餘額用完時回這個，再等也不會恢復
  test("rejects HTTP 402 (out of credit) right away, without waiting for a retry", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const error = httpError(402, {
      response: { error: { message: "Insufficient credits" } },
    });
    const fn = jest.fn(() => Promise.reject(error));

    const state = track(pool.push(fn));
    // 只讓排程啟動任務（間隔 0），不推進到重試間隔
    await advance(10, 10);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(state.status).toBe("rejected");
    expect(state.error).toBe(error);
    expect(jest.getTimerCount()).toBe(0);

    // 也不會讓整個請求池冷卻：下一個任務馬上就能開始
    const next = jest.fn(() => Promise.resolve("ok"));
    const nextState = track(pool.push(next));
    await advance(10, 10);
    expect(next).toHaveBeenCalledTimes(1);
    expect(nextState.status).toBe("resolved");
  });

  // 擴充功能重新載入或更新後，這個分頁的請求一定失敗：重送兩次只是晚兩秒才收工
  test("rejects a lost extension context right away, without retrying", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const error = new Error("Extension context invalidated.");
    const fn = jest.fn(() => Promise.reject(error));

    const state = track(pool.push(fn));
    await advance(10, 10);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(state.status).toBe("rejected");
    expect(state.error).toBe(error);
    expect(jest.getTimerCount()).toBe(0);

    await advance(5000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("retries HTTP 500 twice, one second apart, then rejects", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const error = httpError(500);
    const fn = jest.fn(() => Promise.reject(error));

    const state = track(pool.push(fn));
    await advance(10);
    expect(fn).toHaveBeenCalledTimes(1);

    await advance(970);
    expect(fn).toHaveBeenCalledTimes(1);

    await advance(120);
    expect(fn).toHaveBeenCalledTimes(2);

    await advance(1000);
    expect(fn).toHaveBeenCalledTimes(3);
    expect(state.status).toBe("rejected");
    expect(state.error).toBe(error);

    await advance(5000);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  test("still retries a network error", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest.fn(() => Promise.reject(new TypeError("Failed to fetch")));

    const state = track(pool.push(fn));
    await advance(3000);

    expect(fn).toHaveBeenCalledTimes(3);
    expect(state.status).toBe("rejected");
  });

  // AI 服務逾時：模型在時限內回不完，再送一次多半一樣，每一次卻都計費
  describe("retryOnTimeout: false", () => {
    const timeoutError = () =>
      new DOMException("signal timed out", "TimeoutError");

    test("rejects a timeout right away, without a retry", async () => {
      const { getFetchPool } = loadPool();
      const pool = getFetchPool(0, 10);
      const error = timeoutError();
      const fn = jest.fn(() => Promise.reject(error));

      const state = track(
        pool.push(fn, { input: "x" }, { retryOnTimeout: false })
      );
      await advance(10, 10);

      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith({ input: "x" });
      expect(state.status).toBe("rejected");
      expect(state.error).toBe(error);
      expect(jest.getTimerCount()).toBe(0);

      await advance(5000);
      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("recognises a timeout that came back through the background page", async () => {
      const { getFetchPool } = loadPool();
      const pool = getFetchPool(0, 10);
      // normalizeBgError 還原後是一般的 Error，只有名稱是 TimeoutError
      const error = Object.assign(new Error("signal timed out"), {
        name: "TimeoutError",
      });
      const fn = jest.fn(() => Promise.reject(error));

      const state = track(pool.push(fn, undefined, { retryOnTimeout: false }));
      await advance(5000);

      expect(fn).toHaveBeenCalledTimes(1);
      expect(state.error).toBe(error);
    });

    test("an unflagged task still retries a timeout twice", async () => {
      const { getFetchPool } = loadPool();
      const pool = getFetchPool(0, 10);
      const fn = jest.fn(() => Promise.reject(timeoutError()));

      const state = track(pool.push(fn));
      await advance(5000);

      expect(fn).toHaveBeenCalledTimes(3);
      expect(state.status).toBe("rejected");
    });

    test("other errors keep their retries", async () => {
      const { getFetchPool } = loadPool();
      const pool = getFetchPool(0, 10);
      const serverError = jest.fn(() => Promise.reject(httpError(500)));
      const network = jest.fn(() =>
        Promise.reject(new TypeError("Failed to fetch"))
      );

      pool
        .push(serverError, undefined, { retryOnTimeout: false })
        .catch(() => {});
      pool.push(network, undefined, { retryOnTimeout: false }).catch(() => {});
      await advance(5000);

      expect(serverError).toHaveBeenCalledTimes(3);
      expect(network).toHaveBeenCalledTimes(3);
    });

    test("a rate limit is still retried after its cooldown", async () => {
      const { getFetchPool } = loadPool();
      const pool = getFetchPool(0, 10);
      const fn = jest
        .fn()
        .mockRejectedValueOnce(httpError(429, { retryAfter: 1 }))
        .mockResolvedValueOnce("ok");

      const state = track(pool.push(fn, undefined, { retryOnTimeout: false }));
      await advance(1500);

      expect(fn).toHaveBeenCalledTimes(2);
      expect(state).toMatchObject({ status: "resolved", value: "ok" });
    });

    // 閘道逾時（504、Cloudflare 的 524）：代理先放棄了，模型多半還在跑、照樣計費，跟逾時一樣不重送
    test.each([504, 524])(
      "rejects a gateway timeout (%i) right away, without a retry",
      async (status) => {
        const { getFetchPool } = loadPool();
        const pool = getFetchPool(0, 10);
        const error = httpError(status);
        const fn = jest.fn(() => Promise.reject(error));

        const state = track(
          pool.push(fn, undefined, { retryOnTimeout: false })
        );
        await advance(5000);

        expect(fn).toHaveBeenCalledTimes(1);
        expect(state.status).toBe("rejected");
        expect(state.error).toBe(error);
      }
    );

    test.each([504, 524])(
      "an unflagged task still retries a gateway timeout (%i)",
      async (status) => {
        const { getFetchPool } = loadPool();
        const pool = getFetchPool(0, 10);
        const fn = jest.fn(() => Promise.reject(httpError(status)));

        pool.push(fn).catch(() => {});
        await advance(5000);

        expect(fn).toHaveBeenCalledTimes(3);
      }
    );
  });

  test("resolves when a retry succeeds", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest
      .fn()
      .mockRejectedValueOnce(httpError(502))
      .mockResolvedValueOnce("ok");

    const state = track(pool.push(fn));
    await advance(1500);

    expect(fn).toHaveBeenCalledTimes(2);
    expect(state).toMatchObject({ status: "resolved", value: "ok" });
  });

  test("runs a retried task before newer queued tasks", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 1);
    const calls = [];
    const slow = deferred();
    const first = jest.fn(() => {
      calls.push("first");
      return calls.length === 1
        ? Promise.reject(httpError(500))
        : Promise.resolve("first");
    });
    const second = jest.fn(() => {
      calls.push("second");
      return slow.promise;
    });
    const third = jest.fn(() => {
      calls.push("third");
      return Promise.resolve("third");
    });

    pool.push(first);
    await advance(10);
    pool.push(second);
    await advance(10);
    pool.push(third);
    // 第一個任務的重試在一秒後排回佇列最前面，那時第二個任務還佔著唯一的名額
    await advance(1500);
    slow.resolve("second");
    await advance(200);

    expect(calls).toEqual(["first", "second", "first", "third"]);
  });
});

describe("TaskPool limits", () => {
  test("starts at most `limit` tasks at once", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 2);
    const tasks = [deferred(), deferred(), deferred()];
    const fns = tasks.map((task) => jest.fn(() => task.promise));

    fns.forEach((fn) => pool.push(fn));
    await advance(100);

    expect(fns.map((fn) => fn.mock.calls.length)).toEqual([1, 1, 0]);

    tasks[0].resolve("done");
    await advance(100);
    expect(fns[2]).toHaveBeenCalledTimes(1);
  });

  test("spaces task starts by the interval", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(500, 10);
    const fns = [1, 2, 3].map(() => jest.fn(() => new Promise(() => {})));

    fns.forEach((fn) => pool.push(fn));
    await advance(10);
    expect(fns.filter((fn) => fn.mock.calls.length).length).toBe(1);

    await advance(500);
    expect(fns.filter((fn) => fn.mock.calls.length).length).toBe(2);

    await advance(500);
    expect(fns.filter((fn) => fn.mock.calls.length).length).toBe(3);
  });

  test("getFetchPool applies interval 0 and a new limit to an existing pool", async () => {
    const { getFetchPool } = loadPool();
    getFetchPool(100, 10);
    const pool = getFetchPool(0, 1);
    let running = 0;
    let maxRunning = 0;
    const tasks = [deferred(), deferred(), deferred()];
    const fns = tasks.map((task) =>
      jest.fn(() => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        return task.promise.finally(() => {
          running -= 1;
        });
      })
    );

    fns.forEach((fn) => pool.push(fn));
    await advance(300);
    for (const task of tasks) {
      task.resolve("done");
      await advance(50);
    }

    expect(fns.every((fn) => fn.mock.calls.length === 1)).toBe(true);
    expect(maxRunning).toBe(1);
  });

  test("update(0, n) removes the start spacing", async () => {
    const { getFetchPool, updateFetchPool } = loadPool();
    const pool = getFetchPool(1000, 10);
    updateFetchPool(0, 10);
    const fns = [1, 2, 3].map(() => jest.fn(() => new Promise(() => {})));

    fns.forEach((fn) => pool.push(fn));
    await advance(50);

    expect(fns.every((fn) => fn.mock.calls.length === 1)).toBe(true);
  });
});

describe("TaskPool cancellation", () => {
  test("clear() rejects queued tasks with an AbortError", async () => {
    const { getFetchPool, clearFetchPool } = loadPool();
    const pool = getFetchPool(0, 1);
    pool.push(() => new Promise(() => {}));
    const queued = jest.fn(() => Promise.resolve("late"));

    const state = track(pool.push(queued));
    await advance(10);
    clearFetchPool();
    await flush();

    expect(state.status).toBe("rejected");
    expect(state.error).toBeInstanceOf(Error);
    expect(state.error.name).toBe("AbortError");
    expect(state.error.message).toBe("The task pool was cleared.");

    await advance(5000);
    expect(queued).not.toHaveBeenCalled();
  });

  test("clear() during the retry wait rejects the task and stops the retry", async () => {
    const { getFetchPool, clearFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest.fn(() => Promise.reject(httpError(500)));

    const state = track(pool.push(fn));
    await advance(10);
    expect(fn).toHaveBeenCalledTimes(1);

    clearFetchPool();
    await flush();
    expect(state.status).toBe("rejected");
    expect(state.error.name).toBe("AbortError");

    await advance(5000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("does not retry a task that was running when the pool was cleared", async () => {
    const { getFetchPool, clearFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const running = deferred();
    const fn = jest.fn(() => running.promise);
    const error = httpError(500);

    const state = track(pool.push(fn));
    await advance(10);
    clearFetchPool();
    running.reject(error);
    await advance(5000);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(state.status).toBe("rejected");
    expect(state.error).toBe(error);
  });

  test("skips a queued task whose signal was aborted while it waited", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 1);
    const blocker = deferred();
    pool.push(() => blocker.promise);
    const controller = new AbortController();
    const fn = jest.fn(() => Promise.resolve("sent"));

    const state = track(pool.push(fn, { opts: { signal: controller.signal } }));
    await advance(10);
    controller.abort();
    blocker.resolve("done");
    await advance(100);

    expect(fn).not.toHaveBeenCalled();
    expect(state.status).toBe("rejected");
    expect(state.error.name).toBe("AbortError");
  });

  test("keeps working after clear()", async () => {
    const { getFetchPool, clearFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    clearFetchPool();
    const fn = jest.fn(() => Promise.resolve("ok"));

    const state = track(pool.push(fn));
    await advance(10);

    expect(state).toMatchObject({ status: "resolved", value: "ok" });
  });
});

// 服務商限流（429）或暫時過載（503、529）時，整個請求池一起冷卻，不要再連發
describe("TaskPool rate limit", () => {
  test("waits for Retry-After before retrying and holds other queued tasks", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const first = jest
      .fn()
      .mockRejectedValueOnce(httpError(429, { retryAfter: 5 }))
      .mockResolvedValueOnce("first");
    const second = jest.fn(() => Promise.resolve("second"));

    const firstState = track(pool.push(first));
    await advance(10);
    const secondState = track(pool.push(second));
    await advance(4900);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();

    await advance(200);
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(1);
    expect(firstState).toMatchObject({ status: "resolved", value: "first" });
    expect(secondState).toMatchObject({ status: "resolved", value: "second" });
  });

  test("backs off 2 s, 4 s and 8 s without Retry-After, then rejects", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const error = httpError(429);
    const fn = jest.fn(() => Promise.reject(error));

    const state = track(pool.push(fn));
    await advance(10);
    expect(fn).toHaveBeenCalledTimes(1);

    await advance(1900); // 約 1.9 秒
    expect(fn).toHaveBeenCalledTimes(1);
    await advance(200); // 約 2.1 秒
    expect(fn).toHaveBeenCalledTimes(2);

    await advance(3800); // 約 5.9 秒
    expect(fn).toHaveBeenCalledTimes(2);
    await advance(300); // 約 6.2 秒
    expect(fn).toHaveBeenCalledTimes(3);

    await advance(7700); // 約 13.9 秒
    expect(fn).toHaveBeenCalledTimes(3);
    await advance(400); // 約 14.3 秒
    expect(fn).toHaveBeenCalledTimes(4);
    expect(state.status).toBe("rejected");
    expect(state.error).toBe(error);

    await advance(20000);
    expect(fn).toHaveBeenCalledTimes(4);
  });

  // 最後一次也失敗時，請求池只再冷卻最後一段退避（8 秒），不能整池卡住 16 秒：
  // 錯誤圖示已經出現，讀者按重試或其他段落都還在等
  test("cools down at most 8 s after the final rate-limit failure", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest.fn(() => Promise.reject(httpError(429)));

    const state = track(pool.push(fn));
    await advance(14300);
    expect(fn).toHaveBeenCalledTimes(4);
    expect(state.status).toBe("rejected");

    const next = jest.fn(() => Promise.resolve("next"));
    pool.push(next);
    await advance(7500);
    expect(next).not.toHaveBeenCalled();

    await advance(500);
    expect(next).toHaveBeenCalledTimes(1);
  });

  // OpenAI 的額度用完（insufficient_quota）、帳號還沒付款（billing_not_active）也回 429，但等多久都不會恢復
  test.each([
    ["error.code", { code: "insufficient_quota" }],
    ["error.type", { type: "insufficient_quota" }],
    ["error.code (billing_not_active)", { code: "billing_not_active" }],
  ])(
    "does not retry or cool down when %s says the quota is used up",
    async (_, apiError) => {
      const { getFetchPool, noteRateLimit } = loadPool();
      const pool = getFetchPool(0, 10);
      const error = httpError(429, {
        response: {
          error: { message: "You exceeded your current quota", ...apiError },
        },
      });
      const fn = jest.fn(() => Promise.reject(error));
      const next = jest.fn(() => Promise.resolve("next"));

      const state = track(pool.push(fn));
      await advance(10);
      pool.push(next);
      await advance(50);

      expect(fn).toHaveBeenCalledTimes(1);
      expect(state.status).toBe("rejected");
      expect(state.error).toBe(error);
      expect(next).toHaveBeenCalledTimes(1);
      expect(noteRateLimit(error)).toBe(0);

      await advance(20000);
      expect(fn).toHaveBeenCalledTimes(1);
    }
  );

  test("still retries a 429 that is only a rate limit", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest
      .fn()
      .mockRejectedValueOnce(
        httpError(429, {
          response: { error: { code: "rate_limit_exceeded" } },
        })
      )
      .mockResolvedValueOnce("ok");

    const state = track(pool.push(fn));
    await advance(2200);

    expect(fn).toHaveBeenCalledTimes(2);
    expect(state).toMatchObject({ status: "resolved", value: "ok" });
  });

  test("never waits longer than 60 s", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest
      .fn()
      .mockRejectedValueOnce(httpError(429, { retryAfter: 3600 }))
      .mockResolvedValueOnce("ok");

    const state = track(pool.push(fn));
    await advance(10);
    await advance(59890, 500);
    expect(fn).toHaveBeenCalledTimes(1);

    await advance(600);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(state.status).toBe("resolved");
  });

  test("waits at least 1 s for Retry-After: 0", async () => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest
      .fn()
      .mockRejectedValueOnce(httpError(429, { retryAfter: 0 }))
      .mockResolvedValueOnce("ok");

    track(pool.push(fn));
    await advance(900);
    expect(fn).toHaveBeenCalledTimes(1);

    await advance(300);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  test.each([503, 529])("also cools down on HTTP %i", async (status) => {
    const { getFetchPool } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest
      .fn()
      .mockRejectedValueOnce(httpError(status))
      .mockResolvedValueOnce("ok");

    track(pool.push(fn));
    await advance(1500);
    expect(fn).toHaveBeenCalledTimes(1);

    await advance(700);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  test("noteRateLimit holds queued tasks until the cooldown ends", async () => {
    const { getFetchPool, noteRateLimit } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest.fn(() => Promise.resolve("ok"));

    expect(noteRateLimit(httpError(429, { retryAfter: 3 }))).toBe(3000);
    const state = track(pool.push(fn));
    await advance(2900);
    expect(fn).not.toHaveBeenCalled();

    await advance(200);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(state.status).toBe("resolved");
  });

  test.each([
    ["HTTP 500", httpError(500)],
    ["HTTP 401", httpError(401)],
    ["a network error", new TypeError("Failed to fetch")],
    ["an AbortError", abortError()],
  ])("noteRateLimit ignores %s", async (_, error) => {
    const { getFetchPool, noteRateLimit } = loadPool();
    const pool = getFetchPool(0, 10);
    const fn = jest.fn(() => Promise.resolve("ok"));

    expect(noteRateLimit(error)).toBe(0);
    pool.push(fn);
    await advance(10);

    expect(fn).toHaveBeenCalledTimes(1);
  });

  // 限流是服務商那端的狀態：關掉再打開翻譯（clear）也不提早解除冷卻
  test("clear() keeps the rate-limit cooldown", async () => {
    const { getFetchPool, clearFetchPool, noteRateLimit } = loadPool();
    const pool = getFetchPool(0, 10);
    noteRateLimit(httpError(429, { retryAfter: 5 }));
    clearFetchPool();
    const fn = jest.fn(() => Promise.resolve("ok"));

    pool.push(fn);
    await advance(4900);
    expect(fn).not.toHaveBeenCalled();

    await advance(200);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("noteRateLimit before the pool exists does nothing", () => {
    const { noteRateLimit } = loadPool();

    expect(noteRateLimit(httpError(429, { retryAfter: 3 }))).toBe(0);
  });
});
