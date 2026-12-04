import Stack from "@mui/material/Stack";
import Button from "@mui/material/Button";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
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
  // 只剩「設定」一顆時（Cocogo 沒有評價與贊賞頁），改成整排的外框按鈕加齒輪圖示：
  // 原本是靠右的一個小文字按鈕，單獨一行看起來像漏掉排版，也不容易找到
  const onlySetting = Boolean(onOpenSetting) && !reviewUrl && !supportUrl;

  if (onlySetting) {
    return (
      <Button
        fullWidth
        variant="outlined"
        size="small"
        startIcon={<SettingsOutlinedIcon fontSize="small" />}
        onClick={onOpenSetting}
      >
        {i18n("setting")}
      </Button>
    );
  }

  return (
    <Stack direction="row" justifyContent="space-between" alignItems="center">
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
