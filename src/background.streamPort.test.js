/**
 * 背景頁替內容腳本代發串流請求（Port）：出錯時要把錯誤名稱一起送回去。
 * Port 只能傳純資料，只送 message 的話閒置逾時（TimeoutError）到了前台會變成一般的 Error，
 * 上層分不出來，就會改用一般請求把整批再送一次（見 apis/trans.js 的 isStreamTimeoutBeforeOutput）。
 */
import { MSG_FETCH, PORT_STREAM_FETCH } from "./config";
import { fetchHandle, fetchStreamNative } from "./libs/fetch";

const mockListeners = {};

jest.mock("webextension-polyfill", () => {
  const listen = (name) => ({
    addListener: (cb) => {
      mockListeners[name] = cb;
    },
  });
  return {
    runtime: {
      openOptionsPage: jest.fn(),
      getURL: (path) => `chrome-extension://cocogo/${path}`,
      onInstalled: listen("onInstalled"),
      onStartup: listen("onStartup"),
      onMessage: listen("onMessage"),
      onConnect: listen("onConnect"),
    },
    scripting: { executeScript: jest.fn(), insertCSS: jest.fn() },
    tabs: { create: jest.fn(), insertCSS: jest.fn(), sendMessage: jest.fn() },
    action: { setIcon: jest.fn() },
  };
});

jest.mock("./views/Options/apiKeyOnboarding", () => ({
  markApiKeyNoticePending: jest.fn(),
}));
jest.mock("./libs/storage", () => ({
  getSettingWithDefault: jest.fn(),
  tryInitDefaultData: jest.fn(),
  runDataMigration: jest.fn(),
  migrateStoredTransApis: jest.fn(),
}));
jest.mock("./libs/sync", () => ({
  trySyncSettingAndRules: jest.fn(),
  trySyncRules: jest.fn(),
  syncData: jest.fn(),
}));
jest.mock("./libs/fetch", () => ({
  fetchHandle: jest.fn(),
  fetchStreamNative: jest.fn(),
}));
jest.mock("./libs/cache", () => ({
  tryClearCaches: jest.fn(),
  getHttpCache: jest.fn(),
  putHttpCache: jest.fn(),
}));
jest.mock("./libs/msg", () => ({
  sendTabMsg: jest.fn(),
  getCurTabId: jest.fn(),
  toBgMessageError: jest.requireActual("./libs/msg").toBgMessageError,
}));
jest.mock("./libs/subRules", () => ({ trySyncAllSubRules: jest.fn() }));
jest.mock("./libs/rules", () => ({ saveRule: jest.fn() }));
jest.mock("./libs/injector", () => ({ injectInternalCss: jest.fn() }));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const flush = async () => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

// 假的 Port：記下背景送出的訊息，start() 模擬內容腳本要求開始串流
const connectPort = () => {
  const messageListeners = [];
  const port = {
    name: PORT_STREAM_FETCH,
    sent: [],
    postMessage: (message) => port.sent.push(message),
    onMessage: { addListener: (listener) => messageListeners.push(listener) },
    onDisconnect: { addListener: () => {}, removeListener: () => {} },
    start: () =>
      messageListeners.forEach((listener) =>
        listener({
          action: "start",
          args: {
            input: "https://api.example.test/v1/chat/completions",
            init: {},
            opts: { httpTimeout: 30 },
          },
        })
      ),
  };
  mockListeners.onConnect(port);
  return port;
};

async function* streamOf(chunks, error) {
  for (const chunk of chunks) {
    yield chunk;
  }
  if (error) {
    throw error;
  }
}

beforeAll(() => {
  require("./background");
});

afterEach(() => {
  jest.clearAllMocks();
});

describe("stream fetch over a port", () => {
  test("forwards deltas and the end of the stream", async () => {
    fetchStreamNative.mockReturnValueOnce(streamOf(["one", "two"]));

    const port = connectPort();
    port.start();
    await flush();

    expect(port.sent).toEqual([
      { type: "delta", data: "one" },
      { type: "delta", data: "two" },
      { type: "done" },
    ]);
  });

  test("sends the error name along with the message", async () => {
    fetchStreamNative.mockReturnValueOnce(
      streamOf([], new DOMException("Stream idle timeout", "TimeoutError"))
    );

    const port = connectPort();
    port.start();
    await flush();

    expect(port.sent).toEqual([
      { type: "error", error: "Stream idle timeout", name: "TimeoutError" },
    ]);
  });

  test("keeps the deltas that arrived before the error", async () => {
    fetchStreamNative.mockReturnValueOnce(
      streamOf(["one"], new TypeError("network error"))
    );

    const port = connectPort();
    port.start();
    await flush();

    expect(port.sent).toEqual([
      { type: "delta", data: "one" },
      { type: "error", error: "network error", name: "TypeError" },
    ]);
  });

  // 取消是前台自己斷開 Port 造成的，不必再回報
  test("does not report a cancellation", async () => {
    fetchStreamNative.mockReturnValueOnce(
      streamOf([], new DOMException("The operation was aborted.", "AbortError"))
    );

    const port = connectPort();
    port.start();
    await flush();

    expect(port.sent).toEqual([]);
  });
});

// 一般（非串流）請求走 runtime.onMessage。Chrome 原生的訊息通道只帶得回「原生 Error」的訊息：
// 逾時丟出的 DOMException 不換成 Error 的話，前台只會收到
// "A runtime.onMessage listener's promise rejected without an Error"，請求池認不出逾時、照樣重試
describe("fetch over runtime messages", () => {
  const send = (args = { input: "https://api.example.test/v1" }) =>
    mockListeners.onMessage({ action: MSG_FETCH, args }, {});

  test("returns the response of the fetch handler", async () => {
    fetchHandle.mockResolvedValueOnce({ ok: 1 });

    await expect(send()).resolves.toEqual({ ok: 1 });
    expect(fetchHandle).toHaveBeenCalledWith({
      input: "https://api.example.test/v1",
    });
  });

  test("a timeout is rejected as a native Error that keeps the name", async () => {
    fetchHandle.mockRejectedValueOnce(
      new DOMException("The operation timed out.", "TimeoutError")
    );

    const error = await send().catch((err) => err);

    expect(Object.prototype.toString.call(error)).toBe("[object Error]");
    expect(error.name).toBe("TimeoutError");
    expect(error.message).toBe("The operation timed out.");
  });

  test("HTTP errors are passed on unchanged", async () => {
    const httpError = new Error('{"status":429,"response":"slow down"}');
    fetchHandle.mockRejectedValueOnce(httpError);

    await expect(send()).rejects.toBe(httpError);
  });
});
