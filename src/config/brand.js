/**
 * @file brand.js
 * @description 品牌顯示層與 DOM／儲存契約層的分離。
 *
 * 【顯示層】BRAND_* — 產品名、文案、色票。行銷可隨時調整，不影響任何契約。
 * 【契約層】DOM_PREFIX / TRANSLATION_TAG / STORAGE_PREFIX / SYNC_FILE_PREFIX
 *          一經上線即為相容性契約。改動視同破壞性變更，需走版本遷移流程。
 *          嚴禁由 BRAND_NAME 衍生 —— 顯示層的小調整不該靜默改掉使用者的儲存鍵
 *          與注入網頁的 DOM 契約。
 */

// ---- 顯示層（可自由變更）----
export const BRAND_NAME = process.env.REACT_APP_NAME; // "Cocogo"
// 中文顯示名。目前沿用英文品牌名 —— 若日後決定中文品牌名，只改 .env 的
// REACT_APP_NAME_CN 即可，不會動到任何契約層常量。
export const BRAND_NAME_CN = process.env.REACT_APP_NAME_CN;
export const BRAND_COLOR = "#0891B2"; // 品牌主色（與 hooks/Theme.js 的 palette.primary 一致）

// ---- 契約層（改動 = 破壞性變更）----

// CSS class 與元素 ID 前綴。必須全小寫、可含連字號。
export const DOM_PREFIX = "cocogo";

// 注入被翻譯網頁的自訂標籤名。
// ⚠️ 必須含至少一個連字號，否則不是合法的 custom element name
//    （瀏覽器會建立 HTMLUnknownElement，且 customElements.define 一律拒絕）。
//    原專案 "KISS Translator" 之所以可行，只是因為品牌名剛好有空格會被轉成連字號；
//    "Cocogo" 沒有空格，故必須在此明確指定，不可由品牌名衍生。
export const TRANSLATION_TAG = "cocogo-t";

// chrome.storage / localStorage 鍵名前綴。
export const STORAGE_PREFIX = "Cocogo";

// WebDAV / Gist 上的同步檔名前綴（使用者看得到）。
export const SYNC_FILE_PREFIX = "cocogo";
