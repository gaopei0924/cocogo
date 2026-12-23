/**
 * @file userApiKey.js
 * @description 使用者有沒有替服務填自己的金鑰。首次使用引導、API 設定清單的標記與服務選單共用；
 * 只依賴設定常數與文字工具，不碰儲存空間，也不會帶進 React。
 */

import { DEFAULT_API_LIST } from "../../config";
import { hasApiKey } from "../../apis/keyFallback";

const trimText = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * 內建服務預設帶著的公開金鑰（例如 Google 2），依服務類型對照。
 *
 * @param {Array<Object>} [defaultApis] 內建服務預設值
 * @returns {Map<string, string>}
 */
export const getBuiltinKeys = (defaultApis = DEFAULT_API_LIST) =>
  new Map(
    defaultApis.filter((api) => api.key).map((api) => [api.apiType, api.key])
  );

// 只有分隔符號的金鑰不算（與翻譯引擎相同）；內建的公開金鑰也不算
export const hasUserKey = (api, builtinKeys) =>
  hasApiKey(api.key) && trimText(api.key) !== builtinKeys.get(api.apiType);

/**
 * 使用者是否替這個服務填了自己的金鑰。只有分隔符號的不算，內建的公開金鑰也不算
 * （例如 Google 2 預設就帶著一把公開金鑰）。只回答有沒有，不透露金鑰內容或長度。
 *
 * @param {Object|null|undefined} api 翻譯服務設定
 * @param {Object} [options]
 * @param {Array<Object>} [options.defaultApis] 內建服務預設值，用來排除內建金鑰
 * @returns {boolean}
 */
export function hasUserApiKey(api, { defaultApis = DEFAULT_API_LIST } = {}) {
  return Boolean(api) && hasUserKey(api, getBuiltinKeys(defaultApis));
}
