import { useMemo } from "react";
import Box from "@mui/material/Box";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";
import { joinSentences, usesFullwidthPunctuation } from "../../libs/uiLanguage";
import { summarizeAITerms } from "../../libs/utils";

// 沒有譯文的術語最多列出幾條；術語表可能有上百條，全部列出來會把表單撐得很長
const MAX_LISTED_TERMS = 5;

/**
 * AI 術語輸入框下方的說明，加上即時的辨識結果（「已辨識 N 條術語」）。
 * 術語表以前打錯分隔符號也不會有任何反應（例如用了全形逗號），要等翻譯結果不對才發現。
 * 現在邊打邊看得到認得幾條；沒有譯文的另外列出來——可能是故意保留原文，
 * 也可能是分隔符號打錯，使用者一看就知道。
 * 用在服務設定（Apis.js）與規則（Rules.js）兩個術語輸入框的 helperText。
 *
 * @param {Object} props
 * @param {string} props.value 輸入框目前的內容
 */
export default function AiTermsHelper({ value }) {
  const i18n = useI18n();
  const uiLang = useSetting()?.setting?.uiLang;
  const { count, untranslated } = useMemo(
    () => summarizeAITerms(value),
    [value]
  );

  if (count === 0) {
    return i18n("ai_terms_helper");
  }

  const sentences = [i18n("ai_terms_count").replace("{count}", count)];
  if (untranslated.length > 0) {
    const listed = untranslated.slice(0, MAX_LISTED_TERMS);
    const terms =
      listed.join(usesFullwidthPunctuation(uiLang) ? "、" : ", ") +
      (untranslated.length > listed.length ? "…" : "");
    sentences.push(
      i18n("ai_terms_untranslated")
        .replace("{count}", untranslated.length)
        // 用函式代入：術語本身可能含有「$&」這類對 replace 有特殊意義的字
        .replace("{terms}", () => terms)
    );
  }

  return (
    <>
      {i18n("ai_terms_helper")}
      {/* helperText 外層是 <p>，裡面只能放行內元素。aria-live：辨識結果邊打邊變，讓螢幕報讀軟體也念得到 */}
      <Box
        component="span"
        aria-live="polite"
        sx={{ display: "block", mt: 0.5, color: "text.primary" }}
      >
        {joinSentences(sentences, uiLang)}
      </Box>
    </>
  );
}
