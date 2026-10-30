import Box from "@mui/material/Box";
import TextField from "@mui/material/TextField";
import { useI18n } from "../../hooks/I18n";
import { findIgnoredNetworkEntries } from "../../libs/networkRules";
import { joinSentences } from "../../libs/uiLanguage";

// 欄位下方最多列出幾個不會套用的項目、每個最長幾個字元
const MAX_LISTED_ENTRIES = 3;
const MAX_ENTRY_LENGTH = 40;

const shorten = (text) =>
  text.length > MAX_ENTRY_LENGTH ? `${text.slice(0, MAX_ENTRY_LENGTH)}…` : text;

const listEntries = (entries, separator) => {
  const listed = entries
    .slice(0, MAX_LISTED_ENTRIES)
    .map(shorten)
    .join(separator);
  return entries.length > MAX_LISTED_ENTRIES ? `${listed}…` : listed;
};

/**
 * CSP 名單欄位的說明：名單共用說明加上 CSP 專屬說明，依介面語言接句（中日文不留半形空格）。
 *
 * @param {Function} i18n 介面文案函式。
 * @param {string} uiLang 介面語言。
 * @returns {string} 說明文字。
 */
export const cspListHelperText = (i18n, uiLang) =>
  joinSentences(
    [i18n("network_list_helper"), i18n("disabled_csplist_helper")],
    uiLang
  );

/**
 * 停用 CSP／Origin 名單的輸入欄位。
 * 格式不符或超過數量上限的項目不會套用（見 libs/networkRules.js），在說明文字上方列出來，
 * 使用者才知道是哪一項沒有作用，不必去背景頁的記錄裡找。
 */
export default function NetworkListField({ helperText, value, ...props }) {
  const i18n = useI18n();
  const ignored = findIgnoredNetworkEntries(value);
  const hasIgnored = ignored.length > 0;
  return (
    <TextField
      size="small"
      multiline
      value={value}
      error={hasIgnored}
      helperText={
        <>
          {hasIgnored && (
            <Box component="span" sx={{ display: "block" }}>
              {i18n("network_list_ignored").replace(
                "{0}",
                listEntries(ignored, i18n("import_setting_list_separator"))
              )}
            </Box>
          )}
          {helperText}
        </>
      }
      {...props}
    />
  );
}
