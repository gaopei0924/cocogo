/**
 * @file dictPrompt.js
 * @description AI 詞典提示詞的語言版本。獨立成一個檔案：apis/index.js 算快取簽章、
 * apis/trans.js 送出請求，兩邊要用同一個判斷。
 */
import {
  defaultDictPrompt,
  defaultDictUserPrompt,
  defaultDictPromptZhTW,
  defaultDictUserPromptZhTW,
} from "../config";

const LANG_ZH_TW = "zh-TW";

/**
 * AI 詞典實際要用的提示詞。
 * 目標語言是 zh-TW、而且設定用的還是內建那一份（整份簡體字）時，換成臺灣繁體中文版；
 * 其他語言、自訂的詞典提示詞原樣回傳（同一個物件）。
 * 快取簽章也用這個結果計算（apis/index.js 的 apiDict）：只有換了提示詞的 zh-TW 查詢會重新查一次，
 * 其他語言的詞典快取鍵不變。
 * 已經換過的設定再傳進來不會再變（提示詞已經不是內建的簡體版）。
 *
 * @param {Object} apiSetting 已解析出提示詞的服務設定
 * @param {string} toLang 目標語言代碼
 * @returns {Object} 可以直接交給 handleDict 的服務設定
 */
export const resolveDictPromptSetting = (apiSetting, toLang) => {
  if (
    toLang !== LANG_ZH_TW ||
    apiSetting?.dictPrompt !== defaultDictPrompt ||
    (apiSetting.dictUserPrompt ?? defaultDictUserPrompt) !==
      defaultDictUserPrompt
  ) {
    return apiSetting;
  }
  return {
    ...apiSetting,
    dictPrompt: defaultDictPromptZhTW,
    dictUserPrompt: defaultDictUserPromptZhTW,
  };
};
