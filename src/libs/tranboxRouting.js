/**
 * @file tranboxRouting.js
 * @description 快速鍵（Alt+S）或右鍵選單要「打開翻譯框」時，分頁裡由哪一個 frame 接手。
 *
 * 指令由背景頁送進分頁（見 background.js 的 openTranboxInTab），每個載入內容腳本的 frame 都收得到。
 * 以前每個 frame 都照做：Kobo 閱讀器的外殼加上兩三個章節 iframe、或有廣告與內嵌內容的網頁，
 * 一次查詢會跳出好幾個翻譯框（多半是空的），帶文字時還各送一次翻譯請求。
 * 現在每個 frame 自己判斷，整個分頁只有一個 frame 動作：
 *
 * - 帶文字（右鍵選單選了字）：背景頁只送給按右鍵的那個 frame，收到的就處理
 *   （在 hooks/useTranboxShortcuts.js，不經過這裡的判斷）。
 * - 沒帶文字：
 *   - 子 frame 只在自己「現在」有選取文字、或自己的翻譯框開著（要能關掉）時才動作。
 *   - 兩個 frame 都還留著選取文字時（每個 iframe 的文件各有各的選取，讀完第一章選的字
 *     到了第二章還在），讓給焦點所在的那一個（見 focusedSelectionElsewhere）。
 *   - 頂層 frame 自己有選取文字或框開著時照常處理；否則先看讀得到的（同源）子 frame
 *     有沒有選取文字或開著的框（Kobo 選完字後焦點可能回到外殼），有就讓它處理；
 *     焦點在讀不到的跨源 iframe 裡時也先不動，由那個 frame 自己判斷。
 *   - 都沒有人接手時，背景頁再請頂層 frame 開空白框（force）。
 *
 * 接手的 frame 回覆 { handled: true }，其餘 frame 不回覆（見 translatorManager.js）。
 */
import { APP_CONSTS } from "../config/app";

// 巢狀 iframe 最多往下看幾層
const MAX_FRAME_DEPTH = 8;

/**
 * 這個 frame 要不要處理「打開翻譯框」。
 *
 * @param {Object} state
 * @param {boolean} [state.isIframe] 自己是不是子 frame
 * @param {boolean} [state.force] 背景頁確認沒有 frame 接手，請頂層開
 * @param {boolean} [state.hasSelection] 這個 frame 現在有選取文字（要即時讀，不是先前記下的）
 * @param {boolean} [state.boxOpen] 這個 frame 的翻譯框開著
 * @param {boolean} [state.selectionElsewhere] 自己有選取文字，但焦點在另一個也有選取文字的 frame 上
 * @param {boolean} [state.childOwns] 頂層讀得到的子 frame 裡有選取文字或開著的翻譯框
 * @param {boolean} [state.focusInUnreadableFrame] 焦點在頂層讀不到的（跨源）iframe 裡
 * @returns {boolean}
 */
export function shouldHandleOpenTranbox({
  isIframe = false,
  force = false,
  hasSelection = false,
  boxOpen = false,
  selectionElsewhere = false,
  childOwns = false,
  focusInUnreadableFrame = false,
} = {}) {
  if (boxOpen) return true;
  if (hasSelection && !selectionElsewhere) return true;
  // 子 frame 不理會 force：頂層沒有接收端時背景頁會改成廣播，空白框只該由頂層開
  if (isIframe) return false;
  if (force) return true;
  return !(selectionElsewhere || childOwns || focusInUnreadableFrame);
}

/**
 * 這個視窗現在有沒有選取文字。
 * @param {Window} [win]
 * @returns {boolean}
 */
export function hasLiveSelection(win = window) {
  try {
    return Boolean(win.getSelection?.()?.toString().trim());
  } catch {
    return false;
  }
}

// 這個視窗裡 Cocogo 的劃詞翻譯框是不是開著（容器的 shadow root 是 open 的，同源就讀得到）
const hasOpenTranbox = (win) =>
  Boolean(
    win.document
      ?.getElementById(APP_CONSTS.boxID)
      ?.shadowRoot?.querySelector(".KT-draggable")
  );

const ownsTranbox = (win) => hasLiveSelection(win) || hasOpenTranbox(win);

// 這個視窗裡有沒有掛著 Cocogo 的劃詞翻譯框（有才收得到指令、開得了框）
const hasTranboxHost = (win) => {
  try {
    return Boolean(win.document?.getElementById(APP_CONSTS.boxID));
  } catch {
    return false;
  }
};

