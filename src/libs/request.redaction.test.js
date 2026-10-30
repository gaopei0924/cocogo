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
