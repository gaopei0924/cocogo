/**
 * @file keyFallback.js
 * @description 選用的翻譯服務需要 API 金鑰卻還沒填時，改用免金鑰的預設服務（DEFAULT_API_SETTING，即 Google 2）翻譯，
 * 避免新安裝、預設開著懸停翻譯的使用者一直看到紅色錯誤。只在執行期替換，不改動已儲存的設定。
 */

import {
  API_SPE_TYPES,
  DEFAULT_API_LIST,
  DEFAULT_API_SETTING,
  OPT_TRANS_AZUREAI,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_CLOUDFLAREAI,
  OPT_TRANS_CUSTOMIZE,
  OPT_TRANS_DEEPL,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_OLLAMA,
} from "../config";
import { fromGoogle2Text, toGoogle2Text } from "../libs/google2Text";
import { MISSING_API_KEY_ERROR } from "../libs/httpError";
import { kissLog } from "../libs/log";
import { TEXT_FORMAT_HTML, TEXT_FORMAT_TEXT } from "./textFormat";

// 本機或使用者自訂的 AI 服務不一定需要金鑰
const KEY_OPTIONAL_AI_TYPES = new Set([
  OPT_TRANS_OLLAMA,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_CUSTOMIZE,
]);

// 需要金鑰的付費機器翻譯
const PAID_MACHINE_TYPES = [
  OPT_TRANS_DEEPL,
  OPT_TRANS_AZUREAI,
  OPT_TRANS_CLOUDFLAREAI,
];

export const API_TYPES_REQUIRING_KEY = new Set([
  ...Array.from(API_SPE_TYPES.ai).filter(
    (apiType) => !KEY_OPTIONAL_AI_TYPES.has(apiType)
  ),
  ...PAID_MACHINE_TYPES,
]);

const BUILTIN_URLS = new Map(
  DEFAULT_API_LIST.map(({ apiType, url }) => [apiType, url || ""])
);

// 匯入或同步來的設定可能帶著非字串欄位，一律當成空字串，避免 .trim() 拋錯
const trimText = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * 是否填了金鑰。多組金鑰以換行或逗號分隔，只剩分隔符號時視同沒填（與送出請求時挑金鑰的規則一致）。
 * 設定頁的首次使用引導也用這個判斷，兩邊才不會一個說已設定、一個卻改用 Google 翻譯。
 *
 * @param {*} key 設定裡的 key 欄位
 * @returns {boolean}
 */
export const hasApiKey = (key) =>
  typeof key === "string" && key.split(/\n|,/).some((item) => item.trim());

// 使用者改過網址（自架或代理服務）就可能不需要金鑰，不替換
const usesBuiltinUrl = ({ apiType, url }) => {
  const trimmed = trimText(url);
  return !trimmed || trimmed === BUILTIN_URLS.get(apiType);
};

// 自訂 header 可能自行帶上驗證資訊，不替換。
// 請求 hook（reqHook）不再執行（Sval 已移除，見 apis/trans.js），留在舊設定裡也不算
const hasCustomAuth = ({ customHeader }) => Boolean(trimText(customHeader));

/**
 * 判斷這個服務設定是否因缺少金鑰而需要改用預設服務。
 * 這也是「需要金鑰的服務算不算設定好了」的唯一標準：設定頁的首次使用引導直接沿用。
 *
 * @param {Object|null|undefined} apiSetting 翻譯服務設定
 * @returns {boolean}
 */
export const needsKeyFallback = (apiSetting) =>
  Boolean(apiSetting) &&
  API_TYPES_REQUIRING_KEY.has(apiSetting.apiType) &&
  !hasApiKey(apiSetting.key) &&
  usesBuiltinUrl(apiSetting) &&
  !hasCustomAuth(apiSetting);

// 每個服務只記錄一次，避免整頁翻譯時洗版
const loggedApiSlugs = new Set();

const logFallbackOnce = (apiSlug) => {
  if (loggedApiSlugs.has(apiSlug)) {
    return;
  }
  loggedApiSlugs.add(apiSlug);
  kissLog(
    `${apiSlug} has no API key, translating with ${DEFAULT_API_SETTING.apiSlug} instead.`
  );
};

/**
 * 缺少金鑰時回傳預設服務設定，否則回傳原本的設定（同一個物件）。
 *
 * @param {Object} apiSetting 使用者選用的翻譯服務設定
 * @returns {Object} 實際要使用的翻譯服務設定
 */
