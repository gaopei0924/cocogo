/**
 * @file panelPosition.js
 * @description 網頁上的 Cocogo 面板要放在哪裡。座標都是左上角的 px，以視窗為準（position: fixed）。
 */

import { APP_CONSTS } from "../../config";

// 面板離視窗邊至少這麼遠。整個面板都要留在畫面裡：「設定」在最下面，露不出來就按不到
export const PANEL_MARGIN = 8;
// 面板和懸浮球之間的空隙
const FAB_GAP = 8;
// 找不到懸浮球時開在右上角，離視窗邊這麼遠
const CORNER_GAP = 16;
// 「隱藏原文」打開之後會多出一列（中文約 51px，英文約 77px）。打開面板時先在下面留好位置，
// 按下去的那一刻面板才不用往上移，正要按的下一個開關也不會跑掉
const GROWTH_ROOM = 80;

/**
 * 視窗看得到的範圍。寬度不含捲軸，面板才不會壓在捲軸上；
 * 高度用 innerHeight：沒有 doctype 的舊網頁，documentElement.clientHeight 是整份文件的高度。
 * @returns {{ width: number, height: number }}
 */
export const getViewport = () => ({
  width: Math.min(
    document.documentElement.clientWidth || window.innerWidth,
    window.innerWidth
  ),
  height: window.innerHeight,
});

// 放得下就留邊；放不下時貼齊左邊（上緣），至少看得到開頭
const clampAxis = (value, size, viewportSize, margin = PANEL_MARGIN) => {
  const max = viewportSize - size - margin;
  if (max < margin) return Math.max(0, max);
  return Math.min(Math.max(value, margin), max);
};

/**
 * 把面板的位置收進視窗。原本就在裡面時原樣傳回，一點都不動。
 *
 * @param {{ x: number, y: number }} position
 * @param {{ width: number, height: number }} size 面板實際量到的大小
 * @param {{ width: number, height: number }} [viewport]
 * @returns {{ x: number, y: number }}
 */
export const clampPanelPosition = (
  { x, y },
  { width, height },
  viewport = getViewport()
) => ({
  x: clampAxis(x, width, viewport.width),
  y: clampAxis(y, height, viewport.height),
});

/**
 * 懸浮球現在在哪裡。沒有懸浮球（使用者選了隱藏，或還沒畫出來）時傳回 null。
 * @returns {DOMRect|null}
 */
const getFabRect = () => {
  const button = document
    .getElementById(APP_CONSTS.fabID)
    ?.shadowRoot?.querySelector("button");
  const rect = button?.getBoundingClientRect();
  return rect?.width ? rect : null;
};

/**
 * 面板剛打開時的位置：開在懸浮球旁邊。球在畫面左半邊就開在它右邊，在右半邊就開在它左邊，
 * 上緣盡量對齊球的上緣，再收進視窗。沒有懸浮球（隱藏了，從右鍵選單或快速鍵打開）就開在右上角。
 *
 * @param {{ width: number, height: number }} size 面板實際量到的大小
 * @returns {{ x: number, y: number }}
 */
export const getPanelPosition = (size) => {
  const viewport = getViewport();
  const fab = getFabRect();
  if (!fab) {
    return clampPanelPosition(
      { x: viewport.width - size.width - CORNER_GAP, y: CORNER_GAP },
      size,
      viewport
    );
  }

  // 懸浮球平常只露出半顆，滑鼠一移過去就整顆伸出來：照伸出來的樣子算，才不會被面板蓋到
  const fabX = clampAxis(fab.left, fab.width, viewport.width, 0);
  const fabY = clampAxis(fab.top, fab.height, viewport.height, 0);
  const isFabOnLeft = fabX + fab.width / 2 < viewport.width / 2;

  const position = clampPanelPosition(
    {
      x: isFabOnLeft ? fabX + fab.width + FAB_GAP : fabX - FAB_GAP - size.width,
      y: Math.min(
        fabY,
        viewport.height - PANEL_MARGIN - size.height - GROWTH_ROOM
      ),
    },
    size,
    viewport
  );

  // 視窗太窄，左右放不下而壓到懸浮球：上面或下面放得下就改放那裡
  const coversFab =
    position.x < fabX + fab.width && position.x + size.width > fabX;
  if (coversFab) {
    const below = fabY + fab.height + FAB_GAP;
    const above = fabY - FAB_GAP - size.height;
    if (below + size.height + PANEL_MARGIN <= viewport.height) {
      position.y = below;
    } else if (above >= PANEL_MARGIN) {
      position.y = above;
    }
  }
  return position;
};

// 使用者拖過面板之後的位置：同一個網頁關掉再開都沿用。只留在記憶體裡，不寫進儲存，重新整理就忘記。
// 放在模組裡而不是元件裡：有些網站換頁時會整個換掉 <body>，面板跟著重建，那時也要沿用
let draggedPosition = null;

/**
 * 使用者拖動面板之後記住位置；傳 null 就忘記。
 * @param {{ x: number, y: number }|null} position
 */
export const rememberPanelPosition = (position) => {
  draggedPosition = position;
};

/**
 * 打開面板時要放在哪裡：拖過就用拖到的地方，沒拖過就開在懸浮球旁邊
 * @param {{ width: number, height: number }} size 面板實際量到的大小
 * @returns {{ x: number, y: number }}
 */
export const placePanel = (size) => draggedPosition ?? getPanelPosition(size);
