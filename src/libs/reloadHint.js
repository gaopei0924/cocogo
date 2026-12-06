/**
 * @file reloadHint.js
 * @description 擴充功能更新或重新載入之後，在舊分頁上顯示一則「請重新整理頁面」的小提示。
 *
 * 舊分頁裡的內容腳本還在，但已經連不上背景程式：新的段落不會翻、懸浮球按了沒反應，
 * 以前只有把滑鼠移到某個重試圖示上才看得到原因。這裡在頁面上方放一行說明、
 * 一個「重新整理頁面」按鈕與一個關閉按鈕（什麼時候顯示由 TranslatorManager 決定）。
 *
 * - 只放在頂層頁面：Kobo 等閱讀器的章節 iframe 靠內容的寬度量頁數，裡面多一個元素都可能多出一頁。
 * - 掛在 <html> 底下、自己的 shadow root 裡，position: fixed，不佔版面，也不會被網頁的樣式影響；
 *   不放進 <body>：有些閱讀器會整個換掉 body 底下的內容。
 * - 文字在執行環境還活著時就準備好（createReloadHintTexts）：失效之後讀不到儲存的設定。
 * - 全部用 createElement 與 textContent 組出來，樣式寫在元素的 style 上：
 *   不經 HTML 解析（XHTML 文件也能用），網站的 CSP 擋 <style> 也不受影響。
 * - 同一個頁面只顯示一次，關掉之後不再出現。
 */
import {
  BRAND_COLOR_STRONG,
  DOM_PREFIX,
  SURFACE_DARK,
  newI18n,
} from "../config";
import { DEFAULT_UI_LANG } from "./uiLanguage";
import { isTrustedEvent } from "./trustedEvent";
import { kissLog } from "./log";

export const RELOAD_HINT_ID = `${DOM_PREFIX}-reload-hint`;

const XHTML_NS = "http://www.w3.org/1999/xhtml";

// 提示上的按壓事件不再往網頁傳：閱讀器外殼常在整個文件上聽點擊來翻頁或叫出選單
const CONTAINED_EVENTS = Object.freeze([
  "click",
  "mousedown",
  "mouseup",
  "pointerdown",
  "pointerup",
  "touchstart",
  "touchend",
]);

// 提示掛上頁面後，隔多久才填入說明文字（毫秒），讓螢幕閱讀器把它當成一次變化念出來
const LIVE_REGION_FILL_DELAY = 100;

// 這個內容腳本是否已經顯示過（關掉之後也算）
let shown = false;

/**
 * 準備提示要用的文字。要在執行環境還活著時呼叫，結果留在記憶體裡。
 * @param {string} [uiLang] 介面語言
 * @returns {{message: string, reload: string, close: string}}
 */
export const createReloadHintTexts = (uiLang) => {
  const i18n = newI18n(uiLang || DEFAULT_UI_LANG);
  return {
    message: i18n("page_reload_hint"),
    reload: i18n("popup_reload_page"),
    close: i18n("close"),
  };
};

const isDark = (win, darkMode) =>
  darkMode === "dark" ||
  (darkMode !== "light" &&
    Boolean(win.matchMedia?.("(prefers-color-scheme: dark)")?.matches));

/**
 * 在頂層頁面顯示「請重新整理頁面」的提示。
 * 已經顯示過、不在頂層頁面、沒有文字或建立失敗時什麼都不做。
 *
 * @param {{message: string, reload: string, close: string}|null} texts createReloadHintTexts 的結果
 * @param {Object} [options]
 * @param {Window} [options.win]
 * @param {string} [options.darkMode] 設定裡的外觀（"light"、"dark"、"auto"）
 * @returns {boolean} 這次有沒有顯示出來
 */
