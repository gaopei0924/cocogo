import { useId } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Button from "@mui/material/Button";
import Link from "@mui/material/Link";
import Typography from "@mui/material/Typography";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import { useI18n } from "../../hooks/I18n";
import { BRAND_STORE_REVIEW_URL, BRAND_SUPPORT_URL } from "../../config/brand";
import {
  OPTIONS_API_PATH,
  OPTIONS_SUBTITLE_PATH,
  OPTIONS_TRANBOX_PATH,
} from "../../libs/optionsLink";

// 外部連結一律開新分頁，且不讓目標頁拿到 window.opener
const openExternal = (url) => {
  window.open(url, "_blank", "noopener,noreferrer");
};

// 最常要找的三頁設定。AI 字典在「選取文字翻譯」那一頁的中間，多帶欄位代號，打開後直接捲到那一格
const SETTING_LINKS = [
  { label: "translate_service", path: OPTIONS_API_PATH },
  { label: "ai_dict", path: OPTIONS_TRANBOX_PATH, focus: "aiDictApiSlug" },
  { label: "popup_link_subtitle", path: OPTIONS_SUBTITLE_PATH },
];

/**
 * 「設定」上面的一列小連結：直接打開那一頁設定，不用先開設定頁再從選單裡找。
 */
function SettingLinks({ onOpen, apiSlug }) {
  const i18n = useI18n();
  const titleId = useId();
  return (
    <Box
      role="group"
      aria-labelledby={titleId}
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 1.5,
        mb: 0.5,
      }}
    >
      <Typography id={titleId} variant="caption" color="text.secondary">
        {i18n("popup_quick_settings")}
      </Typography>
      {SETTING_LINKS.map(({ label, ...target }) => (
        <Link
          key={label}
          component="button"
          type="button"
          variant="caption"
          // 服務代號只有「翻譯服務」那一頁用得到，其他頁會忽略（見 libs/optionsLink.js）
          onClick={(event) => onOpen(event, { ...target, apiSlug })}
          sx={{ py: 0.5 }} // 字小，上下留寬一點才好按
        >
          {i18n(label)}
        </Link>
      ))}
    </Box>
  );
}

/**
 * Popup 底部的設定與支持連結（Popup 與網頁內浮動面板共用）：直達連結一列，下面是「設定」。
 *
 * @param {Object} props
 * @param {(event: Event, target?: {path: string, apiSlug?: string, focus?: string}) => void} [props.onOpenSetting]
 *   開啟設定頁，給了 target 就直接開那一頁；沒傳就不顯示直達連結與「設定」按鈕
 * @param {string} [props.apiSlug] 「翻譯服務」連結要先選好的服務；沒傳就由設定頁自己決定
 * @param {string} [props.reviewUrl] 商店評價頁；留空就不顯示「好評支持」按鈕
 * @param {string} [props.supportUrl] 贊賞支持頁；留空就不顯示「贊賞支持」按鈕
 */
export default function PopupFooter({
  onOpenSetting,
  apiSlug,
  reviewUrl = BRAND_STORE_REVIEW_URL,
  supportUrl = BRAND_SUPPORT_URL,
}) {
  const i18n = useI18n();
  // 只剩「設定」一顆時（Cocogo 沒有評價與贊賞頁），改成整排的外框按鈕加齒輪圖示：
  // 原本是靠右的一個小文字按鈕，單獨一行看起來像漏掉排版，也不容易找到
  const onlySetting = Boolean(onOpenSetting) && !reviewUrl && !supportUrl;

  const buttons = onlySetting ? (
    <Button
      fullWidth
      variant="outlined"
      size="small"
      startIcon={<SettingsOutlinedIcon fontSize="small" />}
      onClick={onOpenSetting}
    >
      {i18n("setting")}
    </Button>
  ) : (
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

  return (
    <>
      {onOpenSetting && (
        <SettingLinks onOpen={onOpenSetting} apiSlug={apiSlug} />
      )}
      {buttons}
    </>
  );
}
