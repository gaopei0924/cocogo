/**
 * @file failedReason.js
 * @description 整頁翻不出來時，寫在重試圖示旁邊的一句原因：量那裡放不放得下、放進網頁。
 * 要寫在哪一段、什麼時候拿掉，由 libs/translator.js 的 #updateFailedReason 決定；
 * 文字由 libs/pageErrorText.js 的 formatPageErrorReason 產生。
 *
 * 這一句放在網頁的內文裡，所以：
 * - 只用圖示那一行剩下的空間。寬度先量好、寫成固定的 px：寫成百分比的話，
 *   跟著內容伸縮的欄位（表格、並排的卡片）會被一長句文字撐寬。
 * - 圖示後面同一行還有別的內容、或文字置中時不放，否則會把讀者正在看的字推走。
 * - 閱讀器的章節（oneLine）只能用那一行：多折一行，後面的內文會整個往後推，這一章還可能多一頁。
 *   放不下時先縮小字級，再改成只說發生什麼事，最後才用「…」截斷。
 */
import { DOM_PREFIX } from "../config";
import { isTrustedEvent } from "./trustedEvent";

export const FAILED_REASON_CLASS = `${DOM_PREFIX}-reason`;

// 圖示右邊至少要有這麼寬才寫（px）：窄成一直條的說明比沒有還難讀
export const MIN_REASON_ROOM = 160;
// 圖示和這一句之間的空隙（px）
const REASON_GAP = 8;
// 圖示自己上緣的留白（px）：只有這一點在畫面外不算被切掉
const ICON_BLANK = 2;
// 一般網頁最多折幾行，再多就只說發生什麼事；完整的說明在圖示的浮層裡
const MAX_REASON_LINES = 3;

// 字級約是段落的八成；標題的字很大，這一句不跟著放大
const FONT_SIZE = "clamp(12px, 0.8em, 18px)";
const MIN_FONT_SIZE = 12;
const LINE_HEIGHT = 1.4;
// 只能用一行時，字級最多縮到幾成，再小就改成只說發生什麼事
const MIN_FONT_SCALE = 0.75;

// 觀察範圍往上多伸出去這麼多（px）。瀏覽器只回報元素進出畫面，捲到固定在畫面上方的選單底下
// 不會回報；伸出去的這一段（透明、滑鼠點得穿）先碰到畫面上緣，之後每捲一點都會回報一次，
// 這一句被選單蓋住時就能換到下一段。比常見的固定選單高就夠了
const WATCH_ABOVE = 200;

const REASON_STYLE = [
  // 網頁的 CSS 會套到這裡（網頁替 <span> 設的底色、漸層文字、全部大寫…），先全部歸零再寫用得到的
  "all: initial",
  "visibility: inherit",
  "display: inline-flex",
  "font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  `font-size: ${FONT_SIZE}`,
  `line-height: ${LINE_HEIGHT}`,
  // 重試圖示的紅色。底色深淺不一定，混一點段落自己的文字顏色：淺色底上深一點、深色底上亮一點，
  // 都看得清楚，閱讀器切換夜間模式時也會跟著變。瀏覽器不認得第二個寫法時用第一個
  "color: #d32f2f",
  "color: color-mix(in srgb, currentcolor 25%, #e53935)",
  "overflow-wrap: anywhere",
  // 讀者複製、選取這一段時，不要連這一句一起選到
  "user-select: none",
].join("; ");

// all: unset 只留下從外層繼承的字級與顏色
const LINE_STYLE =
  "all: unset; display: block; min-width: 0; pointer-events: auto";
const ONE_LINE_STYLE = `${LINE_STYLE}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`;

// 樣子是文字連結。outline 還給瀏覽器決定：用鍵盤移到這裡時看得到焦點框
const LINK_STYLE =
  "all: unset; outline: revert; cursor: pointer; text-decoration: underline; text-underline-offset: 0.2em";

