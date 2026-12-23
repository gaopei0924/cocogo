/**
 * @file hostRelayout.js
 * @description 章節 iframe 的內容被譯文撐長（或縮短）之後，請嵌入它的閱讀器重新排版。
 *
 * Kobo 網頁閱讀器把每一章放進不能捲動（scrolling="no"）的 iframe，章節載入時量一次頁數，
 * 再把 iframe 定成「頁數 x 頁寬」。之後插入的譯文把內容撐長，超出那個寬度的部分（章節最後幾段）
 * 就看不到；閱讀器翻到它量到的最後一頁就換下一章，那幾段整個被跳過。
 * 反過來，關閉翻譯或切到「僅顯示譯文」讓內容變短時，章節最後會多出幾頁空白。
 *
 * 查證（2026-11-30，Kobo Reader v1.17.0，見 config/rules.js 的 Kobo 規則註解）：
 * 頂層視窗的 resize 事件經 100ms 防抖後送出 app/windowResize，EPub 元件更新 size 狀態，
 * 副作用呼叫 updatePageSpread → engine.forceSinglePageMode → bookView.relayout()，
 * 200ms 後對每個已載入的章節重設樣式、重新量頁數（不重新載入，譯文還在），再跳回原本的閱讀位置。
 * 尺寸沒變也會走完這條路；只有垂直捲動模式不會（forceSinglePageMode 直接拒絕）。
 *
 * 所以這裡在譯文寫進章節、頁數對不上之後，對上層視窗送一個 resize 事件：
 * - 只在上層來源列在 HOST_RELAYOUT_ORIGINS、自己是 scrolling="no" 的同源 iframe 時啟用。
 *   一般網站的 resize 處理（關閉選單、重算版面）不該被翻譯觸發。
 * - 只處理多欄分頁（章節 body 有 column-width）。垂直捲動模式請了也沒用，不送。
 * - 量法照閱讀器：章節 body 內容範圍的最右（由右往左排的書是最左）邊界到 body 邊緣的距離，
 *   除以頁寬（column-width + column-gap）取整數，和 iframe 目前的頁數比。
 *   頁數不夠就請閱讀器重排；多出兩頁以上也請（雙頁並排時閱讀器會把頁數補成偶數，多一頁是正常的）。
 * - 最後一次寫入譯文之後 HOST_RELAYOUT_DEBOUNCE 毫秒才量；還有段落在載入中就再等。
 *   讀者已經在這一章的最後（再翻就換下一章，後面多出來的幾頁會整個被跳過）、或停在空白的一頁時不等。
 * - 送出後看 iframe 的寬度有沒有變：閱讀器重排時會改 iframe 的大小，章節自己的視窗會收到 resize。
 *   寬度沒變就算這次沒用，連續 HOST_RELAYOUT_MAX_FAILURES 次沒用就不再送
 *   （閱讀器改版不理 resize、或量法和閱讀器對不上時，不會一直送下去）。
 * - 送出前先算閱讀器排完會回到哪一頁，會把讀者帶到別的地方就先不送，等下一次翻頁再看
 *   （見 libs/readerPlace.js）。正在翻頁時也不送。
 */
import { HOST_RELAYOUT_ORIGINS } from "../config/rules";
import { kissLog, logger } from "./log";

// 最後一次寫入譯文後等多久才量（毫秒）：同一頁的幾組譯文陸續回來，只請一次重排
export const HOST_RELAYOUT_DEBOUNCE = 800;
// 送出 resize 後最多等多久看 iframe 有沒有變大小（毫秒）。
// 閱讀器自己有 100ms + 200ms 的防抖，量頁數還要等圖片與字型
export const HOST_RELAYOUT_SETTLE_TIMEOUT = 3000;
// 連續幾次請了沒變就不再送
export const HOST_RELAYOUT_MAX_FAILURES = 3;
// 還有譯文在載入中時最多延後幾次（每次 HOST_RELAYOUT_DEBOUNCE），之後照樣量
export const HOST_RELAYOUT_MAX_BUSY_WAITS = 30;

// 內容比 iframe 少這麼多頁才請閱讀器縮回
const UNDERFLOW_PAGES = 2;
// 量到的邊界容許的小數誤差（像素）
const TOLERANCE = 2;

const toPx = (value) => {
  const px = parseFloat(value);
  return Number.isFinite(px) && px > 0 ? px : 0;
};

/**
 * 照閱讀器的量法估算章節現在需要幾頁，和 iframe 目前的頁數比較。
 * 不是多欄分頁（body 沒有 column-width）、量不到或出錯時回傳 null。
 * @param {Document} doc 章節文件
 * @returns {{pageWidth: number, pages: number, framePages: number, overflow: boolean, underflow: boolean}|null}
 */
