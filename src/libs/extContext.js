/**
 * @file extContext.js
 * @description 擴充功能執行環境失效的判斷。擴充功能被重新載入或更新後，已經開著的分頁裡
 * 舊的內容腳本還在跑，但和背景的連線全斷了：每個請求都會立刻失敗，只有重新整理分頁才會恢復。
 */

// 不從 ./client 讀 isExt：選字翻譯框等畫面都經由 pageErrorText 載入這裡，
// ./client 載入時就要讀設定檔，多這層相依只會讓不相干的畫面跟著載入失敗
import { browser } from "./browser";
// ./trustedEvent 沒有任何相依（純函式），不會有上面那個問題
import { isTrustedEvent } from "./trustedEvent";

// Chrome 在失效的內容腳本裡呼叫擴充功能 API 時丟出的訊息；斷線時我們自己也用同一句，判斷才一致
export const CONTEXT_INVALIDATED_MESSAGE = "Extension context invalidated.";

// 也認得包裝過的寫法，例如「Failed to connect to background: Extension context invalidated.」
const CONTEXT_INVALIDATED_RE = /Extension context invalidated/i;

/**
 * 擴充功能的執行環境是否已失效。
 * 不靠錯誤訊息的寫法：失效後 runtime.id 會變成 undefined，有些情況連讀取都會丟錯。
 * 油猴腳本與網頁版沒有擴充功能 API：./browser 載入 webextension-polyfill 會失敗，browser 是 undefined，
 * 這時一律回傳 false。擴充功能裡 browser 在載入時就拿到了，之後環境失效也不會變回 undefined。
 *
 * @param {Object} [runtime] 要檢查的 runtime 物件，預設為 browser.runtime
 * @returns {boolean}
 */
export const isExtContextLost = (runtime) => {
  if (runtime == null && !browser) {
    return false;
  }
  try {
    return !(runtime ?? browser.runtime)?.id;
  } catch {
    return true;
  }
};

/**
 * 這個錯誤是不是「擴充功能已重新載入或更新，這個分頁要重新整理」造成的。
 * 認得 Chrome 的訊息（包括經由 Port 連線失敗包裝過的寫法）；執行環境已失效時，任何錯誤都算。
 *
 * @param {*} error 翻譯流程丟出的錯誤或錯誤訊息
 * @returns {boolean}
 */
export const isContextInvalidatedError = (error) => {
  const message = typeof error === "string" ? error : error?.message;
  if (typeof message === "string" && CONTEXT_INVALIDATED_RE.test(message)) {
    return true;
  }
  return isExtContextLost();
};

// ---------------------------------------------------------------------------
// 失效之後：安靜下來、通知管理器
// ---------------------------------------------------------------------------

// 頂層 frame 多久自己檢查一次（毫秒）。讀者一直停在同一個看得到的分頁時（例如在 Kobo 讀書），
// 不會有「回到分頁」這類事件，只能靠定時檢查；只讀 runtime.id，不會喚醒背景程式
export const CONTEXT_CHECK_INTERVAL = 30000;
// 按下滑鼠、觸控或按鍵時順便檢查，同一段時間內只查一次（毫秒）。
// 按鍵也算：在閱讀器裡用方向鍵翻頁的讀者不一定會點到頁面
export const CONTEXT_CHECK_POINTER_THROTTLE = 1000;
// 子 frame 發現失效時對頂層視窗送的事件。舊的內容腳本彼此已經不能經背景頁傳話，
// 同源的 frame（例如 Kobo 的章節）只剩 DOM 事件這條路。
// 🔒 網頁看得到、也能自己派送這個事件，所以它只代表「請現在檢查一次」：
//    頂層收到後自己讀 runtime.id，還活著就什麼都不做
export const CONTEXT_LOST_EVENT = "cocogo:ext-context-lost";

const lostListeners = new Set();

/**
 * 訂閱「擴充功能執行環境已失效」。可能被通知不只一次（定時檢查發現一次，
 * 之後讀者又按了重試圖示等等），訂閱端自己記得處理過了沒。
 * @param {(detail?: {inUse?: boolean}) => void} listener
 * @returns {() => void} 取消訂閱
 */
export const onContextLost = (listener) => {
  lostListeners.add(listener);
  return () => lostListeners.delete(listener);
};

/**
 * 回報「剛剛的失敗看起來是執行環境失效」。會自己再確認一次（讀 runtime.id），
 * 真的失效才通知訂閱端並回傳 true；還活著就什麼都不做、回傳 false。
 * @param {{inUse?: boolean}} [detail] inUse：讀者正在用 Cocogo（翻譯中、按了重試圖示），值得提示重新整理
 * @returns {boolean} 執行環境是否已失效
 */
export const reportContextLost = (detail) => {
  if (!isExtContextLost()) {
    return false;
  }
  [...lostListeners].forEach((listener) => {
    try {
      listener(detail);
    } catch {
      // 訂閱端自己的錯誤不往外丟：這裡常常是在別人的 catch 裡被呼叫的
    }
  });
  return true;
};

/**
 * 執行一個「送出去就好」的擴充功能 API 呼叫（存懸浮球或翻譯框的位置、請背景頁開設定頁）：
 * 沒有人等它的結果，以前擴充功能更新後在舊分頁裡每呼叫一次，就多一筆沒人處理的錯誤。
 * 執行環境已失效時在這裡接住（同步丟出的、Promise 被拒絕的都算）並照 reportContextLost 通知；
 * 還活著的時候錯誤原樣丟回去，和沒包這一層時完全一樣，真正的程式錯誤照樣看得到。
 * @param {() => unknown} fn
 * @param {{inUse?: boolean}} [detail] 交給 reportContextLost；讀者主動按的操作才帶 inUse
 */
