import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import { isThirdPartyConsentPending } from "../../config";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";

/**
 * 還沒決定要不要使用第三方服務時，Popup 最上面的提示（決定在設定頁做，見 Options/ThirdPartyConsentDialog）。
 * 升級上來的舊安裝不會自動打開設定頁，靠這裡讓使用者知道 Google 備援與字典為什麼暫停了。
 *
 * @param {Object} props
 * @param {Function} props.onOpenSetting 打開設定頁
 */
export default function ThirdPartyConsentNotice({ onOpenSetting }) {
  const i18n = useI18n();
  const { setting } = useSetting();

  if (!isThirdPartyConsentPending(setting)) {
    return null;
  }

  return (
    <Alert
      severity="info"
      sx={{ m: 1 }}
      action={
        <Button color="inherit" size="small" onClick={onOpenSetting}>
          {i18n("popup_third_party_review")}
        </Button>
      }
    >
      {i18n("popup_third_party_pending")}
    </Alert>
  );
}
