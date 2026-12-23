import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import { useI18n } from "../../hooks/I18n";
import { openOptions } from "../../libs/openOptions";
import { OPTIONS_API_PATH } from "../../libs/optionsLink";
import { formatServiceErrorText } from "../../libs/pageErrorText";
import { canRetryServiceError, needsApiSetting } from "../../libs/serviceRetry";
import { isTrustedEvent } from "../../libs/trustedEvent";
import RetryBtn, { ERROR_BTN_SX } from "./RetryBtn";

/**
 * 「打開 API 設定」：開設定頁的「API 設定」並選好出錯的那個服務。
 * 在設定頁裡按（測試區、收藏詞彙）也是開新分頁：原本那頁打的字、查到一半的字都還在，
 * 金鑰改好之後翻譯那一欄會自己重新翻譯。
 * 🔒 只認真實點擊（翻譯框在網頁讀得到的 open shadow root 裡），網頁不能自己打開使用者的設定頁。
 */
function ApiSettingBtn({ apiSlug, serviceName }) {
  const i18n = useI18n();
  const label = i18n("open_api_setting");
  return (
    <Button
      size="small"
      startIcon={<SettingsOutlinedIcon fontSize="inherit" />}
      onClick={(event) => {
        // detail 是連續點的第幾下：習慣連點兩下的人只開一個分頁
        if (!isTrustedEvent(event) || event.detail > 1) {
          return;
        }
        openOptions({ path: OPTIONS_API_PATH, apiSlug });
      }}
      aria-label={serviceName ? `${label} · ${serviceName}` : undefined}
      sx={ERROR_BTN_SX}
    >
      {label}
    </Button>
  );
}

/**
 * 翻譯或 AI 字典失敗時的說明，下面放對得上的那一顆按鈕：
 * 過一下再送常常就好的放「重試」；要去改金鑰、網址或模型的放「打開 API 設定」；
 * 額度用完、要付款、擴充功能已更新的都不放，照說明做才有用。
 * 不多包一層元素：按下「重試」後焦點會移到外層（見 RetryBtn），那一層在重新查詢時要還在。
 * 🔒 畫面只顯示狀態碼與簡短說明（網頁讀得到這裡的文字），原始錯誤由發請求的元件寫進 kissLog。
 *
 * @param {Object} props
 * @param {*} props.error 翻譯或 AI 字典丟出的原始錯誤
 * @param {Object} props.apiSetting 出錯的那個服務的設定
 * @param {Function} props.onRetry 按下「重試」時呼叫
 * @param {string} [props.serviceName] 服務名稱：同時有好幾個服務失敗時，螢幕閱讀器才分得出是哪一個的按鈕
 * @param {Object} [props.sx] 說明的樣式
 */
export default function ServiceError({
  error,
  apiSetting,
  onRetry,
  serviceName,
  sx,
}) {
  const i18n = useI18n();
  return (
    <>
      <Alert
        severity="error"
        // 說明的每一句用 \n 分開，各占一行；服務商訊息裡很長的代號要能換行
        sx={{ whiteSpace: "pre-line", overflowWrap: "anywhere", ...sx }}
      >
        {formatServiceErrorText(error, { i18n, apiSetting })}
      </Alert>
      {canRetryServiceError(error) ? (
        <RetryBtn onRetry={onRetry} serviceName={serviceName} />
      ) : (
        needsApiSetting(error) && (
          <ApiSettingBtn
            apiSlug={apiSetting?.apiSlug}
            serviceName={serviceName}
          />
        )
      )}
    </>
  );
}
