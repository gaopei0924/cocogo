/**
 * @file cache.js
 * @description 本地缓存管理模块。使用浏览器的 CacheStorage 缓存翻译接口响应结果，提供高效的 POST 请求虚拟化 GET 转换技术，以及 Content 到 Background 的中转 Polyfill。
 */

import {
  CACHE_NAME,
  DEFAULT_CACHE_TIMEOUT,
  MSG_CACHE_USAGE,
  MSG_CLEAR_CACHES,
  MSG_GET_HTTPCACHE,
  MSG_PUT_HTTPCACHE,
} from "../config";
import { kissLog } from "./log";
import { isExt } from "./client";
import { isBg } from "./browser";
import { sendBgMsg } from "./msg";
import { parseResponse } from "./response";
import { getCacheMaxAge } from "./cacheRetention";

// 背景頁記住的 Cache 物件（開啟中的 Promise），每次查快取不必再 caches.open 一次。
// 擴充功能裡只有背景頁直接用 caches（前台都經訊息請背景頁代查），清除快取也在背景頁，
// 刪掉後這裡會重開。油猴與網頁版同一網站的分頁共用一份快取，別的分頁清掉時這裡不知道，照舊每次開
let cacheHandle = null;

/**
 * 開啟翻譯快取。背景頁共用同一個 Cache 物件；開啟失敗不記住，下次重開。
 * @returns {Promise<Cache>}
 */
const openHttpCache = () => {
  if (!(isExt && isBg())) {
    return caches.open(CACHE_NAME);
  }
  if (!cacheHandle) {
    const opening = caches.open(CACHE_NAME);
    cacheHandle = opening;
    opening.catch(() => {
      if (cacheHandle === opening) {
        cacheHandle = null;
      }
    });
  }
  return cacheHandle;
};

/**
 * 丟掉記住的 Cache 物件。快取被刪掉後舊物件指向已刪除的那一份（讀到舊譯文、寫入也會消失），
 * 存取出錯時也丟掉，下次重開。
 */
const resetHttpCacheHandle = () => {
  cacheHandle = null;
};

/**
 * 清除翻译网络请求的本地缓存
 * @returns {Promise<boolean>} 清除成功（或本來就沒有快取）時為 true；失敗時記錄錯誤並回傳 false
 */
export const tryClearCaches = async () => {
  try {
    if (isExt && !isBg()) {
      // 背景頁執行的也是這個函式，回傳值就是它清除的結果
      return (await sendBgMsg(MSG_CLEAR_CACHES)) === true;
    }
    try {
      await caches.delete(CACHE_NAME);
    } finally {
      resetHttpCacheHandle();
    }
    return true;
  } catch (err) {
    kissLog("clean caches", err);
    return false;
  }
};

/**
 * 构造缓存所用的 Request 对象。
 * 由于浏览器原生 CacheStorage (caches) 仅支持拦截/匹配 GET 类型的网络请求，而网页翻译接口大多使用 POST 方法。
 * 本函数通过将 POST 请求的 Body (包含待翻译原文的 JSON 字符串) 拼接在 URL 路径末尾，
 * 并将方法重置为 GET，从而巧妙实现了对 POST 翻译请求的本地缓存与命中。
 *
 * REVIEW:
 * 该转换方案在处理段落切分翻译（通常文本较短，限制在数千字符内）时工作极其良好，是一个非常有想象力的方案。
 * 但需注意：当单次发送的原文极长时，拼接了 Body 后的 URL 长度可能会超出浏览器或 Web 服务器对 URL 长度的限制（如 IE/Chrome 的 2083 字符上限），
 * 导致 Request 对象初始化抛错或匹配失效。
 * 后期若要支持不限制长度的自定义接口，建议将 Body 字符串进行 MD5 或 SHA-256 散列哈希处理，把哈希值拼在 URL 后面作为缓存 Key，
 * 这既能缩短 URL 规避限制，又能保障缓存安全性。
 * @param {string} input
 * @param {Object} init
 * @returns {Promise<Request>} 虚拟转换后的 GET 缓存 Request 对象
 */
