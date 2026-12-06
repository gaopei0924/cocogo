import { Fragment } from "react";
import Box from "@mui/material/Box";
import {
  API_USAGE_AI_DICT,
  API_USAGE_GLOBAL_RULE,
  API_USAGE_INPUT,
  API_USAGE_RULES,
  API_USAGE_SUBTITLE,
  API_USAGE_SUBTITLE_CONTEXT,
  API_USAGE_SUBTITLE_SEG,
  API_USAGE_TRANBOX,
  hasTranslatingUsage,
} from "../../libs/apiUsage";

// 個人規則最多列出幾個網址，其餘用刪節號帶過，確認框才不會被一長串網址撐爆
const MAX_LISTED_PATTERNS = 3;

// 代入 {name} 參數；用函式替換，服務名稱與網址裡的 $& 之類字元才不會被當成替換語法
const fill = (template, values) =>
  template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(values, name)
      ? String(values[name])
      : match
  );

// 「頁面：欄位」，名稱直接用側欄與欄位上的文字，使用者才找得到要去哪裡改
const fieldLabel = (i18n, page, field) =>
  fill(i18n("api_usage_field"), { page: i18n(page), field: i18n(field) });

/**
 * 把一個服務的用途轉成確認框裡的一行行文字。
 *
 * @param {Array<{type: string, patterns?: string[]}>} usages libs/apiUsage.js findApiUsages 的結果
 * @param {Function} i18n 介面文字函式
 * @returns {string[]}
 */
export const formatApiUsageLines = (usages, i18n) =>
  (Array.isArray(usages) ? usages : [])
    .map(({ type, patterns = [] }) => {
      switch (type) {
        case API_USAGE_GLOBAL_RULE:
          return i18n("api_usage_global_rule");
        case API_USAGE_RULES: {
          const listed = patterns
            .slice(0, MAX_LISTED_PATTERNS)
            .join(i18n("api_usage_separator"));
          return fill(i18n("api_usage_rules"), {
            count: patterns.length,
            patterns:
              patterns.length > MAX_LISTED_PATTERNS ? `${listed}…` : listed,
          });
        }
        case API_USAGE_INPUT:
          return i18n("input_translate");
        case API_USAGE_SUBTITLE:
          return i18n("subtitle_translate");
        case API_USAGE_SUBTITLE_SEG:
          return fieldLabel(i18n, "subtitle_translate", "ai_segmentation");
        case API_USAGE_SUBTITLE_CONTEXT:
          return fieldLabel(i18n, "subtitle_translate", "ai_enhanced_context");
        case API_USAGE_TRANBOX:
          return i18n("selection_translate");
        case API_USAGE_AI_DICT:
          return fieldLabel(i18n, "selection_translate", "ai_dict_api");
        default:
          return "";
      }
    })
    .filter(Boolean);

/**
 * 刪除後會怎樣。網頁與字幕翻譯找不到服務時，使用者允許才改用 Google，否則停下、文字不送出
 * （見 libs/missingService.js）；輸入框翻譯、選取文字翻譯與 AI 功能一律不改用其他服務。
 *
 * @param {Array<{type: string}>} usages 要刪除的服務合起來的用途
 * @param {Function} i18n 介面文字函式
 * @param {boolean} fallbackActive 是否允許改用 Google（isKeyFallbackActive(setting)）
 * @returns {string[]}
 */
export const formatApiDeleteOutcome = (usages, i18n, fallbackActive) => {
  const list = Array.isArray(usages) ? usages : [];
  const lines = [];
  if (hasTranslatingUsage(list)) {
    lines.push(
      i18n(fallbackActive ? "api_usage_after_google" : "api_usage_after_stop")
    );
  }
  if (list.some((usage) => !hasTranslatingUsage([usage]))) {
    lines.push(i18n("api_usage_after_repick"));
  }
  return lines;
};

const blockSx = { display: "block", mt: 1.5 };
const lineSx = { display: "block", pl: 2 };

/**
 * 刪除翻譯服務前的確認內容。沒有任何地方在用時就是原本那一句（字串）；有的話在後面列出
 * 哪些地方正在用、刪除後會怎樣。確認框的內文是一個段落（<p>），所以每一行用 block 的 span，不用清單標籤。
 *
 * @param {Object} params
 * @param {Function} params.i18n 介面文字函式
 * @param {string} params.question 原本的確認句（刪除「名稱」？／確定要刪除選取的 N 個翻譯服務嗎？）
 * @param {Array<{name: string, usages: Array}>} params.targets 要刪除的服務與各自的用途
 * @param {boolean} params.fallbackActive 是否允許改用 Google
 * @returns {string|React.ReactNode}
 */
export function buildApiDeleteMessage({
  i18n,
  question,
  targets,
  fallbackActive,
}) {
  const used = (Array.isArray(targets) ? targets : []).filter(
    ({ usages }) => Array.isArray(usages) && usages.length > 0
  );
  if (used.length === 0) {
    return question;
  }

  // 只刪一個時不必重複服務名稱；一次刪好幾個才標出是哪一個在用
  const single = targets.length === 1;
  const outcome = formatApiDeleteOutcome(
    used.flatMap(({ usages }) => usages),
    i18n,
    fallbackActive
  );

  return (
    <>
      {question}
      {used.map(({ name, usages }, index) => (
        // 清單順序固定、名稱可能重複，所以用索引當 key
        <Fragment key={index}>
          <Box component="span" sx={blockSx}>
            {single
              ? i18n("api_usage_intro")
              : fill(i18n("api_usage_intro_named"), { name })}
          </Box>
          {formatApiUsageLines(usages, i18n).map((line) => (
            <Box component="span" key={line} sx={lineSx}>
              {`• ${line}`}
            </Box>
          ))}
        </Fragment>
      ))}
      {outcome.map((line) => (
        <Box component="span" key={line} sx={blockSx}>
          {line}
        </Box>
      ))}
    </>
  );
}
