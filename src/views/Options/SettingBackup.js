import { useState } from "react";
import Stack from "@mui/material/Stack";
import Alert from "@mui/material/Alert";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import { SYNC_FILE_PREFIX } from "../../config";
import { useSetting } from "../../hooks/Setting";
import { useI18n } from "../../hooks/I18n";
import { useAlert } from "../../hooks/Alert";
import { useConfirm } from "../../hooks/Confirm";
import { kissLog } from "../../libs/log";
import {
  parseSettingImport,
  restoreApiSecrets,
  serializeSettingForExport,
} from "../../libs/settingSecrets";
import UploadButton from "./UploadButton";
import DownloadButton from "./DownloadButton";

/**
 * 設定的匯入／匯出列。
 *
 * 🔒 匯出預設不含金鑰（見 libs/settingSecrets.js）。要匯出明文金鑰必須勾選並確認警告，
 *    而且只對下一次匯出有效，避免使用者忘了取消而一直匯出含金鑰的檔案。
 *    匯入不含金鑰的檔案時，依 apiSlug 保留使用者目前的金鑰。
 */
export default function SettingBackup() {
  const i18n = useI18n();
  const alert = useAlert();
  const confirm = useConfirm();
  const { setting, updateSetting } = useSetting();
  const [includeSecrets, setIncludeSecrets] = useState(false);

  const handleImport = (data) => {
    try {
      const imported = parseSettingImport(data);
      updateSetting((prev) => restoreApiSecrets(imported, prev));
      alert.success(i18n("import_setting_success"));
    } catch (err) {
      kissLog("import setting", err);
      alert.error(i18n("import_setting_invalid"));
    }
  };

  const handleExportData = () => {
    const data = serializeSettingForExport(setting, { includeSecrets });
    if (includeSecrets) {
      setIncludeSecrets(false);
    }
    return data;
  };

  const handleIncludeSecretsChange = async (e) => {
    if (!e.target.checked) {
      setIncludeSecrets(false);
      return;
    }
    const confirmed = await confirm({
      title: i18n("export_include_keys_confirm_title"),
      message: i18n("export_include_keys_confirm_message"),
      confirmText: i18n("export_include_keys_confirm_action"),
      cancelText: i18n("cancel"),
    });
    setIncludeSecrets(confirmed === true);
  };

  const fileSuffix = includeSecrets ? "_with-keys" : "";

  return (
    <Stack spacing={1}>
      <Stack
        direction="row"
        alignItems="center"
        spacing={2}
        useFlexGap
        flexWrap="wrap"
      >
        <UploadButton text={i18n("import")} handleImport={handleImport} />
        <DownloadButton
          handleData={handleExportData}
          text={i18n("export")}
          fileName={`${SYNC_FILE_PREFIX}-setting_v2${fileSuffix}_${Date.now()}.json`}
        />
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={includeSecrets}
              onChange={handleIncludeSecretsChange}
            />
          }
          label={i18n("export_include_keys")}
        />
      </Stack>
      {includeSecrets ? (
        <Alert severity="warning">{i18n("export_include_keys_active")}</Alert>
      ) : (
        <FormHelperText>{i18n("export_keys_excluded_hint")}</FormHelperText>
      )}
    </Stack>
  );
}