export const resolveKeyFallbackSetting = (apiSetting) => {
  if (!needsKeyFallback(apiSetting)) {
    return apiSetting;
  }
  logFallbackOnce(apiSetting.apiSlug);
  return DEFAULT_API_SETTING;
};

// Google 2 走 translateHtml。純文字要比照劃詞框直接選 Google 2 時的做法：送出前跳脫 HTML、保留換行，收到後再還原。
// 已序列化的 HTML（整頁翻譯）本來就是 translateHtml 要的格式，比照直接選 Google 2 的整頁翻譯原樣送出、原樣交回：
// 再跳脫一次的話，Google 只會還原一層，解碼後網頁上當成文字顯示的 <b> 就變成真的標籤寫進 innerHTML
const isGoogle2 = (apiSetting) => apiSetting?.apiType === OPT_TRANS_GOOGLE_2;

const needsPlainTextConversion = (apiSetting, textFormat) =>
  isGoogle2(apiSetting) && textFormat !== TEXT_FORMAT_HTML;

const decodeText = (text) =>
  typeof text === "string" ? fromGoogle2Text(text) : text;

const decodeChunkText = (text) => {
  if (Array.isArray(text)) {
    const [trText, ...rest] = text;
    return [decodeText(trText), ...rest];
  }
  return decodeText(text);
};

/**
 * 產生改用備援服務時的翻譯參數。
 *
 * @param {Object} params apiTranslate 的原始參數
 * @param {Object} fallbackSetting 備援服務設定
 * @param {string} [textFormat="text"] text 的格式（TEXT_FORMAT_TEXT 或 TEXT_FORMAT_HTML）
 * @returns {Object} 新的參數物件
 */
export const adaptFallbackParams = (
  params,
  fallbackSetting,
  textFormat = TEXT_FORMAT_TEXT
) => {
  const { text, onStreamChunk } = params;
  const convert = needsPlainTextConversion(fallbackSetting, textFormat);
  return {
    ...params,
    apiSetting: fallbackSetting,
    text:
      convert && typeof text === "string" && text ? toGoogle2Text(text) : text,
    onStreamChunk:
      onStreamChunk && convert
        ? (chunk) =>
            onStreamChunk({ ...chunk, text: decodeChunkText(chunk.text) })
        : onStreamChunk,
  };
};

/**
 * 把備援服務的翻譯結果還原成呼叫端預期的格式（純文字才需要解碼）。
 *
 * @param {Object} result apiTranslate 的結果
 * @param {Object} fallbackSetting 備援服務設定
 * @param {string} [textFormat="text"] text 的格式（TEXT_FORMAT_TEXT 或 TEXT_FORMAT_HTML）
 * @returns {Object} 新的結果物件
 */
export const adaptFallbackResult = (
  result,
  fallbackSetting,
  textFormat = TEXT_FORMAT_TEXT
) =>
  needsPlainTextConversion(fallbackSetting, textFormat)
    ? { ...result, trText: decodeText(result.trText) }
    : result;

/**
 * 介面上顯示的服務名稱：沒有名稱（或匯入的設定帶著不是字串的名稱）時改用 apiSlug。
 *
 * @param {{apiName?: *, apiSlug: string}} apiSetting 翻譯服務設定
 * @returns {string}
 */
export const apiDisplayName = ({ apiName, apiSlug }) =>
  trimText(apiName) || apiSlug;

/**
 * 選用的服務需要金鑰卻沒填、又不准改用 Google 時丟的錯誤。在送出前就丟，文字不會離開電腦。
 * 以前會照樣把文字送到選用的服務（不帶金鑰），再被對方拒絕；
 * Chrome 線上應用程式商店要求不能把使用者資料送給沒有說明過的對象，這種白送一趟的也不行。
 *
 * AI 詞典、AI 斷句與上下文增強也用它，只是這些功能本來就不能改用 Google（canFallback: false），
 * 錯誤訊息就只請使用者填金鑰，不提 Google 備援的開關。
 *
 * @param {{apiName?: *, apiSlug: string}} apiSetting 翻譯服務設定
 * @param {Object} [options]
 * @param {boolean} [options.canFallback=true] 這個功能打開 Google 備援後能不能翻
 * @returns {Error} name 是 MISSING_API_KEY_ERROR，apiName 是介面上顯示的服務名稱，canFallback 同上
 */
export const createMissingApiKeyError = (
  apiSetting,
  { canFallback = true } = {}
) => {
  const apiName = apiDisplayName(apiSetting);
  return Object.assign(new Error(`"${apiName}" has no API key`), {
    name: MISSING_API_KEY_ERROR,
    apiName,
    canFallback: canFallback !== false,
  });
};

