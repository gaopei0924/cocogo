import { browser } from "./browser";
import { withoutLogin } from "./url";

/**
 * 获取当前用户正在浏览且聚焦的活跃标签页 (Tab) 信息。網址不帶帳號密碼（見 withoutLogin）。
 * @returns {Promise<Object|undefined>} 活跃的标签页对象
 */
export const getCurTab = async () => {
  const [tab] = await browser.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  return tab && { ...tab, url: withoutLogin(tab.url) };
};

/**
 * 获取当前活跃标签页的 ID。
 * @returns {Promise<number|undefined>} 标签页 ID
 */
export const getCurTabId = async () => {
  const tab = await getCurTab();
  return tab?.id;
};

// Chrome 原生的 runtime.onMessage 支援回傳 Promise（瀏覽器已內建 browser 物件時，
// webextension-polyfill 不會接手）。背景頁回傳的 Promise 被拒絕時，發送端拿到的錯誤訊息
// 會變成 "Uncaught Error: <原訊息>"（TypeError、AbortError 等是 "Uncaught <名稱>: <原訊息>"），
// 錯誤名稱也一律變成 Error。不還原的話，parseHttpError 讀不到 HTTP 狀態（400/402 照樣重試、
// 429 不冷卻、額度用完或型號下架判斷不出來），AbortError / TimeoutError 也被當成一般錯誤。
const BG_UNCAUGHT_RE =
  /^Uncaught (?:([A-Za-z]*(?:Error|Exception)): )?([\s\S]*)$/;

/**
 * 把 Chrome 原生訊息通道加上的 "Uncaught …" 前綴去掉、還原錯誤名稱；
 * 沒有前綴的錯誤（webextension-polyfill、Firefox）與非錯誤值原樣回傳。
 * @param {*} err sendMessage 拒絕的值
 * @returns {*} 還原後的錯誤，或原本的值
 */
export const normalizeBgError = (err) => {
  const message = typeof err?.message === "string" ? err.message : null;
  const match = message?.match(BG_UNCAUGHT_RE);
  if (!match) {
    return err;
  }
  const [, name, rest] = match;
  const restored = new Error(rest, { cause: err });
  if (restored.cause !== err) {
    restored.cause = err; // 舊瀏覽器的 Error 不支援第二個參數
  }
  if (name) {
    restored.name = name;
  }
  return restored;
};

// 錯誤名稱長得像錯誤型別（TimeoutError、AbortError…）才編進訊息，跟 BG_UNCAUGHT_RE 認得的一致
const BG_ERROR_NAME_RE = /^[A-Za-z]*(?:Error|Exception)$/;

/**
 * 訊息通道是不是由 webextension-polyfill 包裝的（條件與 polyfill 自己的判斷相同）：
 * 瀏覽器沒有內建 browser 物件時（較舊的 Chrome 與同核心瀏覽器），polyfill 會把 chrome 包一層，
 * 背景頁拒絕的錯誤只有 message 會交回發送端，名稱一律變成 Error，也不會加 "Uncaught …" 前綴。
 * 不在擴充功能裡（測試、網頁預覽）一律當成不是。
 */
const isPolyfilledChannel = () => {
  if (!globalThis.chrome?.runtime?.id) {
    return false;
  }
  const native = globalThis.browser;
  return (
    typeof native === "undefined" ||
    native === null ||
    Object.getPrototypeOf(native) !== Object.prototype
  );
};

/**
 * 背景頁這一端：把要經訊息通道交回發送端的拒絕值換成真正的 Error。
 * Chrome 原生的 runtime.onMessage 只把「原生 Error」的訊息交回去；fetch 逾時、取消丟出的是
 * DOMException（TimeoutError、AbortError），發送端只會收到固定的一句
 * "A runtime.onMessage listener's promise rejected without an Error"，分不出是逾時：
 * 請求池照樣重試兩次，錯誤浮層也對不上逾時的說明。
 * 換成同名、同訊息的 Error，發送端的 normalizeBgError 才還原得出名稱。
 * 通道由 webextension-polyfill 包裝時只有 message 過得去，所以把名稱寫進訊息，
 * 寫成 normalizeBgError 本來就認得的 "Uncaught <名稱>: <訊息>"，兩種通道的發送端都還原得回來。
 * 本來就是 Error 的（含 HTTP 錯誤）原樣回傳；沒有訊息可帶的值也不動。
 * @param {*} err 背景頁處理器拒絕的值
 * @returns {*} 可以經訊息通道帶回名稱與訊息的 Error，或原本的值
 */