export const measureChapterLayout = (doc) => {
  try {
    const view = doc?.defaultView;
    const root = doc?.documentElement;
    const body = doc?.body;
    if (!view || !root || !body || typeof doc.createRange !== "function") {
      return null;
    }

    const frameWidth = root.clientWidth;
    const style = view.getComputedStyle(body);
    const columnWidth = toPx(style.columnWidth);
    if (!frameWidth || !columnWidth) return null;
    const pageWidth = columnWidth + toPx(style.columnGap);

    const range = doc.createRange();
    range.selectNodeContents(body);
    const rects = range.getClientRects?.();
    if (!rects) return null;

    const bodyRect = body.getBoundingClientRect();
    let right = bodyRect.left;
    let left = bodyRect.right;
    for (const rect of rects) {
      right = Math.max(right, rect.right);
      left = Math.min(left, rect.left);
    }
    const extent = Math.max(right - bodyRect.left, bodyRect.right - left);
    const pages = Math.max(1, Math.ceil((extent - TOLERANCE) / pageWidth));
    const framePages = Math.round(frameWidth / pageWidth);

    return {
      pageWidth,
      pages,
      framePages,
      overflow: pages > framePages,
      underflow: framePages - pages >= UNDERFLOW_PAGES,
    };
  } catch (err) {
    kissLog("measure chapter layout", err);
    return null;
  }
};

/**
 * 這個 frame 要不要幫閱讀器盯著版面：自己是不能捲動（scrolling="no"）的同源 iframe，
 * 而且嵌入它的頁面來源在名單內。跨源時 frameElement 是 null，讀 parent.location 會丟錯，都回傳 false。
 * @param {Window} win 章節的 window
 * @param {string[]} [origins] 允許的上層來源
 * @returns {boolean}
 */
export const canRelayoutHost = (win, origins = HOST_RELAYOUT_ORIGINS) => {
  try {
    const parent = win?.parent;
    if (!parent || parent === win) return false;

    const frame = win.frameElement;
    if (!frame || frame.getAttribute("scrolling")?.toLowerCase() !== "no") {
      return false;
    }
    return origins.includes(parent.location.origin);
  } catch {
    return false;
  }
};

/**
 * 建立章節 frame 的版面監看。不需要（見 canRelayoutHost）時回傳 null。
 * 呼叫端在每次寫入或移除譯文之前呼叫 beforeChange()、之後呼叫 schedule()；
 * 閱讀器開始移動書頁時呼叫 pageMoving()、停好時呼叫 pageStopped(這一章在不在畫面上)；
 * 停止翻譯器時呼叫 stop()。
 *
 * @param {Object} [options]
 * @param {Window} [options.win] 章節的 window
 * @param {string[]} [options.origins] 允許的上層來源
 * @param {string} [options.busySelector] 還在載入中的譯文；找得到就先不量
 * @param {() => ReturnType<import("./readerPlace").createReaderPlace>} [options.createPlace]
 *   建立閱讀位置的監看（見 libs/readerPlace.js），需要時才呼叫；沒有給就不看會回到哪一頁，對不上就送
 * @param {(doc: Document) => ReturnType<typeof measureChapterLayout>} [options.measure]
 * @param {number} [options.debounce]
 * @param {number} [options.settleTimeout]
 * @param {number} [options.maxFailures]
 * @param {number} [options.maxBusyWaits]
 * @returns {{
 *   beforeChange: () => void,
 *   schedule: () => void,
 *   pageMoving: () => void,
 *   pageStopped: (isShown: boolean) => void,
 *   stop: () => void,
 * }|null}
 */
