import Stack from "@mui/material/Stack";
import Button from "@mui/material/Button";
import { useI18n } from "../../hooks/I18n";
import { BRAND_STORE_REVIEW_URL, BRAND_SUPPORT_URL } from "../../config/brand";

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
 * @param {string} [props.supportUrl] 贊賞支持頁；留空就不顯示「贊賞支持」按鈕
 */
export default function PopupFooter({
  onOpenSetting,
  reviewUrl = BRAND_STORE_REVIEW_URL,
  supportUrl = BRAND_SUPPORT_URL,
}) {
  const i18n = useI18n();
  // 只剩「設定」一顆時，space-between 會把它擠到左邊；改成靠右，維持原本的位置
  const onlySetting = Boolean(onOpenSetting) && !reviewUrl && !supportUrl;

  return (
    <Stack
      direction="row"
      justifyContent={onlySetting ? "flex-end" : "space-between"}
      alignItems="center"
    >
      {reviewUrl && (
        <Button variant="text" onClick={() => openExternal(reviewUrl)}>
          {i18n("comment_support")}
        </Button>
      )}
      {supportUrl && (
        <Button variant="text" onClick={() => openExternal(supportUrl)}>
          {i18n("appreciate_support")}
        </Button>
      )}
      {onOpenSetting && (
        <Button variant="text" onClick={onOpenSetting}>
          {i18n("setting")}
        </Button>
      )}
    </Stack>
  );
}
