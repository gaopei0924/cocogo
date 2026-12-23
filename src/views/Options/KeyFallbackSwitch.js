import { useId } from "react";
import Box from "@mui/material/Box";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import Switch from "@mui/material/Switch";
import { isKeyFallbackEnabled } from "../../config";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";

/**
 * 基本設定：選用的服務沒填 API 金鑰時，要不要改用免金鑰的 Google 翻譯。
 * 說明文字要講清楚文字會送到 Google，使用者才能自己決定。
 */
export default function KeyFallbackSwitch() {
  const i18n = useI18n();
  const { setting, updateSetting } = useSetting();
  const helperId = useId();
  // 舊設定沒有這個欄位時視同開啟（與 DEFAULT_SETTING 一致）
  const checked = isKeyFallbackEnabled(setting);

  return (
    // 整塊都是同一項設定：從搜尋跳過來時，連下面的說明一起框起來（見 settingsIndex.js）
    <Box data-setting="fallbackOnMissingKey">
      <FormControlLabel
        control={
          <Switch
            size="small"
            name="fallbackOnMissingKey"
            checked={checked}
            onChange={() => updateSetting({ fallbackOnMissingKey: !checked })}
            inputProps={{ "aria-describedby": helperId }}
          />
        }
        label={i18n("key_fallback_switch")}
        sx={{ width: "fit-content" }}
      />
      <FormHelperText id={helperId} sx={{ mt: 0 }}>
        {i18n("key_fallback_switch_helper")}
      </FormHelperText>
    </Box>
  );
}
