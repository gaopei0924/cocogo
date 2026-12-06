/**
 * @file apiKeyOnboarding.js
 * @description 首次使用引導：只對「全新安裝」的使用者，在還沒設定任何 AI 翻譯服務時提示一次。
 *
 * - 背景頁在 onInstalled（reason === "install"）時記下 pending；更新版本的既有使用者沒有這筆記錄，
 *   所以不會突然看到提示。
 * - 使用者關閉後記成 dismissed。記錄放在擴充功能的本機儲存（不同步）：
 *   每台裝置各自是一次新安裝，同步過來的設定若已有金鑰，提示本來就不會出現。
 */

import {
  DEFAULT_API_LIST,
  GLOBAL_KEY,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_CUSTOMIZE,
  OPT_TRANS_DEEPLX,
  OPT_TRANS_OLLAMA,
  STORAGE_PREFIX,
} from "../../config";
import { storage } from "../../libs/storage";
import { kissLog } from "../../libs/log";
// 背景頁也會載入這個檔案：keyFallback.js 只依賴設定常數與文字工具，不會帶進 React／MUI
import {
  API_TYPES_REQUIRING_KEY,
  hasApiKey,
  needsKeyFallback,
} from "../../apis/keyFallback";

export const APIKEY_NOTICE_STORAGE_KEY = `${STORAGE_PREFIX}_apikey_notice`;

export const APIKEY_NOTICE_STATE = {
  PENDING: "pending",
  DISMISSED: "dismissed",
};

const KNOWN_STATES = new Set(Object.values(APIKEY_NOTICE_STATE));

// 已經在 API 設定頁時不再提示（那一頁本身就有說明）
const API_PAGE_PATH = "/apis";

// 不需要金鑰的服務：使用者改過網址或模型、或正在使用它，就算是設定好了
const KEYLESS_TYPES = new Set([
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_CUSTOMIZE,
  OPT_TRANS_DEEPLX,
]);
const KEYLESS_CONFIG_FIELDS = ["url", "model"];

const trimText = (value) => (typeof value === "string" ? value.trim() : "");

// 只有分隔符號的金鑰不算（與翻譯引擎相同）；內建的公開金鑰也不算
const hasUserKey = (api, builtinKeys) =>
  hasApiKey(api.key) && trimText(api.key) !== builtinKeys.get(api.apiType);

const hasCustomizedKeylessSetup = (api, defaultsByType) => {
  if (!KEYLESS_TYPES.has(api.apiType)) {
    return false;
  }
  const defaults = defaultsByType.get(api.apiType) || {};
  return KEYLESS_CONFIG_FIELDS.some((field) => {
    const value = trimText(api[field]);
    return value !== "" && value !== trimText(defaults[field]);
  });
};

const isActiveKeylessService = (api, activeApiSlug) =>
  Boolean(activeApiSlug) &&
  api.apiSlug === activeApiSlug &&
  KEYLESS_TYPES.has(api.apiType);

// 判斷時要對照的內建預設值：內建金鑰、各類服務的預設網址與模型
const createServiceContext = (defaultApis, activeApiSlug = "") => ({
  builtinKeys: new Map(
    defaultApis.filter((api) => api.key).map((api) => [api.apiType, api.key])
  ),
  defaultsByType: new Map(defaultApis.map((api) => [api.apiType, api])),
  activeApiSlug,
});

// 需要金鑰的服務（OpenAI、Claude、DeepL…）直接沿用翻譯引擎的判斷：引擎不必改用 Google 翻譯就算設定好了，
// 包括改成自架或代理網址、在自訂標頭或請求 hook 帶驗證資訊；只填分隔符號的金鑰則仍算沒填
const isConfiguredService = (
  api,
  { builtinKeys, defaultsByType, activeApiSlug }
) =>
  API_TYPES_REQUIRING_KEY.has(api.apiType)
    ? !needsKeyFallback(api)
    : hasUserKey(api, builtinKeys) ||
      hasCustomizedKeylessSetup(api, defaultsByType) ||
      isActiveKeylessService(api, activeApiSlug);

/**
 * 使用者是否已經設定好一個 AI（或自架）翻譯服務。
 *
 * 算數的情況：需要金鑰的服務在翻譯引擎眼中可以直接使用（見 apis/keyFallback.js 的 needsKeyFallback）；
 * 其他服務填了自己的金鑰（內建的公開金鑰不算）；Ollama、Custom、DeepLX 改過網址或模型；
 * 或目前使用中的服務本來就不需要金鑰（例如瀏覽器內建 AI）。
 *
 * @param {Array<Object>} transApis 設定裡的翻譯服務清單
 * @param {Object} [options]
 * @param {string} [options.activeApiSlug] 全域規則目前使用的服務
 * @param {Array<Object>} [options.defaultApis] 內建服務預設值，用來排除內建金鑰與預設網址
 *   （需要金鑰的服務以翻譯引擎內建的預設網址為準，不看這個參數）
 * @returns {boolean}
 */
