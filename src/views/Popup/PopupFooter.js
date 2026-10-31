import Stack from "@mui/material/Stack";
import Button from "@mui/material/Button";
import { useI18n } from "../../hooks/I18n";
import { BRAND_STORE_REVIEW_URL } from "../../config/brand";

// 贊助說明頁（cocogo-rules 公開 repo 的 README 段落）
export const SUPPORT_URL = "https://github.com/gaopei0924/cocogo-rules#support";

// 外部連結一律開新分頁，且不讓目標頁拿到 window.opener
const openExternal = (url) => {
  window.open(url, "_blank", "noopener,noreferrer");
};

/**
 * Popup 底部的支持與設定連結列（Popup 與網頁內浮動面板共用）。
 *
 * @param {Object} props
 * @param {Function} [props.onOpenSetting] 開啟設定頁；沒傳就不顯示「設定」按鈕
 * @param {string} [props.reviewUrl] 商店評價頁；留空就不顯示「好評支持」按鈕
 */
export default function PopupFooter({
  onOpenSetting,
  reviewUrl = BRAND_STORE_REVIEW_URL,
}) {
  const i18n = useI18n();

  return (
    <Stack direction="row" justifyContent="space-between" alignItems="center">
      {reviewUrl && (
        <Button variant="text" onClick={() => openExternal(reviewUrl)}>
          {i18n("comment_support")}
        </Button>
      )}
      <Button variant="text" onClick={() => openExternal(SUPPORT_URL)}>
        {i18n("appreciate_support")}
      </Button>
      {onOpenSetting && (
        <Button variant="text" onClick={onOpenSetting}>
          {i18n("setting")}
        </Button>
      )}
    </Stack>
  );
}
