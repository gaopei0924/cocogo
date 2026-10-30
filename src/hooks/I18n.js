import { useEffect } from "react";
import { useSetting } from "./Setting";
import { I18N, URL_RAW_PREFIX } from "../config";
import { useGet } from "./Fetch";
import { applyDocumentLang } from "../libs/uiLanguage";

// 目前語言缺字時的備援順序：先用繁體中文（主要使用者），再用英文
const FALLBACK_UI_LANGS = ["zh_TW", "en"];

// 中日文介面用全形括號，其他語言用半形括號加空格
const FULLWIDTH_BRACKET_LANGS = new Set(["zh", "zh_TW", "ja"]);

const hasText = (value) => typeof value === "string" && value !== "";

/**
 * 從字典取出指定語言的文案；缺字時依序退回 zh_TW、en，最後才用 defaultText。
 *
 * 空字串視同缺字，避免畫面上出現空白標籤。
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
 * 取得多語言文字的工具函式
 * @param {string} uiLang 目前介面語言（如 "zh_TW"、"en"）
 * @param {string} key 翻譯鍵名
 * @param {string} defaultText 預設備用文字
 * @returns {string} 本地化後的文字
 */
export const getI18n = (uiLang, key, defaultText = "") =>
  resolveI18nText(I18N, uiLang, key, defaultText);

/**
 * 在標籤後面加上快捷鍵提示，例如「翻譯（Alt+Q）」或「Translate (Alt+Q)」。
 *
 * @param {string} label 標籤文字
 * @param {string} [shortcut] 快捷鍵；沒有設定時只回傳標籤
 * @param {string} uiLang 目前介面語言
 * @returns {string} 帶快捷鍵提示的標籤
 */
export const withShortcutHint = (label, shortcut, uiLang) => {
  if (!shortcut) {
    return label;
  }
  return FULLWIDTH_BRACKET_LANGS.has(uiLang)
    ? `${label}（${shortcut}）`
    : `${label} (${shortcut})`;
};

// 预柯里化语言参数，返回一个只需传入 key 的获取翻译函数
export const useLangMap = (uiLang) => {
  return (key, defaultText = "") => getI18n(uiLang, key, defaultText);
};

/**
 * 界面多语言本地化的自定义 Hook
 * @returns {function} i18n(key, defaultText) 翻译函数
 */
export const useI18n = () => {
  const {
    setting: { uiLang },
  } = useSetting();
  return useLangMap(uiLang);
};

/**
 * 讓 <html lang> 跟著介面語言設定，螢幕閱讀器與中文字型回退才會選對語言。
 */
export const useDocumentLang = () => {
  const {
    setting: { uiLang },
  } = useSetting();

  useEffect(() => {
    applyDocumentLang(uiLang);
  }, [uiLang]);
};

/**
 * 获取翻译相关的 Markdown 异步静态文档内容自定义 Hook
 * @param {string} key 文档文件名键值
 * @returns {object} fetch 异步加载状态
 */
export const useI18nMd = (key) => {
  const i18n = useI18n();
  const fileName = i18n(key);
  // 从指定的 CDN 或是仓库根路径下载对应的 md 文件
  const url = fileName ? `${URL_RAW_PREFIX}/${fileName}` : "";
  return useGet(url);
};
