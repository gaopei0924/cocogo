import { kissLog } from "./log";

/**
 * 判定当前脚本是否运行在 Iframe 嵌套子页面中。
 */
export const isIframe = window.self !== window.top;

// 無法確定子 iframe 來源時的 targetOrigin。只能用於不含敏感資料的訊息：
// TranslatorManager 轉發時只送動作名稱與規則白名單欄位（見 #frameRelayArgs）。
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

// sandbox 屬性沒有 allow-same-origin 時，iframe 文件是 opaque origin（"null"）
const hasOpaqueSandbox = (iframe) => {
  const sandbox = iframe.getAttribute?.("sandbox");
  if (sandbox === null || sandbox === undefined) return false;
  return !sandbox.split(/\s+/).includes("allow-same-origin");
};

// 從 src 屬性推算預期來源；blob: 網址的 origin 是建立它的頁面來源
const parseSrcOrigin = (src) => {
  if (!src) return null;
  try {
    const { origin } = new URL(src);
    return isSpecificOrigin(origin) ? origin : null;
  } catch {
    return null;
  }
};

/**
 * 推算子 iframe 的來源，作為 postMessage 的 targetOrigin。
 *
 * 1. 讀得到 contentWindow.location（同源，含 about:blank、srcdoc）：使用實際來源。
 * 2. 跨源：改用 src 屬性解析出的來源。若 iframe 之後被導向其他網域（例如廣告跳轉），
 *    瀏覽器會比對 targetOrigin 後直接丟棄訊息，不會送到第三方。
 * 3. 以下情況無法得知，退回 "*"：
 *    - 沒有 allow-same-origin 的沙盒 iframe：來源是 opaque origin（"null"），postMessage
 *      無法指定這種來源，只能用 "*"；
 *    - data: 網址（同樣是 opaque origin）；
 *    - 先建立成 about:blank、再被網頁腳本導向跨源頁面的 iframe：src 屬性不會跟著更新，
 *      而跨源的 location 又讀不到。
 *    因此轉發內容必須不含敏感資料（由 TranslatorManager 保證）。
 *
 * @param {HTMLIFrameElement} iframe
 * @returns {string} targetOrigin
 */
export const resolveFrameTargetOrigin = (iframe) => {
  const realOrigin = readFrameOrigin(iframe);
  if (realOrigin) return realOrigin;
  if (hasOpaqueSandbox(iframe)) return ANY_ORIGIN;
  return parseSrcOrigin(iframe.src) || ANY_ORIGIN;
};

/**
 * 从当前页面向所有页面内的 iframe 子元素广播 HTML5 postMessage 消息。
 *
 * 每個 iframe 各自指定 targetOrigin（見 resolveFrameTargetOrigin）。單一 iframe 失敗
 * （尚未載入、資料無法複製等）只記錄下來，不中斷對其他 iframe 的廣播。
 *
 * @param {string} action 指令动作名称
 * @param {Object} [args] 指令参数（呼叫端須確保不含敏感資料）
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
