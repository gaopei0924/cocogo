import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import Link from "@mui/material/Link";
import ListSubheader from "@mui/material/ListSubheader";
import MenuItem from "@mui/material/MenuItem";
import Typography from "@mui/material/Typography";
import { API_SPE_TYPES } from "../../config";
import {
  API_TYPES_REQUIRING_KEY,
  apiDisplayName,
  needsKeyFallback,
} from "../../apis/keyFallback";
import { STALE_API_DISABLED, formatStaleApiLabel } from "../../libs/apiUsage";
import { buildApiSettingPath } from "../../libs/optionsLink";
import { getStaleApiSelect } from "./staleApiSelect";
import { hasUserApiKey } from "./userApiKey";

// 小標題與分隔線不是選項：MUI 的 Select 會替選單裡每一項加上選項用的屬性（role、點擊事件…），這裡不往下傳，
// 才不會被念成選項或按到；muiSkipListHighlight 讓選單打開時不會停在上面（方向鍵本來就會跳過）
function ApiGroupHeader({ children }) {
  return (
    <ListSubheader
      component="li"
      role="presentation"
      disableSticky
      sx={{ lineHeight: "32px" }}
    >
      {children}
    </ListSubheader>
  );
}
ApiGroupHeader.muiSkipListHighlight = true;

function ApiGroupDivider() {
  return <Divider component="li" role="presentation" sx={{ my: 0.5 }} />;
}
ApiGroupDivider.muiSkipListHighlight = true;

const HelperLine = ({ color, children }) => (
  <Box component="span" sx={{ display: "block", color }}>
    {children}
  </Box>
);

/**
 * 把說明裡寫到的「API 設定」做成連結，可以直接帶到某個服務。用 <a href="#/…">：不依賴路由元件，
 * API 設定還沒儲存時的提醒（useInAppLinkGuard.js）也認得。
 */
const linkApiSettings = (text, i18n, apiSlug) => {
  const label = i18n("apis_setting");
  const start = text.indexOf(label);
  if (start < 0) {
    return text;
  }
  return (
    <>
      {text.slice(0, start)}
      <Link href={`#${buildApiSettingPath(apiSlug)}`}>{label}</Link>
      {text.slice(start + label.length)}
    </>
  );
};

/**
 * 「選翻譯服務」欄位要的東西：選單項目、收起來時顯示的文字、下方的說明。設定頁每個選服務的欄位共用。
 *
 * 選單的順序：特殊選項（停用、跟隨全域規則）→ 可以直接用的 → 目前選著、但已停用或刪除的 →
 * 還沒填金鑰的 → 停用中的。各組維持原本的順序；只影響怎麼列，存的值、送去哪裡都不變。
 * 停用中的不能選，只是讓人看得到它還在：AI 選單列出全部停用的 AI 服務，一般選單只列填過金鑰的
 * （內建就有好幾個預設停用的，全列出來會很長）。
 *
 * 回傳元素陣列讓呼叫端直接放進選單：MUI 的 Select 只認直接放在裡面的 MenuItem，不能包成元件。
 *
 * @param {Object} params
 * @param {string|string[]} params.value 選單目前的值（多選時是陣列）
 * @param {Array<Object>} [params.options] 可以選的服務（啟用中的）
 * @param {Array<Object>} [params.transApis] 設定裡全部的翻譯服務（含停用的）
 * @param {Function} params.i18n 介面文字函式
 * @param {Array<React.ReactElement|false>} [params.leading] 放在最前面的特殊選項（MenuItem）
 * @param {{off: string, on: string}} [params.aiUsage] 只能選 AI 服務的選單才給：停用、啟用時的用途說明
 * @param {string} [params.warning] 額外的提醒，用紅字放在說明最前面
 * @returns {{items: React.ReactNode[], renderValue: Function, error: boolean, helperText: React.ReactNode}}
 */
