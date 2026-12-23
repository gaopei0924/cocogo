import { useId } from "react";
import Box from "@mui/material/Box";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import Switch from "@mui/material/Switch";
import {
  THIRD_PARTY_CONSENT_DENIED,
  THIRD_PARTY_CONSENT_GRANTED,
  hasThirdPartyConsent,
} from "../../config";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";

/**
 * 基本設定：要不要使用第三方服務（Google 翻譯備援、字典、輸入建議、字幕查字）。
 * 第一次打開設定頁時的說明視窗（ThirdPartyConsentDialog）做的是同一個決定，這裡讓使用者之後改。
 */
export default function ThirdPartyConsentSwitch() {
  const i18n = useI18n();
  const { setting, updateSetting } = useSetting();
  const helperId = useId();
  const checked = hasThirdPartyConsent(setting);

  return (
    // 整塊都是同一項設定：從搜尋跳過來時，連下面的說明一起框起來（見 settingsIndex.js）
    <Box data-setting="thirdPartyConsent">
      <FormControlLabel
        control={
          <Switch
            size="small"
            name="thirdPartyConsent"
            checked={checked}
            onChange={() =>
              updateSetting({
                thirdPartyConsent: checked
                  ? THIRD_PARTY_CONSENT_DENIED
                  : THIRD_PARTY_CONSENT_GRANTED,
              })
            }
            inputProps={{ "aria-describedby": helperId }}
          />
        }
        label={i18n("third_party_consent_switch")}
        sx={{ width: "fit-content" }}
      />
      <FormHelperText id={helperId} sx={{ mt: 0 }}>
        {i18n("third_party_consent_switch_helper")}
      </FormHelperText>
    </Box>
  );
}
