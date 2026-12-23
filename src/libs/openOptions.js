/**
 * @file openOptions.js
 * @description 從網頁裡的 Cocogo 介面（面板、翻譯失敗的說明、翻譯框）打開設定頁的某一頁。
 * 內容腳本不能自己開擴充功能的頁面，要請背景頁開；能開哪些頁、可以帶什麼參數見 libs/optionsLink.js。
 */

import { MSG_OPEN_OPTIONS } from "../config";
import { isExt } from "./client";
import { runDetached } from "./extContext";
import { sendBgMsg } from "./msg";
import { buildOptionsPath } from "./optionsLink";

/**
 * 打開設定頁；給了 OPTIONS_PAGE_PATHS 裡的分頁就直接開那一頁。
 * 擴充功能更新後，舊分頁送不出訊息：不丟錯，改由頁面上方提示重新整理（見 libs/extContext.js 的 runDetached）。
 * 油猴腳本沒有背景頁，直接開網頁版的設定頁。
 * 🔒 呼叫端要先確認是使用者真的點了按鈕（libs/trustedEvent.js 的 isTrustedEvent）。
 *
 * @param {{path?: string, apiSlug?: string, focus?: string}} [target]
 */
export const openOptions = (target) => {
  if (isExt) {
    runDetached(() => sendBgMsg(MSG_OPEN_OPTIONS, target), { inUse: true });
    return;
  }
  const path = buildOptionsPath(target?.path, target);
  window.open(
    `${process.env.REACT_APP_OPTIONSPAGE}${path ? `#${path}` : ""}`,
    "_blank"
  );
};
