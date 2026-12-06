/**
 * @file frameState.js
 * @description 子 frame 啟動時沿用分頁目前的翻譯開關（只用於擴充功能模式的 iframe）。
 *
 * 每個 frame 原本只看自己比對到的規則決定要不要翻譯。Kobo 閱讀器的章節各在一個 iframe 裡，
 * 規則不設自動翻譯（沿用全域，預設不翻譯），而且翻到下一章時才建立新的 iframe：
 * 按過 Alt+Q（或懸浮球、Popup）之後，已載入的章節有翻、新章節卻是原文；
 * 再按一次又把每個 frame 各自反向切換（舊的關、新的開），頂層、圖示與章節就越差越遠。
 * 所以 iframe 啟動時先請背景頁問頂層 frame 目前的開關，有答案就照頂層的狀態啟動。
 *
 * 「僅顯示譯文」（transOnly）也一起沿用：否則僅顯示譯文模式下翻到新章節，
 * 前面的章節只有譯文、新章節卻是雙語對照。頂層沒在翻譯時也照樣沿用：transOnly 只決定
 * 「打開翻譯後怎麼顯示」，本身不會開始翻譯；先按 Alt+Q 關閉、翻到新章節、再按 Alt+Q 打開時，
 * 新章節才會跟頂層與舊章節一樣只顯示譯文（Translator.disable() 只改 transOpen、保留 transOnly）。
 *
 * 讀者啟動後在分頁裡改過的規則欄位（Popup 或頁面內面板換了翻譯服務、語言、譯文樣式，
 * 打開「隱藏原文」底下的「滑鼠停留時顯示原文」等）也一起沿用，
 * 放在 patch：改的當下只會送給已經存在的 frame，之後才建立的章節不沿用的話，
 * 同一本書前面的章節用新的服務與樣式、後面的章節又變回儲存的設定。只沿用「實際改過」的欄位：
 * 沒改過的欄位子 frame 照自己比對到的規則，嵌入的第三方 iframe 就和以前一樣不受頂層規則影響。
 *
 * 🔒 背景頁只回傳 {transOpen, transOnly?, patch?}：頂層 frame 回覆的設定物件含 API 金鑰，絕不轉給子 frame
 *    （子 frame 可能是任何網站嵌入的跨源 iframe）。transOpen 與 transOnly 都必須剛好是
 *    字串 "true" 或 "false"；patch 只留執行期白名單裡、型別正確的欄位（libs/ruleSecurity.js 的
 *    pickFrameInheritPatch，都是頂層本來就會廣播給每個 frame 的值，沒有金鑰、腳本、選擇器或樣式字串），
 *    其他欄位一律不信任。翻譯服務（apiSlug）另外要在這個 frame 自己讀到的設定裡找得到、
 *    而且沒被停用才套用（pickUsableFramePatch）：找不到的代號會讓翻譯器退回預設的 Google 翻譯，
 *    文字就送到讀者沒選的服務去了。
 *
 * 已接受的副作用：
 * 1. 規則設成自動翻譯的網站，裡面有文字的 iframe（含跨源嵌入）現在一啟動就翻譯，
 *    與今天按一次開關的結果相同。
 * 2. 頂層 frame 還沒註冊好接收端時問不到答案，iframe 沿用自己的規則，結果會受載入時序影響。
 * 3. 反方向也一樣跟著頂層：頂層沒在翻譯時，iframe 自己的規則就算設成自動翻譯
 *    （例如個人規則設成自動翻譯的網站，被嵌入在不自動翻譯的頁面裡），也會先維持原文，
 *    要按一次開關才翻。這是刻意的：同一個分頁的 frame 開關一致，按一次 Alt+Q 才會全部一起切換。
 */
import { MSG_TRANS_TOP_STATE } from "../config";
import { sendBgMsg } from "./msg";
import { kissLog } from "./log";
import { pickFrameInheritPatch } from "./ruleSecurity";

// 最多等背景頁多久；逾時就沿用 iframe 自己的規則，啟動不會卡住
export const TOP_FRAME_STATE_TIMEOUT = 1000;

// 規則裡的開關值是字串 "true" / "false"（"*" 是繼承全域，比對後不該出現）
const isRuleFlag = (value) => value === "true" || value === "false";

/**
 * 只挑出驗證過的欄位，重新組成狀態物件；transOpen 無效時回傳 null。
 * patch（讀者改過的規則欄位）驗完是空的就不帶。
 * 🔒 不展開傳入的物件，其他欄位一律不帶。
 * @param {unknown} state
 * @returns {{transOpen: "true"|"false", transOnly?: "true"|"false", patch?: Object}|null}
 */
