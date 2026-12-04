import IconButton from "@mui/material/IconButton";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import CheckIcon from "@mui/icons-material/Check";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../hooks/I18n";
import { copyText, shadowRootOf } from "../../libs/clipboard";

// 打勾留多久：原本 0.5 秒，眼睛還沒移過去就消失了
export const COPY_FEEDBACK_MS = 1500;
// 失敗的提示多留一點時間，讓人看得到要自己選取文字
export const COPY_FAILED_MS = 3000;

/**
 * 复制文本内容按钮组件
 *
 * 複製後打勾 1.5 秒、提示文字改成「已複製」；http 網頁或網頁沒焦點時改用備援方法，
 * 還是失敗就顯示紅色驚嘆號與「複製失敗，請手動選取文字複製」，不會按了沒反應。
 * 平常用次要文字色：原本 opacity 0.5 疊在圖示的灰色上，對比只有約 2:1，很難看到。
 *
 * @param {Object} props
 * @param {string} props.text - 需要复制的纯文本内容
 * @param {string} [props.title] - 悬浮提示文案（預設「複製」）
 */
export default function CopyBtn({ text, title }) {
  const i18n = useI18n();
  // idle：還沒按；copied：剛複製好；failed：複製失敗
  const [status, setStatus] = useState("idle");
  const timerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(timerRef.current);
    };
  }, []);

  const handleClick = async (e) => {
    e.stopPropagation();
    const container = shadowRootOf(e.currentTarget);
    const ok = await copyText(text, { container });
    if (!mountedRef.current) {
      return;
    }
    setStatus(ok ? "copied" : "failed");
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(
      () => {
        if (mountedRef.current) {
          setStatus("idle");
        }
      },
      ok ? COPY_FEEDBACK_MS : COPY_FAILED_MS
    );
  };

  const label =
    status === "copied"
      ? i18n("copied")
      : status === "failed"
        ? i18n("copy_failed")
        : title || i18n("copy");

  return (
    <IconButton
      size="small"
      color={
        status === "copied"
          ? "success"
          : status === "failed"
            ? "error"
            : "default"
      }
      sx={
        status === "idle"
          ? {
              color: "text.secondary",
              "&:hover": { color: "text.primary" },
            }
          : undefined
      }
      onClick={handleClick}
      title={label}
      aria-label={label}
      data-copy-status={status}
    >
      {status === "copied" ? (
        <CheckIcon fontSize="inherit" />
      ) : status === "failed" ? (
        <ErrorOutlineIcon fontSize="inherit" />
      ) : (
        <ContentCopyIcon fontSize="inherit" />
      )}
    </IconButton>
  );
}
