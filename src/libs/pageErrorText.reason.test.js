/**
 * 整頁翻不出來時，寫在段落旁邊的一句原因（見 translator.js 的 #updateFailedReason）。
 * 它直接放在網頁內文裡，網頁腳本讀得到：只能是介面文案裡現成的那一句，
 * 不能有標題、狀態碼、服務商原文、網址、金鑰。
 * 過一會兒自己會好、會自動補翻的失敗不寫，免得一斷線整頁就冒出說明。
 */
import {
  formatPageErrorReason,
  formatPageErrorText,
  isTransientTranslateError,
} from "./pageErrorText";
import {
  MODEL_UNAVAILABLE_ERROR,
  REDACTED,
  createMissingTranslationError,
} from "./httpError";
import { createMissingApiKeyError } from "../apis/keyFallback";
import { createMissingServiceError } from "./missingService";
import { CONTEXT_INVALIDATED_MESSAGE } from "./extContext";
import { I18N, UI_LANGS } from "../config";

const KEY = "sk-proj-FAKEREASONKEY0123456789";
const URL_WITH_KEY = `https://api.example.com/v1/chat?key=${KEY}`;
const uiLangs = UI_LANGS.map(([lang]) => lang);

const httpError = (
  status,
  error = { message: `Provider says no to ${KEY} at ${URL_WITH_KEY}` }
) =>
  new Error(JSON.stringify({ url: URL_WITH_KEY, status, response: { error } }));
const modelUnavailable = () =>
  Object.assign(new Error("模型 gpt-4 已停用或不存在（服務商訊息：nope）"), {
    name: MODEL_UNAVAILABLE_ERROR,
    cause: httpError(404),
  });

const reasonOf = (error, options) =>
  formatPageErrorReason(error, { uiLang: "zh_TW", secrets: [KEY], ...options });