export const createHostRelayout = ({
  win = window,
  origins = HOST_RELAYOUT_ORIGINS,
  busySelector = "",
  createPlace = null,
  measure = measureChapterLayout,
  debounce = HOST_RELAYOUT_DEBOUNCE,
  settleTimeout = HOST_RELAYOUT_SETTLE_TIMEOUT,
  maxFailures = HOST_RELAYOUT_MAX_FAILURES,
  maxBusyWaits = HOST_RELAYOUT_MAX_BUSY_WAITS,
} = {}) => {
  if (!canRelayoutHost(win, origins)) return null;

  const doc = win.document;
  const place = createPlace?.();
  let checkTimer = null;
  let settleTimer = null;
  // 請閱讀器重排了、還在等結果：width 是當時 iframe 的寬度。
  // handed 是交給畫面上的那一章去請，什麼時候請不一定；forOthers 是替別章請的，這一章自己不用變
  let asking = null;
  let failures = 0;
  let busyWaits = 0;
  let stopped = false;
  let moving = false; // 閱讀器正在移動書頁
  let unchecked = false; // 內容變過，還沒量頁數對不對得上
  let waiting = false; // 頁數對不上，還沒等到可以請的時候
  let askedByOthers = false; // 別章交過來的
  let resizedAt = -Infinity; // 不是我們請的重排（讀者改了字級、視窗大小）

  const frameWidth = () => doc.documentElement?.clientWidth ?? 0;

  // 問閱讀位置（見 libs/readerPlace.js）。算的時候出錯就當作沒有，對不上照舊直接請
  const callPlace = (name, ...args) => {
    try {
      return place?.[name](...args);
    } catch (err) {
      kissLog(`reader place: ${name}`, err);
      return undefined;
    }
  };

  const checkIn = (delay) => {
    if (stopped) return;
    win.clearTimeout(checkTimer);
    checkTimer = win.setTimeout(check, delay);
  };
  const schedule = () => {
    unchecked = true;
    if (!moving && !stopped) callPlace("prepare");
    // 已經在這一章的最後：譯文一直進來時也要按時量，不能每寫一次就重新等
    if (checkTimer && callPlace("isAtEnd")) return;
    checkIn(debounce);
  };

  const stop = () => {
    stopped = true;
    asking = null;
    win.clearTimeout(checkTimer);
    win.clearTimeout(settleTimer);
    checkTimer = null;
    settleTimer = null;
    win.removeEventListener("resize", onFrameResize);
    place?.stop();
  };

  // 看閱讀器有沒有回應：iframe 的寬度變了才算，中途暫時改過又改回來的不算
  function settle() {
    settleTimer = null;
    if (!asking) return;
    const { width, forOthers } = asking;
    asking = null;
    callPlace("settled");

    if (frameWidth() !== width) {
      failures = 0;
    } else if (!forOthers) {
      failures += 1;
      if (failures >= maxFailures) {
        logger.info(
          `Host page did not relayout after ${failures} requests; stop asking.`
        );
        stop();
        return;
      }
    }
    // 等結果的期間可能又寫進新的譯文，再量一次
    schedule();
  }

  function request(forOthers) {
    win.clearTimeout(settleTimer);
    asking = { width: frameWidth(), forOthers };
    askedByOthers = false;
    try {
      win.parent.dispatchEvent(new win.Event("resize"));
    } catch (err) {
      kissLog("request host relayout", err);
      stop();
      return;
    }
    settleTimer = win.setTimeout(settle, settleTimeout);
  }

  function check() {
    checkTimer = null;
    // 替別章請的不用等結果：這一章自己的寬度可能不會變，要等到逾時，這段時間裡譯文又多了幾頁也要請
    if (stopped || (asking && !asking.handed && !asking.forOthers)) return;
    if (moving) {
      waiting = true; // 停好再看
      return;
    }

    const layout = measure(doc);
    const isOff = Boolean(
      layout &&
        (layout.overflow || layout.underflow || callPlace("isEmptied", layout))
    );
    const isUrgent = askedByOthers || (isOff && callPlace("isUrgent", layout));
    if (
      !isUrgent &&
      busySelector &&
      busyWaits < maxBusyWaits &&
      doc.querySelector(busySelector)
    ) {
      busyWaits += 1;
      schedule();
      return;
    }
    busyWaits = 0;

    unchecked = false;
    // 自己的對得上：等閱讀器排完再看（見 settle），借用的標記先留著
    if (!isOff && asking?.forOthers) return;
    if (!isOff && !askedByOthers) {
      asking = null;
      waiting = false;
      callPlace("release");
      return;
    }

    const answer = callPlace("decide", layout) ?? "ask";
    waiting = answer !== "ask";
    if (answer === "ask") request(!isOff);
    else if (answer === "handed") {
      asking = asking || { width: frameWidth(), handed: true };
    }
  }

  const beforeChange = () => {
    if (moving && !stopped) callPlace("beforeChange");
  };

  const pageMoving = () => {
    moving = true;
    if (!stopped) callPlace("moving");
  };

  const pageStopped = (isShown) => {
    moving = false;
    if (stopped) return;
    if (!isShown) {
      // 翻走了：別章交來的不管了，它自己會再交給現在畫面上的那一章
      askedByOthers = false;
    } else if (asking?.handed) {
      // 翻到交出去的這一章了：改由它自己請，之後的重新排版就不算是我們請的
      asking = null;
    }
    callPlace("turned", {
      isRelayout: Date.now() - resizedAt < settleTimeout,
      keepsMarks: Boolean(asking) || waiting || unchecked,
    });
    if (waiting || (unchecked && callPlace("isAtEnd"))) checkIn(0);
  };

  // 閱讀器重排時會改 iframe 的大小（可能先改成暫時的寬度再改回來），
  // 等最後一次變動之後再看結果；不是我們請的重排（例如改字級）也重新量一次
  function onFrameResize() {
    if (asking) {
      win.clearTimeout(settleTimer);
      settleTimer = win.setTimeout(settle, debounce);
      return;
    }
    resizedAt = Date.now();
    callPlace("resized");
    schedule();
  }

  win.addEventListener("resize", onFrameResize);
  // 不在畫面上的一章交過來的：它自己請的話，閱讀器排完是照這一章的位置回來的
  place?.listen(() => {
    askedByOthers = true;
    schedule();
  });
  // 還沒動過內容，現在看到的就是閱讀器打開這一頁時記下的
  callPlace("turned");

  return { beforeChange, schedule, pageMoving, pageStopped, stop };
};
