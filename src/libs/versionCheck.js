/**
 * @file versionCheck.js
 * @description 設定頁「有新版本」提示用的版本檢查：讀取遠端版本檔、驗證內容、比較新舊，
 * 以及判斷這份 Cocogo 會不會自己更新（會的話不提示）。
 */

import { kissLog } from "./log";

// 版本檔只該是「2.0.28」這樣的版本號；最長 32 個字元、最多四段數字
const MAX_VERSION_LENGTH = 32;
const VERSION_PATTERN = /^\d+(\.\d+){0,3}$/;

/**
 * 從版本檔內容取出版本號。
 * 🔒 遠端內容不可信（404 頁面、整頁 HTML 都可能回來），不是單純版本號就丟掉，不放進畫面。
 *
 * @param {string} text 版本檔的原始內容
 * @returns {string|null} 去掉前後空白的版本號；不合格時回傳 null
 */
export function parseVersionText(text) {
  if (typeof text !== "string") return null;
  const version = text.trim();
  if (version.length > MAX_VERSION_LENGTH) return null;
  return VERSION_PATTERN.test(version) ? version : null;
}

/**
 * 遠端版本是否比本機新。逐段以數字比較，段數不足的當成 0（2 等於 2.0.0）。
 *
 * @param {string} remote 遠端版本號
 * @param {string} local 目前安裝的版本號
 * @returns {boolean} 只有遠端確實比較新才回傳 true；任一邊不是版本號時回傳 false
 */
export function isNewerVersion(remote, local) {
  const remoteVersion = parseVersionText(remote);
  const localVersion = parseVersionText(local);
  if (!remoteVersion || !localVersion) return false;

  const remoteParts = remoteVersion.split(".").map(Number);
  const localParts = localVersion.split(".").map(Number);
  const length = Math.max(remoteParts.length, localParts.length);
  for (let i = 0; i < length; i++) {
    const r = remoteParts[i] || 0;
    const l = localParts[i] || 0;
    if (r !== l) return r > l;
  }
  return false;
}

/**
 * 這份 Cocogo 會不會自己更新。從商店（或管理政策）安裝的會由 Chrome 自動更新，
 * 不必提示「請手動下載更新」，也不用去讀版本檔；只有未封裝載入的（開發人員模式，
 * installType 是 development）要靠提示。商店版本常常比版本檔舊（新版本先給未封裝的電腦、
 * 之後才送審），提示了也沒有地方可以更新。
 * chrome.management.getSelf 不需要 management 權限。讀不到安裝方式（網頁版設定頁沒有這個 API、
 * 呼叫出錯）時回傳 false，照舊提示。
 *
 * @param {Object} [management] 測試用的 chrome.management 替身
 * @returns {Promise<boolean>} 會自己更新時回傳 true
 */
export async function updatesItself(
  management = globalThis.chrome?.management
) {
  if (typeof management?.getSelf !== "function") return false;

  try {
    const self = await management.getSelf();
    const installType = self?.installType;
    return typeof installType === "string" && installType !== "development";
  } catch (err) {
    kissLog(`install type check failed: ${err?.message || err}`);
    return false;
  }
}

/**
 * 讀取遠端版本檔。網址留空就不檢查；任何失敗都只記到 kissLog 並回傳 null，不會丟錯。
 *
 * @param {string} url 版本檔網址（.env 的 REACT_APP_VERSION_URL）
 * @param {Function} [fetchImpl] 測試用的 fetch 替身
 * @returns {Promise<string|null>} 遠端版本號；沒有或讀取失敗時回傳 null
 */
export async function fetchLatestVersion(url, fetchImpl = globalThis.fetch) {
  if (!url) return null;

  try {
    // 加上時間戳避開瀏覽器與 GitHub Pages CDN 的快取
    const separator = url.includes("?") ? "&" : "?";
    // 🔒 不附 Cookie，理由見 request.js 的 fetchPatcher
    const res = await fetchImpl(`${url}${separator}t=${Date.now()}`, {
      credentials: "omit",
    });
    if (!res.ok) {
      kissLog(`version check failed: HTTP ${res.status}`);
      return null;
    }

    const version = parseVersionText(await res.text());
    if (!version) {
      // 不把回應內容寫進記錄，可能是一整頁 HTML
      kissLog("version check failed: the version file is not a version number");
      return null;
    }
    return version;
  } catch (err) {
    kissLog(`version check failed: ${err?.message || err}`);
    return null;
  }
}
