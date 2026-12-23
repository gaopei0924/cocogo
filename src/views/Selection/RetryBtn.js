import Button from "@mui/material/Button";
import RefreshIcon from "@mui/icons-material/Refresh";
import { useI18n } from "../../hooks/I18n";

// 錯誤說明下方的按鈕都用這個樣式（「重試」與 ServiceError 的「打開 API 設定」）。
// alignSelf：外層是直排的 Stack（字典）時也靠左，不會被拉成一整列、字跑到中間
export const ERROR_BTN_SX = {
  mt: 0.5,
  px: 1,
  minWidth: 0,
  alignSelf: "flex-start",
};

/**
 * 按下後焦點移到按鈕外層：按鈕會跟著錯誤說明一起拿掉，焦點留在按鈕上的話會掉回網頁最上面，
 * 用鍵盤或螢幕閱讀器的人得從頭 Tab 回翻譯框。外層在重試期間一直都在（載入中、譯文都畫在裡面）。
 * 外層本來不能取得焦點，暫時加上 tabindex="-1"，焦點離開後拿掉，滑鼠點外層時行為不變。
 *
 * @param {HTMLElement} button 被按下的按鈕
 */
function keepFocusInside(button) {
  const container = button.parentElement;
  if (!container || button.getRootNode()?.activeElement !== button) {
    return;
  }
  if (!container.hasAttribute("tabindex")) {
    container.setAttribute("tabindex", "-1");
    container.addEventListener(
      "blur",
      () => container.removeAttribute("tabindex"),
      { once: true }
    );
  }
  container.focus({ preventScroll: true });
}

/**
 * 翻譯或 AI 字典失敗時，錯誤說明下方的「重試」按鈕。
 * 放在 Alert 外面：螢幕閱讀器念的錯誤說明不夾按鈕文字，既有的錯誤文字也維持原樣。
 * 🔒 一般的 button，掛在翻譯框的 shadow root 裡，網頁偽造的點擊會被 shieldUntrustedEvents 擋掉
 * （見 libs/trustedEvent.js），網頁不能一直按它花使用者的額度。
 *
 * @param {Object} props
 * @param {Function} props.onRetry 按下時呼叫
 * @param {string} [props.serviceName] 服務名稱：同時有好幾個服務失敗時，螢幕閱讀器才分得出是哪一個的「重試」
 * @returns {JSX.Element}
 */
export default function RetryBtn({ onRetry, serviceName }) {
  const i18n = useI18n();
  const label = i18n("tranbox_retry");
  return (
    <Button
      size="small"
      startIcon={<RefreshIcon fontSize="inherit" />}
      onClick={(event) => {
        keepFocusInside(event.currentTarget);
        onRetry();
      }}
      aria-label={serviceName ? `${label} · ${serviceName}` : undefined}
      sx={ERROR_BTN_SX}
    >
      {label}
    </Button>
  );
}
