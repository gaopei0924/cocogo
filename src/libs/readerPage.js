/**
 * @file readerPage.js
 * @description 閱讀器章節（多欄分頁）裡，某個位置落在哪一頁。
 *
 * Kobo 網頁閱讀器把每一章放進不能捲動的 iframe，寬度是「頁數 x 頁寬」，外殼一次只露出一頁
 * （見 libs/hostRelayout.js 與 config/rules.js 的 Kobo 規則註解）。
 * 章節裡 position: fixed 的座標因此是整章的座標，不是畫面的座標：劃詞翻譯框照一般網頁的做法
 * 放在上次的位置或視窗正中間，到了第二頁以後多半落在看不到的那幾頁。
 * 章節自己不知道外殼現在露出哪一頁，但使用者選字的地方一定在看得到的那一頁，
 * 所以用選取文字的位置回推那一頁的左右邊界，翻譯框的位置與寬度都收在裡面。
 * 選取範圍跨頁時（連按三下選到從上一頁接過來的段落）看放開滑鼠的位置，
 * 見 hooks/useSelectionController.js 的 getSelectionRectsOnPointerPage。
 *
 * 只在 libs/hostRelayout.js 認得的閱讀器章節（上層來源在名單內、自己是 scrolling="no" 的同源 iframe）
 * 而且章節是多欄分頁時才有結果；一般網頁、一般的 iframe 一律回傳 null，行為和原本一樣。
 *
 * 另外提供 isReaderSite：目前的頁面是不是閱讀器自己的網站。
 */
import { HOST_RELAYOUT_ORIGINS } from "../config/rules";
import { canRelayoutHost } from "./hostRelayout";

/**
 * 目前的頁面是不是閱讀器自己的網站（章節 iframe 與嵌入它的外殼同源，都算）。
 *
 * @param {Window} [win]
 * @returns {boolean}
 */
export const isReaderSite = (win = window) =>
  HOST_RELAYOUT_ORIGINS.includes(win.location?.origin);

const toPx = (value) => {
  const px = parseFloat(value);
  return Number.isFinite(px) && px > 0 ? px : 0;
};

/**
 * 章節裡橫向座標 x（視窗座標，和 getBoundingClientRect 同一套）所在那一頁的左緣與寬度。
 * 頁寬的算法和閱讀器一樣：column-width 加 column-gap；第一欄的左緣往左半個欄距就是第一頁的左緣。
 * 由右往左排的書，各頁在第一頁的左邊，同一個式子照樣算得出來（頁碼是負的）。
 *
 * @param {number} x 視窗座標
 * @param {Window} [win] 章節的 window
 * @returns {{left: number, width: number}|null} 不是多欄分頁的閱讀器章節、或量不到時回傳 null
 */
export const getReaderPageBounds = (x, win = window) => {
  try {
    if (!Number.isFinite(x) || !canRelayoutHost(win)) return null;

    const body = win.document?.body;
    if (!body) return null;
    const style = win.getComputedStyle(body);
    const columnWidth = toPx(style.columnWidth);
    if (!columnWidth) return null;

    const columnGap = toPx(style.columnGap);
    const width = columnWidth + columnGap;
    const firstPageLeft = body.getBoundingClientRect().left - columnGap / 2;
    const index = Math.floor((x - firstPageLeft) / width);
    return { left: firstPageLeft + index * width, width };
  } catch {
    return null;
  }
};
