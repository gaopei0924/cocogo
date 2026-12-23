import Box from "@mui/material/Box";
import Grid from "@mui/material/Grid";
import Typography from "@mui/material/Typography";
import ShortcutInput from "./ShortcutInput";
import { useI18n } from "../../hooks/I18n";
import { useSubtitle } from "../../hooks/Subtitle";
import {
  LINE_SHORTCUT_FIELDS,
  LINE_SHORTCUT_NEXT,
  LINE_SHORTCUT_PREV,
  LINE_SHORTCUT_REPLAY,
  readLineShortcuts,
} from "../../subtitle/subtitleShortcuts";

// 欄位順序與名稱：上一句、重聽這一句、下一句
const FIELDS = [
  [LINE_SHORTCUT_PREV, "subtitle_prev_line_shortcut"],
  [LINE_SHORTCUT_REPLAY, "subtitle_replay_line_shortcut"],
  [LINE_SHORTCUT_NEXT, "subtitle_next_line_shortcut"],
];

/**
 * 字幕設定頁的句子快速鍵（上一句、重聽這一句、下一句）。
 * 預設都沒設定，欄位顯示「未設定」；說明建議 A、S、D，由使用者確認不和其他按鍵衝突後再設。
 * 獨立成一個元件，字幕設定頁只要放進來一行。
 */
export default function SubtitleLineShortcuts() {
  const i18n = useI18n();
  const { subtitleSetting, updateSubtitle } = useSubtitle();
  const shortcuts = readLineShortcuts(subtitleSetting);

  return (
    <Box>
      <Grid container spacing={2} columns={12}>
        {FIELDS.map(([action, labelKey]) => (
          <Grid item xs={12} sm={12} md={6} lg={3} key={action}>
            <ShortcutInput
              value={shortcuts[action]}
              onChange={(keys) =>
                updateSubtitle({ [LINE_SHORTCUT_FIELDS[action]]: keys })
              }
              label={i18n(labelKey)}
              anchor={LINE_SHORTCUT_FIELDS[action]}
            />
          </Grid>
        ))}
      </Grid>
      <Typography
        variant="caption"
        color="text.secondary"
        component="p"
        sx={{ mt: 1 }}
      >
        {i18n("subtitle_line_shortcut_help")}
      </Typography>
    </Box>
  );
}
