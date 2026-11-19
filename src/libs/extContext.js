/**
 * @file extContext.js
 * @description 擴充功能執行環境失效的判斷。擴充功能被重新載入或更新後，已經開著的分頁裡
 * 舊的內容腳本還在跑，但和背景的連線全斷了：每個請求都會立刻失敗，只有重新整理分頁才會恢復。
 */

// 不從 ./client 讀 isExt：選字翻譯框等畫面都經由 pageErrorText 載入這裡，
// ./client 載入時就要讀設定檔，多這層相依只會讓不相干的畫面跟著載入失敗
import { browser } from "./browser";

// Chrome 在失效的內容腳本裡呼叫擴充功能 API 時丟出的訊息；斷線時我們自己也用同一句，判斷才一致
export const CONTEXT_INVALIDATED_MESSAGE = "Extension context invalidated.";

// 也認得包裝過的寫法，例如「Failed to connect to background: Extension context invalidated.」
const CONTEXT_INVALIDATED_RE = /Extension context invalidated/i;

/**
 * 擴充功能的執行環境是否已失效。
 * 不靠錯誤訊息的寫法：失效後 runtime.id 會變成 undefined，有些情況連讀取都會丟錯。
 * 油猴腳本與網頁版沒有擴充功能 API：./browser 載入 webextension-polyfill 會失敗，browser 是 undefined，
 * 這時一律回傳 false。擴充功能裡 browser 在載入時就拿到了，之後環境失效也不會變回 undefined。
 *
 * @param {Object} [runtime] 要檢查的 runtime 物件，預設為 browser.runtime
 * @returns {boolean}
 */
export const isExtContextLost = (runtime) => {
  if (runtime == null && !browser) {
    return false;
  }
  try {
    return !(runtime ?? browser.runtime)?.id;
  } catch {
    return true;
  }
};

/**
 * 這個錯誤是不是「擴充功能已重新載入或更新，這個分頁要重新整理」造成的。
 * 認得 Chrome 的訊息（包括經由 Port 連線失敗包裝過的寫法）；執行環境已失效時，任何錯誤都算。
 *
 * @param {*} error 翻譯流程丟出的錯誤或錯誤訊息
 * @returns {boolean}
 */
export const isContextInvalidatedError = (error) => {
  const message = typeof error === "string" ? error : error?.message;
  if (typeof message === "string" && CONTEXT_INVALIDATED_RE.test(message)) {
    return true;
  }
  return isExtContextLost();
};
