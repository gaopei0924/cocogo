/**
 * @file apiUsage.js
 * @description 翻譯服務「被哪些地方選用」的查詢，以及下拉選單存著「選單裡沒有的服務」時的狀態。
 * 都是純函式：設定頁刪除服務前的提醒、各個翻譯服務選單與 Popup 共用同一套判斷。
 */

import { GLOBAL_KEY } from "../config";

// 一個服務可能被選用的地方
export const API_USAGE_GLOBAL_RULE = "global_rule"; // 全域規則（網頁翻譯）
export const API_USAGE_RULES = "rules"; // 個人規則（個別網站）
export const API_USAGE_INPUT = "input"; // 輸入框翻譯
export const API_USAGE_SUBTITLE = "subtitle"; // 字幕翻譯
export const API_USAGE_SUBTITLE_SEG = "subtitle_seg"; // 字幕 AI 斷句
export const API_USAGE_SUBTITLE_CONTEXT = "subtitle_context"; // 字幕上下文增強
export const API_USAGE_TRANBOX = "tranbox"; // 劃詞翻譯框
export const API_USAGE_AI_DICT = "ai_dict"; // AI 詞典

// 「改用 Google 或停止翻譯」的地方：服務不見時，網頁與字幕翻譯會退回預設服務或停下（見 libs/missingService.js）
const TRANSLATING_USAGES = new Set([
  API_USAGE_GLOBAL_RULE,
  API_USAGE_RULES,
  API_USAGE_SUBTITLE,
]);

// 選單裡代表「不使用」的值
const OFF_VALUE = "-";

const isSlug = (value) => typeof value === "string" && value.trim() !== "";

/**
 * 找出一個翻譯服務目前被哪些地方選用。關掉的功能（輸入框翻譯、劃詞翻譯、字幕翻譯）不列：
 * 那裡留著的選擇要等使用者重新打開才用得到，選單到時會標出來。
 *
 * @param {string} apiSlug 翻譯服務代號
 * @param {Object} [sources]
 * @param {Array<Object>} [sources.rules] 個人規則清單（含全域規則 "*"）
 * @param {Object} [sources.setting] 全域設定
 * @returns {Array<{type: string, patterns?: string[]}>} 依固定順序列出；個人規則附上網址清單
 */
export const findApiUsages = (apiSlug, { rules, setting } = {}) => {
  // "*"（跟隨全域規則）與 "-"（不使用）是選單的特殊值，不是服務
  if (!isSlug(apiSlug) || apiSlug === GLOBAL_KEY || apiSlug === OFF_VALUE) {
    return [];
  }

  const usages = [];
  const ruleList = (Array.isArray(rules) ? rules : []).filter(
    (rule) => rule && rule.apiSlug === apiSlug
  );
  if (ruleList.some((rule) => rule.pattern === GLOBAL_KEY)) {
    usages.push({ type: API_USAGE_GLOBAL_RULE });
  }
  const patterns = ruleList
    .map((rule) => rule.pattern)
    .filter((pattern) => isSlug(pattern) && pattern !== GLOBAL_KEY);
  if (patterns.length > 0) {
    usages.push({ type: API_USAGE_RULES, patterns });
  }

  const { inputRule, subtitleSetting, tranboxSetting } = setting || {};
  if (inputRule?.transOpen !== false && inputRule?.apiSlug === apiSlug) {
    usages.push({ type: API_USAGE_INPUT });
  }
  if (subtitleSetting && subtitleSetting.enabled !== false) {
    if (subtitleSetting.apiSlug === apiSlug) {
      usages.push({ type: API_USAGE_SUBTITLE });
    }
    if (subtitleSetting.segSlug === apiSlug) {
      usages.push({ type: API_USAGE_SUBTITLE_SEG });
    }
    if (subtitleSetting.aiContextSlug === apiSlug) {
      usages.push({ type: API_USAGE_SUBTITLE_CONTEXT });
    }
  }
  if (tranboxSetting && tranboxSetting.transOpen !== false) {
    if (
      Array.isArray(tranboxSetting.apiSlugs) &&
      tranboxSetting.apiSlugs.includes(apiSlug)
    ) {
      usages.push({ type: API_USAGE_TRANBOX });
    }
    if (tranboxSetting.aiDictApiSlug === apiSlug) {
      usages.push({ type: API_USAGE_AI_DICT });
    }
  }

  return usages;
};

