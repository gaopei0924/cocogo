/**
 * @file frameRelay.js
 * @description 跨 frame 指令轉發的共用規則（內容腳本與背景頁共用，不碰 DOM）。
 *
 * 🔒 擴充功能模式下，頂層 frame 改請背景頁用 tabs.sendMessage 把指令廣播給同分頁的所有 frame，
 * 不再用 window.postMessage：父頁面的網頁腳本也能對 iframe postMessage，冒充頂層頁面叫 iframe 翻譯。
 * 網頁拿不到 runtime 通道（manifest 沒有 externally_connectable、背景頁也沒有
 * onMessageExternal），所以只有擴充功能自己的程式能發起轉發。
 * 油猴模式沒有背景頁，仍以 postMessage 轉發（見 libs/iframe.js 與 translatorManager.js）。
 */
import {
  MSG_HOVERNODE_TOGGLE,
  MSG_MOUSEHOVER_TOGGLE,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_REFRESH,
  MSG_TRANS_TOGGLE,
  MSG_TRANS_TOGGLE_ONLY,
  MSG_TRANS_TOGGLE_STYLE,
  MSG_TRANSBOX_TOGGLE,
  MSG_TRANSINPUT_TOGGLE,
} from "../config";
import { pickRuntimeRulePatch } from "./ruleSecurity";
import { kissLog, logger } from "./log";

// 需要同步給子 frame 的動作：只有影響各 frame 翻譯狀態的指令。
// Popup、劃詞框、輸入框翻譯等介面只存在於頂層頁面，不轉發；
// 這也確保轉發內容不會帶到選取文字之類的自由文字（見 sanitizeFrameRelayArgs）。
const FRAME_RELAY_ACTIONS = new Set([
  MSG_TRANS_TOGGLE,
  MSG_TRANS_TOGGLE_ONLY,
  MSG_TRANS_TOGGLE_STYLE,
  MSG_TRANS_PUTRULE,
  MSG_TRANSBOX_TOGGLE,
  MSG_MOUSEHOVER_TOGGLE,
  MSG_TRANSINPUT_TOGGLE,
  MSG_HOVERNODE_TOGGLE,
  // 網頁面板的「重新翻譯畫面上的段落」：Kobo 畫面上的段落在章節 iframe 裡，頂層自己沒有
  MSG_TRANS_REFRESH,
]);

// 只經背景頁廣播、不走油猴模式 postMessage 的動作。
// 🔒 「重新翻譯畫面上的段落」不讀快取、每次都重新計費；postMessage 連父頁面的網頁腳本都送得進來，
//    收下的話網頁就能一直叫 iframe 重送、花使用者的額度（見 translatorManager.js #handleInnerMessage）
const EXT_ONLY_RELAY_ACTIONS = new Set([MSG_TRANS_REFRESH]);

/**
 * 動作是否屬於可轉發給子 frame 的清單。
 * @param {unknown} action
 * @returns {boolean}
 */
export const isFrameRelayAction = (action) =>
  typeof action === "string" && FRAME_RELAY_ACTIONS.has(action);

/**
 * 油猴模式能不能用 postMessage 轉發（或接受）這個動作：可轉發、而且不是只走背景頁的動作。
 * @param {unknown} action
 * @returns {boolean}
 */
export const isPostMessageRelayAction = (action) =>
  isFrameRelayAction(action) && !EXT_ONLY_RELAY_ACTIONS.has(action);

/**
 * 轉發給子 frame 的參數：規則更新只留白名單欄位（libs/ruleSecurity.js），其餘動作不帶參數。
 * 油猴模式以 "*" 對跨源 iframe postMessage，內容因此絕不能含敏感資料或自由文字。
 * @param {string} action
 * @param {unknown} args
 * @returns {Object|undefined}
 */
export const sanitizeFrameRelayArgs = (action, args) =>
  action === MSG_TRANS_PUTRULE ? pickRuntimeRulePatch(args) : undefined;

/**
 * 產生廣播給各 frame 的訊息；動作不可轉發或格式不符時回傳 null。
 * frameRelay 標記讓內容腳本分辨這是轉發（頂層忽略、iframe 套用且不再轉發）。
 * @param {{action?: unknown, args?: unknown}|null|undefined} payload
 * @returns {{action: string, args: Object|undefined, frameRelay: true}|null}
 */
export const buildFrameRelayMessage = (payload) => {
  if (!payload || typeof payload !== "object") return null;
  const { action, args } = payload;
  if (!isFrameRelayAction(action)) return null;
  return {
    action,
    args: sanitizeFrameRelayArgs(action, args),
    frameRelay: true,
  };
};

// 只接受分頁裡的內容腳本送來的轉發（擴充功能頁面沒有分頁）。
// 刻意不要求 frameId === 0：Chrome 預先轉譯（prerender，例如網址列預測）的頁面，
// 主 frame 的 frameId 不是 0，啟用後也不變，加上這條會讓這些頁面的 iframe 收不到指令。
// 網頁本來就送不進 runtime 通道，iframe 也不會發起轉發（translatorManager.js #relayToFrames），
// 少這一層不影響安全邊界。
const isFromTab = (sender) => {
  const tabId = sender?.tab?.id;
  return Number.isInteger(tabId) && tabId >= 0;
};

/**
 * 背景頁處理 MSG_RELAY_TO_FRAMES：驗證來源與動作後廣播給同分頁的所有 frame。
 * 不合格的請求忽略；送不出去（分頁已關閉、換頁中）只記錄，不丟錯。
 *
 * @param {{action?: unknown, args?: unknown}|undefined} payload 內容腳本送來的 {action, args}
 * @param {{tab?: {id?: number}, frameId?: number}|undefined} sender runtime.onMessage 的 sender
 * @param {(tabId: number, message: Object) => Promise<unknown>} sendToTab 不帶 frameId 的 tabs.sendMessage
 * @returns {Promise<boolean|{retranslated: number}>} 是否已送出；
 *   有 iframe 回報重新翻譯了幾段（MSG_TRANS_REFRESH）時改回傳段數，好幾個 iframe 都有時是先回報的那一個
 */
export const relayToFrames = async (payload, sender, sendToTab) => {
  if (!isFromTab(sender)) {
    logger.debug("frame relay ignored: sender has no tab.", sender);
    return false;
  }
  const message = buildFrameRelayMessage(payload);
  if (!message) {
    logger.debug("frame relay ignored: action not allowed.", payload?.action);
    return false;
  }
  try {
    const reply = await sendToTab(sender.tab.id, message);
    // 🔒 只交回段數，不照轉 frame 的回覆
    const retranslated = Number(reply?.retranslated);
    return retranslated > 0 ? { retranslated } : true;
  } catch (err) {
    kissLog("relay to frames", err);
    return false;
  }
};
