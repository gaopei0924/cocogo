/**
 * @file cacheRetention.js
 * @description 翻譯快取保留多久。平常固定 7 天；擴充功能的背景頁啟動時登記一個「讀設定」的函式
 * （見 background.js），使用者在設定頁選的 7／30／90 天才會生效。油猴與網頁版不登記，維持 7 天。
 *
 * 獨立成一個檔案而不直接在 libs/cache.js 讀設定：libs/storage.js 會間接引用 libs/fetch.js，
 * 而 fetch.js 又引用 cache.js，直接讀會變成循環引用。
 */

import {
  CACHE_DAYS_OPTIONS,
  DEFAULT_CACHE_TIMEOUT,
  cacheDaysToSeconds,
} from "../config";
import { kissLog } from "./log";

// 設定多久重讀一次。背景頁每翻一段就查一次快取，不能每次都讀設定；
// 使用者改了保留時間，最慢一分鐘後生效
export const CACHE_MAX_AGE_REFRESH_MS = 60 * 1000;

// 設定頁能選的最長保留時間（秒）。設定還讀不到的時候用它來判斷過期：
// 過期的快取會被刪掉、刪了救不回來，不知道使用者選幾天時寧可多留，也不要照 7 天誤刪
export const LONGEST_CACHE_TIMEOUT = cacheDaysToSeconds(
  Math.max(...CACHE_DAYS_OPTIONS)
);

let resolveCacheMaxAge = null;

/**
 * 登記「快取保留多久」的讀取函式（背景頁用）；傳入不是函式的值就回到固定 7 天。
 *
 * @param {(() => number|Promise<number>)|null} resolver 回傳秒數
 */
export const setCacheMaxAgeResolver = (resolver) => {
  resolveCacheMaxAge = typeof resolver === "function" ? resolver : null;
};

/**
 * 快取保留多久（秒）。🔒 只問登記的讀取函式，不收呼叫端或訊息帶進來的值：
 * 內容腳本送來的查快取訊息不能決定快取留多久。沒有登記（油猴與網頁版）就是固定 7 天。
 * 登記了卻讀不到或讀到怪值時，用能選的最長時間：快取還是會過期，
 * 但不會在不知道使用者選幾天的時候照 7 天把它刪掉。
 *
 * @returns {Promise<number>}
 */
export const getCacheMaxAge = async () => {
  if (!resolveCacheMaxAge) {
    return DEFAULT_CACHE_TIMEOUT;
  }
  try {
    const maxAge = Number(await resolveCacheMaxAge());
    if (Number.isFinite(maxAge) && maxAge > 0) {
      return maxAge;
    }
  } catch (err) {
    kissLog("cache max age", err);
  }
  return LONGEST_CACHE_TIMEOUT;
};

/**
 * 做一個會記住結果的讀取函式：第一次用到才讀設定，之後每隔一段時間才重讀。
 * 不在背景頁監聽 storage.onChanged：那會讓任何分頁每寫一次設定（懸浮球位置、每個開關）都喚醒背景頁。
 *
 * 讀取失敗時不會把保留時間縮短：沿用上一次讀到的值；這個背景頁啟動後還沒成功讀到過
 * （背景頁閒置約 30 秒就會被關掉，記住的值每次重新啟動都歸零）就用能選的最長時間，
 * 選了 30 或 90 天的人才不會因為一次讀取失敗，放超過 7 天的快取就被刪掉、要重新付費翻譯。
 * 失敗的結果也不記一分鐘，下一次用到就重讀。
 *
 * @param {() => Promise<number>|number} readMaxAge 讀設定並回傳秒數
 * @param {Object} [options]
 * @param {number} [options.refreshMs] 多久重讀一次（毫秒）
 * @returns {() => Promise<number>}
 */
export const createCacheMaxAgeReader = (
  readMaxAge,
  { refreshMs = CACHE_MAX_AGE_REFRESH_MS } = {}
) => {
  let pending = null;
  let readAt = 0;
  let lastGood = null;
  return () => {
    const now = Date.now();
    if (!pending || now - readAt >= refreshMs) {
      readAt = now;
      const reading = Promise.resolve()
        .then(readMaxAge)
        .then((maxAge) => {
          lastGood = maxAge;
          return maxAge;
        })
        .catch((err) => {
          kissLog("read cache max age", err);
          // 同時在等這一次讀取的查詢共用這個結果；之後的查詢重新讀（期間沒有別的讀取開始才清掉）
          if (pending === reading) {
            pending = null;
          }
          return lastGood ?? LONGEST_CACHE_TIMEOUT;
        });
      pending = reading;
    }
    return pending;
  };
};
