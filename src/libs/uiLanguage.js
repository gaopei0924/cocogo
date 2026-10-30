/**
 * @file uiLanguage.js
 * @description 將瀏覽器語系對應到設定介面支援的語言代碼（見 config/i18n.js 的 UI_LANGS），
 * 把介面語言轉成 <html lang> 用的 BCP 47 標籤，以及介面文案缺字時的備援規則。
 *
 * 刻意保持零依賴，讓 background、設定預設值（config）、Hook 與測試都能直接引用而不形成循環引用。
 */

// 產品以台灣使用者為主：無法取得瀏覽器語系時一律回退繁體中文
export const DEFAULT_UI_LANG = "zh_TW";

// 目前語言缺字時的備援順序：先用繁體中文（主要使用者），再用英文
const FALLBACK_UI_LANGS = ["zh_TW", "en"];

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

// 用全形標點的介面語言：括號用全形、句子之間不加空格
const FULLWIDTH_PUNCTUATION_LANGS = new Set(["zh", "zh_TW", "ja"]);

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

const hasText = (value) => typeof value === "string" && value !== "";

/**
 * 從字典取出指定語言的文案；缺字時依序退回 zh_TW、en，最後才用 defaultText。
 *
 * 空字串視同缺字，避免畫面上出現空白標籤。設定頁的 getI18n（hooks/I18n.js）與
 * 頁面內使用的 newI18n（config/i18n.js）都走這一條規則。
 *
 * @param {Object} messages 字典，形如 { key: { zh_TW: "...", en: "..." } }
 * @param {string} uiLang 目前介面語言，例如 "zh_TW"
 * @param {string} key 翻譯鍵名
 * @param {string} [defaultText=""] 所有語言都缺字時的備用文字
 * @returns {string} 本地化後的文字
 */
export const resolveI18nText = (messages, uiLang, key, defaultText = "") => {
  const entry = messages?.[key];
  if (!entry) {
    return defaultText;
  }

  const text = [uiLang, ...FALLBACK_UI_LANGS]
    .map((lang) => entry[lang])
    .find(hasText);
  return text ?? defaultText;
};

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

/**
 * 介面語言是否用全形標點（中文、日文）。
 *
 * 不認得的代碼會顯示 zh_TW 文案（見 resolveI18nText），所以比照 zh_TW 判斷。
 *
 * @param {unknown} uiLang 介面語言代碼
 * @returns {boolean}
 */
export function usesFullwidthPunctuation(uiLang) {
  const lang = Object.prototype.hasOwnProperty.call(DOCUMENT_LANG_MAP, uiLang)
    ? uiLang
    : DEFAULT_UI_LANG;
  return FULLWIDTH_PUNCTUATION_LANGS.has(lang);
}

/**
 * 把幾句文案接成一段：中文、日文句子之間不加空格，其他語言用一個空格分隔。
 *
 * 分隔符號不放進文案字典：字典裡的空字串會被當成缺字而退回英文的空格。
 *
 * @param {string[]} sentences 已本地化的句子
 * @param {unknown} uiLang 介面語言代碼
 * @returns {string}
 */
export function joinSentences(sentences, uiLang) {
  return sentences.join(usesFullwidthPunctuation(uiLang) ? "" : " ");
}
