import { useId } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Typography from "@mui/material/Typography";
import {
  THIRD_PARTY_CONSENT_DENIED,
  THIRD_PARTY_CONSENT_GRANTED,
  isThirdPartyConsentPending,
} from "../../config";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";

// 會用到使用者沒有選的第三方服務的功能，逐項列出（順序與 config/setting.js 的說明一致）
export const THIRD_PARTY_CONSENT_ITEM_KEYS = Object.freeze([
  "third_party_consent_item_google",
  "third_party_consent_item_dict",
  "third_party_consent_item_suggest",
  "third_party_consent_item_subtitle",
]);

/**
 * 第一次打開設定頁時的第三方服務說明（全新安裝會自動打開設定頁，見 background.js）。
 *
 * Chrome 線上應用程式商店要求：把使用者的資料送給他沒有選的對象之前，要先在擴充功能裡清楚告知、
 * 取得同意，只寫在商店頁或隱私權政策不算數。這裡逐項寫出文字會送到哪些服務，
 * 使用者按「同意」或「只用我選的翻譯服務」之前，這些功能一律暫停（見 config/setting.js）。
 * 沒有關閉按鈕、也不能按 Esc 或點背景關掉：一定要選一個，之後可以在基本設定改。
 */
export default function ThirdPartyConsentDialog() {
  const i18n = useI18n();
  const { setting, updateSetting } = useSetting();
  const titleId = useId();
  const descriptionId = useId();

  if (!isThirdPartyConsentPending(setting)) {
    return null;
  }

  const decide = (value) => updateSetting({ thirdPartyConsent: value });

  return (
    <Dialog
      open
      maxWidth="sm"
      fullWidth
      disableEscapeKeyDown
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <DialogTitle id={titleId}>
        {i18n("third_party_consent_title")}
      </DialogTitle>
      <DialogContent>
        <Box id={descriptionId}>
          <Typography variant="body2" gutterBottom>
            {i18n("third_party_consent_intro")}
          </Typography>
          <Box component="ul" sx={{ pl: 3, my: 1.5 }}>
            {THIRD_PARTY_CONSENT_ITEM_KEYS.map((key) => (
              <Typography
                component="li"
                variant="body2"
                key={key}
                sx={{ mb: 0.75 }}
              >
                {i18n(key)}
              </Typography>
            ))}
          </Box>
          <Typography variant="body2" color="text.secondary">
            {i18n("third_party_consent_note")}
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={() => decide(THIRD_PARTY_CONSENT_DENIED)}>
          {i18n("third_party_consent_decline")}
        </Button>
        <Button
          variant="contained"
          onClick={() => decide(THIRD_PARTY_CONSENT_GRANTED)}
        >
          {i18n("third_party_consent_accept")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
