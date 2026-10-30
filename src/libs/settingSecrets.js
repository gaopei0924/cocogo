/**
 * @file settingSecrets.js
 * @description 設定檔匯出／匯入時的機密欄位處理（純函式）。
 *
 * 匯出的設定檔常被存到雲端硬碟、傳給別人或附在問題回報裡，所以預設不含任何機密：
 * - 每個翻譯服務的 key、customHeader、customBody（與 libs/ruleSecurity.js 的
 *   API_SECRET_KEYS 同一份清單，自訂標頭與請求內容常被用來放權杖）
 * - 舊版設定殘留在頂層的同步憑證（見 SETTING_SECRET_KEYS）
 * 使用者明確要求時才輸出明文。
 *
 * 匯入不含金鑰的檔案時，依 apiSlug 把使用者目前的金鑰補回去，避免匯入後金鑰被清空。
 */
import { API_SECRET_KEYS, redactApiSetting } from "./ruleSecurity";

// 舊版（v1）設定曾把同步憑證存在設定物件頂層（同步設定後來才移到獨立的儲存鍵），
// 升級時是淺層合併，這些欄位可能仍殘留在使用者的設定中。
export const SETTING_SECRET_KEYS = Object.freeze(["syncKey", "syncEncryptKey"]);

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isFilled = (value) => typeof value === "string" && value.trim() !== "";

/**
 * 產生去除機密的設定副本（不改動原物件）。
 * @param {object} setting
 * @returns {object}
 */
export function redactSettingSecrets(setting) {
  const rest = Object.fromEntries(
    Object.entries(setting || {}).filter(
      ([key]) => !SETTING_SECRET_KEYS.includes(key)
    )
  );
  if (!Array.isArray(rest.transApis)) {
    return rest;
  }
  return { ...rest, transApis: rest.transApis.map(redactApiSetting) };
}

/**
 * 將設定序列化為匯出檔內容。
 * @param {object} setting
 * @param {{includeSecrets?: boolean}} [options] includeSecrets 為 true 才輸出明文機密
 * @returns {string}
 */
export function serializeSettingForExport(
  setting,
  { includeSecrets = false } = {}
) {
  const data = includeSecrets ? setting : redactSettingSecrets(setting);
  return JSON.stringify(data, null, 2);
}

/**
 * 解析匯入的設定檔；不是 JSON 物件時丟出錯誤。
 * @param {string} text
 * @returns {object}
 */
export function parseSettingImport(text) {
  const parsed = JSON.parse(text);
  if (!isPlainObject(parsed)) {
    throw new TypeError("Setting file must contain a JSON object");
  }
  return parsed;
}

// 匯入的接口若某個機密欄位是空的，改用使用者目前同一個接口的值
const restoreOne = (importedApi, currentApi) => {
  if (!isPlainObject(importedApi) || !isPlainObject(currentApi)) {
    return importedApi;
  }
  const restored = Object.fromEntries(
    API_SECRET_KEYS.filter(
      (key) => !isFilled(importedApi[key]) && isFilled(currentApi[key])
    ).map((key) => [key, currentApi[key]])
  );
  return Object.keys(restored).length > 0
    ? { ...importedApi, ...restored }
    : importedApi;
};

/**
 * 依 apiSlug 把目前的機密欄位補回匯入的設定（只補空白欄位，檔案中有值則以檔案為準）。
 * @param {object} imported 匯入檔解析出的設定
 * @param {object|null|undefined} current 使用者目前的設定
 * @returns {object} 新物件，可直接交給 updateSetting 淺層合併
 */
export function restoreApiSecrets(imported, current) {
  if (!Array.isArray(imported?.transApis)) {
    return imported;
  }
  const currentBySlug = new Map();
  (Array.isArray(current?.transApis) ? current.transApis : []).forEach(
    (api) => {
      if (isPlainObject(api) && api.apiSlug && !currentBySlug.has(api.apiSlug)) {
        currentBySlug.set(api.apiSlug, api);
      }
    }
  );
  return {
    ...imported,
    transApis: imported.transApis.map((api) =>
      restoreOne(api, currentBySlug.get(api?.apiSlug))
    ),
  };
}
