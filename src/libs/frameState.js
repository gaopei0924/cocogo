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
 * 🔒 背景頁只回傳 {transOpen, transOnly?}：頂層 frame 回覆的設定物件含 API 金鑰，絕不轉給子 frame
 *    （子 frame 可能是任何網站嵌入的跨源 iframe）。這裡也只取這兩個欄位，而且都必須剛好是
 *    字串 "true" 或 "false"，不信任其他欄位。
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

// 最多等背景頁多久；逾時就沿用 iframe 自己的規則，啟動不會卡住
export const TOP_FRAME_STATE_TIMEOUT = 1000;

// 規則裡的開關值是字串 "true" / "false"（"*" 是繼承全域，比對後不該出現）
const isRuleFlag = (value) => value === "true" || value === "false";

/**
 * 只挑出驗證過的欄位，重新組成狀態物件；transOpen 無效時回傳 null。
 * 🔒 不展開傳入的物件，其他欄位一律不帶。
 * @param {unknown} state
 * @returns {{transOpen: "true"|"false", transOnly?: "true"|"false"}|null}
 */
const pickTopFrameState = (state) => {
  if (!isRuleFlag(state?.transOpen)) {
    return null;
  }
  return isRuleFlag(state.transOnly)
    ? { transOpen: state.transOpen, transOnly: state.transOnly }
    : { transOpen: state.transOpen };
};

/**
 * 請背景頁問同分頁頂層 frame 目前是否在翻譯，以及是否「僅顯示譯文」。
 * 背景頁沒回覆、回覆格式不符、出錯或逾時都回傳 null；transOnly 無效時只回傳 transOpen。
 * @param {number} [timeout] 逾時毫秒數
 * @returns {Promise<{transOpen: "true"|"false", transOnly?: "true"|"false"}|null>}
 */
export const queryTopFrameState = async (timeout = TOP_FRAME_STATE_TIMEOUT) => {
  let timer;
  try {
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), timeout);
    });
    const state = await Promise.race([
      sendBgMsg(MSG_TRANS_TOP_STATE),
      timeoutPromise,
    ]);
    return pickTopFrameState(state);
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
 * @param {Object|undefined} rule iframe 自己比對到的規則
 * @param {unknown} state queryTopFrameState 的結果
 * @returns {Object|undefined} 新的規則物件，或原本的規則
 */
export const applyTopFrameState = (rule, state) => {
  const topState = pickTopFrameState(state);
  if (!rule || !topState) {
    return rule;
  }
  const { transOpen, transOnly } = topState;
  if (transOnly) {
    return { ...rule, transOpen, transOnly };
  }
  return { ...rule, transOpen };
};