// 焦點所在的元素，穿過 open shadow root
const deepActiveElement = (doc) => {
  let element = doc?.activeElement || null;
  while (element?.shadowRoot?.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  return element;
};

const isFrameElement = (element) =>
  ["iframe", "frame"].includes((element?.nodeName || "").toLowerCase());

// 讀子 frame 的 window；跨源、或沙盒沒有 allow-same-origin 時讀不到（回傳 null）
const readFrameWindow = (frameElement) => {
  try {
    const win = frameElement.contentWindow;
    // 跨源時這一行會丟 SecurityError
    return win?.document ? win : null;
  } catch {
    return null;
  }
};

// 視窗底下讀得到的子 frame（含巢狀）有沒有符合條件的
const someReadableFrame = (win, predicate, depth = 0) => {
  if (depth >= MAX_FRAME_DEPTH) return false;
  let count = 0;
  try {
    count = win.frames.length;
  } catch {
    return false;
  }
  for (let i = 0; i < count; i += 1) {
    try {
      const child = win.frames[i];
      // 跨源時讀 document 會丟 SecurityError，這個 frame 就跳過
      if (!child.document) continue;
      if (predicate(child) || someReadableFrame(child, predicate, depth + 1)) {
        return true;
      }
    } catch {
      // 讀不到的 frame 由它自己的內容腳本判斷
    }
  }
  return false;
};

// 焦點是不是在這個視窗自己身上（不是在它裡面的某個 iframe 裡）
const holdsFocus = (win) => {
  try {
    const doc = win.document;
    return doc.hasFocus() && !isFrameElement(deepActiveElement(doc));
  } catch {
    return false;
  }
};

/**
 * 有選取文字的 frame 用：分頁裡是不是另有一個 frame「焦點在它身上、也有選取文字」。
 *
 * 每個 iframe 的文件各有各的選取，在別的 frame 選字並不會把這裡的清掉。用滑鼠開的翻譯框不搶焦點，
 * 讀者查完字不必再點書頁，所以上一章選的字常常還留著；到下一章選字再按快速鍵時，
 * 兩個 frame 都「現在有選取文字」，都會開框、各送一次翻譯。使用者剛選的那個 frame 拿著焦點，
 * 所以讓給它。焦點不在任何有選取文字的 frame 上（例如閱讀器把焦點收回外殼）、
 * 或讀不到別的 frame（跨源）時回傳 false，各自照原本的規則處理。
 * 對方還要掛著 Cocogo 的翻譯框才算：不然讓了也沒人接手。
 *
 * @param {Window} [win] 自己的視窗
 * @returns {boolean}
 */
export function focusedSelectionElsewhere(win = window) {
  try {
    if (holdsFocus(win)) return false;
    const isRival = (other) =>
      other !== win &&
      hasLiveSelection(other) &&
      holdsFocus(other) &&
      hasTranboxHost(other);
    const top = win.top;
    return isRival(top) || someReadableFrame(top, isRival);
  } catch {
    return false;
  }
}

/**
 * 頂層 frame 用：看子 frame 裡有沒有該由它處理的情況。
 *
 * - childOwns：讀得到的子 frame 有選取文字或開著的翻譯框。先沿著焦點往下找
 *   （穿過 shadow root 與巢狀 iframe），再把所有讀得到的子 frame 掃一遍。
 * - focusInUnreadableFrame：焦點停在讀不到的 iframe 裡，裡面有沒有選字只有它自己知道。
 *
 * @param {Window} [win] 頂層視窗
 * @returns {{childOwns: boolean, focusInUnreadableFrame: boolean}}
 */
export function inspectChildFrames(win = window) {
  let childOwns = false;
  let focusInUnreadableFrame = false;

  try {
    let doc = win.document;
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
      const element = deepActiveElement(doc);
      if (!isFrameElement(element)) break;
      const child = readFrameWindow(element);
      if (!child) {
        focusInUnreadableFrame = true;
        break;
      }
      if (ownsTranbox(child)) {
        childOwns = true;
        break;
      }
      doc = child.document;
    }

    childOwns = childOwns || someReadableFrame(win, ownsTranbox);
  } catch {
    // 讀不到就當作沒有，頂層照常處理
  }

  return { childOwns, focusInUnreadableFrame };
}
