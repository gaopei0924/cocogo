import { useEffect, useState } from "react";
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
} from "../../libs/shareString";

export const SHARE_DIALOG_CREATE = "create";
export const SHARE_DIALOG_UNLOCK = "unlock";

// 分享字串錯誤碼 → 提示文字的 i18n 鍵
const ERROR_MESSAGE_KEYS = {
  [SHARE_DIALOG_CREATE]: {
    invalid: "share_string_config_incomplete",
    passphrase_too_short: "share_passphrase_too_short",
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

  // 每次開啟或關閉都清空，密碼不留在畫面狀態裡
  useEffect(() => {
    setPassphrase("");
    setConfirmation("");
    setError("");
    if (mode) setLastMode(mode);
  }, [mode]);

  const tooShortMessage = () =>
    i18n("share_passphrase_too_short").replace(
      "{0}",
      SHARE_PASSPHRASE_MIN_LENGTH
    );

  const validate = () => {
    if (!isCreate) return "";
    if ([...passphrase].length < SHARE_PASSPHRASE_MIN_LENGTH) {
      return tooShortMessage();
    }
    return passphrase === confirmation ? "" : i18n("share_passphrase_mismatch");
  };

  const errorMessage = (err) => {
    const code = err instanceof ShareStringError ? err.code : "";
    if (code === "passphrase_too_short") return tooShortMessage();
    const key = ERROR_MESSAGE_KEYS[view]?.[code] || FALLBACK_ERROR_KEYS[view];
    return i18n(key);
  };

  const handleSubmit = async () => {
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
    <Dialog open={!!mode} onClose={handleClose}>
      <DialogTitle>
        {i18n(
          isCreate
            ? "share_passphrase_create_title"
            : "share_passphrase_unlock_title"
        )}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1, maxWidth: 420 }}>
          <DialogContentText>
            {i18n(
              isCreate
                ? "share_passphrase_create_desc"
                : "share_passphrase_unlock_desc"
            )}
          </DialogContentText>
          <TextField
            autoFocus
            size="small"
            type="password"
            autoComplete={isCreate ? "new-password" : "off"}
            label={i18n("share_passphrase")}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            error={!!error && !isCreate}
            helperText={!isCreate ? error : undefined}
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
        <LoadingButton
          variant="contained"
          loading={busy}
          onClick={handleSubmit}
        >
          {i18n(
            isCreate ? "share_string_copy_action" : "share_string_import_action"
          )}
        </LoadingButton>
      </DialogActions>
    </Dialog>
  );
}
