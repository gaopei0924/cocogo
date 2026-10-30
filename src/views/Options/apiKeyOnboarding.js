/**
 * @file apiKeyOnboarding.js
 * @description 首次使用引導：判斷使用者是否已經填過 API 金鑰，以及提示是否已被關閉。
 */

import { DEFAULT_API_LIST, STORAGE_PREFIX } from "../../config";
import { kissLog } from "../../libs/log";

// 只是介面上的「不再顯示」記號，存在本機瀏覽器即可，不需要同步
export const APIKEY_NOTICE_STORAGE_KEY = `${STORAGE_PREFIX}_apikey_notice_dismissed`;
const DISMISSED_VALUE = "1";

const getDefaultStorage = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch (err) {
    // 部分隱私模式連讀取 localStorage 屬性都會丟錯
    return null;
  }
};

/**
 * 是否有任何啟用中的翻譯服務填了使用者自己的金鑰。
 *
 * 內建服務自帶的公開金鑰（例如 Google 網頁翻譯）不算。
 *
 * @param {Array<Object>} transApis 設定裡的翻譯服務清單
 * @param {Array<Object>} [defaultApis] 內建服務預設值，用來排除內建金鑰
 * @returns {boolean}
 */
export function hasUserApiKey(transApis, defaultApis = DEFAULT_API_LIST) {
  const builtinKeys = new Map(
    defaultApis.filter((api) => api.key).map((api) => [api.apiType, api.key])
  );

  return (Array.isArray(transApis) ? transApis : []).some((api) => {
    if (!api || api.isDisabled) {
      return false;
    }
    const key = typeof api.key === "string" ? api.key.trim() : "";
    return key !== "" && key !== builtinKeys.get(api.apiType);
  });
}

/**
 * 讀取「已關閉 API 金鑰提示」的記號；儲存空間無法使用時視為未關閉。
 *
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function readNoticeDismissed(storage = getDefaultStorage()) {
  if (!storage) {
    return false;
  }
  try {
    return storage.getItem(APIKEY_NOTICE_STORAGE_KEY) === DISMISSED_VALUE;
  } catch (err) {
    kissLog("read apikey notice", err);
    return false;
  }
}

/**
 * 記住使用者關閉了 API 金鑰提示；寫入失敗只記錄，不影響畫面關閉。
 *
 * @param {Storage | null} [storage]
 */
export function writeNoticeDismissed(storage = getDefaultStorage()) {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(APIKEY_NOTICE_STORAGE_KEY, DISMISSED_VALUE);
  } catch (err) {
    kissLog("write apikey notice", err);
  }
}
