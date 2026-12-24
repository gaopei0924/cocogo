let mockIsGm = false;
const { TextDecoder: UtilTextDecoder } = require("util");
const originalTextDecoder = global.TextDecoder || UtilTextDecoder;

jest.mock("webextension-polyfill", () => ({
  runtime: {
    connect: jest.fn(),
  },
}));

jest.mock("./client", () => ({
  isExt: false,
  get isGm() {
    return mockIsGm;
  },
}));

jest.mock("./browser", () => ({
  isBg: () => false,
}));

jest.mock("@streamparser/json", () => ({
  JSONParser: jest.fn(),
}));

jest.mock("./storage", () => ({
  getSettingWithDefault: jest.fn(() => Promise.resolve({ httpTimeout: 1000 })),
}));

import { fetchStreamNative, requestStream } from "./requestStream";

describe("fetchStreamNative", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockIsGm = false;
    global.TextDecoder = originalTextDecoder;
  });

  test("never attaches cookies, whatever the caller asks for", async () => {
    global.TextDecoder = originalTextDecoder;
    const reader = {
      read: jest.fn(() => Promise.resolve({ done: true })),
      cancel: jest.fn(() => Promise.resolve()),
    };
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, body: { getReader: () => reader } })
    );

    for (const init of [
      undefined,
      { method: "POST", credentials: "include" },
    ]) {
      await fetchStreamNative("https://example.test", init, 1000).next();
    }

    expect(global.fetch.mock.calls[0][1].credentials).toBe("omit");
    expect(global.fetch.mock.calls[1][1]).toMatchObject({
      method: "POST",
      credentials: "omit",
    });
  });

  test("cancels the reader when stream consumption stops early", async () => {
    global.TextDecoder = class {
      decode() {
        return "data: one\n\n";
      }
    };
    const cancel = jest.fn(() => Promise.resolve());
    const reader = {
      read: jest
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new Uint8Array([
            100, 97, 116, 97, 58, 32, 111, 110, 101, 10, 10,
          ]),
        })
        .mockResolvedValue(new Promise(() => {})),
      cancel,
    };
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        body: { getReader: () => reader },
      })
    );

    const iterator = fetchStreamNative("https://example.test", {}, 1000);
    await expect(iterator.next()).resolves.toEqual({
      value: "one",
      done: false,
    });
    await iterator.return();

    expect(cancel).toHaveBeenCalled();
  });

  // 串流失敗時要保留回應內容，才分辨得出是不是模型已停用
  test("includes the status and response body when the request fails", async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              message: "The model `gpt-4` does not exist",
              code: "model_not_found",
            },
          }),
          {
            status: 404,
            statusText: "Not Found",
            headers: { "Content-Type": "application/json" },
          }
        )
      )
    );

    const iterator = fetchStreamNative("https://example.test", {}, 1000);
    const error = await iterator.next().catch((err) => err);

    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(404);
    expect(JSON.parse(error.message)).toEqual(
      expect.objectContaining({
        status: 404,
        statusText: "Not Found",
        response: {
          error: {
            message: "The model `gpt-4` does not exist",
            code: "model_not_found",
          },
        },
      })
    );
  });
});

