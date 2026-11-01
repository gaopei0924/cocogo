/**
 * @file innerChannel.js
 * @description 內容腳本內部的指令通道：翻譯管理器、Popup 管理器 → 劃詞翻譯框、頁面內 Popup 面板。
 *
 * 🔒 以前用 document 上名為 cocogo_inner 的 CustomEvent 傳遞，但網頁腳本也能在 document 上
 * 派送同名事件，讓擴充功能打開劃詞翻譯框、翻譯任意文字並用掉使用者的額度。
 * 發送端（translatorManager、popupManager）與接收端（useTranboxShortcuts、views/Action）
 * 都打包在同一份內容腳本裡（油猴版則是同一份 userscript），所以改用模組內的訂閱清單：
 * 網頁拿不到這個模組的變數，也就無法偽造指令。
 *
 * 以前另有公開事件 cocogo_translator 能讓網頁送 open_tranbox 並夾帶任意文字，已一併移除；
 * 現在帶文字的 open_tranbox 只會來自背景頁（右鍵選單、快捷鍵），見 translatorManager.js。
 */
import { kissLog } from "./log";

// 目前的訂閱者；每次增減都換成新陣列，發送途中有人退訂也不會影響這一輪
let listeners = [];

/**
 * 訂閱內部指令。
 * @param {(message: {action: string, args?: unknown}) => void} listener
 * @returns {() => void} 退訂函式，重複呼叫無妨
 */
export function subscribeInnerAction(listener) {
  if (typeof listener !== "function") {
    throw new TypeError("Inner action listener must be a function.");
  }
  listeners = [...listeners, listener];
  return () => {
    listeners = listeners.filter((item) => item !== listener);
  };
}

/**
 * 同步發送內部指令給所有訂閱者（與 dispatchEvent 一樣是同步的）。
 * 某個訂閱者出錯時記錄下來，不影響其他訂閱者。
 * @param {{action: string, args?: unknown}} message
 */
export function publishInnerAction(message) {
  listeners.forEach((listener) => {
    try {
      listener(message);
    } catch (err) {
      kissLog("inner action listener", err);
    }
  });
}
