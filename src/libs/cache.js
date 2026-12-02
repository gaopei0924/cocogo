/**
 * @file cache.js
 * @description 本地缓存管理模块。使用浏览器的 CacheStorage 缓存翻译接口响应结果，提供高效的 POST 请求虚拟化 GET 转换技术，以及 Content 到 Background 的中转 Polyfill。
 */

import {
  CACHE_NAME,
  DEFAULT_CACHE_TIMEOUT,
  MSG_CLEAR_CACHES,
  MSG_GET_HTTPCACHE,
  MSG_PUT_HTTPCACHE,
} from "../config";
import { kissLog } from "./log";
import { isExt } from "./client";
import { isBg } from "./browser";
import { sendBgMsg } from "./msg";
import { parseResponse } from "./response";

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
    await caches.delete(CACHE_NAME);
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
// 設定頁寫的「預設快取 7 天」要自己判斷：讀到過期的就刪掉，背景頁啟動時再整批清一次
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
    const cache = await caches.open(CACHE_NAME);
    const response = await cache.match(request);
    if (response) {
      if (isCacheEntryExpired(response)) {
        await cache.delete(request);
        return null;
      }
      const res = await parseResponse(response, expect);
      return res;
    }
  } catch (err) {
    kissLog("get cache", err);
  }
  return null;
};

/**
 * 把過期的快取整批刪掉（背景頁啟動與更新時呼叫）。沒人再讀的舊譯文與網頁原文也不會一直留在電腦裡。
 * 快取不存在時不會建立它。
 *
 * @param {Object} [options]
 * @param {number} [options.now] 現在的時間（毫秒）
 * @param {number} [options.maxAge] 有效期（秒）
 * @returns {Promise<number>} 刪掉幾筆
 */
export const pruneExpiredHttpCache = async ({
  now = Date.now(),
  maxAge = DEFAULT_CACHE_TIMEOUT,
} = {}) => {
  try {
    if (!(await caches.has(CACHE_NAME))) {
      return 0;
    }
    const cache = await caches.open(CACHE_NAME);
    let removed = 0;
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      if (!response || isCacheEntryExpired(response, { now, maxAge })) {
        await cache.delete(request);
        removed += 1;
      }
    }
    return removed;
  } catch (err) {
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
  maxAge = DEFAULT_CACHE_TIMEOUT, // todo: 从设置里面读取最大缓存时间
}) => {
  try {
    const req = await newCacheReq(input, init);
    const cache = await caches.open(CACHE_NAME);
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
    kissLog("put cache", err);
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
