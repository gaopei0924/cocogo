/**
 * @file uiLanguage.js
 * @description 將瀏覽器語系對應到設定介面支援的語言代碼（見 config/i18n.js 的 UI_LANGS）。
 *
 * 刻意保持零依賴，讓 background、設定預設值與測試都能直接引用。
 */

// 產品以台灣使用者為主：無法取得瀏覽器語系時一律回退繁體中文
export const DEFAULT_UI_LANG = "zh_TW";

// 使用繁體字的中文地區與文字變體（BCP 47）
const TRADITIONAL_CHINESE_TAGS = new Set(["tw", "hk", "mo", "hant"]);

/**
 * 將 browser.i18n.getUILanguage() 回傳的語系字串對應為介面語言代碼。
 *
 * 舊版只把精確等於 "zh-TW" 的語系視為繁體，導致香港、澳門與 zh-Hant 使用者被歸入簡體介面。
 *
 * @param {unknown} lang 瀏覽器語系，例如 "zh-TW"、"zh-Hant-HK"、"ja-JP"
 * @returns {"zh_TW" | "zh" | "ja" | "ko" | "en"} 介面語言代碼
 */
export function mapBrowserLangToUiLang(lang) {
  if (typeof lang !== "string" || !lang.trim()) {
    return DEFAULT_UI_LANG;
  }

  const [primary, ...subtags] = lang.trim().toLowerCase().split(/[-_]/);

  if (primary === "zh") {
    return subtags.some((tag) => TRADITIONAL_CHINESE_TAGS.has(tag))
      ? "zh_TW"
      : "zh";
  }

  if (primary === "ja" || primary === "ko") {
    return primary;
  }

  return "en";
}