export const runDetached = (fn, detail) => {
  const settle = (err) => {
    if (!reportContextLost(detail)) {
      throw err;
    }
  };
  try {
    Promise.resolve(fn()).catch(settle);
  } catch (err) {
    settle(err);
  }
};

/**
 * 監看執行環境有沒有失效：回到分頁、頁面重新顯示、視窗取得焦點、按下滑鼠、觸控或按鍵時各檢查一次，
 * interval 大於 0 時另外定時檢查（只給頂層 frame 用）。第一次發現失效就拆掉這些觸發點，
 * 之後只剩 reportContextLost 會再通知 onLost。
 * 🔒 這些事件網頁都能偽造，但每次都是自己讀 runtime.id 判斷，偽造的事件叫不動任何事。
 *
 * @param {Object} options
 * @param {(detail?: {inUse?: boolean}) => void} options.onLost
 * @param {number} [options.interval] 定時檢查的間隔（毫秒），0 是不定時檢查
 * @param {Window} [options.win]
 * @returns {() => void} 停止監看
 */
export const watchExtContext = ({ onLost, interval = 0, win = window }) => {
  const doc = win.document;
  let timer = null;
  let watching = true;
  let lastPointerCheck = 0;

  const unwatch = () => {
    if (!watching) return;
    watching = false;
    doc.removeEventListener("visibilitychange", onVisible);
    win.removeEventListener("pageshow", check);
    win.removeEventListener("focus", check);
    doc.removeEventListener("pointerdown", onPointer, true);
    doc.removeEventListener("keydown", onPointer, true);
    if (timer) {
      win.clearInterval(timer);
      timer = null;
    }
  };

  // 真的失效時 reportContextLost 會通知下面訂閱的函式，觸發點在那裡拆掉
  function check() {
    if (watching) reportContextLost();
  }

  function onVisible() {
    if (doc.visibilityState !== "hidden") check();
  }

  function onPointer() {
    const now = Date.now();
    if (now - lastPointerCheck < CONTEXT_CHECK_POINTER_THROTTLE) return;
    lastPointerCheck = now;
    check();
  }

  // 不論是誰先發現的（這裡的檢查、翻譯請求失敗、沒人接住的錯誤），都不必再檢查了
  const unsubscribe = onContextLost((detail) => {
    unwatch();
    onLost(detail);
  });
  doc.addEventListener("visibilitychange", onVisible);
  win.addEventListener("pageshow", check);
  win.addEventListener("focus", check);
  doc.addEventListener("pointerdown", onPointer, true);
  doc.addEventListener("keydown", onPointer, true);
  if (interval > 0) {
    timer = win.setInterval(check, interval);
  }

  return () => {
    unwatch();
    unsubscribe();
  };
};

/**
 * 子 frame 請頂層 frame 現在檢查一次執行環境（頂層才有地方顯示「請重新整理」的提示）。
 * 只有和頂層同源時送得到；跨源會丟 SecurityError，就不送，頂層靠自己的定時檢查。
 * @param {Window} [win] 這個 frame 的 window
 * @returns {boolean} 有沒有送出
 */
export const notifyTopFrameContextLost = (win = window) => {
  try {
    const top = win.top;
    if (!top || top === win) return false;
    // 用頂層視窗自己的 Event 建事件，和 hostRelayout 對上層送 resize 的做法一樣
    top.dispatchEvent(new top.Event(CONTEXT_LOST_EVENT));
    return true;
  } catch {
    return false;
  }
};

// 已經裝過攔截的 window（同一個內容腳本只裝一次）
const filteredWindows = new WeakSet();

/**
 * 擴充功能重新載入或更新後，舊分頁裡的內容腳本還在跑，但每個擴充功能 API 都會丟錯
 * （「Extension context invalidated.」，或 storage 已經是 undefined 的 TypeError）。
 * 這些錯誤沒人接住時會一筆一筆記到擴充功能管理頁的「錯誤」裡，其實只要重新整理分頁就好。
 * 這裡接住內容腳本自己沒處理的錯誤與 Promise 拒絕：執行環境已失效時就不讓瀏覽器記錄，
 * 並通知管理器收工；還活著的時候完全不碰，真正的程式錯誤照樣看得到。
 *
 * 🔒 只認瀏覽器自己發的事件（isTrusted）。Chrome 裡這兩種事件只會送到「發生錯誤的那個腳本環境」，
 *    內容腳本收到的就是這個擴充功能自己的錯誤，網頁的錯誤不會經過這裡；
 *    網頁自己 dispatchEvent 的 error 事件不是 isTrusted，不處理。
 * 油猴腳本與網頁版沒有擴充功能 API（browser 是 undefined），不安裝。
 *
 * @param {Window} [win]
 * @returns {() => void} 移除攔截（測試用；內容腳本裝了就不拆）
 */
export const installContextLostFilter = (win = window) => {
  if (!browser || filteredWindows.has(win)) {
    return () => {};
  }
  filteredWindows.add(win);

  const swallow = (event) => {
    if (!isTrustedEvent(event) || !reportContextLost()) return;
    event.preventDefault();
  };
  win.addEventListener("unhandledrejection", swallow);
  win.addEventListener("error", swallow);

  return () => {
    filteredWindows.delete(win);
    win.removeEventListener("unhandledrejection", swallow);
    win.removeEventListener("error", swallow);
  };
};
