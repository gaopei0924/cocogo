/**
 * @file langOptions.js
 * @description 語言下拉選單的顯示用整理。config/api.js 的語言清單同時是 AI 提示詞與規則驗證的資料來源，
 * 不能直接改名，只在畫面上換成介面語言的文字。
 */

// 原文語言清單裡代表「自動偵測」的語言代碼
const AUTO_LANG = "auto";

/**
 * 把語言選項裡的「auto」換成介面語言的「自動偵測」，其他項目原封不動。
 *
 * 回傳新的陣列，不改動傳進來的清單（原本的「AutoDetect」還要送進 AI 提示詞）。
 *
 * @param {Array<[string, string]>} options 語言選項，例如 OPT_LANGS_FROM_REVERSED
 * @param {(key: string) => string} i18n 介面文案函式（useI18n 或 newI18n 的回傳值）
 * @returns {Array<[string, string]>} 顯示用的語言選項
 */
export const localizeLangOptions = (options, i18n) =>
  options.map((option) =>
    option[0] === AUTO_LANG ? [AUTO_LANG, i18n("lang_auto_detect")] : option
  );

/**
 * 語言名稱的前半段，給窄的選單顯示已選的值：「繁體中文 - Traditional Chinese」→「繁體中文」。
 * 沒有「 - 」的名稱（例如「自動偵測」）原樣回傳。
 *
 * @param {string} name 語言選項的名稱
 * @returns {string}
 */
export const shortLangName = (name) => {
  const text = typeof name === "string" ? name : String(name ?? "");
  const [head] = text.split(" - ");
  return head.trim() || text;
};
