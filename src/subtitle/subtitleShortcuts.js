import { isTrustedEvent } from "../libs/trustedEvent.js";
import { isSameSet } from "../libs/utils.js";

/**
 * YouTube 雙語字幕的句子快速鍵：上一句、重聽這一句、下一句。
 * 照字幕的句子邊界跳，不是 YouTube 自己固定倒退或快轉 5、10 秒。
 *
 * 三個快速鍵預設都沒設定：沒設定時完全不監聽按鍵，YouTube 與其他擴充功能的按鍵照舊。
 * 設定存在 subtitleSetting 的三個欄位（ShortcutInput 錄下的 e.code 陣列，例如 ["KeyA"]）；
 * 舊的設定沒有這些欄位，讀的時候當成沒設定，不需要搬移資料。
 */

export const LINE_SHORTCUT_PREV = "prev";
export const LINE_SHORTCUT_REPLAY = "replay";
export const LINE_SHORTCUT_NEXT = "next";

// 動作 → subtitleSetting 裡的欄位名稱（設定頁與字幕管理器共用）
export const LINE_SHORTCUT_FIELDS = Object.freeze({
  [LINE_SHORTCUT_PREV]: "prevLineShortcut",
  [LINE_SHORTCUT_REPLAY]: "replayLineShortcut",
  [LINE_SHORTCUT_NEXT]: "nextLineShortcut",
});

// 一句開始超過這麼久才按「上一句」：回到這一句的開頭（跟音樂播放器的「上一首」一樣）；
// 剛開始就按：跳到前一句，連按兩下就能往前跳
export const RESTART_LINE_AFTER_MS = 1500;

// 剛跳到某一句開頭時，播放時間換算成毫秒可能差一點點（浮點數誤差），
// 沒有這點餘裕的話「下一句」會一直跳回同一句
const POSITION_TOLERANCE_MS = 10;

/**
 * 讀出設定裡的快速鍵。沒設定、或匯入的設定格式不對時當成沒設定。
 *
 * @param {*} keys 設定值，正常是 e.code 字串陣列
 * @returns {string[]}
 */
const readKeys = (keys) =>
  Array.isArray(keys) && keys.every((key) => typeof key === "string" && key)
    ? keys
    : [];

/**
 * 從字幕設定讀出三個句子快速鍵。
 *
 * @param {object} [setting] 字幕設定（subtitleSetting）
 * @returns {{prev: string[], replay: string[], next: string[]}}
 */
export function readLineShortcuts(setting) {
  return Object.fromEntries(
    Object.entries(LINE_SHORTCUT_FIELDS).map(([action, field]) => [
      action,
      readKeys(setting?.[field]),
    ])
  );
}

/**
 * 按下快速鍵後要跳到哪裡。
 *
 * 「這一句」是最後一句已經開始的字幕：正在播的那一句；兩句之間的空檔則是剛播完的那一句。
 * - 重聽：回到這一句的開頭。
 * - 上一句：這一句播超過 RESTART_LINE_AFTER_MS 就回到它的開頭，否則跳到前一句。
 * - 下一句：跳到下一句的開頭。
 *
 * AI 斷句還沒處理到的地方沒有句子，只能跳到已經處理好的句子。
 *
 * @param {Array<object>} subtitles 按 start 由小到大排好的字幕（start／end 單位毫秒）
 * @param {number} currentTimeMs 播放器目前時間，單位毫秒
 * @param {string} action LINE_SHORTCUT_PREV／LINE_SHORTCUT_REPLAY／LINE_SHORTCUT_NEXT
 * @returns {number|null} 目標時間（毫秒）；沒有可以跳的句子時是 null
 */
