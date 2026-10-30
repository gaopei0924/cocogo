/**
 * @file documentType.js
 * @description 依 document.contentType 判斷內容腳本要不要在這份文件上啟動。
 *
 * 內容腳本（common.js）與 Popup 共用同一份規則：
 * 內容腳本據此決定要不要提早結束；Popup 據此判斷「重新整理有沒有用」。
 */

const normalize = (contentType) =>
  typeof contentType === "string" ? contentType.toLowerCase() : "";

/**
 * 是否為 PDF 文件（內容腳本只開划詞翻譯框，不整頁翻譯）。
 *
 * @param {unknown} contentType document.contentType
 * @returns {boolean}
 */
export const isPdfContentType = (contentType) =>
  normalize(contentType).includes("application/pdf");

/**
 * 內容腳本是否會在這種文件上啟動：網頁、純文字與 PDF 會；
 * JSON、圖片、影音等其他文件會提早結束，不註冊任何訊息監聽。
 *
 * @param {unknown} contentType document.contentType
 * @returns {boolean}
 */
export const isTranslatableContentType = (contentType) => {
  const type = normalize(contentType);
  return type.includes("text") || type.includes("html") || isPdfContentType(type);
};
