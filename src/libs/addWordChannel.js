/**
 * @file addWordChannel.js
 * @description 查到的生詞 → YouTube 字幕清單的生詞本。
 *
 * 🔒 以前用 document 上名為 kiss-add-word 的 CustomEvent 傳遞，網頁腳本也能派送同名事件，
 * 把假的生詞與釋義塞進頁面內的生詞清單和它的匯出檔。發送端（subtitle/wordHover.js、
 * views/Selection/TranForm.js）與接收端（subtitle/YouTubeSubtitleList.js）都打包在同一份
 * 內容腳本裡（油猴版則是同一份 userscript），所以改走 libs/innerChannel.js 的模組內通道。
 */
import { publishInnerAction, subscribeInnerAction } from "./innerChannel";

// 內部指令名稱；其他訂閱者（劃詞翻譯框、頁面內 Popup）看到不認得的指令會直接略過
export const INNER_ADD_WORD = "add_word";

/**
 * 送出一筆查到的生詞。
 * @param {{word: string, phonetic?: string, definition?: string, examples?: object[], timestamp?: number|null}} detail
 */
export const publishAddWord = (detail) =>
  publishInnerAction({ action: INNER_ADD_WORD, args: detail });

/**
 * 訂閱查到的生詞。
 * @param {(detail: unknown) => void} listener 收到的內容由接收端自行檢查格式
 * @returns {() => void} 退訂函式
 */
export const subscribeAddWord = (listener) => {
  if (typeof listener !== "function") {
    throw new TypeError("Add-word listener must be a function.");
  }
  return subscribeInnerAction((message) => {
    if (message?.action === INNER_ADD_WORD) listener(message.args);
  });
};
