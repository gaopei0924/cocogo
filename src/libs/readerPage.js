/**
 * @file readerPage.js
 * @description 閱讀器章節（多欄分頁）裡，某個位置落在哪一頁。
 *
 * Kobo 網頁閱讀器把每一章放進不能捲動的 iframe，寬度是「頁數 x 頁寬」，外殼一次只露出一頁
 * （見 libs/hostRelayout.js 與 config/rules.js 的 Kobo 規則註解）。
 * 章節裡 position: fixed 的座標因此是整章的座標，不是畫面的座標：劃詞翻譯框照一般網頁的做法
 * 放在上次的位置或視窗正中間，到了第二頁以後多半落在看不到的那幾頁。
 * 章節自己的座標看不出外殼現在露出哪一頁，但使用者選字的地方一定在看得到的那一頁，
 * 所以用選取文字的位置回推那一頁的左右邊界，翻譯框的位置與寬度都收在裡面。
 * 選取範圍跨頁時（連按三下選到從上一頁接過來的段落）看放開滑鼠的位置，
 * 見 hooks/useSelectionController.js 的 getSelectionRectsOnPointerPage。
 *
 * 只在 libs/hostRelayout.js 認得的閱讀器章節（上層來源在名單內、自己是 scrolling="no" 的同源 iframe）
 * 而且章節是多欄分頁時才有結果；一般網頁、一般的 iframe 一律回傳 null，行為和原本一樣。
 *
 * 另外提供 isReaderSite：目前的頁面是不是閱讀器自己的網站；
 * getReaderVisibleArea：外殼現在露出章節的哪一塊（同源的 iframe 可以往外量外殼的框）；
 * createPassingCheck：露出來的是不是只是路過；與 watchPageShown：什麼時候翻到了某一頁、停好了。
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

/**
 * 外殼現在露出章節的哪一塊，換成章節自己的視窗座標（和 getClientRects 同一套）。
 * 沒有用選字這類線索、又要知道讀者正看著哪一頁時用（見 libs/translator.js 的 #findContinuedNode）。
 *
 * 只用位置算，不問外殼「這一點是誰」（elementFromPoint）：翻頁區、工具列、Cocogo 的面板與懸浮球
 * 蓋在書頁上面時，底下那一頁還是讀者正在讀的；閱讀器讓 iframe 不收滑鼠事件時也永遠點不到它。
 * Kobo 的外殼（2026-12-22 讀它的樣式表 ur.css）：移動 .ReadingOrderView 來翻頁（預設有 0.5 秒的動畫，
 * 動畫中間量到的是當下露出的部分），由最外面的 #BookView 用 overflow: hidden 裁成一頁；
 * iframe 與 .ReadingItem 都是絕對定位，iframe 還可能整個縮放（--scale）。
 *
 * 呼叫的人要先確定自己在閱讀器的章節裡（libs/hostRelayout.js 的 canRelayoutHost），這裡不再檢查。
 *
 * @param {Window} [win] 章節的 window
 * @returns {{left: number, right: number, top: number, bottom: number}|null}
 *   整章都不在畫面上（先載入的前後章）、不是 iframe，或量不到時回傳 null
 */
export const getReaderVisibleArea = (win = window) => {
  try {
    const frame = win.frameElement;
    const shell = frame?.ownerDocument?.defaultView;
    if (!shell) return null;

    const box = frame.getBoundingClientRect();
    let left = Math.max(box.left, 0);
    let right = Math.min(box.right, shell.innerWidth);
    let top = Math.max(box.top, 0);
    let bottom = Math.min(box.bottom, shell.innerHeight);

    // 絕對定位的元素只受它對齊的那一層（offsetParent）裁切，中間沒有定位的外層管不到；
    // <body>、<html> 的 overflow 是整個視窗的，視窗的範圍上面已經算了
    const { body, documentElement } = frame.ownerDocument;
    const outerOf = (el) =>
      ["absolute", "fixed"].includes(shell.getComputedStyle(el).position)
        ? el.offsetParent
        : el.parentElement;
    for (
      let el = outerOf(frame);
      el && el !== body && el !== documentElement;
      el = outerOf(el)
    ) {
      if (shell.getComputedStyle(el).overflow === "visible") continue;
      const outer = el.getBoundingClientRect();
      left = Math.max(left, outer.left);
      right = Math.min(right, outer.right);
      top = Math.max(top, outer.top);
      bottom = Math.min(bottom, outer.bottom);
    }
    if (!(right > left && bottom > top)) return null;

    const scaleX = box.width / frame.offsetWidth || 1;
    const scaleY = box.height / frame.offsetHeight || 1;
    const originX = box.left + (frame.clientLeft || 0) * scaleX;
    const originY = box.top + (frame.clientTop || 0) * scaleY;
    return {
      left: (left - originX) / scaleX,
      right: (right - originX) / scaleX,
      top: (top - originY) / scaleY,
      bottom: (bottom - originY) / scaleY,
    };
  } catch {
    return null;
  }
};

// 外殼正在滑動時（還沒開始動的也算），離要停的地方還有幾個視窗寬。沒有在滑、或量不到時是 0
const getSlideLeft = (win) => {
  try {
    for (let el = win.frameElement.parentElement; el; el = el.parentElement) {
      const slide = el
        .getAnimations()
        .find(({ transitionProperty }) => transitionProperty === "transform");
      if (!slide) continue;

      const shell = el.ownerDocument.defaultView;
      const xOf = (transform) => new shell.DOMMatrix(transform).m41;
      const now = xOf(shell.getComputedStyle(el).transform);
      const end = xOf(slide.effect.getKeyframes().pop().transform);
      return Math.abs(end - now) / shell.innerWidth || 0;
    }
  } catch {
    // 量不到
  }
  return 0;
};

