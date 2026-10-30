import Box from "@mui/material/Box";
import { useI18n } from "../../hooks/I18n";

// 每一類最多列出幾個項目、名稱與網址最長幾個字元（內容來自匯入檔，不可信）
const MAX_LISTED_ENTRIES = 5;
const MAX_LABEL_LENGTH = 40;
const MAX_VALUE_LENGTH = 80;

// 每個設定欄位在確認框裡的標題（說明它會影響什麼）
const CHANGE_TITLE_KEYS = Object.freeze({
  csplist: "import_network_csplist",
  orilist: "import_network_orilist",
  subrulesList: "import_network_subrules",
  transApis: "import_network_apis",
  customStyles: "import_network_custom_styles",
});

const shorten = (text, max) =>
  text.length > max ? `${text.slice(0, max)}…` : text;

const lineSx = { display: "block" };
const valueSx = {
  display: "block",
  color: "text.primary",
  fontFamily: "monospace",
  overflowWrap: "anywhere",
};

/**
 * 一個設定欄位新加入的項目。
 * 確認框的內文放在 <p> 裡，所以只能用行內元素（以 display: block 換行）。
 */
function ChangeGroup({ change }) {
  const i18n = useI18n();
  const { key, entries } = change;
  const hidden = entries.length - MAX_LISTED_ENTRIES;
  return (
    <Box component="span" sx={{ display: "block", mt: 1.5 }}>
      {i18n(CHANGE_TITLE_KEYS[key])}
      {entries.slice(0, MAX_LISTED_ENTRIES).map((entry, index) => (
        <Box component="span" sx={{ display: "block", mt: 0.5 }} key={index}>
          {entry.label && (
            <Box component="span" sx={lineSx}>
              {shorten(entry.label, MAX_LABEL_LENGTH)}
            </Box>
          )}
          <Box component="span" sx={valueSx}>
            {shorten(entry.value, MAX_VALUE_LENGTH)}
          </Box>
        </Box>
      ))}
      {hidden > 0 && (
        <Box component="span" sx={lineSx}>
          {i18n("import_network_more").replace("{0}", hidden)}
        </Box>
      )}
    </Box>
  );
}

/**
 * 匯入設定時的確認框內文：說明風險，並依欄位列出檔案新加入的網址與網域。
 * @param {{changes: {key: string, entries: {label?: string, value: string}[]}[]}} props
 *   changes 來自 libs/settingSecrets.js 的 findNetworkSettingChanges
 */
export default function NetworkChangeList({ changes }) {
  const i18n = useI18n();
  return (
    <>
      {i18n("import_network_confirm_message")}
      {changes.map((change) => (
        <ChangeGroup key={change.key} change={change} />
      ))}
    </>
  );
}
