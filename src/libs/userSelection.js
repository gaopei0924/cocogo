/**
 * @file userSelection.js
 * @description 🔒 分辨網頁上現在的選取是不是使用者自己選的、看不看得到。
 *
 * 網頁能用程式選好任意文字（包括畫面外、看不到的），再等使用者按開劃詞翻譯框的快速鍵（Alt+S）：
 * 快速鍵開框時讀的是「現在的選取」，以前有字就直接送去翻譯，花的是使用者的翻譯額度，
 * 譯文也留在網頁讀得到的翻譯框裡。改成只有使用者剛用滑鼠、觸控或鍵盤選取鍵選的，
 * 而且至少一部分還在畫面上時才直接翻譯；其他情況（網頁程式選的、瀏覽器「尋找」留下的、
 * 編輯選單的全選、捲到看不到的地方）字先填進翻譯框、不送出（見 hooks/useSelectionController.js）。
 *
 * selectionchange 事件分不出是誰改的選取（一律是 isTrusted），所以改成在使用者真的放開滑鼠
 * （而且這一下改了選取：點按鈕、點連結不算）、按下選取鍵之後，記下當時的選取範圍與文字，
 * 開框時比對現在的選取是不是一模一樣。
 * 殘留風險：使用者放開滑鼠或按下選取鍵的那一刻，網頁可以在自己的事件處理裡搶先換掉選取
 * （記下的就是網頁選的），所以另外要求選取至少一部分在畫面上、看得到；框裡也看得到送出的是什麼字。
 * 在網頁的 shadow DOM 裡用滑鼠選的量不到字的位置，只能看放開滑鼠的地方（見 isSelectionOnScreen）。
 */
import { comparableText, readSelectionText } from "./selectionText";

// 按住 Shift 再按這些鍵會改選取範圍（Mac 的 ⌥／⌘ + Shift + 方向鍵也一樣）
const SELECTION_NAV_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/**
 * 這個 keydown 是不是用鍵盤選字：按住 Shift 移動游標，或 ⌘/Ctrl + A 全選。
 * 單按方向鍵、空白鍵、PageDown 只是捲動網頁，不改選取，不算
 * （不然網頁事先選好的字，會因為使用者按方向鍵翻頁就被當成使用者選的）。
 *
 * @param {KeyboardEvent} e
 * @returns {boolean}
 */
export function isSelectionKey(e) {
  if (!e || e.isComposing || typeof e.key !== "string") return false;
  if (e.shiftKey && SELECTION_NAV_KEYS.has(e.key)) return true;
  return Boolean(
    (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === "a"
  );
}

const firstRange = (selection) => {
  try {
    return selection?.rangeCount ? selection.getRangeAt(0) : null;
  } catch {
    return null;
  }
};

/**
 * 記下現在的選取。範圍用 cloneRange：之後 DOM 有變動（例如 Cocogo 自己插入雙語對照的譯文），
 * 記下的範圍和瀏覽器的選取範圍照同一套規則跟著調整，比對才不會誤判。
 *
 * @param {Selection|null|undefined} selection
 * @param {{x: number, y: number}|null} [pointerPosition] 放開滑鼠的位置（頁面座標）；鍵盤選的沒有
 * @returns {{range: Range, text: string, ownText: string, pointerPosition: object|null}|null}
 *   ownText 是濾掉 Cocogo 譯文的文字，也就是開框時會送出的字（見 isCapturedSelection）；沒有選到字時是 null
 */
export function captureSelection(selection, pointerPosition = null) {
  const range = firstRange(selection);
  let text = "";
  try {
    text = selection?.toString() || "";
  } catch {
    text = "";
  }
  if (!range || !text.trim()) return null;

  return {
    range: typeof range.cloneRange === "function" ? range.cloneRange() : range,
    text,
    ownText: readSelectionText(selection),
    pointerPosition: pointerPosition || null,
  };
}

const sameBoundaries = (a, b) =>
  a.startContainer === b.startContainer &&
  a.startOffset === b.startOffset &&
  a.endContainer === b.endContainer &&
  a.endOffset === b.endOffset;

/**
 * 現在的選取是不是記下的那一份：範圍和文字都要一樣。
 * 只比文字不夠（網頁可以在別處選一段同樣的字），只比範圍也不夠（網頁可以不動範圍、只換掉裡面的字）。
 * 選取跨好幾段時，選完之後雙語對照的譯文可能才插進中間：選取的文字變了，但濾掉譯文之後
 * （開框時送出的就是這個）和選的時候一樣，還是同一份（怎麼比見 comparableText）。
 *
 * @param {Selection|null|undefined} selection
 * @param {ReturnType<typeof captureSelection>} captured
 * @returns {boolean}
 */
export function isCapturedSelection(selection, captured) {
  if (!captured) return false;
  const range = firstRange(selection);
  if (!range) return false;
  try {
    return (
      sameBoundaries(range, captured.range) &&
      (selection.toString() === captured.text ||
        comparableText(readSelectionText(selection)) ===
          comparableText(captured.ownText))
    );
  } catch {
    return false;
  }
}

const hasArea = (rect) => Boolean(rect && rect.width > 0 && rect.height > 0);

const intersectsViewport = (rect, win) =>
  rect.right > 0 &&
  rect.bottom > 0 &&
  rect.left < win.innerWidth &&
  rect.top < win.innerHeight;

/**
 * 節點（文字節點就看它所在的元素）是不是看得到的。
 * 透明（opacity: 0）、visibility: hidden 的元素裡的字也量得到位置，但使用者看不到
 * @param {Node|null|undefined} node
 * @returns {boolean} 瀏覽器不支援 checkVisibility、讀不到樣式時當作看得到
 */
export function isElementShown(node) {
  let element = node?.nodeType === 1 ? node : node?.parentElement;
  if (typeof element?.checkVisibility !== "function") return true;
  try {
    // display: contents 的元素自己沒有方框，checkVisibility 一律當作看不到：改看外面有方框的那一層
    let style = getComputedStyle(element);
    while (style.display === "contents" && element.parentElement) {
      if (style.visibility !== "visible") return false;
      element = element.parentElement;
      style = getComputedStyle(element);
    }
    return element.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
    });
  } catch {
    return true;
  }
}

