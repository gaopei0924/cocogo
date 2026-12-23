import { Outlet, useLocation } from "react-router-dom";
import Box from "@mui/material/Box";
import ApiKeyNotice from "./ApiKeyNotice";
import SettingFocus from "./SettingFocus";
import { FILL_VIEWPORT_PATHS } from "./fillViewport";

// 內容區最大寬度：大螢幕上一行字不會拉到 2000px 以上
export const OPTIONS_CONTENT_MAX_WIDTH = 1200;

// 頁首的高度：dense AppBar 48px + 主題加的 1px 底線
export const HEADER_HEIGHT = 49;

// 頁首加上 main 在 md 以上的上下內距（24px × 2）= 97px，
// 再留 3px 餘裕：主題日後微調頁首邊框時，才不會又冒出 1px 的整頁捲軸
const FILL_VIEWPORT_OFFSET = HEADER_HEIGHT + 24 * 2 + 3;

// 視窗很矮（放大到 150% 的筆電）時不再跟著縮：上面的說明與按鈕佔掉兩百多，剩下的只夠放操作列，
// 表單一格都看不到。到這個高度就改成整頁可以捲
const FILL_VIEWPORT_MIN_HEIGHT = 600;

/**
 * 撐滿視窗時的外框樣式（只在 md 以上生效，手機版維持一般的整頁捲動）。
 *
 * 契約：路由頁面放在 flex 欄位裡、高度已確定。頁面根元素用 FILL_COLUMN_SX、
 * 內部的 Stack 與主從面板用 FILL_ITEM_SX 一路撐滿（見 fillViewport.js），就不必再寫死
 * `calc(100vh - Npx)`，也不會出現外層與面板同時捲動的雙捲軸（視窗很矮時例外）。
 */
const FILL_VIEWPORT_SX = {
  display: { md: "flex" },
  flexDirection: "column",
  height: {
    md: `max(calc(100vh - ${FILL_VIEWPORT_OFFSET}px), ${FILL_VIEWPORT_MIN_HEIGHT}px)`,
  },
  minHeight: { md: 0 },
};

const ROUTE_FILL_SX = {
  flex: { md: "1 1 auto" },
  minHeight: { md: 0 },
  display: { md: "flex" },
  flexDirection: "column",
};

/**
 * 設定頁內容外殼：限制最大寬度、放首次使用引導、標出網址指定的那一格，
 * 並替主從式頁面提供滿版外框。
 */
export default function ContentShell() {
  const { pathname } = useLocation();
  const fillViewport = FILL_VIEWPORT_PATHS.has(pathname);

  return (
    <Box
      data-testid="options-content"
      data-fill-viewport={fillViewport ? "true" : undefined}
      sx={{
        width: "100%",
        maxWidth: OPTIONS_CONTENT_MAX_WIDTH,
        minWidth: 0,
        mx: "auto",
        ...(fillViewport ? FILL_VIEWPORT_SX : {}),
      }}
    >
      <SettingFocus />
      <ApiKeyNotice />
      {fillViewport ? (
        <Box sx={ROUTE_FILL_SX}>
          <Outlet />
        </Box>
      ) : (
        <Outlet />
      )}
    </Box>
  );
}