const describeFallback = (apiSetting, fallbackSetting) => ({
  fromApiSlug: apiSetting.apiSlug,
  fromApiName: apiDisplayName(apiSetting),
  apiSlug: fallbackSetting.apiSlug,
  apiName: apiDisplayName(fallbackSetting),
});

/**
 * 送出前先判斷這次會不會改用備援服務（與 apiTranslate 用同一個判斷），讓劃詞翻譯框
 * 在載入中、翻譯成功或失敗時都標出文字實際送往的服務。不記錄 log，因為還沒有送出任何東西。
 *
 * @param {Object|null|undefined} apiSetting 使用者選用的翻譯服務設定
 * @param {boolean} [fallbackOnMissingKey=true] 是否允許改用備援服務（傳 isKeyFallbackEnabled(setting)）
 * @returns {{fromApiSlug: string, fromApiName: string, apiSlug: string, apiName: string}|null}
 *   會改用備援服務時回傳說明，否則為 null
 */
export const getKeyFallbackInfo = (apiSetting, fallbackOnMissingKey = true) =>
  fallbackOnMissingKey && needsKeyFallback(apiSetting)
    ? describeFallback(apiSetting, DEFAULT_API_SETTING)
    : null;

// describeMissingKey 的兩種情況：改用 Google 翻譯、或不送出
export const KEY_STATUS_FALLBACK = "fallback";
export const KEY_STATUS_MISSING = "missing";

/**
 * 選用的服務還沒填金鑰時，這次翻譯實際會怎麼處理，給 Popup、網頁內的 Cocogo 面板與
 * YouTube 字幕選單標示用。判斷與 apiTranslate 相同：
 * - 允許改用 Google：{ status: "fallback", fromApiSlug, fromApiName, apiSlug, apiName }
 * - 不允許（開關關閉或還沒同意使用第三方服務），文字不會送出：{ status: "missing", apiSlug, apiName }
 * 不需要金鑰或已經填了金鑰時回傳 null。
 *
 * @param {Object|null|undefined} apiSetting 使用者選用的翻譯服務設定
 * @param {boolean} fallbackOnMissingKey 是否允許改用備援服務（傳 isKeyFallbackActive(setting)）
 * @returns {{status: string, apiSlug: string, apiName: string, fromApiSlug?: string, fromApiName?: string}|null}
 */
export const describeMissingKey = (apiSetting, fallbackOnMissingKey) => {
  if (!needsKeyFallback(apiSetting)) {
    return null;
  }
  if (fallbackOnMissingKey) {
    return {
      status: KEY_STATUS_FALLBACK,
      ...describeFallback(apiSetting, DEFAULT_API_SETTING),
    };
  }
  return {
    status: KEY_STATUS_MISSING,
    apiSlug: apiSetting.apiSlug,
    apiName: apiDisplayName(apiSetting),
  };
};

/**
 * describeMissingKey 的結果轉成介面文字：「Google 翻譯（{name} 尚未設定金鑰）」或
 * 「{name} 尚未設定金鑰，不會送出翻譯」。服務名稱是使用者自己取的，用函式當替換值，
 * 名稱裡的 $&、$$ 才不會被 String.replace 當成替換樣式。
 *
 * @param {Function} i18n 介面文字函式
 * @param {ReturnType<typeof describeMissingKey>} keyStatus
 * @returns {string} 不需要標示時是空字串
 */
export const formatMissingKeyLabel = (i18n, keyStatus) => {
  if (!keyStatus) {
    return "";
  }
  const isFallback = keyStatus.status === KEY_STATUS_FALLBACK;
  const name = isFallback ? keyStatus.fromApiName : keyStatus.apiName;
  return i18n(
    isFallback ? "key_fallback_service" : "key_missing_service"
  ).replace("{name}", () => name);
};

/**
 * 在備援服務的翻譯結果附上 keyFallback：使用者選的服務與實際翻譯的服務，
 * 內容與 getKeyFallbackInfo 相同。只在每次呼叫時附上，不寫進翻譯快取。
 *
 * @param {Object} result apiTranslate 的結果（不會被修改）
 * @param {Object} apiSetting 使用者選用的翻譯服務設定
 * @param {Object} fallbackSetting 實際翻譯的備援服務設定
 * @returns {Object} 新的結果物件，多了 keyFallback: { fromApiSlug, fromApiName, apiSlug, apiName }
 */
export const markKeyFallbackResult = (result, apiSetting, fallbackSetting) => ({
  ...result,
  keyFallback: describeFallback(apiSetting, fallbackSetting),
});
