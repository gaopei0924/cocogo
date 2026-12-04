// 複製文字到剪貼簿。
// Clipboard API 只在 https 網頁、而且網頁有焦點時能用；http 網頁上的內容腳本拿不到
// navigator.clipboard，網頁沒焦點時 writeText 也會失敗，這時退回「暫時的文字框 + execCommand("copy")」。
// 兩種方法都失敗就回傳 false，不丟錯誤，讓按鈕自己顯示「複製失敗」。

/**
 * 用暫時的文字框複製（舊方法）。
 * @param {string} value
 * @param {ShadowRoot|HTMLElement} [container] 按鈕在 Shadow DOM 裡時放進同一個 shadow root，
 *   不在網頁本身的 DOM 留下東西，也不搶走面板裡的焦點範圍
 * @returns {boolean}
 */
const copyWithTextarea = (value, container) => {
  const doc = container?.ownerDocument || document;
  const host = container || doc.body;
  if (!host || typeof doc.execCommand !== "function") {
    return false;
  }

  const root = host.getRootNode?.() || doc;
  const previousFocus = root.activeElement || doc.activeElement;

  const textarea = doc.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  textarea.setAttribute("tabindex", "-1");
  textarea.style.cssText =
    "position:fixed;top:0;left:-9999px;width:1px;height:1px;opacity:0;";

  host.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    return doc.execCommand("copy") === true;
  } catch (err) {
    return false;
  } finally {
    textarea.remove();
    if (previousFocus && previousFocus !== textarea) {
      previousFocus.focus?.({ preventScroll: true });
    }
  }
};

/**
 * 複製文字；成功回傳 true。
 * @param {string} text
 * @param {{container?: ShadowRoot|HTMLElement}} [options]
 * @returns {Promise<boolean>}
 */
export const copyText = async (text, { container } = {}) => {
  const value = String(text ?? "");
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (err) {
      // 網頁沒有焦點、權限被擋：改用下面的舊方法
    }
  }
  return copyWithTextarea(value, container);
};

/**
 * 元素所在的 shadow root；不在 Shadow DOM 裡回傳 undefined（備援文字框改放 document.body）。
 * @param {Node} [node]
 * @returns {ShadowRoot|undefined}
 */
export const shadowRootOf = (node) => {
  const root = node?.getRootNode?.();
  return typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot
    ? root
    : undefined;
};
