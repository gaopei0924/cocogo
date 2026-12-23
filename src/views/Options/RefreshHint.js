import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useI18n } from "../../hooks/I18n";

// 各種存法的說法：改了就存；字幕只在 YouTube 上用；規則與樣式要按「儲存」
const HINT_KEYS = {
  auto: "settings_reload_hint",
  youtube: "settings_reload_hint_youtube",
  save: "settings_reload_hint_save",
};

/**
 * 設定頁最上面的一行小字：設定已經存了，但開著的網頁要重新整理才會套用。
 * 不說的話，改完回到原本的網頁看什麼都沒變，會以為沒存到或壞了。
 *
 * 只放在開著的網頁不會自己換上新設定的頁面；翻譯服務與提示詞會直接套用（libs/liveSetting.js），
 * 「API 設定」「提示詞管理」不要放。
 *
 * @param {{kind?: "auto"|"youtube"|"save"}} props
 */
export default function RefreshHint({ kind = "auto" }) {
  const i18n = useI18n();
  return (
    // useFlexGap：不然 Stack 會把圖示的上邊距歸零
    <Stack
      direction="row"
      spacing={0.75}
      useFlexGap
      sx={{ color: "text.secondary" }}
    >
      {/* 圖示對齊第一行字的中間，窄視窗換行時不會跑到兩行中間 */}
      <InfoOutlinedIcon sx={{ fontSize: 16, mt: "3px", flexShrink: 0 }} />
      <Typography variant="body2">{i18n(HINT_KEYS[kind])}</Typography>
    </Stack>
  );
}
