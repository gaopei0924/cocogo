/**
 * @file serviceRetry.js
 * @description 劃詞翻譯框與 AI 字典失敗時，要不要在錯誤說明下方放「重試」按鈕。
 * 逾時、連不上、限流、服務商暫時出錯這類，過一下再送一次常常就好了；
 * 金鑰不對、要付款、額度用完、請求本身有問題、還沒填金鑰、擴充功能已更新要重新整理分頁，
 * 再送幾次結果都一樣，按鈕只會讓使用者白按（付費服務還多算一次），所以不給。
 */

import {
  MISSING_API_KEY_ERROR,
  MODEL_UNAVAILABLE_ERROR,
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
