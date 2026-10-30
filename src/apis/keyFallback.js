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
import { kissLog } from "../libs/log";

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

// 多組金鑰以換行或逗號分隔，只剩分隔符號時視同沒填
const hasApiKey = (key) =>
  typeof key === "string" && key.split(/\n|,/).some((item) => item.trim());

// 使用者改過網址（自架或代理服務）就可能不需要金鑰，不替換
const usesBuiltinUrl = ({ apiType, url }) => {
  const trimmed = typeof url === "string" ? url.trim() : "";
  return !trimmed || trimmed === BUILTIN_URLS.get(apiType);
};

// 自訂 header 或請求 hook 可能自行帶上驗證資訊，不替換
const hasCustomAuth = ({ customHeader, reqHook }) =>
  Boolean(customHeader?.trim() || reqHook?.trim());

/**
 * 判斷這個服務設定是否因缺少金鑰而需要改用預設服務。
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

// 呼叫端是照原服務（純文字）準備內容的；Google 2 走 translateHtml，
// 要比照劃詞框直接選 Google 2 時的做法：送出前跳脫 HTML、保留換行，收到後再還原
const isGoogle2 = (apiSetting) => apiSetting?.apiType === OPT_TRANS_GOOGLE_2;

const decodeText = (text, apiSetting) =>
  isGoogle2(apiSetting) && typeof text === "string"
    ? fromGoogle2Text(text)
    : text;

const decodeChunkText = (text, apiSetting) => {
  if (Array.isArray(text)) {
    const [trText, ...rest] = text;
    return [decodeText(trText, apiSetting), ...rest];
  }
  return decodeText(text, apiSetting);
};

/**
 * 產生改用備援服務時的翻譯參數。
 *
 * @param {Object} params apiTranslate 的原始參數
 * @param {Object} fallbackSetting 備援服務設定
 * @returns {Object} 新的參數物件
 */
export const adaptFallbackParams = (params, fallbackSetting) => {
  const { text, onStreamChunk } = params;
  return {
    ...params,
    apiSetting: fallbackSetting,
    text:
      isGoogle2(fallbackSetting) && typeof text === "string" && text
        ? toGoogle2Text(text)
        : text,
    onStreamChunk: onStreamChunk
      ? (chunk) =>
          onStreamChunk({
            ...chunk,
            text: decodeChunkText(chunk.text, fallbackSetting),
          })
      : onStreamChunk,
  };
};

/**
 * 把備援服務的翻譯結果還原成呼叫端預期的純文字。
 *
 * @param {Object} result apiTranslate 的結果
 * @param {Object} fallbackSetting 備援服務設定
 * @returns {Object} 新的結果物件
 */
export const adaptFallbackResult = (result, fallbackSetting) => ({
  ...result,
  trText: decodeText(result.trText, fallbackSetting),
});