export function hasConfiguredAiService(
  transApis,
  { activeApiSlug = "", defaultApis = DEFAULT_API_LIST } = {}
) {
  const enabled = (Array.isArray(transApis) ? transApis : []).filter(
    (api) => api && !api.isDisabled
  );

  const context = createServiceContext(defaultApis, activeApiSlug);
  return enabled.some((api) => isConfiguredService(api, context));
}

/**
 * 使用者是否替這個服務填了自己的金鑰。只有分隔符號的不算，內建的公開金鑰也不算
 * （例如 Google 2 預設就帶著一把公開金鑰）。API 設定清單的「已填金鑰」標記用；只回答有沒有，不透露金鑰內容或長度。
 *
 * @param {Object|null|undefined} api 翻譯服務設定
 * @param {Object} [options]
 * @param {Array<Object>} [options.defaultApis] 內建服務預設值，用來排除內建金鑰
 * @returns {boolean}
 */
export function hasUserApiKey(api, { defaultApis = DEFAULT_API_LIST } = {}) {
  return (
    Boolean(api) &&
    hasUserKey(api, createServiceContext(defaultApis).builtinKeys)
  );
}

/**
 * 單一服務是否已經設定好、可以直接拿來翻譯：判斷與 hasConfiguredAiService 相同，只是不看它是不是使用中。
 * 不需要金鑰的免費服務（Google、微軟…）沒有東西可設定，一律不算，才不會每選一個都被建議改用。
 *
 * @param {Object|null|undefined} api 翻譯服務設定
 * @param {Object} [options]
 * @param {Array<Object>} [options.defaultApis] 內建服務預設值
 * @returns {boolean}
 */
export function isConfiguredApi(api, { defaultApis = DEFAULT_API_LIST } = {}) {
  return (
    Boolean(api) && isConfiguredService(api, createServiceContext(defaultApis))
  );
}

/**
 * 全域規則（pattern 為 "*"）目前使用的翻譯服務。
 *
 * @param {Array<Object>} rules
 * @returns {string}
 */
export function getActiveApiSlug(rules) {
  const globalRule = (Array.isArray(rules) ? rules : []).find(
    (rule) => rule?.pattern === GLOBAL_KEY
  );
  return trimText(globalRule?.apiSlug);
}

/**
 * 讀取提示狀態；沒有記錄（既有使用者）、無法辨識或儲存空間無法使用時回傳 null。
 *
 * @param {{ get: Function } | null} [store]
 * @returns {Promise<string | null>}
 */
export async function readApiKeyNoticeState(store = storage) {
  if (!store) {
    return null;
  }
  try {
    const value = await store.get(APIKEY_NOTICE_STORAGE_KEY);
    return KNOWN_STATES.has(value) ? value : null;
  } catch (err) {
    kissLog("read apikey notice", err);
    return null;
  }
}

async function writeApiKeyNoticeState(store, value) {
  if (!store) {
    return;
  }
  try {
    await store.set(APIKEY_NOTICE_STORAGE_KEY, value);
  } catch (err) {
    kissLog("write apikey notice", err);
  }
}

/**
 * 全新安裝時呼叫：之後打開設定頁才會出現引導。寫入失敗只記錄。
 *
 * @param {{ set: Function } | null} [store]
 * @returns {Promise<void>}
 */
export const markApiKeyNoticePending = (store = storage) =>
  writeApiKeyNoticeState(store, APIKEY_NOTICE_STATE.PENDING);

/**
 * 使用者關閉提示後呼叫；寫入失敗只記錄，不影響畫面關閉。
 *
 * @param {{ set: Function } | null} [store]
 * @returns {Promise<void>}
 */
export const dismissApiKeyNotice = (store = storage) =>
  writeApiKeyNoticeState(store, APIKEY_NOTICE_STATE.DISMISSED);

/**
 * 要不要顯示 API 金鑰引導。
 *
 * @param {Object} params
 * @param {string | null} params.noticeState readApiKeyNoticeState 的結果
 * @param {string} params.pathname 目前的設定頁路徑
 * @param {Array<Object>} params.transApis 設定裡的翻譯服務清單
 * @param {string} [params.activeApiSlug] 全域規則目前使用的服務
 * @returns {boolean}
 */
export function shouldShowApiKeyNotice({
  noticeState,
  pathname,
  transApis,
  activeApiSlug,
}) {
  return (
    noticeState === APIKEY_NOTICE_STATE.PENDING &&
    pathname !== API_PAGE_PATH &&
    !hasConfiguredAiService(transApis, { activeApiSlug })
  );
}