// 說明文字裡提到的設定頁分頁名稱（五種語言，和 i18n 的 apis_setting 一樣），直接做成連結，
// 不必另外多放一顆按鈕
const API_SETTING_LABEL_RE =
  /^(.*)([「“])(API ?設定|接口设置|API Settings|API 설정)([」”])(.*)$/;

const POINTER_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "touchstart",
  "touchend",
];

/**
 * 這個元素上的點擊、觸控不往外傳：段落可能整個包在連結裡，閱讀器也會把章節裡的點擊拿去翻頁。
 *
 * @param {Element} element
 */
export const keepPointerEventsInside = (element) =>
  POINTER_EVENTS.forEach((type) =>
    element.addEventListener(type, (e) => e.stopPropagation())
  );

const toPx = (value) => parseFloat(value) || 0;

const styleOf = (element) =>
  element.ownerDocument.defaultView.getComputedStyle(element);

const lineHeightOf = (node) => toPx(styleOf(node).fontSize) * LINE_HEIGHT;

const isRtl = (element) => styleOf(element).direction === "rtl";

const isInline = (element) =>
  /^(?:inline|contents)$/.test(styleOf(element).display);

// 圖示所在的譯文容器
const wrapperOf = (marker) => marker.closest(`.${DOM_PREFIX}-wrapper`);

// 圖示所在的區塊。譯文樣式是方框、引用時，區塊就是放圖示的那個譯文元素本身
const blockOf = (marker) => {
  let element = marker.parentElement;
  while (element && isInline(element)) element = element.parentElement;
  return element;
};

// 圖示是不是這一行的最後一個東西：往後找到第一個看得到的節點，要是換行或另一個區塊才算
const isLastOnLine = (marker, block) => {
  for (
    let element = marker;
    element !== block;
    element = element.parentElement
  ) {
    let next = element.nextSibling;
    for (; next; next = next.nextSibling) {
      if (next.nodeType === Node.TEXT_NODE) {
        if (next.nodeValue.trim()) return false;
        continue;
      }
      if (
        next.nodeType !== Node.ELEMENT_NODE ||
        next.classList.contains(FAILED_REASON_CLASS)
      ) {
        continue;
      }
      const { display } = styleOf(next);
      if (display === "none") continue;
      return next.localName === "br" || !display.startsWith("inline");
    }
  }
  return true;
};

// 圖示是不是自己在一行：短句的圖示接在原文後面，長句的在 <br> 後面；
// 譯文元素本身是區塊（方框、引用樣式）時也是
const hasOwnLine = (marker, block) =>
  block === marker.parentElement ||
  !!wrapperOf(marker)?.querySelector(":scope > br:not([hidden])");

/**
 * 重試圖示那一行還有多寬可以寫原因（px）。
 *
 * @param {Element} marker 包著重試圖示的元素
 * @returns {number} 量不到、太窄、或放了會把別的內容推走時是 0
 */
export const getReasonRoom = (marker) => {
  const block = blockOf(marker);
  if (!block || !isLastOnLine(marker, block)) return 0;

  const style = styleOf(block);
  // 直排的書：這一句是橫的，插進去會佔掉一整行的寬度
  if (/^(?:vertical|sideways)/.test(style.writingMode)) return 0;

  const icon = marker.getBoundingClientRect();
  const x = icon.left + icon.width / 2;
  const y = icon.top + icon.height / 2;
  // 閱讀器的段落跨頁時每一頁各有一塊，要的是圖示所在的那一塊
  const area = [...block.getClientRects()].find(
    (rect) =>
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
  );
  if (!area) return 0;

  const left =
    area.left + toPx(style.borderLeftWidth) + toPx(style.paddingLeft);
  const right =
    area.right - toPx(style.borderRightWidth) - toPx(style.paddingRight);
  let room = 0;
  if (!isRtl(block) && !/center|right|end/.test(style.textAlign || "")) {
    room = right - icon.right;
  } else if (hasOwnLine(marker, block)) {
    // 置中、靠右的段落：圖示自己一行，這一行只有它會跟著挪動
    room = right - left - icon.width;
  }
  room = Math.floor(room - REASON_GAP);
  return room >= MIN_REASON_ROOM ? room : 0;
};