export function getApiSelect({
  value,
  options = [],
  transApis = [],
  i18n,
  leading = [],
  aiUsage,
  warning = "",
}) {
  const stale = getStaleApiSelect({ value, options, transApis, i18n });
  const chosen = new Set([].concat(value));
  const special = leading.filter(Boolean);
  const ready = options.filter((api) => !needsKeyFallback(api));
  const keyless = options.filter(needsKeyFallback);
  const paused = transApis.filter(
    (api) =>
      api.isDisabled &&
      !chosen.has(api.apiSlug) && // 目前選著的已經列在 stale.items
      (aiUsage ? API_SPE_TYPES.ai.has(api.apiType) : hasUserApiKey(api))
  );

  const items = [
    ...special,
    ...ready.map((api) => (
      <MenuItem key={api.apiSlug} value={api.apiSlug}>
        {apiDisplayName(api)}
      </MenuItem>
    )),
    ...stale.items,
    ready.length > 0 && keyless.length > 0 && (
      <ApiGroupHeader key="group:keyless">
        {i18n("popup_api_no_key_group")}
      </ApiGroupHeader>
    ),
    ...keyless.map((api) => (
      <MenuItem key={api.apiSlug} value={api.apiSlug}>
        {apiDisplayName(api)}{" "}
        <Typography
          component="span"
          variant="caption"
          color="text.secondary"
          sx={{ ml: 0.5 }}
        >
          {i18n("popup_api_no_key_tag")}
        </Typography>
      </MenuItem>
    )),
    paused.length > 0 && <ApiGroupDivider key="group:paused" />,
    ...paused.map((api) => (
      <MenuItem key={api.apiSlug} value={api.apiSlug} disabled>
        {formatStaleApiLabel(i18n, {
          status: STALE_API_DISABLED,
          name: apiDisplayName(api),
        })}
      </MenuItem>
    )),
  ].filter(Boolean);

  // 收起來時只顯示名稱：「未填金鑰」是挑選時看的，選好之後不用一直掛著（有問題時下面的說明會講）
  const names = new Map([
    ...options.map((api) => [api.apiSlug, apiDisplayName(api)]),
    ...[...special, ...stale.items].map(({ props }) => [
      props.value,
      props.children,
    ]),
  ]);
  const nameOf = (slug) => names.get(slug) ?? "";
  const renderValue = (selected) =>
    Array.isArray(selected)
      ? selected.map(nameOf).join(i18n("api_usage_separator"))
      : nameOf(selected);

  const current = options.find((api) => api.apiSlug === value);
  // AI 功能不能改用 Google 翻譯：沒填金鑰就是不能用，選了當下就要說
  const missingKey = Boolean(aiUsage) && needsKeyFallback(current);

  const describe = () => {
    // 找不到或停用的服務先講，不然用途說得再清楚也沒有作用
    if (stale.error || (stale.helperText && !warning)) {
      const pausedChoice = transApis.find(
        (api) => api.isDisabled && chosen.has(api.apiSlug)
      );
      return linkApiSettings(stale.helperText, i18n, pausedChoice?.apiSlug);
    }
    const warningLine = warning && (
      <HelperLine color="error.main">{warning}</HelperLine>
    );
    if (!aiUsage || stale.items.length > 0) {
      return warningLine;
    }
    if (missingKey) {
      const text = i18n("ai_service_no_key_helper");
      return linkApiSettings(text, i18n, current.apiSlug);
    }
    // 填過金鑰卻停用的只有一個時，要找的多半就是它，連結直接帶過去
    const wanted = paused.filter((api) => hasUserApiKey(api));
    return (
      <>
        {warningLine}
        <HelperLine>{current ? aiUsage.on : aiUsage.off}</HelperLine>
        {API_TYPES_REQUIRING_KEY.has(current?.apiType) && (
          <HelperLine>{i18n("ai_service_cost_helper")}</HelperLine>
        )}
        <HelperLine>
          {linkApiSettings(
            i18n("ai_service_find_helper"),
            i18n,
            wanted.length === 1 ? wanted[0].apiSlug : ""
          )}
        </HelperLine>
      </>
    );
  };

  return {
    items,
    renderValue,
    error: stale.error || missingKey,
    helperText: describe(),
  };
}
