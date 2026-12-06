/**
 * @file missingService.js
 * @description 規則或字幕設定選的翻譯服務已經不在清單裡時的處理（服務被刪除、匯入了別台電腦的規則、
 * 訂閱規則指到這台電腦沒有的服務）。
 *
 * 以前一律默默改用預設服務（DEFAULT_API_SETTING，即 Google 2），而且不經過
 * 「沒有金鑰時改用 Google 翻譯」的判斷：使用者沒同意使用第三方服務、或關掉那個開關時，
 * 文字照樣送給 Google。現在只有使用者允許改用 Google（config/setting.js 的 isKeyFallbackActive）
 * 才用預設服務，否則在送出前就丟錯，文字不離開電腦。
 */

import { MISSING_SERVICE_ERROR } from "./httpError";

/**
 * 「選用的翻譯服務已經不存在、又不准改用 Google」的錯誤。在送出前就丟，文字不會離開電腦。
 * 網頁上的錯誤文字靠 name 認出它（見 libs/pageErrorText.js）。
 *
 * @returns {Error} name 是 MISSING_SERVICE_ERROR
 */
export const createMissingServiceError = () =>
  Object.assign(new Error("The selected translation service was not found"), {
    name: MISSING_SERVICE_ERROR,
  });
