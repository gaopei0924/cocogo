import { toDocumentLang, usesFullwidthPunctuation } from "./uiLanguage";

// 生詞本匯出檔（TXT／Markdown／CSV 第一行）的標題與欄位名稱跟著介面語言。
// 原本寫死簡體中文，日期也固定用中國大陸格式（toLocaleString("zh-CN")），
// 繁中、英文、日文、韓文使用者匯出來都是簡體字。
// CSV 的欄位名稱（Word, Phonetic…）維持英文：Anki、Excel 匯入時比較好對欄位。

// 介面語言表裡沒有這個字時的備援（例如 YouTube 字幕清單沒拿到翻譯函式）
const FALLBACK_LABELS = {
  words_export_title: "Vocabulary export",
  words_export_time: "Exported",
  words_export_phonetic: "Phonetic",
  words_export_definition: "Definition",
  words_export_examples: "Examples",
  words_export_video_title: "Video title",
  words_export_video_link: "Video link",
  words_export_jump_to_time: "Jump to this moment",
};

/**
 * 匯出檔用到的文字。
 * @param {(key: string) => string} [i18n] 介面語言的翻譯函式
 */
export const exportLabels = (i18n = () => "") => {
  const t = (key) => i18n(key) || FALLBACK_LABELS[key];
  return {
    title: t("words_export_title"),
    time: t("words_export_time"),
    phonetic: t("words_export_phonetic"),
    definition: t("words_export_definition"),
    examples: t("words_export_examples"),
    videoTitle: t("words_export_video_title"),
    videoLink: t("words_export_video_link"),
    jumpToTime: t("words_export_jump_to_time"),
  };
};

/**
 * 「標籤」後面的冒號：中日文用全形「：」，其他語言用半形「:」。
 * @param {string} [uiLang]
 */
export const exportColon = (uiLang) =>
  usesFullwidthPunctuation(uiLang) ? "：" : ":";

/**
 * 「標籤：內容」一行。
 * @param {string} label
 * @param {string} value
 * @param {string} [uiLang]
 */
export const exportLine = (label, value, uiLang) =>
  usesFullwidthPunctuation(uiLang)
    ? `${label}：${value}`
    : `${label}: ${value}`;

/**
 * 匯出時間，用介面語言的日期格式；沒給語言就用瀏覽器預設。
 * @param {string} [uiLang]
 * @param {Date} [date]
 */
export const formatExportTime = (uiLang, date = new Date()) => {
  try {
    return date.toLocaleString(uiLang ? toDocumentLang(uiLang) : undefined);
  } catch (err) {
    return date.toISOString();
  }
};