// 翻一頁最多滑過一個視窗寬，多的是量的誤差
const ONE_TURN = 1.1;

/**
 * 現在露出來的幾頁是不是只是路過，沒有人在看。
 *
 * 從目錄、書籤、進度列跳到別的地方時，Kobo 和翻頁一樣用滑的，0.5 秒內中間每一頁都會閃過去
 * （2026-12-23 讀 v1.17.1 公開的程式，沒有登入、沒有開書）。CSS 轉場知道最後會停在哪裡，
 * 所以看外層元素的轉場：要滑的比翻一頁遠就是路過，到完全停好為止（快停好時前一頁還露著一部分）。
 * 用手指拖、換頁不用滑的時候沒有轉場，露出來的就是讀者正在看的。
 *
 * @param {Window} [win] 章節的 window
 * @returns {() => boolean} 每次要用時問；回答「是」之後要再問，直到停好
 */
export const createPassingCheck = (win = window) => {
  let isPassing = false;
  return () => {
    const left = getSlideLeft(win);
    isPassing = left > ONE_TURN || (isPassing && left > 0);
    return isPassing;
  };
};

// 翻頁的動畫還在跑時，隔這麼久（毫秒）再量一次停好了沒
const SETTLE_CHECK_MS = 150;
// 整章露出多少才算翻到了：一章可能有幾百頁寬，一次只露出一頁。
// 不能用 0：前後兩章的邊緣剛好貼在一起，看著隔壁那一章時瀏覽器已經當成露出來了，真的翻過去反而不會再通知
const CHAPTER_SHOWN_RATIO = 0.0001;

/**
 * 每次翻到這一章的某一頁、而且停好的時候通知一次（翻頁可能有動畫，途中露出的是前後兩頁各一部分）。
 * 那一頁可能沒有任何段落是從那裡開始的，剛離開的那一頁也沒有：沒有哪一段進來也沒有哪一段離開，
 * 看段落的觀察者什麼都不會說（見 libs/translator.js 的 #syncPage）。看兩件事：
 * - 整章從看不到變成看得到：從下一章翻回來、跳到先載入好的一章。
 * - 外殼動了外層元素的行內樣式：在同一章裡翻頁時，章節自己收不到任何事件。
 *   Kobo 每次移動書頁都是改外層的 --content-transform，滑動、淡入、翻書、沒有動畫、
 *   用手指拖都一樣（2026-12-23 讀 v1.17.1 公開的程式，沒有登入、沒有開書）。
 *
 * 呼叫的人要先確定自己在閱讀器的章節裡，同 getReaderVisibleArea。
 *
 * @param {() => void} onShown
 * @param {Window} [win] 章節的 window
 * @param {Object} [others] 外殼移動書頁時，不管是哪一章
 * @param {() => void} [others.onMove] 開始移動
 * @param {() => void} [others.onAway] 停好了，這一章不在畫面上
 * @returns {() => void} 停止
 */
export const watchPageShown = (
  onShown,
  win = window,
  { onMove, onAway } = {}
) => {
  let timer = null;
  let frame = null;

  const cancel = () => {
    clearTimeout(timer);
    win.cancelAnimationFrame(frame);
  };
  // 隔一段時間量兩次，在同一個地方就是停好了。要等畫面更新才量：
  // 電腦忙不過來、分頁切到背景時動畫沒有往前走，量幾次都一樣。
  // 滑動晚一點才開始時也會量到一樣的，所以還要看有沒有滑完
  const check = (last) => {
    frame = win.requestAnimationFrame(() => {
      const box = win.frameElement?.getBoundingClientRect();
      if (!box) return; // 整章被拿掉了
      const at = `${box.left},${box.top}`;
      if (at !== last || getSlideLeft(win) > 0) {
        timer = setTimeout(() => check(at), SETTLE_CHECK_MS);
      } else if (getReaderVisibleArea(win)) {
        onShown();
      } else {
        onAway?.(); // 翻到別的一章了，或動的是別的一章
      }
    });
  };
  const start = () => {
    cancel();
    onMove?.();
    check();
  };

  const chapter = new win.IntersectionObserver(
    (entries) => {
      if (entries[entries.length - 1].isIntersecting) start();
    },
    { threshold: CHAPTER_SHOWN_RATIO }
  );
  // <html> 和整章一樣寬；<body> 只有第一頁那麼寬，後面各頁都量不到
  chapter.observe(win.document.documentElement);

  const shell = new win.MutationObserver(start);
  let outer = win.frameElement?.parentElement;
  while (outer) {
    shell.observe(outer, { attributes: true, attributeFilter: ["style"] });
    outer = outer.parentElement;
  }

  const stop = () => {
    chapter.disconnect();
    shell.disconnect();
    cancel();
    win.removeEventListener("pagehide", onPageHide);
  };
  // 閱讀器會把讀過的章節拿掉：監看的是外殼的元素，不停下來的話，拿掉的整章會一直留在記憶體裡。
  // 整個網頁只是暫時收起來（按上一頁、下一頁可以再回來）時不停
  const onPageHide = ({ persisted }) => {
    if (!persisted) stop();
  };
  win.addEventListener("pagehide", onPageHide);
  return stop;
};
