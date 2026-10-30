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
import { joinSentences } from "../../libs/uiLanguage";
import {
  parseSettingImport,
  prepareSettingImport,
  serializeSettingForExport,
} from "../../libs/settingSecrets";
import UploadButton from "./UploadButton";
import DownloadButton from "./DownloadButton";

// 提醒訊息中最多列出幾個翻譯服務、每個名稱最長幾個字元（名稱來自匯入檔，不可信）
const MAX_LISTED_APIS = 5;
const MAX_API_NAME_LENGTH = 40;

const apiLabel = (api) => {
  const name = String(api?.apiName || api?.apiSlug || "");
  return name.length > MAX_API_NAME_LENGTH
    ? `${name.slice(0, MAX_API_NAME_LENGTH)}…`
    : name;
};

const listApiNames = (apis, separator) => {
  const names = [...new Set(apis.map(apiLabel).filter(Boolean))];
  const listed = names.slice(0, MAX_LISTED_APIS).join(separator);
  return names.length > MAX_LISTED_APIS ? `${listed}…` : listed;
};

/**
 * 設定的匯入／匯出列。
 *
 * 🔒 匯出預設不含金鑰（見 libs/settingSecrets.js）。要匯出明文金鑰必須勾選並確認警告，
 *    而且只對下一次匯出有效，避免使用者忘了取消而一直匯出含金鑰的檔案。
 *    匯入時剝除陌生的 Hook，並只替連線去向沒變的服務保留目前的金鑰；
 *    有被剝除或沒補回金鑰的服務，會在提示中列出名稱。
 */
export default function SettingBackup() {
  const i18n = useI18n();
  const alert = useAlert();
  const confirm = useConfirm();
  const { setting, updateSetting } = useSetting();
  const [includeSecrets, setIncludeSecrets] = useState(false);

  const importNotices = ({ removedHookApis, blockedSecretApis }) => {
    const separator = i18n("import_setting_list_separator");
    const notice = (key, apis) =>
      apis.length > 0
        ? [i18n(key).replace("{0}", listApiNames(apis, separator))]
        : [];
    return [
      ...notice("import_setting_hooks_removed", removedHookApis),
      ...notice("import_setting_keys_not_restored", blockedSecretApis),
    ];
  };

  const handleImport = (data) => {
    let result;
    try {
      result = prepareSettingImport(parseSettingImport(data), setting);
    } catch (err) {
      kissLog("import setting", err);
      alert.error(i18n("import_setting_invalid"));
      return;
    }
    updateSetting(result.setting);
    const notices = importNotices(result);
    if (notices.length === 0) {
      alert.success(i18n("import_setting_success"));
      return;
    }
    alert.warning(
      joinSentences(
        [i18n("import_setting_success"), ...notices],
        setting?.uiLang
      )
    );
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
