/**
 * @file apiErrors.js
 * @description 把翻譯服務回傳的技術性錯誤轉成使用者看得懂、知道怎麼處理的訊息。
 * 目前只處理「模型已停用或不存在」：其他錯誤一律原樣回傳，保留原本的除錯資訊。
 */

import { API_SPE_TYPES, newI18n } from "../config";
import { getSettingWithDefault } from "../libs/storage";
import { DEFAULT_UI_LANG } from "../libs/uiLanguage";
import { isModelUnavailableError, parseHttpError } from "../libs/httpError";
import { kissLog } from "../libs/log";

export const MODEL_UNAVAILABLE_ERROR = "ModelUnavailableError";

const MODEL_UNAVAILABLE_KEY = "model_unavailable_hint";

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

/**
 * 產生「模型已停用」的提示文字。
 *
 * @param {string} uiLang 介面語言代碼
 * @param {string} model 模型名稱
 * @returns {string} 提示文字
 */
export const formatModelUnavailableMessage = (uiLang, model) => {
  const template =
    newI18n(uiLang)(MODEL_UNAVAILABLE_KEY) ||
    newI18n(DEFAULT_UI_LANG)(MODEL_UNAVAILABLE_KEY);
  // 用函式替換，避免模型名稱裡的 $& 之類字元被當成替換語法
  return template.replace(/\{model\}/g, () => model);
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
  if (!isModelUnavailableError(parseHttpError(error))) {
    return error;
  }

  const uiLang = await resolveUiLang();
  return Object.assign(
    new Error(formatModelUnavailableMessage(uiLang, model)),
    {
      name: MODEL_UNAVAILABLE_ERROR,
      cause: error,
    }
  );
};
