import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import { useI18n } from "../../hooks/I18n";
import { useSync } from "../../hooks/Sync";
import Alert from "@mui/material/Alert";
import Link from "@mui/material/Link";
import MenuItem from "@mui/material/MenuItem";
import LoadingButton from "@mui/lab/LoadingButton";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import FormHelperText from "@mui/material/FormHelperText";
import InputAdornment from "@mui/material/InputAdornment";
import {
  URL_KISS_WORKER,
  URL_GITHUB_GIST_TOKEN,
  OPT_SYNCTYPE_ALL,
  OPT_SYNCTYPE_WORKER,
  OPT_SYNCTYPE_WEBDAV,
  OPT_SYNCTYPE_GIST,
} from "../../config";
import { useState } from "react";
import {
  SYNC_ERR_REMOTE_PLAINTEXT,
  changeSyncEncryptKey,
  syncSettingAndRules,
} from "../../libs/sync";
import {
  SHARE_FORMAT_ENCRYPTED,
  SHARE_FORMAT_LEGACY,
  decodeShareString,
  detectShareStringFormat,
  encodeShareString,
} from "../../libs/shareString";
import SharePassphraseDialog, {
  SHARE_DIALOG_CREATE,
  SHARE_DIALOG_UNLOCK,
} from "./SharePassphraseDialog";
import { useAlert } from "../../hooks/Alert";
import { useConfirm } from "../../hooks/Confirm";
import { useSetting } from "../../hooks/Setting";
import { kissLog } from "../../libs/log";
import SyncIcon from "@mui/icons-material/Sync";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import ContentPasteIcon from "@mui/icons-material/ContentPaste";
import EditIcon from "@mui/icons-material/Edit";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";

// 確認框裡最多顯示的網址長度（網址來自分享字串，不可信）；主機名稱在最前面，截掉尾端不影響辨認
const MAX_SHOWN_SYNC_URL_LENGTH = 200;

const shortenUrl = (url) =>
  url.length > MAX_SHOWN_SYNC_URL_LENGTH
    ? `${url.slice(0, MAX_SHOWN_SYNC_URL_LENGTH)}…`
    : url;

/**
 * 確認框中的一列「標籤＋值」；值可能是很長的網址，允許任意處換行。
 * 確認框的內文放在 <p> 裡，所以只能用行內元素（以 display: block 換行）。
 */
function ShareTargetField({ label, value }) {
  return (
    <Box component="span" sx={{ display: "block", mt: 1.5 }}>
      {label}
      <Box
        component="span"
        sx={{
          display: "block",
          color: "text.primary",
          fontFamily: "monospace",
          overflowWrap: "anywhere",
        }}
      >
        {value}
      </Box>
    </Box>
  );
}

/**
 * 云端备份与同步设置主面板组件 (SyncSetting)
 */
