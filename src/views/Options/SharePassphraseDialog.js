import { useEffect, useId, useState } from "react";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import LoadingButton from "@mui/lab/LoadingButton";
import { useI18n } from "../../hooks/I18n";
import { kissLog } from "../../libs/log";
import {
  SHARE_PASSPHRASE_MIN_LENGTH,
  ShareStringError,
  getSharePassphraseProblem,
  normalizeSharePassphrase,
} from "../../libs/shareString";

export const SHARE_DIALOG_CREATE = "create";
export const SHARE_DIALOG_UNLOCK = "unlock";

// 分享字串錯誤碼 → 提示文字的 i18n 鍵
const ERROR_MESSAGE_KEYS = {
  [SHARE_DIALOG_CREATE]: {
    invalid: "share_string_config_incomplete",
    passphrase_too_short: "share_passphrase_too_short",
    passphrase_too_weak: "share_passphrase_too_weak",
  },
  [SHARE_DIALOG_UNLOCK]: {
    invalid: "share_string_invalid",
    decrypt_failed: "share_string_decrypt_failed",
  },
};

const FALLBACK_ERROR_KEYS = {
  [SHARE_DIALOG_CREATE]: "share_string_copy_failed",
  [SHARE_DIALOG_UNLOCK]: "error_got_some_wrong",
};

/**
 * 分享密碼對話框。
 * - create：設定分享密碼（輸入兩次）後產生加密的分享字串
 * - unlock：輸入分享密碼以解開加密的分享字串
 *
 * 欄位包在表單裡，按 Enter 即可送出；長度、強度與兩次輸入的比對都以正規化後的密碼計算，
 * 與 libs/shareString.js 加解密時的處理一致。長度與強度只在 create 檢查，
 * 解鎖時照常接受舊版（只要求 8 個字元）產生的字串。
 *
 * @param {Object} props
 * @param {"create"|"unlock"|null} props.mode 為 null 時關閉
 * @param {Function} props.onClose 取消或關閉
 * @param {(passphrase: string) => Promise<void>} props.onSubmit 失敗時丟出錯誤，由本元件顯示
 */
export default function SharePassphraseDialog({ mode, onClose, onSubmit }) {
  const i18n = useI18n();
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // 關閉動畫期間 mode 已是 null，沿用上一次的模式，避免標題在淡出時跳成另一種
  const [lastMode, setLastMode] = useState(mode);
  const view = mode || lastMode;
  const isCreate = view === SHARE_DIALOG_CREATE;
  const titleId = useId();
  const descriptionId = useId();
  // TextField 有 id 才會把 helperText 綁到 aria-describedby
  const passphraseId = useId();

  // 每次開啟或關閉都清空，密碼不留在畫面狀態裡
  useEffect(() => {
    setPassphrase("");
    setConfirmation("");
    setError("");
    if (mode) setLastMode(mode);
  }, [mode]);

  // 帶有 {0} 的文案都填入最低字元數
  const withMinLength = (key) =>
    i18n(key).replace("{0}", SHARE_PASSPHRASE_MIN_LENGTH);

  const validate = () => {
    if (!isCreate) return "";
    const problem = getSharePassphraseProblem(passphrase);
    if (problem) {
      return withMinLength(ERROR_MESSAGE_KEYS[SHARE_DIALOG_CREATE][problem]);
    }
    return normalizeSharePassphrase(passphrase) ===
      normalizeSharePassphrase(confirmation)
      ? ""
      : i18n("share_passphrase_mismatch");
  };

  const errorMessage = (err) => {
    const code = err instanceof ShareStringError ? err.code : "";
    const key = ERROR_MESSAGE_KEYS[view]?.[code] || FALLBACK_ERROR_KEYS[view];
    return withMinLength(key);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    // 送出中再按 Enter 不重複送出（按鈕 loading 時已停用，但表單仍會收到 submit）
    if (busy) return;
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    setError("");
    setBusy(true);
    try {
      await onSubmit(passphrase);
    } catch (err) {
      // 只記錄錯誤碼，避免把分享字串或密碼寫進記錄
      kissLog("share string", err?.code || err?.name || "error");
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    if (!busy) onClose();
  };

  return (
    <Dialog
      open={!!mode}
      onClose={handleClose}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      PaperProps={{
        component: "form",
        onSubmit: handleSubmit,
        noValidate: true,
      }}
    >
      <DialogTitle id={titleId}>
        {i18n(
          isCreate
            ? "share_passphrase_create_title"
            : "share_passphrase_unlock_title"
        )}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1, maxWidth: 420 }}>
          <DialogContentText id={descriptionId}>
            {i18n(
              isCreate
                ? "share_passphrase_create_desc"
                : "share_passphrase_unlock_desc"
            )}
          </DialogContentText>
          <TextField
            autoFocus
            id={passphraseId}
            size="small"
            type="password"
            autoComplete={isCreate ? "new-password" : "off"}
            label={i18n("share_passphrase")}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            error={!!error && !isCreate}
            helperText={
              isCreate
                ? withMinLength("share_passphrase_requirements")
                : error || undefined
            }
          />
          {isCreate && (
            <TextField
              size="small"
              type="password"
              autoComplete="new-password"
              label={i18n("share_passphrase_confirm")}
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              error={!!error}
              helperText={error}
            />
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose} disabled={busy}>
          {i18n("cancel")}
        </Button>
        <LoadingButton type="submit" variant="contained" loading={busy}>
          {i18n(
            isCreate ? "share_string_copy_action" : "share_string_import_action"
          )}
        </LoadingButton>
      </DialogActions>
    </Dialog>
  );
}