describe("formatPageErrorReason", () => {
  test.each([
    ["HTTP 401", httpError(401), "page_error_hint_auth"],
    ["HTTP 403", httpError(403), "page_error_hint_refused"],
    [
      "a model this key cannot use, reported as HTTP 403 (OpenAI)",
      httpError(403, { code: "model_not_found" }),
      "page_error_hint_not_found",
    ],
    [
      "a key without the needed scope",
      httpError(401, { message: "Missing scopes: model.request" }),
      "page_error_hint_refused",
    ],
    [
      "a wrong key reported as HTTP 400 (Gemini)",
      httpError(400, {
        message: "API key not valid. Please pass a valid one.",
      }),
      "page_error_hint_auth",
    ],
    ["HTTP 402", httpError(402), "page_error_hint_billing"],
    [
      "a used-up quota",
      httpError(429, { code: "insufficient_quota" }),
      "page_error_hint_billing",
    ],
    [
      "an account that is not active yet",
      httpError(429, { code: "billing_not_active" }),
      "page_error_hint_billing",
    ],
    [
      "a spending limit that has been reached",
      httpError(400, { code: "billing_hard_limit_reached" }),
      "page_error_hint_billing",
    ],
    ["HTTP 404", httpError(404), "page_error_hint_not_found"],
    ["an unavailable model", modelUnavailable(), "page_error_hint_not_found"],
    [
      "a deleted service",
      createMissingServiceError(),
      "page_error_missing_service",
    ],
  ])("%s gives only the ready-made sentence", (_label, error, key) => {
    uiLangs.forEach((uiLang) =>
      expect(reasonOf(error, { uiLang })).toBe(I18N[key][uiLang])
    );
  });

  test("a missing key names the service", () => {
    const error = createMissingApiKeyError({ apiName: "OpenAI" });
    expect(reasonOf(error)).toBe(
      I18N.page_error_missing_key.zh_TW.replace("{name}", "OpenAI")
    );
    expect(reasonOf(error)).toBe(
      formatPageErrorText(error, { uiLang: "zh_TW" })
    );
  });

  // 服務名稱是使用者自己取的，有人會拿網址或金鑰當名稱
  test("the service name cannot bring in a URL, a key or a line break", () => {
    const text = reasonOf(
      createMissingApiKeyError({ apiName: `My\n${URL_WITH_KEY} ${KEY}` })
    );
    expect(text).not.toContain("example.com");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("\n");
    expect(text).toContain(REDACTED);
  });

  test.each([
    ["a rate limit", httpError(429)],
    ["HTTP 500", httpError(500)],
    ["HTTP 503", httpError(503)],
    ["a gateway timeout", httpError(504)],
    ["a timeout", new DOMException("The operation timed out.", "TimeoutError")],
    ["no connection", new TypeError("Failed to fetch")],
    ["a missing translation", createMissingTranslationError("No response")],
    ["an outdated extension", new Error(CONTEXT_INVALIDATED_MESSAGE)],
    ["a status without a clear next step", httpError(422)],
    ["an unknown error", new Error(`Unexpected ${URL_WITH_KEY}`)],
    ["nothing at all", undefined],
  ])("%s gives nothing", (_label, error) => {
    expect(reasonOf(error)).toBe("");
    expect(reasonOf(error, { brief: true })).toBe("");
  });

  // 會自動補翻的寫了也沒用：讀者還沒看完就自己好了
  test("nothing that is retried automatically has a reason", () => {
    const explained = [];
    for (let status = 400; status < 600; status += 1) {
      const error = httpError(status);
      if (!reasonOf(error)) continue;
      explained.push(status);
      expect([status, isTransientTranslateError(error)]).toEqual([
        status,
        false,
      ]);
    }
    expect(explained).toEqual([401, 402, 403, 404]);
  });

  // 要去哪裡處理由旁邊的「打開 API 設定」接著說；地方夠寬時才寫完整的一句
  describe("brief: only what happened, for places that are too narrow", () => {
    test.each([
      ["zh_TW", 402, "帳號額度用完，或還沒付款。"],
      ["zh", 402, "账户额度已用完，或尚未付款。"],
      ["en", 402, "Your account is out of credit or needs payment."],
      ["ja", 402, "アカウントの残高を使い切ったか、支払いが必要です。"],
      ["ko", 402, "계정 크레딧을 모두 썼거나 결제가 필요합니다."],
      // 中文把「請到…」接在同一句裡，沒有句號可以切
      ["zh_TW", 401, "API 金鑰不正確或已失效"],
      ["zh", 401, "API 密钥不正确或已失效"],
      ["en", 401, "The API key is wrong or no longer valid."],
      ["zh_TW", 403, "服務商拒絕了這次請求。"],
      ["zh", 403, "服务商拒绝了这次请求。"],
      ["en", 403, "The provider refused the request."],
      ["ja", 403, "プロバイダーがリクエストを拒否しました。"],
      ["ko", 403, "제공업체가 요청을 거부했습니다."],
      ["zh_TW", 404, "找不到服務網址或模型"],
      ["zh", 404, "找不到服务网址或模型"],
    ])("%s, HTTP %d", (uiLang, status, text) => {
      expect(reasonOf(httpError(status), { uiLang, brief: true })).toBe(text);
    });

    test("a full stop inside the service name does not end the sentence", () => {
      const error = createMissingApiKeyError({ apiName: "Dr. Who. 4.1" });
      expect(reasonOf(error, { uiLang: "en", brief: true })).toBe(
        '"Dr. Who. 4.1" has no API key, so nothing was sent.'
      );
    });

    test("in every language it is a shorter beginning of the full text", () => {
      const errors = [
        httpError(401),
        httpError(402),
        httpError(403),
        httpError(404),
        createMissingServiceError(),
        createMissingApiKeyError({ apiName: "OpenAI" }),
      ];
      uiLangs.forEach((uiLang) =>
        errors.forEach((error) => {
          const full = reasonOf(error, { uiLang });
          const brief = reasonOf(error, { uiLang, brief: true });
          expect(full.startsWith(brief)).toBe(true);
          expect(brief.length).toBeLessThan(full.length);
        })
      );
    });
  });
});
