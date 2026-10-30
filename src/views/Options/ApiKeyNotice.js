import { useState } from "react";
import { Link as RouterLink, useLocation } from "react-router-dom";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";
import {
  hasUserApiKey,
  readNoticeDismissed,
  writeNoticeDismissed,
} from "./apiKeyOnboarding";

// 已經在 API 設定頁時不再提示（那一頁本身就有說明）
const API_PAGE_PATH = "/apis";

/**
 * 首次使用引導：還沒有填任何 API 金鑰時，提示使用者到 API 設定頁。
 *
 * 可以關閉；關閉後記在本機，不會再出現。
 */
export default function ApiKeyNotice() {
  const i18n = useI18n();
  const { setting } = useSetting();
  const { pathname } = useLocation();
  const [dismissed, setDismissed] = useState(() => readNoticeDismissed());

  if (
    dismissed ||
    pathname === API_PAGE_PATH ||
    hasUserApiKey(setting?.transApis)
  ) {
    return null;
  }

  const handleDismiss = () => {
    writeNoticeDismissed();
    setDismissed(true);
  };

  return (
    <Alert
      data-testid="apikey-notice"
      severity="info"
      onClose={handleDismiss}
      closeText={i18n("options_dismiss_notice")}
      sx={{ mb: 2 }}
    >
      <AlertTitle>{i18n("options_apikey_notice_title")}</AlertTitle>
      {i18n("options_apikey_notice_body").replace(
        "{0}",
        i18n("apis_setting")
      )}
      <Box sx={{ mt: 1 }}>
        <Button
          component={RouterLink}
          to={API_PAGE_PATH}
          size="small"
          variant="outlined"
          color="inherit"
        >
          {i18n("options_apikey_notice_action")}
        </Button>
      </Box>
    </Alert>
  );
}
