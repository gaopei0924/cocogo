import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import Logo from "../../components/Logo";
import { useI18n } from "../../hooks/I18n";
import { UNAVAILABLE_REASON } from "./popupStatus";
import { BLACKLIST_STEP } from "./useBlacklistRemoval";

const SKELETON_ROWS = 3;

/**
 * 讀取本頁設定時的骨架畫面，取代以前會先閃一下的支持按鈕列。
 * @param {Object} props
 * @param {boolean} [props.waitingForPage=false] 分頁還在載入：多顯示一句「頁面還在載入」
 */
export function PopupLoading({ waitingForPage = false }) {
  const i18n = useI18n();
  const label = i18n(waitingForPage ? "popup_loading_page" : "popup_loading");

  return (
    <Stack
      data-testid="popup-loading"
      role="status"
      aria-busy="true"
      aria-label={label}
      spacing={1}
      sx={{ p: 2 }}
    >
      {waitingForPage && (
        <Typography variant="body2" color="text.secondary">
          {label}
        </Typography>
      )}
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
  [UNAVAILABLE_REASON.FILE_ACCESS]: {
    title: "popup_unavailable_file_access_title",
    desc: "popup_unavailable_file_access_desc",
  },
  [UNAVAILABLE_REASON.UNSUPPORTED_DOCUMENT]: {
    title: "popup_unavailable_unsupported_title",
    desc: "popup_unavailable_unsupported_desc",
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

const IDLE_BLACKLIST = {
  step: BLACKLIST_STEP.IDLE,
  entries: [],
  sharedEntries: [],
};

// 用函式回傳代入值：字串形式的取代值會把 $&、$1、$$ 當成取代語法，網址或 file:// 路徑裡的 $ 會被改掉
const fillTemplate = (template, value) =>
  template.replace("{0}", () => String(value));

/**
 * 說明文字：黑名單流程進行中時改說明「會移除哪些規則」或「已移除哪些規則」。
 */
function getDescription(i18n, copy, blacklist) {
  const formatList = (entries) => entries.join(i18n("popup_list_separator"));

  if (blacklist.step === BLACKLIST_STEP.CONFIRM) {
    return fillTemplate(
      i18n("popup_blacklist_confirm_shared"),
      formatList(blacklist.sharedEntries)
    );
  }
  if (blacklist.step === BLACKLIST_STEP.REMOVED) {
    return blacklist.entries.length > 0
      ? fillTemplate(
          i18n("popup_blacklist_removed_entries"),
          formatList(blacklist.entries)
        )
      : i18n("popup_blacklist_removed");
  }
  return i18n(copy.desc);
}

/**
 * 依原因與黑名單流程決定按鈕列。第一顆是主要操作（contained）。
 *
 * @returns {Array<{ label: string, onClick: Function, autoFocus?: boolean }>}
 */
function getActions({ reason, blacklist, onReload, onTextTranslate }) {
  const textTranslate = {
    label: "popup_text_translate",
    onClick: onTextTranslate,
  };

  if (blacklist.step === BLACKLIST_STEP.CONFIRM) {
    // 會連其他網站一起解除，預設焦點放在比較安全的「取消」
    return [
      { label: "popup_blacklist_remove_anyway", onClick: blacklist.onConfirm },
      { label: "cancel", onClick: blacklist.onCancel, autoFocus: true },
    ];
  }
  if (blacklist.step === BLACKLIST_STEP.REMOVED) {
    // 原本的按鈕消失了，焦點移到下一步
    return [
      { label: "popup_reload_page", onClick: onReload, autoFocus: true },
      textTranslate,
    ];
  }
  if (reason === UNAVAILABLE_REASON.NOT_READY) {
    return [{ label: "popup_reload_page", onClick: onReload }, textTranslate];
  }
  if (reason === UNAVAILABLE_REASON.BLACKLISTED) {
    return [
      { label: "remove_from_blacklist", onClick: blacklist.onRemove },
      textTranslate,
    ];
  }
  return [textTranslate];
}

/**
 * 本頁無法使用時的空狀態：說明原因，並提供下一步（重新整理、移出黑名單、文字翻譯）。
 *
 * @param {Object} props
 * @param {string} props.reason UNAVAILABLE_REASON 其中一個值
 * @param {boolean} [props.fileAccessHint] 補充說明本機檔案需要開啟檔案存取權限
 * @param {Object} [props.blacklist] 移出黑名單的流程狀態與操作（見 useBlacklistRemoval）
 * @param {Function} props.onTextTranslate 切換到文字翻譯
 * @param {Function} props.onReload 重新整理目前分頁
 */
export function PopupUnavailable({
  reason,
  fileAccessHint = false,
  blacklist = IDLE_BLACKLIST,
  onTextTranslate,
  onReload,
}) {
  const i18n = useI18n();
  const copy =
    REASON_COPY[reason] || REASON_COPY[UNAVAILABLE_REASON.RESTRICTED];
  const actions = getActions({ reason, blacklist, onReload, onTextTranslate });
  const inBlacklistFlow = blacklist.step !== BLACKLIST_STEP.IDLE;

  return (
    <Stack
      data-testid="popup-unavailable"
      alignItems="center"
      spacing={1.5}
      sx={{ px: 3, pt: 3, pb: 2, textAlign: "center" }}
    >
      {/* 裝飾用，標題已經說明了狀態 */}
      <Logo size={40} alt="" />
      <Typography component="h1" sx={{ fontSize: 14, fontWeight: 600 }}>
        {i18n(copy.title)}
      </Typography>
      <Typography
        role={inBlacklistFlow ? "status" : undefined}
        sx={{
          fontSize: 12,
          color: "text.secondary",
          lineHeight: 1.6,
          overflowWrap: "anywhere",
        }}
      >
        {getDescription(i18n, copy, blacklist)}
      </Typography>
      {fileAccessHint && (
        <Typography
          sx={{ fontSize: 12, color: "text.secondary", lineHeight: 1.6 }}
        >
          {i18n("popup_file_access_hint")}
        </Typography>
      )}
      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          gap: 1,
          pt: 0.5,
        }}
      >
        {actions.map(({ label, onClick, autoFocus }, index) => (
          <Button
            key={label}
            variant={index === 0 ? "contained" : "outlined"}
            size="small"
            autoFocus={autoFocus}
            onClick={onClick}
          >
            {i18n(label)}
          </Button>
        ))}
      </Box>
    </Stack>
  );
}
