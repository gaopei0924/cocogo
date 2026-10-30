import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import Logo from "../../components/Logo";
import { useI18n } from "../../hooks/I18n";
import { UNAVAILABLE_REASON } from "./popupStatus";

const SKELETON_ROWS = 3;

/**
 * 讀取本頁設定時的骨架畫面，取代以前會先閃一下的支持按鈕列。
 */
export function PopupLoading() {
  const i18n = useI18n();

  return (
    <Stack
      data-testid="popup-loading"
      role="status"
      aria-busy="true"
      aria-label={i18n("popup_loading")}
      spacing={1}
      sx={{ p: 2 }}
    >
      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <Skeleton key={i} variant="rounded" height={40} />
      ))}
    </Stack>
  );
}

// 各原因對應的標題與說明文案 key
const REASON_COPY = {
  [UNAVAILABLE_REASON.RESTRICTED]: {
    title: "popup_unavailable_restricted_title",
    desc: "popup_unavailable_restricted_desc",
  },
  [UNAVAILABLE_REASON.NOT_READY]: {
    title: "popup_unavailable_not_ready_title",
    desc: "popup_unavailable_not_ready_desc",
  },
  [UNAVAILABLE_REASON.BLACKLISTED]: {
    title: "popup_unavailable_blacklisted_title",
    desc: "popup_unavailable_blacklisted_desc",
  },
};

/**
 * 依原因決定主要操作按鈕。
 *
 * @returns {{ label: string, onClick: Function } | null} 沒有適合的主要操作時回傳 null
 */
function getPrimaryAction({
  reason,
  blacklistRemoved,
  onReload,
  onRemoveFromBlacklist,
}) {
  if (reason === UNAVAILABLE_REASON.NOT_READY || blacklistRemoved) {
    return { label: "popup_reload_page", onClick: onReload };
  }
  if (reason === UNAVAILABLE_REASON.BLACKLISTED) {
    return { label: "remove_from_blacklist", onClick: onRemoveFromBlacklist };
  }
  return null;
}

/**
 * 本頁無法使用時的空狀態：說明原因，並提供下一步（重新整理、移出黑名單、文字翻譯）。
 *
 * @param {Object} props
 * @param {string} props.reason UNAVAILABLE_REASON 其中一個值
 * @param {boolean} [props.blacklistRemoved] 已經從黑名單移除，等使用者重新整理
 * @param {Function} props.onTextTranslate 切換到文字翻譯
 * @param {Function} props.onReload 重新整理目前分頁
 * @param {Function} props.onRemoveFromBlacklist 把本站移出黑名單
 */
export function PopupUnavailable({
  reason,
  blacklistRemoved = false,
  onTextTranslate,
  onReload,
  onRemoveFromBlacklist,
}) {
  const i18n = useI18n();
  const copy = REASON_COPY[reason] || REASON_COPY[UNAVAILABLE_REASON.RESTRICTED];
  const primary = getPrimaryAction({
    reason,
    blacklistRemoved,
    onReload,
    onRemoveFromBlacklist,
  });
  const desc = blacklistRemoved ? "popup_blacklist_removed" : copy.desc;

  return (
    <Stack
      data-testid="popup-unavailable"
      alignItems="center"
      spacing={1.5}
      sx={{ px: 3, pt: 3, pb: 2, textAlign: "center" }}
    >
      <Logo size={40} />
      <Typography component="h1" sx={{ fontSize: 14, fontWeight: 600 }}>
        {i18n(copy.title)}
      </Typography>
      <Typography
        role={blacklistRemoved ? "status" : undefined}
        sx={{ fontSize: 12, color: "text.secondary", lineHeight: 1.6 }}
      >
        {i18n(desc)}
      </Typography>
      <Box sx={{ display: "flex", gap: 1, pt: 0.5 }}>
        {primary && (
          <Button variant="contained" size="small" onClick={primary.onClick}>
            {i18n(primary.label)}
          </Button>
        )}
        <Button
          variant={primary ? "outlined" : "contained"}
          size="small"
          onClick={onTextTranslate}
        >
          {i18n("popup_text_translate")}
        </Button>
      </Box>
    </Stack>
  );
}