// 有焦點的輸入欄位（網頁元件裡的也找得到）；焦點不在輸入欄位時是 null
function getFocusedField(doc) {
  let element = doc?.activeElement;
  while (element?.shadowRoot?.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  return /^(input|textarea)$/i.test(element?.nodeName || "") ? element : null;
}

/**
 * 選取至少有一部分在畫面上、看得到。
 * 閱讀器章節（Kobo）的 iframe 寬度是整章，看不到的那幾頁也在這個 iframe 的視窗裡，這裡分不出來、
 * 一律算在畫面上：使用者選的字不會因此被誤當成看不到；網頁用程式選的字本來就過不了
 * isCapturedSelection 那一關。
 * Chrome 在網頁的 shadow DOM 或輸入欄位裡選字時，範圍收合在宿主（欄位）外面、量不到位置：
 * 這時改看放開滑鼠的地方（記錄時的頁面座標）現在還在不在畫面上；用鍵盤在輸入欄位裡選的，看那個欄位，
 * 而且選的字要真的在欄位裡：網頁可以攔下全選，改選 shadow DOM 裡藏起來的字，範圍一樣量不到位置。
 *
 * @param {Selection|null|undefined} selection
 * @param {{x: number, y: number}|null} [pointerPosition] 頁面座標
 * @param {Window} [win]
 * @returns {boolean}
 */
export function isSelectionOnScreen(
  selection,
  pointerPosition = null,
  win = window
) {
  const range = firstRange(selection);
  if (!range) return false;

  let rects = [];
  try {
    rects = Array.from(range.getClientRects?.() || []).filter(hasArea);
  } catch {
    rects = [];
  }

  if (rects.length === 0) {
    if (!range.collapsed) return false;
    if (!pointerPosition) {
      const field = getFocusedField(win.document);
      const rect = field?.getBoundingClientRect();
      return (
        hasArea(rect) &&
        intersectsViewport(rect, win) &&
        isElementShown(field) &&
        comparableText(field.value).includes(
          comparableText(selection.toString())
        )
      );
    }
    const x = pointerPosition.x - win.scrollX;
    const y = pointerPosition.y - win.scrollY;
    return x >= 0 && y >= 0 && x <= win.innerWidth && y <= win.innerHeight;
  }

  return (
    rects.some((rect) => intersectsViewport(rect, win)) &&
    isElementShown(range.commonAncestorContainer)
  );
}
