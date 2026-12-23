/**
 * 哪些翻譯失敗算「暫時性」（整頁翻譯會自動補翻一次，見 translator.js 的 #autoRetryFailedGroups）。
 * 判斷錯了的代價不對稱：把金鑰錯誤、額度用完當成暫時性會在讀者沒操作時多送付費請求，
 * 所以認不出來的錯誤一律不算。
 */
import { isTransientTranslateError } from "./pageErrorText";
import {
  MISSING_API_KEY_ERROR,
  MODEL_UNAVAILABLE_ERROR,
  createMissingTranslationError,
} from "./httpError";
import { createMissingServiceError } from "./missingService";
import { CONTEXT_INVALIDATED_MESSAGE } from "./extContext";
import {
  OPT_TRANS_CLAUDE,
  OPT_TRANS_DEEPL,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GOOGLE,
  OPT_TRANS_OPENAI,
} from "../config";

const httpError = (status, response = { error: { message: "nope" } }) =>
  new Error(JSON.stringify({ url: "", status, statusText: "", response }));

describe("isTransientTranslateError", () => {
  test.each([
    ["timeout", new DOMException("The operation timed out.", "TimeoutError")],
    [
      "stream idle timeout",
      new DOMException("Stream idle timeout", "TimeoutError"),
    ],
    ["Chrome network error", new TypeError("Failed to fetch")],
    [
      "Firefox network error",
      new TypeError("NetworkError when attempting to fetch resource."),
    ],
    ["Safari network error", new TypeError("Load failed")],
    ["network error as a plain string", "TypeError: Failed to fetch"],
    ["HTTP 500", httpError(500)],
    ["HTTP 502", httpError(502)],
    ["HTTP 503", httpError(503)],
    ["HTTP 529 (Anthropic overloaded)", httpError(529)],
    ["HTTP 429 rate limit", httpError(429)],
    [
      "HTTP 429 with a rate-limit code",
      httpError(429, { error: { code: "rate_limit_exceeded" } }),
    ],
    ["legacy stream error text", new Error("HTTP error! status: 502")],
  ])("%s is transient", (_label, error) => {
    expect(isTransientTranslateError(error)).toBe(true);
  });

  test.each([
    ["HTTP 400", httpError(400)],
    ["HTTP 401", httpError(401)],
    ["HTTP 402", httpError(402)],
    ["HTTP 403", httpError(403)],
    ["HTTP 404", httpError(404)],
    ["HTTP 422", httpError(422)],
    [
      "HTTP 429, quota used up (code)",
      httpError(429, { error: { code: "insufficient_quota" } }),
    ],
    [
      "HTTP 429, quota used up (type)",
      httpError(429, { error: { type: "insufficient_quota" } }),
    ],
    [
      "HTTP 429, account not active",
      httpError(429, { error: { code: "billing_not_active" } }),
    ],
    [
      "missing API key",
      Object.assign(new Error("no key"), { name: MISSING_API_KEY_ERROR }),
    ],
    [
      "retired model",
      Object.assign(new Error("Model x has been retired"), {
        name: MODEL_UNAVAILABLE_ERROR,
      }),
    ],
    ["extension context invalidated", new Error(CONTEXT_INVALIDATED_MESSAGE)],
    [
      "wrapped context invalidated",
      new Error(
        `Failed to connect to background: ${CONTEXT_INVALIDATED_MESSAGE}`
      ),
    ],
    [
      "cancelled request",
      new DOMException("The operation was aborted.", "AbortError"),
    ],
    ["missing item in a batch", new Error("No response for item at index 2")],
    // 選的服務已經不在清單裡（設定頁那條線）：重送也一樣找不到，等讀者重新選服務
    ["selected service no longer exists", createMissingServiceError()],
    // 模型漏段、補翻過一次還是沒有（請求那條線）：自動再送多半一樣漏，留給讀者按重試
    [
      "missing translation after the top-up",
      createMissingTranslationError("No response for item at index 2"),
    ],
    [
      "in-band quota message without a status",
      new Error("You exceeded your current quota, please check your plan."),
    ],
    ["empty error", new Error("")],
    ["null", null],
    ["undefined", undefined],
    ["an event object", { type: "error" }],
  ])("%s is not transient", (_label, error) => {
    expect(isTransientTranslateError(error)).toBe(false);
  });

  describe("with the service type", () => {
    const timeout = () =>
      new DOMException("The operation timed out.", "TimeoutError");

    // AI 服務逾時時服務商可能已經在產生、照樣計費（請求池也不重試），不自動補送
    test.each([OPT_TRANS_GEMINI, OPT_TRANS_OPENAI, OPT_TRANS_CLAUDE])(
      "a %s timeout is not transient",
      (apiType) => {
        expect(isTransientTranslateError(timeout(), { apiType })).toBe(false);
        expect(
          isTransientTranslateError(
            new DOMException("Stream idle timeout", "TimeoutError"),
            { apiType }
          )
        ).toBe(false);
      }
    );

    test("other transient errors of an AI service still are", () => {
      const apiType = OPT_TRANS_GEMINI;
      expect(isTransientTranslateError(httpError(503), { apiType })).toBe(true);
      expect(isTransientTranslateError(httpError(429), { apiType })).toBe(true);
      expect(
        isTransientTranslateError(new TypeError("Failed to fetch"), {
          apiType,
        })
      ).toBe(true);
    });

    // 閘道逾時（504、Cloudflare 的 524）對 AI 服務跟逾時一樣：模型多半還在跑、照樣計費，不自動補送
    test.each([OPT_TRANS_GEMINI, OPT_TRANS_OPENAI, OPT_TRANS_CLAUDE])(
      "a %s gateway timeout (504, 524) is not transient",
      (apiType) => {
        expect(isTransientTranslateError(httpError(504), { apiType })).toBe(
          false
        );
        expect(isTransientTranslateError(httpError(524), { apiType })).toBe(
          false
        );
        // 其他 5xx 照舊算暫時性
        expect(isTransientTranslateError(httpError(502), { apiType })).toBe(
          true
        );
        expect(isTransientTranslateError(httpError(503), { apiType })).toBe(
          true
        );
      }
    );

    test.each([OPT_TRANS_GOOGLE, OPT_TRANS_DEEPL, undefined])(
      "a gateway timeout of %s is still transient",
      (apiType) => {
        expect(isTransientTranslateError(httpError(504), { apiType })).toBe(
          true
        );
        expect(isTransientTranslateError(httpError(524), { apiType })).toBe(
          true
        );
      }
    );

    test.each([OPT_TRANS_GOOGLE, OPT_TRANS_DEEPL, undefined])(
      "a timeout of %s is transient",
      (apiType) => {
        expect(isTransientTranslateError(timeout(), { apiType })).toBe(true);
      }
    );
  });
});