export function findLineSeekTarget(subtitles, currentTimeMs, action) {
  if (!Array.isArray(subtitles) || !subtitles.length) return null;
  if (!Number.isFinite(currentTimeMs)) return null;

  // 找出最後一句「開始時間不晚於現在」的字幕
  const time = currentTimeMs + POSITION_TOLERANCE_MS;
  let left = 0;
  let right = subtitles.length - 1;
  let anchor = -1;
  while (left <= right) {
    const mid = (left + right) >>> 1;
    if (subtitles[mid].start <= time) {
      anchor = mid;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }

  if (action === LINE_SHORTCUT_NEXT) {
    return subtitles[anchor + 1]?.start ?? null;
  }

  // 第一句還沒開始：前面沒有可以重聽或回去的句子
  if (anchor === -1) return null;
  const current = subtitles[anchor];

  if (action === LINE_SHORTCUT_REPLAY) return current.start;

  if (action === LINE_SHORTCUT_PREV) {
    if (currentTimeMs - current.start > RESTART_LINE_AFTER_MS) {
      return current.start;
    }
    return (subtitles[anchor - 1] || current).start;
  }

  return null;
}

// 按鍵當下的焦點在不在可以打字的地方
const EDITABLE_NODE_NAMES = new Set(["INPUT", "TEXTAREA", "SELECT"]);

const isEditableNode = (node) => {
  if (!node || node.nodeType !== 1) return false;
  if (EDITABLE_NODE_NAMES.has(String(node.nodeName).toUpperCase())) {
    return true;
  }
  if (node.isContentEditable) return true;
  // jsdom 等環境沒有 isContentEditable：往上找編輯區的外框
  const host = node.closest?.("[contenteditable]");
  return Boolean(host && host.getAttribute("contenteditable") !== "false");
};

// 焦點可能在 shadow root 裡（Cocogo 自己的劃詞翻譯框、網頁的自訂元件）：一路往裡找
const getDeepActiveElement = () => {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  return element;
};

/**
 * 這個按鍵是不是在打字：YouTube 的搜尋框、留言框、Cocogo 劃詞翻譯框裡的原文欄位等。
 * 事件從 window 的 capture 階段收到時，target 只是 shadow root 的外框，
 * 所以看 composedPath()[0]（事件真正發生的節點）與一路往裡找到的焦點元素。
 *
 * @param {KeyboardEvent} event
 * @returns {boolean}
 */
export function isTypingTarget(event) {
  const origin = event?.composedPath?.()[0] || event?.target;
  return isEditableNode(origin) || isEditableNode(getDeepActiveElement());
}

// 修飾鍵：事件上的旗標 → e.code 的開頭（ControlLeft、AltRight…）
const MODIFIERS = [
  ["ctrlKey", "Control"],
  ["altKey", "Alt"],
  ["shiftKey", "Shift"],
  ["metaKey", "Meta"],
];

const MODIFIER_CODE = /^(Control|Alt|Shift|Meta)(Left|Right)$/;
const isModifierCode = (code) => MODIFIER_CODE.test(code);

/**
 * 把設定的按鍵拆成「一般鍵」與「修飾鍵種類」，比對時兩部分分開看。
 *
 * @param {string[]} keys 設定的 e.code 陣列
 */
const parseShortcut = (keys) => ({
  keys: new Set(keys),
  mainKeys: new Set(keys.filter((code) => !isModifierCode(code))),
  modifiers: new Set(
    MODIFIERS.map(([, prefix]) => prefix).filter((prefix) =>
      keys.some((code) => code.startsWith(prefix))
    )
  ),
});

// 剛按下的鍵屬於這個快速鍵，按著的一般鍵與設定的完全相同，按著的修飾鍵種類也完全相同。
// 修飾鍵看事件本身的旗標：設成 A 時 Ctrl+A（全選）、Shift+A（打大寫）不算；
// 在別的視窗就按住的修飾鍵也看得到。左右兩邊的同一種修飾鍵視為相同
const matchesShortcut = (shortcut, event, heldKeys) =>
  shortcut.keys.has(event.code) &&
  isSameSet(shortcut.mainKeys, heldKeys) &&
  MODIFIERS.every(
    ([flag, prefix]) => Boolean(event[flag]) === shortcut.modifiers.has(prefix)
  );

/**
 * 開始監聽句子快速鍵。三個都沒設定時不加任何監聽。
 *
 * 只認使用者真的按的鍵（網頁偽造的按鍵不算），而且要：
 * 不是在打字、按著的鍵與設定的完全相同。onAction 回傳 true 表示這個鍵由字幕處理了，
 * 這時才攔下按鍵，不讓 YouTube 或網頁再處理一次；回傳 false（例如廣告播放中）就照常交給網頁。
 *
 * 不用 libs/shortcut.js 累積的按鍵記錄：Mac 上按著 Command 時放開的字母鍵收不到 keyup，
 * 按過 Cmd+C 之後 C 會一直留在記錄裡，三個快速鍵就全部比對不到，直到切換視窗才恢復。
 * 這裡自己記按著的一般鍵，放開 Command 時一併清掉；修飾鍵直接看事件的旗標。
 *
 * @param {{prev: string[], replay: string[], next: string[]}} shortcuts 由 readLineShortcuts 讀出
 * @param {(action: string) => boolean} onAction 執行動作
 * @param {EventTarget} [target=window] 監聽的節點
 * @returns {() => void} 停止監聽
 */
export function listenLineShortcuts(shortcuts, onAction, target = window) {
  const entries = Object.entries(shortcuts || {})
    .filter(([, keys]) => keys?.length)
    .map(([action, keys]) => [action, parseShortcut(keys)]);
  if (!entries.length) return () => {};

  // 目前按著的一般鍵（不含修飾鍵）
  const heldKeys = new Set();
  // 處理過、還按著的鍵：按住不放時瀏覽器會一直送重複的 keydown，
  // 這些也是我們的鍵，不能漏給 YouTube（例如把 ← 設成上一句，按住時 YouTube 會接著每次倒退 5 秒）
  let handledCode = null;

  const onKeyDown = (event) => {
    if (!isTrustedEvent(event) || !event.code) return;

    // 按住不放：只會在真的按下之後出現，不能把它當成新的一下
    if (event.repeat) {
      if (event.code === handledCode && !isTypingTarget(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    handledCode = null;
    if (!isModifierCode(event.code)) heldKeys.add(event.code);
    if (event.isComposing) return;

    const match = entries.find(([, shortcut]) =>
      matchesShortcut(shortcut, event, heldKeys)
    );
    // 先比對按鍵，對上了才看焦點：打字時每一個字都會經過這裡
    if (!match || isTypingTarget(event) || !onAction(match[0])) return;

    event.preventDefault();
    event.stopPropagation();
    handledCode = event.code;
  };

  const onKeyUp = (event) => {
    if (!isTrustedEvent(event) || !event.code) return;
    if (event.code === handledCode) handledCode = null;
    heldKeys.delete(event.code);
    // Mac 上按著 Command 時放開的鍵收不到 keyup：放開 Command 時把一般鍵都當成已放開
    if (event.code.startsWith("Meta")) heldKeys.clear();
  };

  // 切到別的視窗時收不到放開按鍵的事件
  const onBlur = () => {
    heldKeys.clear();
    handledCode = null;
  };

  // capture 階段：網頁的元件攔下冒泡時也收得到，而且能在 YouTube 之前攔下我們的鍵
  target.addEventListener("keydown", onKeyDown, true);
  target.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onBlur);

  return () => {
    target.removeEventListener("keydown", onKeyDown, true);
    target.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
    heldKeys.clear();
    handledCode = null;
  };
}