// 這個點上，段落有沒有被別的東西蓋住。圖示與譯文元素可能浮在上層（譯文樣式有半透明效果，
// 網頁的固定選單又沒有寫層級時，圖示會畫在選單上面，旁邊的文字卻在選單底下），
// 所以略過整個譯文容器，看它下面那一層是不是自己的段落
const isPointCovered = (x, y, marker) => {
  const wrapper = wrapperOf(marker);
  const under = marker
    .getRootNode()
    .elementsFromPoint(x, y)
    .find((element) => !wrapper.contains(element));
  return !under?.contains(wrapper);
};

/**
 * 重試圖示旁邊的位置有沒有被蓋住（或在畫面外），例如捲到固定在畫面上方的選單底下。
 * 還沒寫上去的，圖示那一行整行露出來才算沒有：只露出下半截的話，寫上去的字也只看得到下半截。
 * 已經寫在旁邊的，圖示那一行和最後一行都被蓋住才算：原因折成兩行以上時，把它放進畫面上半部的段落，
 * 頁面會跟著捲動、讓下面的內文不動，圖示因此往上移，最後一行才是圖示原本的位置。
 * 這樣「留著」比「放上去」寬鬆，不會放上去之後變成被蓋住、拿掉之後又變成沒被蓋住，在兩個段落之間來回換。
 *
 * @param {Element} marker 包著重試圖示的元素
 * @param {Element|null} [node] 已經寫在旁邊的原因；不給就只看圖示那一行
 * @returns {boolean} 量不到時當成沒有
 */
export const isSpotCovered = (marker, node = null) => {
  if (typeof marker.getRootNode().elementsFromPoint !== "function") {
    return false;
  }
  const icon = marker.getBoundingClientRect();
  const x = icon.left + icon.width / 2;
  const y = icon.top + icon.height / 2;
  if (!node) {
    return (
      isPointCovered(x, icon.top + ICON_BLANK, marker) ||
      isPointCovered(x, y, marker)
    );
  }
  const extra =
    node.firstChild.getBoundingClientRect().height - lineHeightOf(node);
  return (
    isPointCovered(x, y, marker) &&
    (extra < 1 || isPointCovered(x, y + extra, marker))
  );
};

/**
 * 把原因放到重試圖示的旁邊。
 *
 * @param {Element} marker 包著重試圖示的元素
 * @param {Object} options
 * @param {string} options.full 完整的一句
 * @param {string} options.brief 地方不夠時用的，只說發生什麼事
 * @param {string} options.lang 文字的語言（BCP 47）
 * @param {number} options.room 可以用的寬度，見 getReasonRoom
 * @param {boolean} [options.oneLine] 閱讀器的章節：只能用圖示那一行
 * @param {string} [options.openText] 「打開 API 設定」的文字
 * @param {Function} [options.onOpenSettings] 有給才放連結，讀者按了才呼叫
 * @returns {HTMLElement|null} 放好的元素；只能用一行卻放不進那一行時回傳 null，什麼都不留下
 */