const newCacheReq = async (input, init) => {
  let request = new Request(input, init);
  if (request.method !== "GET") {
    const body = await request.text();
    const cacheUrl = new URL(request.url);
    cacheUrl.pathname += body;
    request = new Request(cacheUrl.toString(), { method: "GET" });
  }

  return request;
};

// 寫進快取的時間（毫秒）。Cache Storage 完全不理會 Cache-Control 的 max-age，
// 設定頁選的保留時間（預設 7 天）要自己判斷：讀到過期的就刪掉，背景頁啟動時再整批清一次
export const CACHED_AT_HEADER = "x-cocogo-cached-at";

/**
 * 快取項目是否已經過期。沒有寫入時間的（2026-12 以前的版本寫的）不知道放了多久，也算過期。
 *
 * @param {{headers?: {get: Function}}|null|undefined} response 快取裡的 Response
 * @param {Object} [options]
 * @param {number} [options.now] 現在的時間（毫秒）
 * @param {number} [options.maxAge] 有效期（秒）
 * @returns {boolean}
 */
export const isCacheEntryExpired = (
  response,
  { now = Date.now(), maxAge = DEFAULT_CACHE_TIMEOUT } = {}
) => {
  const cachedAt = Number(response?.headers?.get?.(CACHED_AT_HEADER));
  if (!Number.isFinite(cachedAt) || cachedAt <= 0) {
    return true;
  }
  return now - cachedAt > maxAge * 1000;
};

/**
 * 查询本地 CacheStorage 中是否缓存了该请求的翻译结果；過期的會順手刪掉，回傳 null。
 * @param {string} input
 * @param {Object} init
 * @param {string} [expect] 预期的解析格式 (如 json/text 等)
 * @returns {Promise<*>} 缓存的数据，若无缓存返回 null
 */
export const getHttpCache = async ({ input, init, expect }) => {
  try {
    const request = await newCacheReq(input, init);
    const cache = await openHttpCache();
    const response = await cache.match(request);
    if (response) {
      // 🔒 保留時間由背景頁自己讀設定（見 libs/cacheRetention.js），不看訊息參數
      if (isCacheEntryExpired(response, { maxAge: await getCacheMaxAge() })) {
        await cache.delete(request);
        return null;
      }
      const res = await parseResponse(response, expect);
      return res;
    }
  } catch (err) {
    resetHttpCacheHandle();
    kissLog("get cache", err);
  }
  return null;
};

// 整批清理時一次同時查幾筆：比一筆等一筆快很多，也不會一次把幾千個請求塞給瀏覽器
const PRUNE_CHUNK_SIZE = 50;

/**
 * 把過期的快取整批刪掉（背景頁啟動與更新時呼叫）。沒人再讀的舊譯文與網頁原文也不會一直留在電腦裡。
 * 快取不存在時不會建立它。
 *
 * @param {Object} [options]
 * @param {number} [options.now] 現在的時間（毫秒）
 * @param {number} [options.maxAge] 有效期（秒）；不給就用設定的保留時間
 * @returns {Promise<number>} 刪掉幾筆
 */
export const pruneExpiredHttpCache = async ({
  now = Date.now(),
  maxAge,
} = {}) => {
  try {
    if (!(await caches.has(CACHE_NAME))) {
      return 0;
    }
    if (maxAge === undefined) {
      maxAge = await getCacheMaxAge();
    }
    const cache = await openHttpCache();
    const requests = await cache.keys();
    // 瀏覽器啟動時執行，正是恢復的分頁開始查快取的時候：分批同時處理，早點清完
    const pruneOne = async (request) => {
      const response = await cache.match(request);
      if (!response || isCacheEntryExpired(response, { now, maxAge })) {
        await cache.delete(request);
        return 1;
      }
      return 0;
    };
    let removed = 0;
    for (let i = 0; i < requests.length; i += PRUNE_CHUNK_SIZE) {
      const results = await Promise.all(
        requests.slice(i, i + PRUNE_CHUNK_SIZE).map(pruneOne)
      );
      removed += results.reduce((sum, count) => sum + count, 0);
    }
    return removed;
  } catch (err) {
    resetHttpCacheHandle();
    kissLog("prune cache", err);
    return 0;
  }
};

