import { decodeHTMLEntities } from "./html";

/**
 * Google2 走 translateHtml 接口：原始換行會被當成 HTML 空白折疊，回傳的文字也是 HTML 跳脫過的。
 * 純文字場景（劃詞翻譯框、輸入框翻譯）送出前後要各轉換一次。
 */

// 送出前：先跳脫 HTML 特殊字元（否則 <Enter>、a<b 會被當成標籤吃掉），再用 br 保留換行
export const toGoogle2Text = (text) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n|\r|\n/g, "<br>");

// 收到後：br 轉回換行，再還原 HTML 實體
export const fromGoogle2Text = (text) =>
  decodeHTMLEntities(text.replace(/<br\s*\/?>[\t ]*/gi, "\n"));