export const insertFailedReason = (
  marker,
  { full, brief, lang, room, oneLine = false, openText = "", onOpenSettings }
) => {
  const doc = marker.ownerDocument;
  const node = doc.createElement("span");
  node.className = `${FAILED_REASON_CLASS} notranslate`;
  node.setAttribute("translate", "no");
  node.lang = lang;
  node.dir = "ltr";
  node.style.cssText = REASON_STYLE;
  // 空隙留在靠圖示的那一邊：由右往左的網頁，這一句在圖示的左邊
  node.style[isRtl(marker) ? "marginRight" : "marginLeft"] = `${REASON_GAP}px`;
  // 閱讀器有 html * { max-width: 欄寬 !important }，不寫 important 會被它蓋掉
  node.style.setProperty("max-width", `${room}px`, "important");
  if (oneLine) {
    // 比那一行矮也可能因為對齊方式把行撐高一點點；上下各收進去一些，那一行的高度就一定不變
    node.style.marginBlock = "-0.3em";
  } else {
    node.style.paddingTop = `${WATCH_ABOVE}px`;
    node.style.marginTop = `-${WATCH_ABOVE}px`;
    node.style.pointerEvents = "none";
  }

  const createLink = (text) => {
    const link = doc.createElement("button");
    link.type = "button";
    link.textContent = text;
    // 句子裡只有「API 設定」幾個字，滑鼠停著、螢幕閱讀器再說明按了會打開設定頁
    if (text !== openText) link.title = openText;
    link.style.cssText = LINK_STYLE;
    link.addEventListener("click", (e) => {
      // 🔒 在網頁的 DOM 裡：網頁反覆 click() 會一直打開設定頁，只認真實的點擊
      if (!isTrustedEvent(e)) return;
      e.preventDefault();
      onOpenSettings();
    });
    keepPointerEventsInside(link);
    // 空白鍵、Enter 是按這個連結，不是閱讀器的翻頁
    ["keydown", "keyup"].forEach((type) =>
      link.addEventListener(type, (e) => {
        if (e.key === "Enter" || e.key === " ") e.stopPropagation();
      })
    );
    return link;
  };

  const show = (text, { link = true } = {}) => {
    const line = doc.createElement("span");
    line.style.cssText = oneLine ? ONE_LINE_STYLE : LINE_STYLE;
    if (!link || !onOpenSettings) {
      line.append(text);
    } else {
      const [, before, open, label, close, after] =
        text.match(API_SETTING_LABEL_RE) || [];
      if (label) {
        // 引號和名稱不拆開，折行時才不會把左引號單獨留在上一行
        const quoted = doc.createElement("span");
        quoted.style.cssText = "all: unset; white-space: nowrap";
        quoted.append(open, createLink(label), close);
        line.append(before, quoted, after);
      } else {
        const openLink = createLink(openText);
        openLink.style.marginInlineStart = "0.6em";
        line.append(text, openLink);
      }
    }
    node.replaceChildren(line);
  };

  // 差一點就放得下時縮小字級，整句還是看得完
  const shrinkToRoom = () => {
    const needed = node.firstChild.scrollWidth;
    if (needed <= room) return true;
    const scale = (room / needed) * 0.99;
    if (
      scale < MIN_FONT_SCALE ||
      toPx(styleOf(node).fontSize) * scale < MIN_FONT_SIZE
    ) {
      return false;
    }
    node.style.fontSize = `calc(${FONT_SIZE} * ${scale.toFixed(3)})`;
    return true;
  };

  show(full);
  // 模糊、底線、反白這些譯文樣式不該套到這一句，所以放在譯文元素的外面；
  // 方框、引用樣式的譯文元素自己是一個區塊，放外面會變成多一行，才放在裡面
  const inner = marker.parentElement;
  (isInline(inner) ? inner : marker).after(node);

  if (!oneLine) {
    const lineHeight = lineHeightOf(node);
    const { height } = node.firstChild.getBoundingClientRect();
    if (lineHeight && height / lineHeight > MAX_REASON_LINES + 0.5) show(brief);
    return node;
  }

  if (!shrinkToRoom()) {
    show(brief);
    if (!shrinkToRoom()) {
      show(brief, { link: false });
      node.style.fontSize = `max(${MIN_FONT_SIZE}px, calc(${FONT_SIZE} * ${MIN_FONT_SCALE}))`;
    }
  }
  const spot = node.getBoundingClientRect();
  const icon = marker.getBoundingClientRect();
  if (spot.top >= icon.bottom || spot.bottom <= icon.top) {
    node.remove();
    return null;
  }
  return node;
};