export const showReloadHint = (texts, { win = window, darkMode } = {}) => {
  if (shown || !texts?.message) return false;

  try {
    if (win.self !== win.top) return false;
    const doc = win.document;
    const root = doc.documentElement;
    if (!root || doc.getElementById(RELOAD_HINT_ID)) return false;

    const dark = isDark(win, darkMode);
    // XML 文件裡 createElement 不保證建出 HTML 元素，一律指定命名空間
    const el = (tag, cssText) => {
      const node = doc.createElementNS(XHTML_NS, tag);
      node.style.cssText = cssText.join("; ");
      return node;
    };

    const host = el("div", [
      "all: initial",
      "position: fixed",
      "top: 12px",
      "left: 0",
      "right: 0",
      "z-index: 2147483647",
      "display: flex",
      "justify-content: center",
      // 只有提示本身接得到滑鼠，兩旁空白的地方照樣點得到網頁
      "pointer-events: none",
    ]);
    host.id = RELOAD_HINT_ID;
    host.className = "notranslate";
    host.setAttribute("translate", "no");

    const card = el("div", [
      "pointer-events: auto",
      "box-sizing: border-box",
      "display: flex",
      "align-items: center",
      "gap: 10px",
      "max-width: min(560px, calc(100vw - 24px))",
      "padding: 8px 8px 8px 12px",
      `border: 1px solid ${dark ? "rgba(8, 145, 178, 0.45)" : "rgba(8, 145, 178, 0.28)"}`,
      "border-left: 3px solid #0891B2",
      "border-radius: 6px",
      `background: ${dark ? SURFACE_DARK : "#ffffff"}`,
      `color: ${dark ? "rgba(255, 255, 255, 0.87)" : "rgba(0, 0, 0, 0.82)"}`,
      `box-shadow: ${dark ? "0 8px 24px rgba(0, 0, 0, 0.42)" : "0 8px 24px rgba(0, 0, 0, 0.16)"}`,
      "font-size: 13px",
      "line-height: 1.5",
      "font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    ]);
    // 螢幕閱讀器會念出來，但不搶走焦點
    card.setAttribute("role", "status");
    card.setAttribute("aria-live", "polite");

    // 說明文字等提示掛上頁面之後才填（見下方 LIVE_REGION_FILL_DELAY）
    const message = el("span", ["flex: 1 1 auto", "overflow-wrap: anywhere"]);

    const reloadButton = el("button", [
      "flex: 0 0 auto",
      "padding: 4px 10px",
      "border: 0",
      "border-radius: 4px",
      // 白字配 BRAND_COLOR_STRONG、深色字配淺青色，對比都超過 4.5:1
      `background: ${dark ? "#67E8F9" : BRAND_COLOR_STRONG}`,
      `color: ${dark ? "#0F172A" : "#ffffff"}`,
      "font: inherit",
      "font-weight: 500",
      "white-space: nowrap",
      "cursor: pointer",
    ]);
    reloadButton.setAttribute("type", "button");
    reloadButton.textContent = texts.reload;

    const closeButton = el("button", [
      "flex: 0 0 auto",
      "width: 28px",
      "height: 28px",
      "padding: 0",
      "border: 0",
      "border-radius: 4px",
      "background: transparent",
      "color: inherit",
      "font: inherit",
      "font-size: 18px",
      "line-height: 1",
      "cursor: pointer",
    ]);
    closeButton.setAttribute("type", "button");
    closeButton.setAttribute("aria-label", texts.close);
    closeButton.textContent = "×";

    // 🔒 shadow root 是 open 的，網頁拿得到裡面的按鈕：只認真實的點擊，
    //    網頁 click() 不能替讀者重新整理頁面（還沒送出的表單會不見）
    reloadButton.addEventListener("click", (event) => {
      if (!isTrustedEvent(event)) return;
      win.location.reload();
    });
    closeButton.addEventListener("click", (event) => {
      if (!isTrustedEvent(event)) return;
      host.remove();
    });
    CONTAINED_EVENTS.forEach((type) =>
      card.addEventListener(type, (event) => event.stopPropagation(), {
        passive: true,
      })
    );

    card.append(message, reloadButton, closeButton);
    host.attachShadow({ mode: "open" }).appendChild(card);
    root.appendChild(host);
    shown = true;
    // 螢幕閱讀器通常只念「已經在頁面上的」即時區域裡後來的變化：
    // 連同文字一次放上去常常不會念，所以先放空的提示，稍後才填說明文字
    setTimeout(() => {
      message.textContent = texts.message;
    }, LIVE_REGION_FILL_DELAY);
    return true;
  } catch (err) {
    // 跨源的 top、沒有 attachShadow 的舊環境等：提示出不來就算了，不能再丟錯
    kissLog("reload hint", err);
    return false;
  }
};
