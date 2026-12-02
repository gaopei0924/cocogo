import { useState } from "react";
import Stack from "@mui/material/Stack";
import Alert from "@mui/material/Alert";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import { MSG_UPDATE_CSP, SYNC_FILE_PREFIX } from "../../config";
import { useSetting } from "../../hooks/Setting";
import { useI18n } from "../../hooks/I18n";
import { useAlert } from "../../hooks/Alert";
import { useConfirm } from "../../hooks/Confirm";
import { kissLog } from "../../libs/log";
import { isExt } from "../../libs/client";
import { sendBgMsg } from "../../libs/msg";
import { joinSentences } from "../../libs/uiLanguage";
import {
  findNetworkSettingChanges,
  keepCurrentNetworkSettings,
  parseSettingImport,
  prepareSettingImport,
  serializeSettingForExport,
} from "../../libs/settingSecrets";
import UploadButton from "./UploadButton";
import DownloadButton from "./DownloadButton";
import NetworkChangeList from "./NetworkChangeList";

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

// 背景頁會轉成 DNR 規則的名單（「停用 CSP 名單」2026-12 拿掉）
const DNR_LIST_KEYS = Object.freeze(["orilist"]);

// 匯入後與目前不同的名單
const changedDnrLists = (next, current) =>
  Object.fromEntries(
    DNR_LIST_KEYS.filter(
      (key) =>
        Object.prototype.hasOwnProperty.call(next, key) &&
        next[key] !== current?.[key]
    ).map((key) => [key, next[key]])
  );

/**
 * 設定的匯入／匯出列。
 *
 * 🔒 匯出預設不含金鑰（見 libs/settingSecrets.js）。要匯出明文金鑰必須勾選並確認警告，
 *    而且只對下一次匯出有效，避免使用者忘了取消而一直匯出含金鑰的檔案。
 *    匯入時剝除陌生的 Hook，並只替連線去向沒變的服務保留目前的金鑰；
 *    有被剝除或沒補回金鑰的服務，會在提示中列出名稱。與目前不同的樣式 CSS 會清理掉外部資源。
 *    會改變網路規則、規則訂閱、翻譯服務網址或譯文樣式的設定與目前不同時，先列出新加入的項目請使用者確認；
 *    不確認（含直接關閉確認框）就保留目前的值，其他設定照常匯入。
 */
export default function SettingBackup() {
  const i18n = useI18n();
  const alert = useAlert();
  const confirm = useConfirm();
  const { setting, updateSetting } = useSetting();
  const [includeSecrets, setIncludeSecrets] = useState(false);

  const importNotices = ({
    removedHookApis,
    blockedSecretApis,
    networkKept,
    stylesCleaned,
  }) => {
    const separator = i18n("import_setting_list_separator");
    const notice = (key, apis) =>
      apis.length > 0
        ? [i18n(key).replace("{0}", listApiNames(apis, separator))]
        : [];
    return [
      ...(networkKept ? [i18n("import_setting_network_kept")] : []),
      ...(stylesCleaned ? [i18n("import_setting_styles_cleaned")] : []),
      ...notice("import_setting_hooks_removed", removedHookApis),
      ...notice("import_setting_keys_not_restored", blockedSecretApis),
    ];
  };

  // 🔒 只有使用者明確按下套用才算同意；關閉確認框也是保留目前的值。
  //    預設焦點放在「保留目前設定」，關掉檔案選擇視窗時多按的 Enter 不會變成套用
  const confirmNetworkChanges = async (changes) => {
    const confirmed = await confirm({
      title: i18n("import_network_confirm_title"),
      message: <NetworkChangeList changes={changes} />,
      confirmText: i18n("import_network_confirm_apply"),
      cancelText: i18n("import_network_confirm_keep"),
      autoFocus: "cancel",
    });
    return confirmed === true;
  };

  // 解析並審查匯入檔；網路相關設定與目前不同時先請使用者確認
  const reviewImport = async (data) => {
    const imported = parseSettingImport(data);
    const changes = findNetworkSettingChanges(imported, setting);
    const accepted =
      changes.length === 0 || (await confirmNetworkChanges(changes));
    const reviewed = accepted
      ? imported
      : keepCurrentNetworkSettings(imported, setting);
    return {
      ...prepareSettingImport(reviewed, setting),
      networkKept: !accepted,
    };
  };

  // 名單有變動時立即請背景頁重建 DNR 規則（與設定頁手動修改相同），不必等瀏覽器重新啟動
  const updateDnrLists = async (next) => {
    const changed = changedDnrLists(next, setting);
    if (!isExt || Object.keys(changed).length === 0) {
      return;
    }
    try {
      await sendBgMsg(MSG_UPDATE_CSP, changed);
    } catch (err) {
      kissLog("import setting: update csp rules", err);
    }
  };

  const showImportResult = (result) => {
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

  const handleImport = async (data) => {
    let result;
    try {
      result = await reviewImport(data);
    } catch (err) {
      kissLog("import setting", err);
      alert.error(i18n("import_setting_invalid"));
      return;
    }
    updateSetting(result.setting);
    showImportResult(result);
    await updateDnrLists(result.setting);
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