/**
 * 這些用途裡有沒有「網頁或字幕翻譯」：服務不見時它們會改用 Google 翻譯或停下，要另外說明。
 *
 * @param {Array<{type: string}>} usages findApiUsages 的結果
 * @returns {boolean}
 */
export const hasTranslatingUsage = (usages) =>
  (Array.isArray(usages) ? usages : []).some(({ type }) =>
    TRANSLATING_USAGES.has(type)
  );

// 選單存的服務不在選項裡時的三種情況
export const STALE_API_MISSING = "missing"; // 清單裡已經沒有這個服務（被刪除，或規則來自別台電腦）
export const STALE_API_DISABLED = "disabled"; // 服務還在，只是停用了
export const STALE_API_HIDDEN = "hidden"; // 服務還在也沒停用，只是這個選單不列（例如只列 AI 服務的選單）

const toSlug = (option) =>
  typeof option === "string" ? option : option?.apiSlug;

/**
 * 翻譯服務選單目前存的值裡，哪些不在選項中。MUI 的選單遇到選項以外的值會顯示成一片空白，
 * 看不出是服務被刪了還是停用了；呼叫端替每一個補上一個選項並標出來。不會改動已儲存的值。
 *
 * @param {string|string[]} value 選單目前的值（多選時是陣列）
 * @param {Object} [context]
 * @param {Array<string|{apiSlug: string}>} [context.options] 選單列出的服務
 * @param {Array<Object>} [context.transApis] 設定裡全部的翻譯服務（含停用的）
 * @param {string[]} [context.ignore] 不是服務代號的特殊值（"*" 跟隨全域規則、"-" 不使用）
 * @returns {Array<{slug: string, status: string, name: string}>} 沒有問題時是空陣列
 */
export const findStaleApiValues = (
  value,
  { options = [], transApis = [], ignore = [GLOBAL_KEY, OFF_VALUE] } = {}
) => {
  const offered = new Set((options || []).map(toSlug));
  const skipped = new Set(ignore || []);
  const apis = Array.isArray(transApis) ? transApis : [];
  const seen = new Set();

  return (Array.isArray(value) ? value : [value])
    .filter((slug) => {
      if (
        !isSlug(slug) ||
        offered.has(slug) ||
        skipped.has(slug) ||
        seen.has(slug)
      ) {
        return false;
      }
      seen.add(slug);
      return true;
    })
    .map((slug) => {
      const api = apis.find((item) => item?.apiSlug === slug);
      if (!api) {
        return { slug, status: STALE_API_MISSING, name: "" };
      }
      return {
        slug,
        status: api.isDisabled ? STALE_API_DISABLED : STALE_API_HIDDEN,
        name: isSlug(api.apiName) ? api.apiName : slug,
      };
    });
};

/**
 * 補上的選項要顯示的文字：「（已刪除或不存在的服務）」、「名稱（已停用）」或原本的名稱。
 * 服務名稱是使用者自己取的，用函式當替換值，名稱裡的 $&、$$ 才不會被當成替換樣式。
 *
 * @param {Function} i18n 介面文字函式
 * @param {{status: string, name: string}} stale findStaleApiValues 的一筆結果
 * @returns {string}
 */
export const formatStaleApiLabel = (i18n, stale) => {
  if (stale.status === STALE_API_MISSING) {
    return i18n("api_option_missing");
  }
  if (stale.status === STALE_API_DISABLED) {
    return i18n("api_option_disabled").replace("{name}", () => stale.name);
  }
  return stale.name;
};

/**
 * 選單下方的說明：有服務找不到時請使用者重選（算錯誤）；只有停用的就提醒一下。
 *
 * @param {Function} i18n 介面文字函式
 * @param {Array<{status: string}>} stales findStaleApiValues 的結果
 * @returns {{error: boolean, helperText: string}}
 */
export const describeStaleApiValues = (i18n, stales) => {
  const list = Array.isArray(stales) ? stales : [];
  if (list.some(({ status }) => status === STALE_API_MISSING)) {
    return { error: true, helperText: i18n("api_option_missing_helper") };
  }
  if (list.some(({ status }) => status === STALE_API_DISABLED)) {
    return { error: false, helperText: i18n("api_option_disabled_helper") };
  }
  return { error: false, helperText: "" };
};