// 串流的逾時是「閒置逾時」：資料持續進來就不切斷，安靜太久（或一直等不到回應）才中止
describe("fetchStreamNative idle timeout", () => {
  const { TextEncoder: UtilTextEncoder } = require("util");
  const encoder = new UtilTextEncoder();
  const originalTimeout = AbortSignal.timeout;
  const HTTP_TIMEOUT = 30; // 秒
  const URL = "https://api.example.test/v1/chat/completions";

  const flush = async () => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  };

  const advance = async (ms, step = 500) => {
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
      await flush();
      jest.advanceTimersByTime(Math.min(step, ms - elapsed));
    }
    await flush();
  };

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

  const abortedError = () =>
    new DOMException("The operation was aborted.", "AbortError");

  // 每隔 intervalMs 送出一段 SSE，共 chunks 段；intervalMs 為 null 時一直不送。
  // 和瀏覽器一樣，請求被中止時 read() 會失敗
  const createReader = (signal, { chunks, intervalMs }) => {
    let sent = 0;
    return {
      read: jest.fn(
        () =>
          new Promise((resolve, reject) => {
            if (signal?.aborted) {
              reject(abortedError());
              return;
            }
            let timer;
            const onAbort = () => {
              clearTimeout(timer);
              reject(abortedError());
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            if (intervalMs === null) return;
            timer = setTimeout(() => {
              signal?.removeEventListener("abort", onAbort);
              if (sent >= chunks) {
                resolve({ done: true, value: undefined });
                return;
              }
              sent += 1;
              resolve({
                done: false,
                value: encoder.encode(`data: ${sent}\n\n`),
              });
            }, intervalMs);
          })
      ),
      cancel: jest.fn(() => Promise.resolve()),
    };
  };

  let fetchSignal;
  let reader;

  const mockStreamingFetch = (readerOptions) => {
    global.fetch = jest.fn((_, init) => {
      fetchSignal = init.signal;
      reader = createReader(init.signal, readerOptions);
      return Promise.resolve({ ok: true, body: { getReader: () => reader } });
    });
  };

  beforeEach(() => {
    jest.useFakeTimers();
    global.TextDecoder = UtilTextDecoder;
    fetchSignal = undefined;
    reader = undefined;
    // 測試環境沒有 AbortSignal.timeout；照瀏覽器的行為補上，才看得出整段逾時的問題
    AbortSignal.timeout = (ms) => {
      const controller = new AbortController();
      setTimeout(
        () =>
          controller.abort(
            new DOMException("signal timed out", "TimeoutError")
          ),
        ms
      );
      return controller.signal;
    };
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    global.TextDecoder = originalTextDecoder;
    if (originalTimeout) {
      AbortSignal.timeout = originalTimeout;
    } else {
      delete AbortSignal.timeout;
    }
  });

  test("keeps a stream that sends data every 5 s for 60 s", async () => {
    mockStreamingFetch({ chunks: 12, intervalMs: 5000 });

    const state = collect(
      fetchStreamNative(URL, {}, { httpTimeout: HTTP_TIMEOUT })
    );
    await advance(70000);

    expect(state.status).toBe("done");
    expect(state.values).toHaveLength(12);
    expect(fetchSignal.aborted).toBe(false);
  });

  test("fails with TimeoutError when the stream goes silent", async () => {
    mockStreamingFetch({ chunks: 0, intervalMs: null });

    const state = collect(
      fetchStreamNative(URL, {}, { httpTimeout: HTTP_TIMEOUT })
    );
    await advance(29000);
    expect(state.status).toBe("pending");

    await advance(1500);
    expect(state.status).toBe("rejected");
    expect(state.error.name).toBe("TimeoutError");
    expect(reader.cancel).toHaveBeenCalled();
  });

  test("fails with TimeoutError when the response never arrives", async () => {
    global.fetch = jest.fn(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(abortedError()), {
            once: true,
          });
        })
    );

    const state = collect(
      fetchStreamNative(URL, {}, { httpTimeout: HTTP_TIMEOUT })
    );
    await advance(29000);
    expect(state.status).toBe("pending");

    await advance(1500);
    expect(state.status).toBe("rejected");
    expect(state.error.name).toBe("TimeoutError");
  });

  // 背景會略過 AbortError（當成使用者取消），所以取消時不能變成 TimeoutError
  test("still reports a cancellation as AbortError", async () => {
    mockStreamingFetch({ chunks: 0, intervalMs: null });
    const controller = new AbortController();

    const state = collect(
      fetchStreamNative(
        URL,
        {},
        { httpTimeout: HTTP_TIMEOUT, signal: controller.signal }
      )
    );
    await advance(1000);
    controller.abort();
    await advance(1000);

    expect(state.status).toBe("rejected");
    expect(state.error.name).toBe("AbortError");
    expect(jest.getTimerCount()).toBe(0);
  });

  test("leaves no timer behind after a normal end", async () => {
    mockStreamingFetch({ chunks: 2, intervalMs: 1000 });

    const state = collect(
      fetchStreamNative(URL, {}, { httpTimeout: HTTP_TIMEOUT })
    );
    await advance(5000);

    expect(state).toMatchObject({ status: "done", values: ["1", "2"] });
    expect(jest.getTimerCount()).toBe(0);
  });

  test("leaves no timer behind when the consumer stops early", async () => {
    mockStreamingFetch({ chunks: 5, intervalMs: 1000 });

    const iterator = fetchStreamNative(URL, {}, { httpTimeout: HTTP_TIMEOUT });
    const first = iterator.next();
    await advance(1500);
    await expect(first).resolves.toEqual({ value: "1", done: false });
    await iterator.return();

    expect(reader.cancel).toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("leaves no timer behind after an HTTP error", async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve(new Response("busy", { status: 503 }))
    );

    const state = collect(
      fetchStreamNative(URL, {}, { httpTimeout: HTTP_TIMEOUT })
    );
    await advance(500);

    expect(state.status).toBe("rejected");
    expect(state.error.status).toBe(503);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe("fetchStreamNative error redaction", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // Gemini 舊版網址把金鑰放在 ?key=，錯誤訊息不能帶出網址查詢字串或回顯的金鑰
  test("keeps the Gemini key out of the stream error", async () => {
    const key = "AIzaSyD-FAKE-STREAM-KEY-0123456789";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?key=${key}&alt=sse`;
    const response = new Response(
      JSON.stringify({
        error: { code: 400, message: `API key ${key} not valid.` },
      }),
      {
        status: 400,
        statusText: "Bad Request",
        headers: { "Content-Type": "application/json" },
      }
    );
    Object.defineProperty(response, "url", { value: url });
    global.fetch = jest.fn(() => Promise.resolve(response));

    const iterator = fetchStreamNative(
      url,
      { headers: { "x-goog-api-key": key } },
      1000
    );
    const error = await iterator.next().catch((err) => err);

    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(400);
    expect(error.message).not.toContain(key);
    expect(JSON.parse(error.message)).toEqual(
      expect.objectContaining({
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent",
        status: 400,
      })
    );
  });
});

describe("requestStream in userscript", () => {
  let requestDetails;
  let abort;

  const waitForRequestDetails = async () => {
    for (let i = 0; i < 5 && !requestDetails; i += 1) {
      await Promise.resolve();
    }
    expect(requestDetails).toBeTruthy();
  };

  beforeEach(() => {
    mockIsGm = true;
    abort = jest.fn();
    requestDetails = null;
    global.GM = {
      xmlHttpRequest: jest.fn((details) => {
        requestDetails = details;
        return { abort };
      }),
    };
  });

  afterEach(() => {
    mockIsGm = false;
    delete global.GM;
    global.TextDecoder = originalTextDecoder;
    jest.restoreAllMocks();
  });

  test("uses readable stream response when getReader is available", async () => {
    global.TextDecoder = class {
      decode() {
        return "data: one\n\n";
      }
    };
    const reader = {
      read: jest
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new Uint8Array([100]),
        })
        .mockResolvedValueOnce({ done: true }),
    };

    const iterator = requestStream("https://example.test/stream", {});
    const first = iterator.next();
    await waitForRequestDetails();

    requestDetails.onloadstart({
      response: {
        getReader: () => reader,
      },
    });

    await expect(first).resolves.toEqual({ value: "one", done: false });
    await expect(iterator.next()).resolves.toEqual({
      value: undefined,
      done: true,
    });
    expect(reader.read).toHaveBeenCalledTimes(2);
  });

  test("uses onprogress responseText when readable stream is unavailable", async () => {
    const iterator = requestStream("https://example.test/stream", {});
    const first = iterator.next();
    await waitForRequestDetails();

    requestDetails.onloadstart({});
    requestDetails.onprogress({ responseText: "data: one\n\n" });

    await expect(first).resolves.toEqual({ value: "one", done: false });

    const second = iterator.next();
    requestDetails.onprogress({
      responseText: "data: one\n\ndata: two\n\n",
    });

    await expect(second).resolves.toEqual({ value: "two", done: false });

    const done = iterator.next();
    requestDetails.onload({
      responseText: "data: one\n\ndata: two\n\n",
    });

    await expect(done).resolves.toEqual({ value: undefined, done: true });
  });

  test("falls back to responseText when Firefox blocks a TypedArray over Xrays", async () => {
    let decoderCount = 0;
    global.TextDecoder = class {
      constructor() {
        this.isStreamDecoder = decoderCount++ === 1;
      }

      decode() {
        if (this.isStreamDecoder) {
          throw new Error(
            "Accessing TypedArray data over Xrays is slow, and forbidden in order to encourage performant code."
          );
        }
        return "";
      }
    };
    const cancel = jest.fn(() => Promise.resolve());
    const reader = {
      read: jest.fn().mockResolvedValueOnce({
        done: false,
        value: new Uint8Array([100]),
      }),
      cancel,
    };

    const iterator = requestStream("https://example.test/stream", {});
    const first = iterator.next();
    await waitForRequestDetails();

    await requestDetails.onloadstart({
      response: { getReader: () => reader },
    });
    requestDetails.onprogress({ responseText: "data: one\n\n" });

    await expect(first).resolves.toEqual({ value: "one", done: false });

    const second = iterator.next();
    requestDetails.onprogress({
      responseText: "data: one\n\ndata: two\n\n",
    });
    await expect(second).resolves.toEqual({ value: "two", done: false });

    const done = iterator.next();
    requestDetails.onload({
      responseText: "data: one\n\ndata: two\n\n",
    });
    await expect(done).resolves.toEqual({ value: undefined, done: true });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test("preserves the Xray error when responseText fallback is unavailable", async () => {
    let decoderCount = 0;
    global.TextDecoder = class {
      constructor() {
        this.isStreamDecoder = decoderCount++ === 1;
      }

      decode() {
        if (this.isStreamDecoder) {
          throw new Error("Accessing TypedArray data over Xrays is forbidden");
        }
        return "";
      }
    };
    const reader = {
      read: jest.fn().mockResolvedValueOnce({
        done: false,
        value: new Uint8Array([100]),
      }),
      cancel: jest.fn(() => Promise.resolve()),
    };

    const iterator = requestStream("https://example.test/stream", {});
    const first = iterator.next();
    await waitForRequestDetails();

    await requestDetails.onloadstart({
      response: { getReader: () => reader },
    });
    requestDetails.onload({});

    await expect(first).rejects.toThrow(
      "Accessing TypedArray data over Xrays is forbidden"
    );
  });

  test("does not hide non-Xray readable stream errors", async () => {
    const reader = {
      read: jest.fn().mockRejectedValueOnce(new Error("stream read failed")),
    };

    const iterator = requestStream("https://example.test/stream", {});
    const first = iterator.next();
    await waitForRequestDetails();

    await requestDetails.onloadstart({
      response: { getReader: () => reader },
    });

    await expect(first).rejects.toThrow("stream read failed");
  });

  test("converts second-based timeout values before passing them to GM", async () => {
    const iterator = requestStream(
      "https://example.test/stream",
      {},
      { httpTimeout: 30 }
    );
    const first = iterator.next();
    await waitForRequestDetails();

    expect(requestDetails.timeout).toBe(30000);

    requestDetails.onprogress({ responseText: "data: one\n\n" });
    await expect(first).resolves.toEqual({ value: "one", done: false });
    await iterator.return();
  });

  test("does not duplicate cumulative responseText chunks", async () => {
    const iterator = requestStream("https://example.test/stream", {});
    const first = iterator.next();
    await waitForRequestDetails();

    requestDetails.onprogress({ responseText: "data: one\n\n" });
    await expect(first).resolves.toEqual({ value: "one", done: false });

    const second = iterator.next();
    requestDetails.onprogress({
      responseText: "data: one\n\ndata: two\n\n",
    });
    await expect(second).resolves.toEqual({ value: "two", done: false });

    const done = iterator.next();
    requestDetails.onload({
      responseText: "data: one\n\ndata: two\n\n",
    });
    await expect(done).resolves.toEqual({ value: undefined, done: true });
  });

  test("decodes UTF-8 byte-string responseText from GM progress", async () => {
    const iterator = requestStream("https://example.test/stream", {});
    const first = iterator.next();
    await waitForRequestDetails();

    const data = 'data: {"choices":[{"delta":{"content":"ä½ å¥½"}}]}\n\n';
    const partialDataEnd = 'data: {"choices":[{"delta":{"content":"ä½'.length;
    requestDetails.onprogress({
      responseText: data.slice(0, partialDataEnd),
    });
    requestDetails.onprogress({ responseText: data });

    await expect(first).resolves.toEqual({
      value: '{"choices":[{"delta":{"content":"你好"}}]}',
      done: false,
    });

    const done = iterator.next();
    requestDetails.onload({ responseText: data });
    await expect(done).resolves.toEqual({ value: undefined, done: true });
  });

  test("throws readable error when no stream or progress text is available", async () => {
    const iterator = requestStream("https://example.test/stream", {});
    const first = iterator.next();
    await waitForRequestDetails();

    requestDetails.onloadstart({});
    requestDetails.onload({});

    await expect(first).rejects.toThrow("GM stream response is not readable.");
  });
});
