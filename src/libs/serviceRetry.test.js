/**
 * 翻譯框與 AI 字典的「重試」只給「過一下再送可能就好」的錯誤；
 * 金鑰、付款、額度、請求本身的問題，再送幾次都一樣，不給按鈕。
 */
import { canRetryServiceError, needsApiSetting } from "./serviceRetry";
import {
  MISSING_API_KEY_ERROR,
  MISSING_SERVICE_ERROR,
  MODEL_UNAVAILABLE_ERROR,
} from "./httpError";
import { formatPageErrorText } from "./pageErrorText";

// 與請求層丟出的 HTTP 錯誤同一種格式：message 是含狀態碼與回應內容的 JSON 字串
const httpError = (status, response = { error: { message: "nope" } }) =>
  new Error(
    JSON.stringify({
      url: "https://api.example.test/v1",
      status,
      statusText: "",
      response,
    })
  );

const named = (name) => Object.assign(new Error("x"), { name });

describe("canRetryServiceError", () => {
  test.each([
    ["連不上", new TypeError("Failed to fetch")],
    ["逾時", new DOMException("timed out", "TimeoutError")],
    ["太頻繁（429）", httpError(429)],
    ["服務商出錯（500）", httpError(500)],
    ["閘道逾時（504）", httpError(504)],
    ["舊版串流錯誤只有狀態碼", new Error("HTTP error! status: 503")],
    ["只剩錯誤訊息字串", "socket hang up"],
  ])("%s：可以重試", (_, error) => {
    expect(canRetryServiceError(error)).toBe(true);
  });

  test.each([
    ["請求格式錯（400）", httpError(400)],
    ["金鑰不對（401）", httpError(401)],
    ["要付款（402）", httpError(402)],
    ["沒有權限（403）", httpError(403)],
    ["找不到網址或模型（404）", httpError(404)],
    ["內容被拒（422）", httpError(422)],
    [
      "額度用完（429 insufficient_quota）",
      httpError(429, { error: { code: "insufficient_quota" } }),
    ],
    [
      "額度用完（type 寫法）",
      httpError(429, { error: { type: "insufficient_quota" } }),
    ],
    [
      "帳號還沒付款（429 billing_not_active）",
      httpError(429, { error: { code: "billing_not_active" } }),
    ],
    ["舊版串流錯誤 401", new Error("HTTP error! status: 401")],
    ["經過背景頁轉送的字串 401", httpError(401).message],
    ["還沒填金鑰", named(MISSING_API_KEY_ERROR)],
    ["模型已停用", named(MODEL_UNAVAILABLE_ERROR)],
    ["擴充功能已更新", new Error("Extension context invalidated.")],
  ])("%s：不給重試", (_, error) => {
    expect(canRetryServiceError(error)).toBe(false);
  });
});

// pool.js 的 NO_RETRY_STATUSES 沒有匯出（那個檔案歸請求層管），這裡讀原始碼核對：
// 請求池哪天多了一個「不自動重試」的狀態碼，這個測試會提醒手動「重試」也要跟著不給
describe("stays in sync with the request pool", () => {
  test("every status the pool never retries also gets no retry button", () => {
    const fs = require("fs");
    const path = require("path");
    const source = fs.readFileSync(path.join(__dirname, "pool.js"), "utf8");
    const match = source.match(
      /const NO_RETRY_STATUSES = new Set\(\[([\d,\s]+)\]\)/
    );
    expect(match).not.toBeNull();
    const statuses = match[1]
      .split(",")
      .map((value) => Number(value.trim()))
      .filter(Boolean);
    expect(statuses.length).toBeGreaterThan(0);
    statuses.forEach((status) => {
      expect([status, canRetryServiceError(httpError(status))]).toEqual([
        status,
        false,
      ]);
    });
  });
});

// 「打開 API 設定」：錯誤說明請讀者去那一頁檢查時才放
describe("needsApiSetting", () => {
  const badKey400 = httpError(400, {
    error: { message: "API key not valid. Please pass a valid API key." },
  });

  test.each([
    ["金鑰不對（401）", httpError(401)],
    ["沒有權限（403）", httpError(403)],
    ["找不到網址或模型（404）", httpError(404)],
    ["訊息提到金鑰的 400（Gemini）", badKey400],
    ["舊版串流錯誤 401", new Error("HTTP error! status: 401")],
    ["經過背景頁轉送的字串 401", httpError(401).message],
    ["還沒填金鑰", named(MISSING_API_KEY_ERROR)],
    ["模型已停用", named(MODEL_UNAVAILABLE_ERROR)],
  ])("%s：要去 API 設定", (_, error) => {
    expect(needsApiSetting(error)).toBe(true);
  });

  test.each([
    ["請求格式錯（400）", httpError(400)],
    ["要付款（402）", httpError(402)],
    ["太頻繁（429）", httpError(429)],
    [
      "額度用完（429 insufficient_quota）",
      httpError(429, { error: { code: "insufficient_quota" } }),
    ],
    [
      "用 403 回報額度用完",
      httpError(403, { error: { type: "insufficient_quota" } }),
    ],
    ["服務商出錯（500）", httpError(500)],
    ["連不上", new TypeError("Failed to fetch")],
    ["逾時", new DOMException("timed out", "TimeoutError")],
    ["選的服務已不在清單裡（要改規則）", named(MISSING_SERVICE_ERROR)],
    ["擴充功能已更新", new Error("Extension context invalidated.")],
    ["沒有內容", undefined],
  ])("%s：不放按鈕", (_, error) => {
    expect(needsApiSetting(error)).toBe(false);
  });

  // 說明文字和按鈕分在兩個檔案：說明叫人去「API 設定」卻沒有按鈕，或反過來，都會在這裡被擋下
  test("和錯誤說明一致：說明提到「API 設定」的 HTTP 錯誤都有按鈕，其他都沒有", () => {
    const cases = [400, 401, 402, 403, 404, 422, 429, 500, 503].map((status) =>
      httpError(status)
    );
    cases.push(
      badKey400,
      httpError(403, { error: { code: "model_not_found" } }),
      httpError(401, { error: { message: "Missing scopes: model.request" } }),
      httpError(429, { error: { code: "billing_not_active" } }),
      httpError(400, { error: { code: "billing_hard_limit_reached" } })
    );
    cases.forEach((error) => {
      const text = formatPageErrorText(error, { uiLang: "zh_TW" });
      expect([error.message, needsApiSetting(error)]).toEqual([
        error.message,
        text.includes("「API 設定」"),
      ]);
    });
  });
});
