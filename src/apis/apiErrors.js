/**
 * @file apiErrors.js
 * @description 把翻譯服務回傳的技術性錯誤轉成使用者看得懂、知道怎麼處理的訊息。
 * 目前只處理「模型已停用或不存在」：其他錯誤一律原樣回傳，保留原本的除錯資訊。
 */

import { API_SPE_TYPES, newI18n } from "../config";
import { getSettingWithDefault } from "../libs/storage";
import { DEFAULT_UI_LANG } from "../libs/uiLanguage";
import {
  MODEL_UNAVAILABLE_ERROR,
  extractProviderMessage,
  isModelUnavailableError,
  parseHttpError,
} from "../libs/httpError";
import { kissLog } from "../libs/log";

// 名稱定義在 libs/httpError，讓內容腳本不必為了這個常數載入 apis 層
export { MODEL_UNAVAILABLE_ERROR };

const MODEL_UNAVAILABLE_KEY = "model_unavailable_hint";
const PROVIDER_MESSAGE_KEY = "model_unavailable_detail";

/**
 * 讀取介面語言；讀不到設定時回退繁體中文。
 *
 * @returns {Promise<string>} 介面語言代碼
 */
const resolveUiLang = async () => {
  try {
    const setting = await getSettingWithDefault();
    return setting?.uiLang || DEFAULT_UI_LANG;
  } catch (err) {
    kissLog("resolve ui lang for api error", err);
    return DEFAULT_UI_LANG;
  }
};

// 讀取介面語言的文案（缺字時由 newI18n 退回繁體中文、再退回英文），並代入 {name} 參數
const formatI18n = (uiLang, key, values) => {
  const template = newI18n(uiLang)(key);
  // 用函式替換，避免模型名稱或服務商訊息裡的 $& 之類字元被當成替換語法
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(values, name) ? values[name] : match
  );
};

/**
 * 產生「模型已停用」的提示文字；有服務商訊息時附在後面，
 * 因為同樣的錯誤碼也可能是權限或帳號設定問題，原因要讓使用者看得到。
 *
 * @param {string} uiLang 介面語言代碼
 * @param {string} model 模型名稱
 * @param {string} [providerMessage=""] 服務商回傳的錯誤訊息
 * @returns {string} 提示文字
 */
export const formatModelUnavailableMessage = (
  uiLang,
  model,
  providerMessage = ""
) => {
  const hint = formatI18n(uiLang, MODEL_UNAVAILABLE_KEY, { model });
  return providerMessage
    ? `${hint}${formatI18n(uiLang, PROVIDER_MESSAGE_KEY, {
        detail: providerMessage,
      })}`
    : hint;
};

/**
 * 若錯誤代表 AI 服務的模型已停用或不存在，回傳帶操作指引的新錯誤；否則原樣回傳。
 *
 * @param {Error} error 請求層丟出的錯誤
 * @param {{apiType?: string, model?: string}} [apiSetting] 本次使用的翻譯服務設定
 * @returns {Promise<Error>} 轉換後（或原本）的錯誤
 */
export const toFriendlyApiError = async (error, { apiType, model } = {}) => {
  if (
    !error ||
    error.name === "AbortError" ||
    error.name === MODEL_UNAVAILABLE_ERROR
  ) {
    return error;
  }
  if (!model || !API_SPE_TYPES.ai.has(apiType)) {
    return error;
  }
  const detail = parseHttpError(error);
  if (!isModelUnavailableError(detail)) {
    return error;
  }

  const uiLang = await resolveUiLang();
  const providerMessage = extractProviderMessage(detail.response);
  return Object.assign(
    new Error(formatModelUnavailableMessage(uiLang, model, providerMessage)),
    {
      name: MODEL_UNAVAILABLE_ERROR,
      cause: error,
    }
  );
};
