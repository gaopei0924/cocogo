import { getReaderPageBounds } from "./readerPage";
import { limitNumber } from "./utils";

// 左右拉伸触发区的宽度 (8px 左侧 + 8px 右侧)
const TRANBOX_SIDE_GRIP_WIDTH = 16;
// 翻译框非内容区的高度 (36px Header + 8px 顶部拉伸区 + 8px 底部拉伸区)
const TRANBOX_CHROME_HEIGHT = 52;

/**
 * 获取翻译框包含拉伸触发区在内的整体外部宽度
 */
export function getTranBoxOuterWidth(contentWidth) {
  return contentWidth + TRANBOX_SIDE_GRIP_WIDTH;
}

/**
 * 获取翻译框包含 Header 和拉伸触发区在内的整体外部高度
 */
export function getTranBoxOuterHeight(contentHeight) {
  return contentHeight + TRANBOX_CHROME_HEIGHT;
}

/**
 * 翻譯框左右能放的範圍（視窗座標）。一般是整個視窗；
 * 閱讀器章節裡給了 bounds（某一頁的左緣與寬度，見 libs/readerPage.js）就只在那一頁裡。
 * @param {{left: number, width: number}|null} [bounds]
 * @returns {{left: number, width: number}}
 */
function getHorizontalRange(bounds) {
  return bounds || { left: 0, width: window.innerWidth };
}

/**
 * 获取翻译框内容区允许的最大宽度 (防止整体外部宽度超出视口；給了 bounds 就是不超出那一頁)
 */
export function getMaxTranBoxContentWidth(bounds) {
  return Math.max(
    0,
    getHorizontalRange(bounds).width - TRANBOX_SIDE_GRIP_WIDTH
  );
}

/**
 * 获取翻译框内容区允许的最大高度 (防止整体外部高度超出视口)
 */
export function getMaxTranBoxContentHeight() {
  return Math.max(0, window.innerHeight - TRANBOX_CHROME_HEIGHT);
}

/**
 * 翻譯框預設的內容區大小：精簡樣式（或行動裝置）是 400x200；
 * 否則寬度跟著視窗（給了 bounds 就是那一頁）在 400～800 之間，高度跟著視窗在 200～600 之間。
 * 一律不超出能放的範圍。
 * @param {boolean} compact 精簡樣式或行動裝置
 * @param {{left: number, width: number}|null} [bounds]
 * @returns {{w: number, h: number}}
 */
export function getDefaultTranBoxSize(compact, bounds) {
  const maxWidth = getMaxTranBoxContentWidth(bounds);
  const maxHeight = getMaxTranBoxContentHeight();
  const width = compact
    ? 400
    : limitNumber(getHorizontalRange(bounds).width, 400, 800);
  const height = compact ? 200 : limitNumber(maxHeight, 200, 600);
  return {
    w: Math.min(width, maxWidth),
    h: Math.min(height, maxHeight),
  };
}

/**
 * 翻譯框允許的最小 X 座標：一般是 0，給了 bounds 就是那一頁的左緣
 */
export function getMinTranBoxX(bounds) {
  return getHorizontalRange(bounds).left;
}

/**
 * 获取翻译框允许的最大 X 坐标 (防止右侧拉伸区溢出屏幕；給了 bounds 就是不超出那一頁的右緣)
 */
export function getMaxTranBoxX(contentWidth, bounds) {
  const { left, width } = getHorizontalRange(bounds);
  return left + Math.max(0, width - getTranBoxOuterWidth(contentWidth));
}

/**
 * 获取翻译框允许的最大 Y 坐标 (防止底部拉伸区溢出屏幕)
 */
export function getMaxTranBoxY(contentHeight) {
  return Math.max(0, window.innerHeight - getTranBoxOuterHeight(contentHeight));
}

/**
 * 翻譯框目前所在的那一頁（閱讀器章節才有，見 libs/readerPage.js）；一般網頁回傳 null。
 * 用框的中心點判斷：開框時寬度與位置都已經收進同一頁，中心一定在那一頁裡。
 * 拖曳、拉伸時用它當範圍，框才不會被拖到看不到的別頁；
 * 視窗大小改變時用它讓框不跨頁（頁寬變了之後那一頁不一定還是看得到的那一頁，見 hooks/useTranBoxState.js）。
 * @param {{x: number, y: number}} position 翻譯框的位置
 * @param {{w: number, h: number}} size 翻譯框內容區的大小
 * @returns {{left: number, width: number}|null}
 */
export function getTranBoxPageBounds(position, size) {
  return getReaderPageBounds(position.x + getTranBoxOuterWidth(size.w) / 2);
}