/**
 * 将成功请求回来的翻译数据及语种缓存写入 CacheStorage 中
 * @param {string} input
 * @param {Object} init
 * @param {Object} data 待缓存的数据
 * @param {number} [maxAge=DEFAULT_CACHE_TIMEOUT] 缓存有效期 (秒)
 */
export const putHttpCache = async ({
  input,
  init,
  data,
  maxAge = DEFAULT_CACHE_TIMEOUT, // 只是標示；實際保留多久在讀取時依設定判斷（見 getHttpCache）
}) => {
  try {
    const req = await newCacheReq(input, init);
    const cache = await openHttpCache();
    const res = new Response(JSON.stringify(data), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        // Cache Storage 不看這個標頭，留著只是標示有效期；過期靠下面的寫入時間判斷
        "Cache-Control": `max-age=${maxAge}`,
        [CACHED_AT_HEADER]: String(Date.now()),
      },
    });
    await cache.put(req, res);
  } catch (err) {
    resetHttpCacheHandle();
    kissLog("put cache", err);
  }
};

/**
 * 翻譯快取目前有幾筆、大約用了多少空間，給設定頁顯示。查不到時回傳 null，不拋錯。
 * 筆數要把快取的 key 全部列出來，快取很大時並不便宜：只在設定頁打開那一區時查，翻譯流程不要呼叫。
 * 大小來自 navigator.storage.estimate()，算的是整個擴充功能（設定、單字本等都在內），
 * 不只這份快取，所以只能當「大約」；瀏覽器不支援時是 null。
 *
 * @returns {Promise<{count: number, bytes: number|null}|null>}
 */
export const tryGetCacheUsage = async () => {
  try {
    if (isExt && !isBg()) {
      // 背景頁執行的也是這個函式
      return (await sendBgMsg(MSG_CACHE_USAGE)) || null;
    }
    let count = 0;
    // 快取不存在時不建立它
    if (await caches.has(CACHE_NAME)) {
      const cache = await openHttpCache();
      count = (await cache.keys()).length;
    }
    let bytes = null;
    try {
      const estimate = await globalThis.navigator?.storage?.estimate?.();
      if (Number.isFinite(estimate?.usage)) {
        bytes = estimate.usage;
      }
    } catch (err) {
      kissLog("storage estimate", err);
    }
    return { count, bytes };
  } catch (err) {
    resetHttpCacheHandle();
    kissLog("cache usage", err);
    return null;
  }
};

/**
 * getHttpCache 的跨环境包装层，若是 Content Script 会交由 Background 查询
 * @param {string} input
 * @param {Object} init
 * @returns {Promise<*>}
 */
export const getHttpCachePolyfill = (input, init) => {
  // 插件前端：发送消息查询
  if (isExt && !isBg()) {
    return sendBgMsg(msgGetCacheName(), { input, init });
  }

  // 油猴/网页/后台端点：直接本地查询
  return getHttpCache({ input, init });
};

/**
 * 辅助获取消息键名函数，防止常量导入死锁
 */
function msgGetCacheName() {
  return MSG_GET_HTTPCACHE;
}

/**
 * putHttpCache 的跨环境包装层，若是 Content Script 会交由 Background 写入
 * @param {string} input
 * @param {Object} init
 * @param {Object} data
 * @returns {Promise<void>}
 */
export const putHttpCachePolyfill = (input, init, data) => {
  // 插件前端：发送消息写入
  if (isExt && !isBg()) {
    return sendBgMsg(MSG_PUT_HTTPCACHE, { input, init, data });
  }

  // 油猴/网页/后台端点：直接本地写入
  return putHttpCache({ input, init, data });
};
