/**
 * @file popupStatus.js
 * @description Popup 的狀態判斷：載入中、可操作、無法使用（以及無法使用的原因）。
 *
 * 純函式、不碰瀏覽器 API，方便單元測試。
 */

import { isInBlacklist } from "../../libs/blacklist";
import { isMatch } from "../../libs/utils";

export const POPUP_STATUS = {
  LOADING: "loading",
  READY: "ready",
  UNAVAILABLE: "unavailable",
};

export const UNAVAILABLE_REASON = {
  // 瀏覽器內建頁面、擴充功能商店：瀏覽器不允許擴充功能執行
  RESTRICTED: "restricted",
  // 網站在整頁翻譯黑名單裡，內容腳本刻意不啟動
  BLACKLISTED: "blacklisted",
  // 一般網頁但聯絡不到內容腳本：通常是安裝或更新擴充功能後還沒重新整理
  NOT_READY: "not_ready",
};

// 擴充功能無法注入的網址協定
const RESTRICTED_PROTOCOLS = new Set([
  "about:",
  "brave:",
  "chrome:",
  "chrome-extension:",
  "chrome-search:",
  "chrome-untrusted:",
  "devtools:",
  "edge:",
  "extension:",
  "moz-extension:",
  "opera:",
  "safari-web-extension:",
  "view-source:",
  "vivaldi:",
]);

// 擴充功能商店：瀏覽器禁止在這些網域執行內容腳本
const RESTRICTED_STORE_PAGES = [
  { host: "chromewebstore.google.com", path: "/" },
  { host: "chrome.google.com", path: "/webstore" },
  { host: "microsoftedge.microsoft.com", path: "/addons" },
  { host: "addons.mozilla.org", path: "/" },
];

const BLACKLIST_SEPARATOR = /\n|,/;
const BLACKLIST_JOINER = ",\n";

/**
 * 判斷是不是擴充功能無法執行的頁面（新分頁、chrome://、擴充功能商店等）。
 *
 * @param {unknown} url 目前分頁的網址
 * @returns {boolean} 無法執行時回傳 true；網址缺漏或無法解析也視為無法執行
 */
export function isRestrictedPageUrl(url) {
  if (typeof url !== "string" || !url) {
    return true;
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    return true;
  }

  if (RESTRICTED_PROTOCOLS.has(parsed.protocol)) {
    return true;
  }

  return RESTRICTED_STORE_PAGES.some(
    ({ host, path }) =>
      parsed.hostname === host && parsed.pathname.startsWith(path)
  );
}

/**
 * Popup 無法顯示本頁設定時，判斷要給使用者看哪一種說明。
 *
 * @param {Object} params
 * @param {string} [params.url] 目前分頁的網址
 * @param {string} [params.blacklist] 整頁翻譯的黑名單設定
 * @returns {string} UNAVAILABLE_REASON 其中一個值
 */
export function getUnavailableReason({ url, blacklist = "" } = {}) {
  if (isRestrictedPageUrl(url)) {
    return UNAVAILABLE_REASON.RESTRICTED;
  }
  if (blacklist && isInBlacklist(url, blacklist)) {
    return UNAVAILABLE_REASON.BLACKLISTED;
  }
  return UNAVAILABLE_REASON.NOT_READY;
}

/**
 * 內容腳本對 MSG_TRANS_GETRULE 的回應是否可用。
 *
 * @param {unknown} res sendTabMsg 的回傳值
 * @returns {boolean} 帶有規則物件時回傳 true
 */
export function isRuleResponse(res) {
  return Boolean(res && !res.error && res.rule);
}

/**
 * 從黑名單移除所有會擋到這個網址的項目，回傳新的黑名單字串（不改動原值）。
 *
 * @param {string} [blacklist] 逗號或換行分隔的黑名單
 * @param {string} href 目前分頁的網址
 * @returns {string} 移除後的黑名單，以「,\n」串接（與預設值同格式）
 */
export function removeMatchingBlacklistEntries(blacklist = "", href = "") {
  return (blacklist || "")
    .split(BLACKLIST_SEPARATOR)
    .map((entry) => entry.trim())
    .filter((entry) => entry && !isMatch(href, entry))
    .join(BLACKLIST_JOINER);
}
