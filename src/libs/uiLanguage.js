/**
 * @file uiLanguage.js
 * @description 將瀏覽器語系對應到設定介面支援的語言代碼（見 config/i18n.js 的 UI_LANGS），
 * 以及把介面語言轉成 <html lang> 用的 BCP 47 標籤。
 *
 * 刻意保持零依賴，讓 background、設定預設值與測試都能直接引用。
 */

// 產品以台灣使用者為主：無法取得瀏覽器語系時一律回退繁體中文
export const DEFAULT_UI_LANG = "zh_TW";

// 只有這些中文地區預設用簡體字；其他地區（含只寫「zh」）一律用繁體
const SIMPLIFIED_CHINESE_REGIONS = new Set(["cn", "sg"]);

// 介面語言代碼 → <html lang> 用的 BCP 47 標籤，讓螢幕閱讀器與字型回退選對語言
const DOCUMENT_LANG_MAP = {
  zh_TW: "zh-Hant-TW",
  zh: "zh-Hans",
  en: "en",
  ja: "ja",
  ko: "ko",
};

/**
 * 判斷中文語系該用繁體還是簡體介面。
 *
 * 明確寫出文字變體（Hant／Hans）時以它為準；否則只有中國、新加坡用簡體。
 *
 * @param {string[]} subtags 主語言之後的子標籤（已轉小寫）
 * @returns {"zh_TW" | "zh"} 介面語言代碼
 */
function mapChineseSubtags(subtags) {
  if (subtags.includes("hant")) {
    return "zh_TW";
  }
  if (subtags.includes("hans")) {
    return "zh";
  }
  return subtags.some((tag) => SIMPLIFIED_CHINESE_REGIONS.has(tag))
    ? "zh"
    : "zh_TW";
}

/**
 * 將 browser.i18n.getUILanguage() 回傳的語系字串對應為介面語言代碼。
 *
 * 只有 zh-CN、zh-SG 與 zh-Hans* 會用簡體介面；只寫「zh」或其他中文地區一律用繁體。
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
    return mapChineseSubtags(subtags);
  }

  if (primary === "ja" || primary === "ko") {
    return primary;
  }

  return "en";
}

/**
 * 介面語言代碼轉成 <html lang> 用的 BCP 47 標籤。
 *
 * @param {unknown} uiLang 介面語言代碼，例如 "zh_TW"
 * @returns {string} BCP 47 標籤；不認得的代碼回退為 "zh-Hant-TW"
 */
export function toDocumentLang(uiLang) {
  return DOCUMENT_LANG_MAP[uiLang] || DOCUMENT_LANG_MAP[DEFAULT_UI_LANG];
}

/**
 * 依介面語言設定頁面的 <html lang>。
 *
 * @param {unknown} uiLang 介面語言代碼
 * @param {Document} [doc] 目標文件；預設為目前頁面，缺少時直接略過
 */
export function applyDocumentLang(uiLang, doc = globalThis.document) {
  const root = doc?.documentElement;
  if (!root) {
    return;
  }
  root.lang = toDocumentLang(uiLang);
}
