/**
 * 安全回歸測試：fetchHandle 要把發出的請求交給 parseResponse，
 * 失敗回應回顯的金鑰才會在建立錯誤時被遮掉（background 代發的請求都走這裡）。
 */
jest.mock("./storage", () => ({
  getSettingWithDefault: jest.fn(() => Promise.resolve({ httpTimeout: 1000 })),
}));

jest.mock("../config", () => ({
  CLIENT_EXTS: [],
  CLIENT_FIREFOX: "firefox",
  CLIENT_USERSCRIPT: "userscript",
  CLIENT_WEB: "web",
  DEFAULT_HTTP_TIMEOUT: 30,
  MSG_FETCH: "kiss_fetch",
}));

jest.mock("./log", () => ({
  kissLog: jest.fn(),
}));

import { fetchHandle } from "./request";

describe("fetchHandle error redaction", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test("keeps a bearer key echoed by a 401 out of the error", async () => {
    const key = "sk-ant-FAKE-ECHOED-KEY-0123456789";
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: { type: "authentication_error", message: `bad key ${key}` },
          }),
          {
            status: 401,
            statusText: "Unauthorized",
            headers: { "Content-Type": "application/json" },
          }
        )
      )
    );

    const error = await fetchHandle({
      input: "https://api.example.test/v1/messages",
      init: { method: "POST", headers: { "x-api-key": key } },
      opts: { httpTimeout: 1000 },
    }).catch((err) => err);

    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(401);
    expect(error.message).not.toContain(key);
    expect(JSON.parse(error.message).response.error.message).toBe(
      "bad key [REDACTED]"
    );
  });
});

// 油猴腳本沒有 background：fetchPatcher 用 GM.xmlHttpRequest 的結果自己組 Response，
// 這種 Response 的 url 是空字串，金鑰只能靠請求本身找出來
describe("fetchHandle error redaction in the userscript build", () => {
  const loadGmRequest = () => {
    jest.resetModules();
    jest.doMock("./client", () => ({ isExt: false, isGm: true }));
    jest.doMock("./storage", () => ({
      getSettingWithDefault: jest.fn(() =>
        Promise.resolve({ httpTimeout: 1000 })
      ),
    }));
    jest.doMock("../config", () => ({
      DEFAULT_HTTP_TIMEOUT: 30,
      MSG_FETCH: "kiss_fetch",
    }));
    jest.doMock("./log", () => ({ kissLog: jest.fn() }));
    return require("./request");
  };

  afterEach(() => {
    delete global.GM;
  });

  test("keeps a key echoed by a GM 401 out of the error", async () => {
    const key = "sk-FAKE-GM-ECHOED-KEY-0123456789";
    global.GM = {
      xmlHttpRequest: jest.fn((details) => {
        details.onload({
          status: 401,
          statusText: "Unauthorized",
          responseHeaders: "content-type: application/json\r\n",
          response: JSON.stringify({ error: { message: `bad key ${key}` } }),
          finalUrl: `${details.url}?echo=${key}`,
        });
        return { abort: jest.fn() };
      }),
    };
    const { fetchHandle: gmFetchHandle } = loadGmRequest();

    const error = await gmFetchHandle({
      input: "https://api.example.test/v1/chat/completions",
      init: { method: "POST", headers: { Authorization: `Bearer ${key}` } },
      opts: { httpTimeout: 1000 },
    }).catch((err) => err);

    expect(global.GM.xmlHttpRequest).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(401);
    expect(error.message).not.toContain(key);
    expect(JSON.parse(error.message)).toEqual({
      url: "",
      status: 401,
      statusText: "Unauthorized",
      response: { error: { message: "bad key [REDACTED]" } },
    });
  });

  test("passes the raw GM error event through unchanged", async () => {
    const event = { error: "x", status: 0, finalUrl: "https://g.test/?k=1" };
    global.GM = {
      xmlHttpRequest: jest.fn((details) => {
        details.onerror(event);
        return { abort: jest.fn() };
      }),
    };
    const { fetchHandle: gmFetchHandle } = loadGmRequest();

    await expect(
      gmFetchHandle({
        input: "https://g.test/",
        init: {},
        opts: { httpTimeout: 1000 },
      })
    ).rejects.toBe(event);
  });
});