export const toBgMessageError = (err) => {
  if (
    Object.prototype.toString.call(err) === "[object Error]" ||
    typeof err?.message !== "string"
  ) {
    return err;
  }
  const named =
    typeof err.name === "string" && err.name && err.name !== "Error";
  const message =
    named && BG_ERROR_NAME_RE.test(err.name) && isPolyfilledChannel()
      ? `Uncaught ${err.name}: ${err.message}`
      : err.message;
  const error = new Error(message, { cause: err });
  if (named) {
    error.name = err.name;
  }
  return error;
};

/**
 * 向扩展后台 Service Worker (Background) 发送单向或双向消息。
 * REVIEW: 该方法依赖 `browser?.runtime` API，只能在浏览器扩展环境（Content Script, Popup, Options 等）下工作。
 * 在油猴 Userscript 环境中不可使用（油猴需使用特定 GM 接口或 CustomEvent 传递信息）。
 * 背景頁拒絕的錯誤會先經過 normalizeBgError，讓發送端看到的錯誤跟背景頁丟出的一樣。
 * @param {string} action 指令动作名称
 * @param {Object} args 指令参数数据
 * @returns {Promise<*>} 后台响应的数据
 */
export const sendBgMsg = (action, args) => {
  const pending = browser?.runtime.sendMessage({ action, args });
  return typeof pending?.catch === "function"
    ? pending.catch((err) => {
        throw normalizeBgError(err);
      })
    : pending;
};

// REVIEW: 兩種常見的無害通訊錯誤：
// 1. "Could not establish connection"（多半是網頁的內容腳本尚未載入完成或沒有回應）
// 2. "Receiving end does not exist"（常見於使用者在不支援注入擴充功能的瀏覽器內建頁面，如 chrome://，觸發了訊息）
export const isNoReceiverError = (err) =>
  Boolean(
    err?.message?.includes("Could not establish connection") ||
      err?.message?.includes("Receiving end does not exist")
  );

/**
 * 不帶 frameId 的 tabs.sendMessage：送到分頁裡所有載入了內容腳本的 frame。
 * 沒有接收端時靜默回傳 undefined，避免未就緒的通訊異常打斷呼叫鏈或污染擴充功能錯誤頁；其他錯誤原樣丟出。
 * @param {number} tabId
 * @param {Object} message
 * @returns {Promise<*>}
 */
const broadcastToTab = (tabId, message) =>
  browser.tabs.sendMessage(tabId, message).catch((err) => {
    if (isNoReceiverError(err)) {
      return;
    }
    throw err;
  });

/**
 * 向当前活跃页面标签发送通信消息。
 * @param {string} action 指令动作名称
 * @param {Object} args 指令参数数据
 * @returns {Promise<*>} 页面 Content Script 接收处理后的响应数据
 */
export const sendTabMsg = async (action, args) => {
  const tabId = await getCurTabId();
  if (!tabId) return;

  return broadcastToTab(tabId, { action, args });
};

/**
 * 只向目前分頁的頂層 frame（frameId 0）發送訊息，用於查詢「這個頁面」的狀態。
 *
 * 多 frame 頁面（例如 Kobo 閱讀器的章節 iframe）每個 frame 都會回覆自己的規則，
 * 廣播時誰先回覆並不一定，可能拿到某個 iframe 的規則。
 * 頂層 frame 沒有接收端時（被黑名單擋下、尚未啟動、預先轉譯頁面的主 frame 不是 0，
 * 見 libs/frameRelay.js）退回廣播，行為與 sendTabMsg 相同；其他錯誤原樣丟出。
 * @param {string} action 指令動作名稱
 * @param {Object} [args] 指令參數資料
 * @returns {Promise<*>} 頂層 frame（或退回廣播時最先回覆的 frame）的回應
 */
export const sendTopFrameMsg = async (action, args) => {
  const tabId = await getCurTabId();
  if (!tabId) return;

  const message = { action, args };
  try {
    return await browser.tabs.sendMessage(tabId, message, { frameId: 0 });
  } catch (err) {
    if (!isNoReceiverError(err)) {
      throw err;
    }
    return broadcastToTab(tabId, message);
  }
};
