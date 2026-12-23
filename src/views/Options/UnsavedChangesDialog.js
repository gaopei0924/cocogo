import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import Button from "@mui/material/Button";
import { useI18n } from "../../hooks/I18n";

/**
 * 有未儲存變更時的三選一對話框：儲存後繼續、捨棄變更、取消。
 * 共用的 useConfirm 只有確定／取消兩個選項，所以另外做一個。
 *
 * @param {object} props
 * @param {boolean} props.open 是否顯示
 * @param {string} [props.apiName] 有未儲存變更的服務名稱
 * @param {string} [props.message] 說明；不給就是翻譯服務的那一句（舉金鑰當例子）
 * @param {"switch"|"continue"} [props.kind] switch：切換服務；continue：其他會重載表單的操作
 * @param {Function} props.onSave 儲存後繼續
 * @param {Function} props.onDiscard 捨棄變更後繼續
 * @param {Function} props.onCancel 取消，留在目前的表單
 */
export default function UnsavedChangesDialog({
  open,
  apiName = "",
  message = "",
  kind = "switch",
  onSave,
  onDiscard,
  onCancel,
}) {
  const i18n = useI18n();
  const saveText =
    kind === "switch" ? i18n("save_and_switch") : i18n("save_and_continue");

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      aria-labelledby="unsaved-changes-title"
      aria-describedby="unsaved-changes-message"
    >
      <DialogTitle id="unsaved-changes-title">
        {i18n("unsaved_changes_title")}
      </DialogTitle>
      <DialogContent>
        <DialogContentText
          id="unsaved-changes-message"
          sx={{ overflowWrap: "anywhere" }}
        >
          {message ||
            i18n("unsaved_changes_message").replace("{name}", apiName)}
        </DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel}>{i18n("cancel")}</Button>
        <Button onClick={onDiscard} color="error">
          {i18n("discard_changes")}
        </Button>
        <Button onClick={onSave} variant="contained" autoFocus>
          {saveText}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
