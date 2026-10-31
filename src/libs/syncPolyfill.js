/**
 * @file syncPolyfill.js
 * @description 雲端同步的跨環境入口。擴充功能的前台（content script、popup、設定頁）請背景頁代為同步；
 * 油猴與網頁版沒有背景頁，直接在本地呼叫 sync.js。
 *
 * ⚠️ content.js 可達的模組（rules.js、hooks/Storage.js）一律經由這裡同步，不得直接 import sync.js：
 *    sync.js 靜態引用 webdav（約 68 KB），而 content.js 會注入每個網頁的每個 frame。
 *    擴充功能的建置設定不切分 chunk，content script 也載入不了另切的 chunk，動態 import() 幫不上忙。
 */

import { MSG_SYNC_DATA, MSG_SYNC_RULES } from "../config";
import { isExt } from "./client";
import { isBg } from "./browser";
import { sendBgMsg } from "./msg";
import { kissLog } from "./log";

// 只有非擴充功能建置（油猴、網頁版、Safari）才把 sync.js 帶進前台。
// 條件必須直接比對 process.env.REACT_APP_CLIENT 字面值：webpack 只在條件是建置期常數時才會略過 require；
// client.js 的 isExt 是執行期變數，拿它當條件 webpack 仍會把 sync.js 整包打進去。
// 名單須與 config/client.js 的 CLIENT_EXTS 一致，syncPolyfill.test.js 會逐一檢查。
const localSync =
  process.env.REACT_APP_CLIENT === "chrome" ||
  process.env.REACT_APP_CLIENT === "edge" ||
  process.env.REACT_APP_CLIENT === "firefox" ||
  process.env.REACT_APP_CLIENT === "thunderbird"
    ? null
    : require("./sync");

/**
 * 擴充功能裡除了背景頁本身，都請背景頁代為同步（與 cache.js、request.js 的判斷相同）。
 * @returns {boolean}
 */
const shouldAskBackground = () => isExt && !isBg();

/**
 * 取得本地的 sync.js。擴充功能建置沒有把它打包進前台共用模組，背景頁須自行 import sync.js。
 * @returns {Object} sync.js 的匯出
 * @throws {Error} 擴充功能建置中沒有本地 sync.js 時
 */
const getLocalSync = () => {
  if (!localSync) {
    throw new Error(
      "sync.js is not bundled in extension builds; sync from the background page"
    );
  }
  return localSync;
};

/**
 * 同步個人規則。與 sync.js 的 trySyncRules 相同：失敗只記錄，不往外拋。
 * @returns {Promise<void>}
 */
export const trySyncRulesPolyfill = async () => {
  try {
    if (shouldAskBackground()) {
      await sendBgMsg(MSG_SYNC_RULES);
      return;
    }
    await getLocalSync().trySyncRules();
  } catch (err) {
    kissLog("sync user rules", err.message);
  }
};

/**
 * 同步單一設定檔。結果與錯誤都原樣交回呼叫端，與 sync.js 的 syncData 相同。
 * @param {string} key 同步檔名 (如 KV_SETTING_KEY)
 * @param {*} value 本地最新資料
 * @returns {Promise<{value: *, isNew: boolean}|undefined>}
 */
export const syncDataPolyfill = async (key, value) =>
  shouldAskBackground()
    ? sendBgMsg(MSG_SYNC_DATA, { key, value })
    : getLocalSync().syncData(key, value);
