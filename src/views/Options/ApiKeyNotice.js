import { useEffect, useState } from "react";
import { Link as RouterLink, useLocation } from "react-router-dom";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";
import { getRulesWithDefault } from "../../libs/storage";
import { kissLog } from "../../libs/log";
import {
  APIKEY_NOTICE_STATE,
  dismissApiKeyNotice,
  getActiveApiSlug,
  readApiKeyNoticeState,
  shouldShowApiKeyNotice,
} from "./apiKeyOnboarding";

const API_PAGE_PATH = "/apis";

// 讀取完成前什麼都不顯示，避免提示閃一下又消失
const INITIAL_STATE = { noticeState: null, activeApiSlug: "" };

/**
 * 讀取提示狀態與全域規則目前使用的服務；任何一項失敗都視為「不提示」。
 */
async function loadNoticeContext() {
  const noticeState = await readApiKeyNoticeState();
  if (noticeState !== APIKEY_NOTICE_STATE.PENDING) {
    return { noticeState, activeApiSlug: "" };
  }
  try {
    return { noticeState, activeApiSlug: getActiveApiSlug(await getRulesWithDefault()) };
  } catch (err) {
    kissLog("read active api", err);
    return { noticeState, activeApiSlug: "" };
  }
}

/**
 * 首次使用引導：全新安裝、還沒設定任何 AI 翻譯服務時，提示使用者到 API 設定頁。
 *
 * 可以關閉；關閉後記在本機，不會再出現。
 */
export default function ApiKeyNotice() {
  const i18n = useI18n();
  const { setting } = useSetting();
  const { pathname } = useLocation();
  const [context, setContext] = useState(INITIAL_STATE);

  useEffect(() => {
    let cancelled = false;
    loadNoticeContext().then((next) => {
      if (!cancelled) {
        setContext(next);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (
    !shouldShowApiKeyNotice({
      noticeState: context.noticeState,
      pathname,
      transApis: setting?.transApis,
      activeApiSlug: context.activeApiSlug,
    })
  ) {
    return null;
  }

  const handleDismiss = () => {
    setContext((pre) => ({ ...pre, noticeState: APIKEY_NOTICE_STATE.DISMISSED }));
    dismissApiKeyNotice();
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