export const pickTopFrameState = (state) => {
  if (!isRuleFlag(state?.transOpen)) {
    return null;
  }
  const picked = { transOpen: state.transOpen };
  if (isRuleFlag(state.transOnly)) {
    picked.transOnly = state.transOnly;
  }
  const patch = pickFrameInheritPatch(state.patch);
  if (Object.keys(patch).length > 0) {
    picked.patch = patch;
  }
  return picked;
};

/**
 * 從頂層沿用的規則欄位裡，去掉這個 frame 用不了的翻譯服務。
 * 🔒 apiSlug 要在這個 frame 自己的設定（setting.transApis）裡找得到、而且沒被停用才留著：
 *    翻譯器遇到不認得的代號會退回預設的 Google 翻譯，文字會送到讀者沒選的服務。
 *    用不了時不帶 apiSlug，這個 frame 照自己的規則選服務。
 * @param {unknown} patch 頂層 frame 改過的規則欄位
 * @param {{transApis?: Array<{apiSlug?: string, isDisabled?: boolean}>}} [setting] 這個 frame 的設定
 * @returns {Object} 可以套用的欄位（新物件）
 */
export const pickUsableFramePatch = (patch, setting) => {
  const usable = pickFrameInheritPatch(patch);
  if ("apiSlug" in usable) {
    const transApis = Array.isArray(setting?.transApis)
      ? setting.transApis
      : [];
    const known = transApis.some(
      (api) => api?.apiSlug === usable.apiSlug && !api.isDisabled
    );
    if (!known) {
      delete usable.apiSlug;
    }
  }
  return usable;
};

// 逾時專用的標記：和背景頁真的回答 null（頂層沒有接收端）分開
const TIMED_OUT = Symbol("top frame state timed out");

/**
 * 請背景頁問同分頁頂層 frame 目前是否在翻譯、是否「僅顯示譯文」，以及讀者改過的規則欄位。
 * 背景頁沒回覆、回覆格式不符、出錯或逾時都回傳 null；transOnly 無效時不帶 transOnly。
 *
 * 逾時不等於沒有答案：背景程式剛被喚醒、電腦又忙的時候，答案常常只是晚到。
 * 給了 onLate 的話，逾時之後答案回來（而且格式正確）時會用它通知一次，
 * 呼叫端可以把已經照自己規則啟動的 frame 補成和頂層一致（見 common.js）。
 * 準時回答、回答 null 或出錯都不會呼叫 onLate。
 *
 * @param {number} [timeout] 逾時毫秒數
 * @param {{onLate?: (state: {transOpen: "true"|"false", transOnly?: "true"|"false", patch?: Object}) => void}} [options]
 * @returns {Promise<{transOpen: "true"|"false", transOnly?: "true"|"false", patch?: Object}|null>}
 */
export const queryTopFrameState = async (
  timeout = TOP_FRAME_STATE_TIMEOUT,
  { onLate } = {}
) => {
  let timer;
  try {
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), timeout);
    });
    // sendBgMsg 可能同步丟錯，包進 async 函式才會變成被拒絕的 Promise
    const pending = (async () => sendBgMsg(MSG_TRANS_TOP_STATE))();
    const state = await Promise.race([pending, timeoutPromise]);
    if (state !== TIMED_OUT) {
      return pickTopFrameState(state);
    }

    if (typeof onLate === "function") {
      pending
        .then((late) => {
          const lateState = pickTopFrameState(late);
          if (lateState) {
            onLate(lateState);
          }
        })
        .catch((err) => kissLog("late top frame state", err));
    }
    return null;
  } catch (err) {
    kissLog("query top frame state", err);
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * 依頂層 frame 的狀態覆寫規則的 transOpen；狀態無效時原樣回傳（不變更傳入的規則）。
 * transOnly 有效時（不論頂層是否在翻譯）也一起覆寫 transOnly：
 * 與頂層在關閉狀態下按「僅顯示譯文」一樣，是在 Translator 啟動前就把規則的 transOnly 設好。
 * 讀者在頂層改過的規則欄位（state.patch）蓋在 iframe 自己比對到的規則上；
 * 翻譯服務只有這個 frame 的設定裡找得到時才蓋（見 pickUsableFramePatch）。
 * @param {Object|undefined} rule iframe 自己比對到的規則
 * @param {unknown} state queryTopFrameState 的結果
 * @param {{transApis?: Array<Object>}} [setting] 這個 frame 讀到的設定，用來確認翻譯服務存在
 * @returns {Object|undefined} 新的規則物件，或原本的規則
 */
export const applyTopFrameState = (rule, state, setting) => {
  const topState = pickTopFrameState(state);
  if (!rule || !topState) {
    return rule;
  }
  const { transOpen, transOnly, patch } = topState;
  const next = { ...rule, ...pickUsableFramePatch(patch, setting), transOpen };
  if (transOnly) {
    next.transOnly = transOnly;
  }
  return next;
};