export default function SyncSetting() {
  const i18n = useI18n();
  // 全局同步数据状态 Hook
  const { sync, updateSync } = useSync();
  const alert = useAlert();
  const confirm = useConfirm();
  // 数据同步过程中的 Loading 状态
  const [loading, setLoading] = useState(false);
  // 同步加密口令只能通过弹窗设定/修改，避免主表单直接误改导致云端密文不可读。
  const [encryptKeyDialogMode, setEncryptKeyDialogMode] = useState(null);
  const [oldEncryptKey, setOldEncryptKey] = useState("");
  const [newEncryptKey, setNewEncryptKey] = useState("");
  const [confirmEncryptKey, setConfirmEncryptKey] = useState("");
  const [encryptKeyError, setEncryptKeyError] = useState("");
  const [savingEncryptKey, setSavingEncryptKey] = useState(false);
  // 敏感字段默认隐藏，用户可临时切换明文查看。
  const [showSyncKey, setShowSyncKey] = useState(false);
  const [showSyncEncryptKey, setShowSyncEncryptKey] = useState(false);
  // 分享字串對話框：create＝設定分享密碼並複製，unlock＝輸入分享密碼以匯入
  const [shareDialogMode, setShareDialogMode] = useState(null);
  const [pendingShareString, setPendingShareString] = useState("");
  // 雲端同步檔沒有加密而被拒收：處理方式很長，全域提示 5 秒就消失（hooks/Alert.js），
  // 所以改在按鈕下方常駐顯示，按關閉或下次同步時才收起
  const [showRemotePlaintextHelp, setShowRemotePlaintextHelp] = useState(false);
  const { reloadSetting } = useSetting();

  const getSyncErrorMessage = (err, fallback = i18n("sync_failed")) => {
    // 雲端同步檔沒有加密而被拒收：改用說明下一步怎麼做的文案，不顯示英文原始錯誤
    if (err?.code === SYNC_ERR_REMOTE_PLAINTEXT) {
      return i18n("sync_remote_plaintext_error");
    }

    const rawMessage = err?.message || String(err || "");
    if (!rawMessage) return fallback;

    try {
      const parsed = JSON.parse(rawMessage);
      const status = parsed.status ? `HTTP ${parsed.status}` : "";
      const statusText = parsed.statusText || "";
      const body = parsed.body ? JSON.stringify(parsed.body) : "";
      const detail = [status, statusText, body].filter(Boolean).join(" ");
      return detail ? `${fallback}: ${detail}` : `${fallback}: ${rawMessage}`;
    } catch {
      return `${fallback}: ${rawMessage}`;
    }
  };

  // 同步配置选项字段更改处理
  const handleChange = async (e) => {
    e.preventDefault();
    const { name, value } = e.target;
    await updateSync({
      [name]: value,
    });
  };

  // 触发物理网络数据上传/下载同步
  const handleSyncTest = async (e) => {
    e.preventDefault();
    try {
      setLoading(true);
      setShowRemotePlaintextHelp(false);
      await syncSettingAndRules();
      reloadSetting();
      alert.success(i18n("sync_success"));
    } catch (err) {
      kissLog("sync all", err);
      if (err?.code === SYNC_ERR_REMOTE_PLAINTEXT) {
        // 全域提示只說同步失敗，處理方式顯示在頁面上
        setShowRemotePlaintextHelp(true);
        alert.error(i18n("sync_failed"));
      } else {
        alert.error(getSyncErrorMessage(err));
      }
    } finally {
      setLoading(false);
    }
  };

  // 🔒 分享字串含同步密碼與同步加密密碼：一律以分享密碼加密（見 libs/shareString.js），
  //    而且不把字串或剪貼簿內容寫進記錄。
  const handleGenerateShareString = () => {
    setShareDialogMode(SHARE_DIALOG_CREATE);
  };

  const closeShareDialog = () => {
    setShareDialogMode(null);
    setPendingShareString("");
  };

  // 以分享密碼加密目前的同步連線設定並複製；失敗時由對話框顯示錯誤
  const handleCreateShareString = async (passphrase) => {
    const shareString = await encodeShareString(
      { syncType, syncUrl, syncUser, syncKey, syncEncryptKey },
      passphrase
    );
    await navigator.clipboard.writeText(shareString);
    closeShareDialog();
    alert.success(i18n("share_string_copied"));
  };

  // 🔒 分享字串會整組取代目前的同步連線；精心製作的字串可能把同步導向別人的伺服器，
  //    之後同步時設定與規則就會上傳到那裡。已有連線時，先列出它要連去哪裡讓使用者確認。
  //    只顯示同步方式與網址，不顯示字串裡的密碼。
  const confirmReplaceSync = async (config) => {
    const hasSyncConnection = [
      syncUrl,
      syncUser,
      syncKey,
      syncEncryptKey,
    ].some(Boolean);
    if (!hasSyncConnection) {
      return true;
    }

    const confirmed = await confirm({
      title: i18n("share_string_replace_sync_title"),
      message: (
        <>
          {i18n("share_string_replace_sync_message")}
          <ShareTargetField
            label={i18n("data_sync_type")}
            value={config.syncType}
          />
          {/* Gist 的連線目標由 GitHub 權杖決定，網址欄位沒有意義 */}
          {config.syncType !== OPT_SYNCTYPE_GIST && (
            <ShareTargetField
              label={i18n("data_sync_url")}
              value={shortenUrl(config.syncUrl)}
            />
          )}
        </>
      ),
      confirmText: i18n("share_string_replace_sync_action"),
      cancelText: i18n("cancel"),
    });
    return confirmed === true;
  };

  // 以分享密碼解開剪貼簿裡的加密分享字串並套用。
  // 確認框疊在分享密碼對話框上：寫入失敗時，錯誤仍由分享密碼對話框顯示
  const handleUnlockShareString = async (passphrase) => {
    const { config } = await decodeShareString(pendingShareString, passphrase);
    if (!(await confirmReplaceSync(config))) {
      closeShareDialog();
      return;
    }
    await updateSync(config);
    closeShareDialog();
    alert.success(i18n("share_string_imported"));
  };

  // 舊版 cg_ 字串只是 base64、沒有加密：仍可匯入，但要提醒使用者
  const importLegacyShareString = async (text) => {
    try {
      const { config } = await decodeShareString(text);
      if (!(await confirmReplaceSync(config))) {
        return;
      }
      await updateSync(config);
      alert.warning(i18n("share_string_legacy_imported"));
    } catch (err) {
      kissLog("import legacy share string", err?.code || err?.name || "error");
      alert.error(i18n("share_string_invalid"));
    }
  };

  // 從剪貼簿讀取分享字串：加密格式先詢問分享密碼，舊版格式直接匯入並警告
  const handleImportFromClipboard = async () => {
    let text;
    try {
      text = await navigator.clipboard.readText();
    } catch (err) {
      kissLog("read clipboard", err?.name || "error");
      alert.error(i18n("share_string_read_failed"));
      return;
    }

    const format = detectShareStringFormat(text);
    if (format === SHARE_FORMAT_ENCRYPTED) {
      setPendingShareString(text);
      setShareDialogMode(SHARE_DIALOG_UNLOCK);
    } else if (format === SHARE_FORMAT_LEGACY) {
      await importLegacyShareString(text);
    } else {
      alert.error(i18n("share_string_invalid"));
    }
  };

  const openEncryptKeyDialog = (mode) => {
    setEncryptKeyDialogMode(mode);
    setOldEncryptKey("");
    setNewEncryptKey("");
    setConfirmEncryptKey("");
    setEncryptKeyError("");
  };

  const closeEncryptKeyDialog = () => {
    if (savingEncryptKey) return;
    setEncryptKeyDialogMode(null);
    setEncryptKeyError("");
  };

  // 设定口令只保存本地配置；修改口令需要先完成远端数据重加密。
  const handleSaveEncryptKey = async () => {
    setEncryptKeyError("");

    if (newEncryptKey.length < 6) {
      setEncryptKeyError(i18n("sync_encrypt_key_too_short"));
      return;
    }

    if (newEncryptKey !== confirmEncryptKey) {
      setEncryptKeyError(i18n("sync_encrypt_key_mismatch"));
      return;
    }

    if (encryptKeyDialogMode === "change" && oldEncryptKey !== syncEncryptKey) {
      setEncryptKeyError(i18n("old_sync_encrypt_key_invalid"));
      return;
    }

    try {
      setSavingEncryptKey(true);
      if (encryptKeyDialogMode === "change") {
        await changeSyncEncryptKey(newEncryptKey);
      }
      await updateSync({ syncEncryptKey: newEncryptKey });
      setEncryptKeyDialogMode(null);
      alert.success(i18n("sync_success"));
    } catch (err) {
      kissLog("save sync encrypt key", err);
      setEncryptKeyError(
        getSyncErrorMessage(
          err,
          encryptKeyDialogMode === "change"
            ? i18n("sync_encrypt_key_change_failed")
            : i18n("sync_failed")
        )
      );
    } finally {
      setSavingEncryptKey(false);
    }
  };

  if (!sync) {
    return null;
  }

  const {
    syncType = OPT_SYNCTYPE_WORKER,
    syncUrl = "",
    syncUser = "",
    syncKey = "",
    syncEncryptKey = "",
  } = sync;
  const isGistSync = syncType === OPT_SYNCTYPE_GIST;

  return (
    <Box>
      <Stack spacing={3}>
        {/* 数据同步的风险警告与备份注意事项提示 */}
        <Alert severity="info">{i18n("sync_warn_encryption")}</Alert>
        <Alert severity="warning">{i18n("sync_warn")}</Alert>
        <Alert severity="warning">{i18n("sync_warn_2")}</Alert>
        {isGistSync && (
          <Alert severity="warning">{i18n("sync_warn_gist")}</Alert>
        )}

        {/* 同步通道类型 (Cloudflare Worker 或 WebDAV) */}
        <TextField
          select
          size="small"
          name="syncType"
          value={syncType}
          label={i18n("data_sync_type")}
          onChange={handleChange}
          helperText={
            isGistSync && (
              <Link href={URL_GITHUB_GIST_TOKEN} target="_blank">
                {i18n("gist_sync_tip")}
              </Link>
            )
          }
        >
          {OPT_SYNCTYPE_ALL.map((item) => (
            <MenuItem key={item} value={item}>
              {item}
            </MenuItem>
          ))}
        </TextField>

        {/* 同步接口 URL 终端地址 */}
        {!isGistSync && (
          <TextField
            size="small"
            label={i18n("data_sync_url")}
            name="syncUrl"
            value={syncUrl}
            onChange={handleChange}
            helperText={
              // 說明頁網址留空時不顯示連結
              syncType === OPT_SYNCTYPE_WORKER &&
              URL_KISS_WORKER && (
                <Link href={URL_KISS_WORKER} target="_blank">
                  {i18n("about_sync_api")}
                </Link>
              )
            }
          />
        )}

        {/* 仅在 WebDAV 模式下显示的用户名输入框 */}
        {syncType === OPT_SYNCTYPE_WEBDAV && (
          <TextField
            size="small"
            label={i18n("data_sync_user")}
            name="syncUser"
            value={syncUser}
            onChange={handleChange}
          />
        )}

        {/* 云端数据访问密码或 Worker 同步密钥 */}
        <TextField
          size="small"
          type={showSyncKey ? "text" : "password"}
          label={i18n("data_sync_key")}
          name="syncKey"
          value={syncKey}
          onChange={handleChange}
          InputProps={{
            endAdornment: (
              <InputAdornment position="end">
                <IconButton
                  size="small"
                  edge="end"
                  onClick={() => setShowSyncKey((value) => !value)}
                  onMouseDown={(e) => e.preventDefault()}
                >
                  {showSyncKey ? <VisibilityOffIcon /> : <VisibilityIcon />}
                </IconButton>
              </InputAdornment>
            ),
          }}
        />

        {/* 只读展示同步加密口令，实际设定/修改统一进入弹窗处理。 */}
        <Box>
          <Stack direction="row" alignItems="center" spacing={2}>
            <TextField
              fullWidth
              size="small"
              type={showSyncEncryptKey ? "text" : "password"}
              label={i18n("data_sync_encrypt_key")}
              name="syncEncryptKey"
              value={syncEncryptKey}
              InputProps={{
                readOnly: true,
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton
                      size="small"
                      edge="end"
                      onClick={() => setShowSyncEncryptKey((value) => !value)}
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      {showSyncEncryptKey ? (
                        <VisibilityOffIcon />
                      ) : (
                        <VisibilityIcon />
                      )}
                    </IconButton>
                  </InputAdornment>
                ),
              }}
            />
            <IconButton
              size="small"
              aria-label={i18n("data_sync_encrypt_key")}
              sx={{ flexShrink: 0 }}
              onClick={() =>
                openEncryptKeyDialog(syncEncryptKey ? "change" : "set")
              }
            >
              <EditIcon />
            </IconButton>
          </Stack>
          {!syncEncryptKey && (
            <FormHelperText error>
              {i18n("sync_encrypt_key_not_set")}
            </FormHelperText>
          )}
        </Box>

        {/* 控制按钮栏：包含立即触发同步、复制同步配置口令与从剪贴板贴入同步口令 */}
        <Stack
          direction="row"
          alignItems="center"
          spacing={2}
          useFlexGap
          flexWrap="wrap"
        >
          {/* 立即上传/下载并合并备份的同步按钮 */}
          <LoadingButton
            size="small"
            variant="contained"
            disabled={
              (!isGistSync && !syncUrl) ||
              !syncKey ||
              !syncEncryptKey ||
              loading
            }
            onClick={handleSyncTest}
            startIcon={<SyncIcon />}
            loading={loading}
          >
            {i18n("sync_now")}
          </LoadingButton>
          {/* 以分享密碼加密同步設定並複製到剪貼簿（連線設定完整時才能使用） */}
          <Button
            size="small"
            variant="outlined"
            disabled={(!isGistSync && !syncUrl) || !syncKey}
            onClick={handleGenerateShareString}
            startIcon={<ContentCopyIcon />}
          >
            {i18n("copy", "copy")}
          </Button>
          {/* 从剪贴板读取同步码一键连接 */}
          <Button
            onClick={handleImportFromClipboard}
            size="small"
            variant="outlined"
            startIcon={<ContentPasteIcon />}
          >
            {i18n("import", "import")}
          </Button>
        </Stack>
        {showRemotePlaintextHelp && (
          <Alert
            severity="error"
            closeText={i18n("close")}
            onClose={() => setShowRemotePlaintextHelp(false)}
          >
            {i18n("sync_remote_plaintext_error")}
          </Alert>
        )}
      </Stack>
      <Dialog open={!!encryptKeyDialogMode} onClose={closeEncryptKeyDialog}>
        <DialogTitle>
          {encryptKeyDialogMode === "change"
            ? i18n("change_sync_encrypt_key")
            : i18n("set_sync_encrypt_key")}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1, minWidth: 360 }}>
            {encryptKeyDialogMode === "change" && (
              <TextField
                size="small"
                type="password"
                label={i18n("old_sync_encrypt_key")}
                value={oldEncryptKey}
                onChange={(e) => setOldEncryptKey(e.target.value)}
              />
            )}
            <TextField
              size="small"
              type="password"
              label={i18n("new_sync_encrypt_key")}
              value={newEncryptKey}
              onChange={(e) => setNewEncryptKey(e.target.value)}
            />
            <TextField
              size="small"
              type="password"
              label={i18n("confirm_sync_encrypt_key")}
              value={confirmEncryptKey}
              onChange={(e) => setConfirmEncryptKey(e.target.value)}
              error={!!encryptKeyError}
              helperText={encryptKeyError}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeEncryptKeyDialog} disabled={savingEncryptKey}>
            {i18n("cancel", "cancel")}
          </Button>
          <LoadingButton
            onClick={handleSaveEncryptKey}
            loading={savingEncryptKey}
            variant="contained"
          >
            {i18n("save", "save")}
          </LoadingButton>
        </DialogActions>
      </Dialog>
      <SharePassphraseDialog
        mode={shareDialogMode}
        onClose={closeShareDialog}
        onSubmit={
          shareDialogMode === SHARE_DIALOG_UNLOCK
            ? handleUnlockShareString
            : handleCreateShareString
        }
      />
    </Box>
  );
}
