/**
 * @file blacklistEdit.js
 * @description Popup 編輯整頁翻譯黑名單的共用函式：加入、移出、以及「移出前要不要先問」。
 *
 * 純函式、不改動傳入的值；Popup 兩處（可操作狀態與無法使用狀態）都走這裡，
 * 存回去的格式才會一致。
 */

import { isMatch } from "../../libs/utils";
import { getDomainOptions } from "../../libs/url";

const BLACKLIST_SEPARATOR = /\n|,/;
// 與預設黑名單（config/setting.js 的 DEFAULT_BLACKLIST.join）同格式
export const BLACKLIST_JOINER = ",\n";
const URL_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;

/**
 * 把黑名單字串拆成項目陣列（去空白、去空項）。
 *
 * @param {unknown} value 逗號或換行分隔的黑名單
 * @returns {string[]}
 */
export function splitBlacklist(value) {
  return (typeof value === "string" ? value : "")
    .split(BLACKLIST_SEPARATOR)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * @param {string[]} entries
 * @returns {string}
 */
export function joinBlacklist(entries) {
  return entries.join(BLACKLIST_JOINER);
}

/**
 * 黑名單裡是否有「一模一樣」的這一筆（不是萬用字元比對）。
 *
 * @param {unknown} value
 * @param {string} entry
 * @returns {boolean}
 */
export function hasBlacklistEntry(value, entry) {
  return Boolean(entry) && splitBlacklist(value).includes(entry);
}

/**
 * 加入一筆；已經有了就不重複加。
 *
 * @param {unknown} value
 * @param {string} entry
 * @returns {string} 新的黑名單字串
 */
export function appendBlacklistEntry(value, entry) {
  const entries = splitBlacklist(value);
  if (!entry || entries.includes(entry)) {
    return joinBlacklist(entries);
  }
  return joinBlacklist([...entries, entry]);
}

/**
 * 只移除指定的那幾筆（完全相同才移除）。
 *
 * @param {unknown} value
 * @param {string[]} toRemove
 * @returns {string} 新的黑名單字串
 */
export function removeBlacklistEntries(value, toRemove) {
  const removing = new Set(toRemove);
  return joinBlacklist(
    splitBlacklist(value).filter((entry) => !removing.has(entry))
  );
}

/**
 * 黑名單項目寫的是哪個主機；含萬用字元或解析不了就回傳 null。
 */
function getEntryHost(entry) {
  if (entry.includes("*")) {
    return null;
  }
  const candidate = URL_SCHEME.test(entry) ? entry : `http://${entry}`;
  try {
    return new URL(candidate).hostname || null;
  } catch (err) {
    return null;
  }
}

function getPageHost(href) {
  try {
    return new URL(href).hostname;
  } catch (err) {
    return "";
  }
}

/**
 * 找出黑名單裡擋到這個網址的項目，分成兩類：
 * - siteEntries：只針對這個網站（同一個主機，或本機檔案的完整路徑），可以直接移除；
 * - sharedEntries：萬用字元或上層網域，移除後其他網站也會恢復翻譯，要先問使用者。
 *
 * @param {unknown} value 黑名單字串
 * @param {string} href 目前分頁的網址
 * @returns {{ siteEntries: string[], sharedEntries: string[] }}
 */
export function planBlacklistRemoval(value, href = "") {
  const pageHost = getPageHost(href);
  const [ownOption] = getDomainOptions(href);
  const matched = splitBlacklist(value).filter((entry) => isMatch(href, entry));

  const isSiteEntry = (entry) =>
    entry === ownOption || (Boolean(pageHost) && getEntryHost(entry) === pageHost);

  return {
    siteEntries: matched.filter(isSiteEntry),
    sharedEntries: matched.filter((entry) => !isSiteEntry(entry)),
  };
}
