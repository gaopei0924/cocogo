import { kissLog } from "./log";

/**
 * 判定当前脚本是否运行在 Iframe 嵌套子页面中。
 */
export const isIframe = window.self !== window.top;

// 讀不到子 iframe 實際來源時的 targetOrigin。只能用於不含敏感資料的訊息：
// TranslatorManager 轉發時只送動作名稱與規則白名單欄位（見 libs/frameRelay.js sanitizeFrameRelayArgs）。
const ANY_ORIGIN = "*";

// 只把 http(s) 來源當成可指定的 targetOrigin；"null"（opaque origin）不能指定
const isSpecificOrigin = (origin) =>
  typeof origin === "string" && /^https?:\/\//.test(origin);

// 同源（含 about:blank、srcdoc）可直接讀到實際來源；跨源讀取會丟 SecurityError
const readFrameOrigin = (iframe) => {
  try {
    const origin = iframe.contentWindow?.location?.origin;
    return isSpecificOrigin(origin) ? origin : null;
  } catch {
    return null;
  }
};

/**
 * 決定送往子 iframe 的 postMessage targetOrigin。
 *
 * - 讀得到 contentWindow.location（同源，含 about:blank、srcdoc）：使用實際來源。
 * - 其他情況（跨源、沒有 allow-same-origin 的沙盒、data: 網址）一律用 "*"。
 *
 * 刻意不從 src 屬性推測來源：src 只是初始網址，iframe 轉址（http→https、裸網域→www、
 * 語系或 SSO 轉址）或在框內導覽後，實際來源就和 src 不同，瀏覽器會比對失敗並靜默丟棄訊息，
 * 頁面內懸浮球、快捷鍵與油猴選單的指令就再也到不了這些 iframe。
 * 也不做「子 frame 回報來源」的交握：那需要每個子 frame 主動對上層網頁發訊息，網頁腳本都看得到，
 * 可能干擾網頁自己的 message 處理，而且有載入時序的競態。
 * 轉發內容本身不含敏感資料（由 TranslatorManager 保證），用 "*" 送出的風險可以接受。
 *
 * @param {HTMLIFrameElement} iframe
 * @returns {string} targetOrigin
 */
export const resolveFrameTargetOrigin = (iframe) =>
  readFrameOrigin(iframe) || ANY_ORIGIN;

/**
 * 從目前頁面向頁面內所有 iframe 子元素廣播 postMessage 訊息。
 *
 * 只有油猴模式使用（沒有背景頁可轉發）。🔒 擴充功能模式改經背景頁 tabs.sendMessage 廣播
 * （見 libs/frameRelay.js）：postMessage 的接收端分不出父頁面的網頁腳本與內容腳本。
 *
 * 每個 iframe 各自指定 targetOrigin（見 resolveFrameTargetOrigin）。單一 iframe 失敗
 * （尚未載入、資料無法複製等）只記錄下來，不中斷對其他 iframe 的廣播。
 *
 * @param {string} action 指令動作名稱
 * @param {Object} [args] 指令參數（呼叫端須確保不含敏感資料）
 */
export const sendIframeMsg = (action, args) => {
  const message = { action, args };
  document.querySelectorAll("iframe").forEach((iframe) => {
    const target = iframe.contentWindow;
    if (!target) return;
    try {
      target.postMessage(message, resolveFrameTargetOrigin(iframe));
    } catch (err) {
      kissLog("send iframe msg", err);
    }
  });
};
