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
 * 匯入的設定檔來源不可信（可能是別人傳來的），處理分兩步（見 prepareSettingImport）：
 * 1. Hook：reqHook / resHook 是會被 Sval 執行的程式碼，能讀到請求標頭裡的金鑰、改寫請求網址。
 *    與使用者目前的 Hook、內建預設都不同的，一律換回使用者自己的值（比照匯入規則剝除腳本）。
 * 2. 金鑰：不含金鑰的檔案匯入後，只有「連線去向」與目前完全相同的接口（類型、請求網址、
 *    模型列表網址、Hook 都一樣）才補回使用者目前的金鑰。否則別人的檔案只要沿用公開的
 *    apiSlug、把網址改成自己的，就能在下一次翻譯時拿到使用者的金鑰。
 */
import { DEFAULT_API_LIST, fillDefaultApiModelListUrl } from "../config/api";
import { API_SECRET_KEYS, redactApiSetting } from "./ruleSecurity";

// 舊版（v1）設定曾把同步憑證存在設定物件頂層（同步設定後來才移到獨立的儲存鍵），
// 升級時是淺層合併，這些欄位可能仍殘留在使用者的設定中。
export const SETTING_SECRET_KEYS = Object.freeze(["syncKey", "syncEncryptKey"]);

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isFilled = (value) => typeof value === "string" && value.trim() !== "";

// 會被 Sval 執行、能接觸到請求內容與執行環境的接口欄位
const API_HOOK_KEYS = Object.freeze(["reqHook", "resHook"]);

const textOf = (value) => (typeof value === "string" ? value.trim() : "");

// 解析得了的網址比對正規化後的 href（大小寫、預設連接埠等寫法不同仍視為同一個），否則比對原字串
const normalizeUrl = (value) => {
  const text = textOf(value);
  if (!text) return "";
  try {
    return new URL(text).href;
  } catch {
    return text;
  }
};

const apisOf = (setting) =>
  Array.isArray(setting?.transApis) ? setting.transApis : [];

// apiSlug → 使用者目前的接口；同一個 apiSlug 出現多次時以第一個為準
const indexApisBySlug = (setting) => {
  const bySlug = new Map();
  apisOf(setting).forEach((api) => {
    if (isPlainObject(api) && api.apiSlug && !bySlug.has(api.apiSlug)) {
      bySlug.set(api.apiSlug, api);
    }
  });
  return bySlug;
};

const defaultApiOf = (apiType) =>
  DEFAULT_API_LIST.find((api) => api.apiType === apiType);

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

// 金鑰的去向：介面類型、請求網址、模型列表網址（取模型列表時也會帶金鑰），
// 以及能改寫請求或竄改共用執行環境的 Hook。舊版匯出檔沒有 modelListUrl，比照讀取時補上預設值。
const destinationOf = (api) => {
  const filled = fillDefaultApiModelListUrl(api);
  return [
    textOf(filled.apiType),
    normalizeUrl(filled.url),
    normalizeUrl(filled.modelListUrl),
    ...API_HOOK_KEYS.map((key) => textOf(filled[key])),
  ];
};

const sameDestination = (importedApi, currentApi) => {
  const target = destinationOf(currentApi);
  return destinationOf(importedApi).every((value, i) => value === target[i]);
};

// 匯入檔中空白、但使用者目前有值的機密欄位
const missingSecretKeys = (importedApi, currentApi) =>
  API_SECRET_KEYS.filter(
    (key) => !isFilled(importedApi[key]) && isFilled(currentApi[key])
  );

// 匯入的接口與目前同一個接口去向相同時，才把空白的機密欄位補成目前的值
const restoreOne = (importedApi, currentApi) => {
  if (!isPlainObject(importedApi) || !isPlainObject(currentApi)) {
    return importedApi;
  }
  const missing = missingSecretKeys(importedApi, currentApi);
  if (missing.length === 0 || !sameDestination(importedApi, currentApi)) {
    return importedApi;
  }
  return {
    ...importedApi,
    ...Object.fromEntries(missing.map((key) => [key, currentApi[key]])),
  };
};

/**
 * 把目前的機密欄位補回匯入的設定。
 *
 * 只補空白欄位（檔案中有值則以檔案為準），而且只補給 apiSlug 相同、連線去向也完全相同的接口；
 * 去向不同的接口保持空白，由呼叫端提醒使用者重新填寫（見 findBlockedSecretRestores）。
 *
 * @param {object} imported 匯入檔解析出的設定
 * @param {object|null|undefined} current 使用者目前的設定
 * @returns {object} 新物件，可直接交給 updateSetting 淺層合併
 */
