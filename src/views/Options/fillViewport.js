/**
 * @file fillViewport.js
 * @description 設定頁「撐滿視窗」主從式頁面的版面契約（外框由 ContentShell.js 提供）。
 *
 * md 以上，ContentShell 把 FILL_VIEWPORT_PATHS 裡的路由放進高度固定的 flex 欄位。
 * 頁面根元素用 FILL_COLUMN_SX 接著撐滿，中間的 Stack 與主從面板用 FILL_ITEM_SX
 * 吃下剩餘高度，左清單、右詳情再各自 overflowY 捲動；頁面不必寫死 `calc(100vh - Npx)`，
 * 也不會出現外層與面板同時捲動的雙捲軸（視窗矮到面板用不了時除外，見 ContentShell.js 的最小高度）。
 * md 以下全部不生效，維持一般的整頁捲動。
 */

// 主從式面板的頁面：外框撐滿視窗剩餘高度，讓頁面只在面板內部捲動
export const FILL_VIEWPORT_PATHS = new Set(["/apis", "/prompts"]);

// 撐滿父層 flex 欄位，自己也當 flex 欄位往下傳（頁面根元素用）
export const FILL_COLUMN_SX = {
  display: { md: "flex" },
  flexDirection: "column",
  flex: { md: 1 },
  minHeight: { md: 0 },
};

// 吃下父層 flex 欄位的剩餘高度；minHeight 0 才能縮到比內容矮，交給內部捲動
export const FILL_ITEM_SX = {
  flex: { md: 1 },
  minHeight: { md: 0 },
};
