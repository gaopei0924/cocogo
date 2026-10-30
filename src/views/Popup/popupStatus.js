/**
 * @file popupStatus.js
 * @description Popup 的狀態判斷：載入中、可操作、無法使用（以及無法使用的原因）。
 *
 * 純函式、不碰瀏覽器 API，方便單元測試。
 */

import { isInBlacklist } from "../../libs/blacklist";
import { isTranslatableContentType } from "../../libs/documentType";
import { CLIENT_CHROME, CLIENT_EDGE } from "../../config";

export const POPUP_STATUS = {
  LOADING: "loading",
  READY: "ready",
  UNAVAILABLE: "unavailable",
};

export const UNAVAILABLE_REASON = {
  // 瀏覽器內建頁面、擴充功能商店：瀏覽器不允許擴充功能執行
  RESTRICTED: "restricted",
  // 本機檔案，但使用者沒開「允許存取檔案網址」：重新整理也沒用
  FILE_ACCESS: "file_access",
  // 網站在整頁翻譯黑名單裡，內容腳本刻意不啟動
  BLACKLISTED: "blacklisted",
  // JSON、圖片、影音等不是網頁的文件，內容腳本刻意不啟動：重新整理也沒用
  UNSUPPORTED_DOCUMENT: "unsupported_document",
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

// 內容腳本與檔案權限只會出現在這兩種協定
const PROBE_PROTOCOLS = new Set(["http:", "https:", "file:"]);

// 探測不到 document.contentType 時，用副檔名猜「明顯不是網頁」的文件。
// 刻意不列 pdf（內容腳本會開划詞翻譯框）、txt（text/plain 會執行）、
// xml（text/xml 會執行、application/xml 不會，無法只靠副檔名判斷）。
const NON_HTML_EXTENSIONS = new Set([
  "json",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "ico",
  "svg",
  "mp4",
  "webm",
  "mov",
  "m4v",
  "mkv",
  "mp3",
  "m4a",
  "wav",
  "ogg",
  "oga",
  "flac",
  "zip",
  "gz",
  "tgz",
  "7z",
  "rar",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "wasm",
]);
const FILE_EXTENSION = /\.([a-z0-9]+)$/;

// isAllowedFileSchemeAccess 只有 Chromium 會回報真實狀態；
// Firefox 153 以前與 Safari 一律回傳 false，拿來判斷會誤導使用者
const FILE_ACCESS_CLIENTS = new Set([CLIENT_CHROME, CLIENT_EDGE]);

const parseUrl = (url) => {
  if (typeof url !== "string" || !url) {
    return null;
  }
  try {
    return new URL(url);
  } catch (err) {
    return null;
  }
};

/**
 * 判斷是不是擴充功能無法執行的頁面（新分頁、chrome://、擴充功能商店等）。
 *
 * @param {unknown} url 目前分頁的網址
 * @returns {boolean} 無法執行時回傳 true；網址缺漏或無法解析也視為無法執行
 */
export function isRestrictedPageUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed) {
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
 * 網址看起來是不是 JSON、圖片、影音這類「明顯不是網頁」的檔案。
 *
 * @param {unknown} url
 * @returns {boolean}
 */
export function looksLikeNonHtmlDocument(url) {
  const parsed = parseUrl(url);
  const match = parsed?.pathname.toLowerCase().match(FILE_EXTENSION);
  return Boolean(match && NON_HTML_EXTENSIONS.has(match[1]));
}

/**
 * 值不值得注入一小段腳本去讀 document.contentType（只有一般網頁與本機檔案才值得）。
 *
 * @param {unknown} url
 * @returns {boolean}
 */
export function shouldProbeDocument(url) {
  const parsed = parseUrl(url);
  return Boolean(
    parsed && PROBE_PROTOCOLS.has(parsed.protocol) && !isRestrictedPageUrl(url)
  );
}

/**
 * 這個建置能不能信任 extension.isAllowedFileSchemeAccess() 的結果。
 *
 * @param {string} [client] REACT_APP_CLIENT
 * @returns {boolean}
 */
export function canCheckFileAccess(client) {
  return FILE_ACCESS_CLIENTS.has(client);
}

/**
 * 受限頁面要不要補一句「本機檔案要開權限」：
 * Chrome 沒開檔案權限時連 file:// 的網址都不給，看起來跟 chrome:// 一樣是空的，
 * 只能把兩種可能都說清楚。
 *
 * @param {Object} params
 * @param {unknown} [params.url]
 * @param {boolean} [params.fileAccessAllowed] 不知道時為 undefined
 * @returns {boolean}
 */
export function needsFileAccessHint({ url, fileAccessAllowed } = {}) {
  return fileAccessAllowed === false && !parseUrl(url);
}

/**
 * Popup 無法顯示本頁設定時，判斷要給使用者看哪一種說明。
 * 只有在「重新整理真的有用」時才回傳 NOT_READY。
 *
 * @param {Object} params
 * @param {string} [params.url] 目前分頁的網址
 * @param {string} [params.blacklist] 整頁翻譯的黑名單設定
 * @param {string} [params.contentType] 探測到的 document.contentType；探測不到時為 undefined
 * @param {boolean} [params.fileAccessAllowed] 是否允許存取檔案網址；不知道時為 undefined
 * @returns {string} UNAVAILABLE_REASON 其中一個值
 */
export function getUnavailableReason({
  url,
  blacklist = "",
  contentType,
  fileAccessAllowed,
} = {}) {
  if (isRestrictedPageUrl(url)) {
    return UNAVAILABLE_REASON.RESTRICTED;
  }
  if (parseUrl(url).protocol === "file:" && fileAccessAllowed === false) {
    return UNAVAILABLE_REASON.FILE_ACCESS;
  }
  if (blacklist && isInBlacklist(url, blacklist)) {
    return UNAVAILABLE_REASON.BLACKLISTED;
  }
  const unsupported =
    typeof contentType === "string"
      ? !isTranslatableContentType(contentType)
      : looksLikeNonHtmlDocument(url);
  if (unsupported) {
    return UNAVAILABLE_REASON.UNSUPPORTED_DOCUMENT;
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
