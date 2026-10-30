/**
 * @file textFormat.js
 * @description apiTranslate 收到的 text 是哪種格式。改用免金鑰的 Google 2 備援時，
 * 要靠這個決定送出前要不要跳脫 HTML、收到後要不要解碼實體。
 */

// 純文字：劃詞框、輸入框、懸停氣泡、字幕、網頁標題（預設）
export const TEXT_FORMAT_TEXT = "text";

// 已序列化的 HTML：整頁與雙語懸停翻譯（文字已跳脫、標籤換成佔位符），譯文會寫回 innerHTML
export const TEXT_FORMAT_HTML = "html";

export const TEXT_FORMATS = new Set([TEXT_FORMAT_TEXT, TEXT_FORMAT_HTML]);
