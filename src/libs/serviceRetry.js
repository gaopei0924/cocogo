/**
 * @file serviceRetry.js
 * @description 翻譯失敗時，錯誤說明旁邊要放哪個按鈕：「重試」或「打開 API 設定」。
 * 逾時、連不上、限流、服務商暫時出錯這類，過一下再送一次常常就好了；
 * 金鑰不對、要付款、額度用完、請求本身有問題、還沒填金鑰、擴充功能已更新要重新整理分頁，
 * 再送幾次結果都一樣，按鈕只會讓使用者白按（付費服務還多算一次），所以不給「重試」。
 * 其中要到設定頁「API 設定」處理的（金鑰、網址、模型），改給「打開 API 設定」。
 */

import {
  API_KEY_MESSAGE_RE,
  MISSING_API_KEY_ERROR,
  MODEL_UNAVAILABLE_ERROR,
  extractProviderMessage,
  isQuotaExhausted,
  parseHttpError,
} from "./httpError";
import { isContextInvalidatedError } from "./extContext";

// 重送也一樣的 HTTP 狀態碼，與請求池不自動重試的範圍相同（見 libs/pool.js 的 NO_RETRY_STATUSES）：
// 請求格式錯、金鑰錯、要付款、沒有權限、找不到網址或模型、內容被拒
const HOPELESS_STATUSES = new Set([400, 401, 402, 403, 404, 422]);

/**
 * 這個錯誤值不值得讓使用者按「重試」再送一次。
 *
 * @param {*} error 翻譯或 AI 字典丟出的原始錯誤
 * @returns {boolean}
 */
export const canRetryServiceError = (error) => {
  if (
    error?.name === MISSING_API_KEY_ERROR ||
    error?.name === MODEL_UNAVAILABLE_ERROR ||
    isContextInvalidatedError(error)
  ) {
    return false;
  }
  const detail = parseHttpError(error);
  if (!detail) {
    return true;
  }
  return !HOPELESS_STATUSES.has(detail.status) && !isQuotaExhausted(detail);
};

// 錯誤說明會請讀者到「API 設定」檢查的狀態碼：金鑰不對、沒有權限、找不到網址或模型
const API_SETTING_STATUSES = new Set([401, 403, 404]);

/**
 * 這個錯誤是不是要到設定頁的「API 設定」處理：金鑰不對、還沒填金鑰、網址或模型不對。
 * 和錯誤說明（libs/pageErrorText.js）請讀者去「API 設定」的那幾種一致。
 * 額度用完、要付款要去服務商網站；選的服務已不在清單裡要去改規則；擴充功能已更新要重新整理分頁，
 * 這些都不算。
 *
 * @param {*} error 翻譯或 AI 字典丟出的原始錯誤
 * @returns {boolean}
 */
export const needsApiSetting = (error) => {
  if (isContextInvalidatedError(error)) {
    return false;
  }
  if (
    error?.name === MISSING_API_KEY_ERROR ||
    error?.name === MODEL_UNAVAILABLE_ERROR
  ) {
    return true;
  }
  const detail = parseHttpError(error);
  if (!detail || isQuotaExhausted(detail)) {
    return false;
  }
  return (
    API_SETTING_STATUSES.has(detail.status) ||
    // Gemini 等服務金鑰錯誤回 400，只能從服務商訊息認出來
    (detail.status === 400 &&
      API_KEY_MESSAGE_RE.test(extractProviderMessage(detail.response)))
  );
};