export function restoreApiSecrets(imported, current) {
  if (!Array.isArray(imported?.transApis)) {
    return imported;
  }
  const currentBySlug = indexApisBySlug(current);
  return {
    ...imported,
    transApis: imported.transApis.map((api) =>
      restoreOne(api, currentBySlug.get(api?.apiSlug))
    ),
  };
}

/**
 * 找出因為連線去向與目前不同、而沒有補回機密欄位的接口。
 * @param {object} imported
 * @param {object|null|undefined} current
 * @returns {object[]} 匯入檔中的接口（原引用）
 */
export function findBlockedSecretRestores(imported, current) {
  const currentBySlug = indexApisBySlug(current);
  return apisOf(imported).filter((api) => {
    const currentApi = currentBySlug.get(api?.apiSlug);
    return (
      isPlainObject(api) &&
      isPlainObject(currentApi) &&
      missingSecretKeys(api, currentApi).length > 0 &&
      !sameDestination(api, currentApi)
    );
  });
}

// 可信的 Hook：使用者目前同一個接口的 Hook，或該類型的內建預設（自訂接口附有範本）
const isTrustedHook = (key, importedApi, currentApi) => {
  const value = importedApi[key];
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") return false;
  const hook = value.trim();
  return (
    hook === "" ||
    hook === textOf(currentApi?.[key]) ||
    hook === textOf(defaultApiOf(importedApi.apiType)?.[key])
  );
};

const foreignHookKeys = (importedApi, currentApi) =>
  isPlainObject(importedApi)
    ? API_HOOK_KEYS.filter(
        (key) => !isTrustedHook(key, importedApi, currentApi)
      )
    : [];

// 剝除後的替代值：使用者目前的 Hook；沒有這個接口時用該類型的內建預設
const replacementHook = (key, importedApi, currentApi) => {
  const source = isPlainObject(currentApi)
    ? currentApi
    : defaultApiOf(importedApi.apiType);
  return typeof source?.[key] === "string" ? source[key] : "";
};

/**
 * 找出帶有陌生 Hook（與使用者目前的、內建預設都不同）的匯入接口。
 * @param {object} imported
 * @param {object|null|undefined} current
 * @returns {object[]} 匯入檔中的接口（原引用）
 */
export function findForeignApiHooks(imported, current) {
  const currentBySlug = indexApisBySlug(current);
  return apisOf(imported).filter(
    (api) => foreignHookKeys(api, currentBySlug.get(api?.apiSlug)).length > 0
  );
}

/**
 * 把匯入接口中的陌生 Hook 換回使用者目前的值（沒有這個接口時用內建預設）。
 * @param {object} imported
 * @param {object|null|undefined} current
 * @returns {object} 新物件；沒有 transApis 時回傳原引用
 */
export function stripForeignApiHooks(imported, current) {
  if (!Array.isArray(imported?.transApis)) {
    return imported;
  }
  const currentBySlug = indexApisBySlug(current);
  return {
    ...imported,
    transApis: imported.transApis.map((api) => {
      const currentApi = currentBySlug.get(api?.apiSlug);
      const keys = foreignHookKeys(api, currentApi);
      if (keys.length === 0) return api;
      return {
        ...api,
        ...Object.fromEntries(
          keys.map((key) => [key, replacementHook(key, api, currentApi)])
        ),
      };
    }),
  };
}

/**
 * 匯入設定的完整處理：先剝除陌生 Hook，再把金鑰補回去向相同的接口。
 * @param {object} imported 匯入檔解析出的設定
 * @param {object|null|undefined} current 使用者目前的設定
 * @returns {{setting: object, removedHookApis: object[], blockedSecretApis: object[]}}
 *   setting 可直接交給 updateSetting；另外兩個清單供介面提醒使用者
 */
export function prepareSettingImport(imported, current) {
  const removedHookApis = findForeignApiHooks(imported, current);
  const reviewed = stripForeignApiHooks(imported, current);
  return {
    setting: restoreApiSecrets(reviewed, current),
    removedHookApis,
    blockedSecretApis: findBlockedSecretRestores(reviewed, current),
  };
}
