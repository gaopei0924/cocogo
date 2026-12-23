/**
 * @file selectionLine.js
 * @description 選取文字那一行的字左右佔到哪裡：翻譯框讓開時盡量整行都不蓋，查完字可以接著讀那一句
 * （怎麼讓開見 libs/tranboxPosition.js 的 getTranBoxAwayFromSelection）。
 *
 * 量的是字，不是那一段的外框：外框通常和欄位一樣寬，段落最後的短行、短的標題與清單項目
 * 右邊其實是空的，不用為了空白把框挪開、縮矮。
 * 也只算畫面上看得到的字：截成「…」的長標題、窄欄裡可以橫向捲動的程式碼、還沒打開的子選單、
 * 只給螢幕閱讀器的字，在版面上會一路排到畫面的另一頭，算進去的話框什麼都沒蓋到也會被挪開。
 */
import { findContextContainer } from "./selectionText";
import { isElementShown } from "./userSelection";

// 看得到的部分比這個窄（像素）就不算：只給螢幕閱讀器的字通常裁到剩 1px
const MIN_SHOWN_WIDTH = 2;

// 兩塊字在同一行：上下重疊超過矮的那一塊的一半。行距很小時，上下兩行的字會重疊一點點
const isOnSameLine = (a, b) =>
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >
  Math.min(a.bottom - a.top, b.bottom - b.top) / 2;

const intersect = (a, b) => ({
  left: Math.max(a.left, b.left),
  right: Math.min(a.right, b.right),
  top: Math.max(a.top, b.top),
  bottom: Math.min(a.bottom, b.bottom),
});

/**
 * 回傳一個函式：元素裡的字最多看得到哪一塊（視窗座標）。從視窗開始，外面每一層會裁切的框再扣一次。
 * <body>、<html> 的 overflow 管的是整個視窗，不算：高度 100% 的網頁往下捲之後，它們自己的框就在畫面外了。
 * 絕對定位的字不一定會被外層裁切，這裡一律當成會：少算到的只是框可能蓋住同一行的幾個字。
 * 同一個元素只量一次：上了顏色的程式碼，一行就有幾十個元素，外層都一樣
 */
const createShownAreaReader = () => {
  const areas = new Map();
  const viewport = {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
  };
  const { body, documentElement } = document;

  const read = (element) => {
    if (!element || element === body || element === documentElement) {
      return viewport;
    }
    if (!areas.has(element)) {
      const outer = read(element.parentElement);
      const { overflow } = getComputedStyle(element);
      areas.set(
        element,
        // 讀不到樣式（空字串）時當作不裁切
        !overflow || overflow === "visible"
          ? outer
          : intersect(outer, element.getBoundingClientRect())
      );
    }
    return areas.get(element);
  };
  return read;
};

/**
 * @param {Range} range 選取範圍，用來找它在哪一段裡
 * @param {{top: number, bottom: number}} rect 選取文字現在的位置（視窗座標）
 * @returns {{left: number, right: number}|null} 範圍不見了、不在段落裡、量不到字時是 null（只避開選取的字）
 */
export function getSelectionLine(range, rect) {
  try {
    const texts = document.createTreeWalker(
      findContextContainer(range.commonAncestorContainer),
      NodeFilter.SHOW_TEXT
    );
    const measured = document.createRange();
    const readShownArea = createShownAreaReader();
    let line = null;

    while (texts.nextNode()) {
      const text = texts.currentNode;
      measured.selectNodeContents(text);
      const onLine = Array.from(measured.getClientRects()).filter(
        (box) => box.width > 0 && isOnSameLine(box, rect)
      );
      // 先確定在同一行再看樣式：一段可能有上萬個字詞，同一行的只有幾十個
      if (onLine.length === 0 || !isElementShown(text)) continue;

      const area = readShownArea(text.parentElement);
      for (const box of onLine) {
        const { left, right, top, bottom } = intersect(box, area);
        if (right - left < MIN_SHOWN_WIDTH || bottom <= top) continue;
        line = {
          left: Math.min(left, line?.left ?? left),
          right: Math.max(right, line?.right ?? right),
        };
      }
    }
    return line;
  } catch {
    return null;
  }
}
