/**
 * @file waitForTabRule.js
 * @description Popup 打開時向分頁要規則；分頁還在載入時先等內容腳本啟動，不急著說「要重新整理」。
 *
 * 內容腳本在 document_idle 才注入，之後還要讀設定、比對規則，才開始聽 Popup 的訊息。
 * 網頁剛打開就按 Cocogo 圖示（或快捷鍵）時，這段空檔裡問不到規則：以前會直接顯示
 * 「安裝或更新擴充功能之前就開著的分頁，要重新整理」，使用者照做反而又重新載入一次。
 *
 * 瀏覽器與計時都由呼叫端傳入，這裡只有等待的規則，方便單元測試。
 */

import { isRuleResponse, shouldProbeDocument } from "./popupStatus";

export const TAB_RULE_WAIT = Object.freeze({
  // 分頁還在載入時，每隔多久再問一次
  POLL_MS: 500,
  // 看到分頁載入完之後，再等多久問最後一次（內容腳本還要讀設定、比對規則）
  AFTER_COMPLETE_MS: 1000,
  // 一打開分頁就已經載入完：問不到時隔多久再問一次，才判斷要不要重新整理
  COMPLETE_RETRY_MS: 600,
  // 最多等多久，之後照原本的方式說明原因
  MAX_MS: 10000,
});

const TAB_LOADING = "loading";
const TAB_COMPLETE = "complete";

/**
 * 向分頁要規則，必要時等內容腳本啟動。
 *
 * - 第一次就問到：直接回傳。
 * - 網址根本不會有內容腳本（chrome://、擴充功能商店等）或分頁狀態不明：不等，交給原本的診斷。
 * - skipWait 說不用等（例如網址在黑名單裡，內容腳本啟動後也不會回覆）：不等，交給原本的診斷。
 * - 分頁已經載入完：隔 COMPLETE_RETRY_MS 再問一次。
 * - 分頁還在載入：先呼叫 onPageLoading（畫面顯示「頁面還在載入」），每 POLL_MS 問一次，
 *   直到問到、看到載入完再過 AFTER_COMPLETE_MS 問最後一次，或總共等了 MAX_MS。
 *
 * @param {Object} deps
 * @param {() => Promise<unknown>} deps.queryRule 問分頁頂層 frame 的規則（失敗時回傳 undefined，不丟錯）
 * @param {() => Promise<Object|null>} deps.queryTab 取得目前分頁（失敗時回傳 null，不丟錯）
 * @param {(ms: number) => Promise<void>} deps.sleep
 * @param {() => number} deps.now
 * @param {() => boolean} [deps.isCancelled] Popup 關掉後回傳 true，就不再問
 * @param {() => void} [deps.onPageLoading] 確定要等分頁載入時呼叫一次
 * @param {(tab: Object) => boolean} [deps.skipWait] 回傳 true 就不等（每次拿到最新的分頁都會再問一次）
 * @returns {Promise<{res?: Object, tab?: Object|null, cancelled?: boolean}>}
 *   問到時有 res；問不到時有 tab（最後一次看到的分頁，給診斷用）
 */
export async function waitForTabRule({
  queryRule,
  queryTab,
  sleep,
  now,
  isCancelled = () => false,
  onPageLoading = () => {},
  skipWait = () => false,
}) {
  const startedAt = now();
  let res = await queryRule();
  if (isRuleResponse(res)) {
    return { res };
  }

  let tab = await queryTab();
  if (isCancelled()) {
    return { cancelled: true };
  }
  if (!shouldProbeDocument(tab?.url) || skipWait(tab)) {
    return { tab };
  }

  if (tab.status === TAB_COMPLETE) {
    await sleep(TAB_RULE_WAIT.COMPLETE_RETRY_MS);
    if (isCancelled()) {
      return { cancelled: true };
    }
    res = await queryRule();
    return isRuleResponse(res) ? { res } : { tab };
  }
  if (tab.status !== TAB_LOADING) {
    return { tab };
  }

  onPageLoading();
  let completedAt = null;
  while (now() - startedAt < TAB_RULE_WAIT.MAX_MS) {
    const left = TAB_RULE_WAIT.MAX_MS - (now() - startedAt);
    const wait =
      completedAt === null
        ? TAB_RULE_WAIT.POLL_MS
        : completedAt + TAB_RULE_WAIT.AFTER_COMPLETE_MS - now();
    await sleep(Math.max(0, Math.min(wait, left)));
    if (isCancelled()) {
      return { cancelled: true };
    }
    res = await queryRule();
    if (isRuleResponse(res)) {
      return { res };
    }
    if (completedAt !== null) {
      break;
    }
    // 載入途中可能換了網址（轉址）：之後的判斷與診斷都用最新的分頁
    tab = (await queryTab()) || tab;
    if (!shouldProbeDocument(tab?.url) || skipWait(tab)) {
      break;
    }
    if (tab.status !== TAB_LOADING) {
      completedAt = now();
    }
  }
  return isCancelled() ? { cancelled: true } : { tab };
}
