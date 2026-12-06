/**
 * @file fetch.js
 * @description 网络请求兼容入口。对外保留历史使用的 fetchData、fetchStream、fetchPatcher 等函数名，
 * 内部只负责组合缓存、并发池、普通请求适配和流式请求适配，避免调用方感知本次分层重构。
 */

import { getFetchPool, noteRateLimit } from "./pool";
import { getHttpCachePolyfill } from "./cache";
import { createAsyncQueue } from "./stream";
import {
  fetchGM,
  fetchPatcher,
  fetchHandle,
  fnPolyfill,
  mergeAbortSignals,
} from "./request";
import { fetchStreamNative, requestStream } from "./requestStream";

export { fetchGM, fetchPatcher, fetchHandle, fnPolyfill, fetchStreamNative };

/**
 * 发起普通网络请求，并按调用方配置应用缓存与并发池。
 *
 * @param {string} input 请求 URL。
 * @param {Object} init Fetch 初始化参数。
 * @param {Object} [options={}] 请求选项。
 * @param {boolean} [options.useCache] 是否读取本地 HTTP 缓存。
 * @param {boolean} [options.usePool] 是否进入全局请求池。
 * @param {number} [options.fetchInterval] 请求池启动间隔。
 * @param {number} [options.fetchLimit] 请求池并发限制。
 * @param {AbortSignal} [options.signal] 外部取消信号，会传递到底层 fetch。
 * @param {boolean} [options.retryOnTimeout=true] 逾時後請求池要不要重試；AI 服務傳 false
 *   （只在 usePool 時有作用，不會傳到底層請求）。
 * @returns {Promise<*>} 解析后的完整响应数据。
 */
export const fetchData = async (
  input,
  init,
  { useCache, usePool, fetchInterval, fetchLimit, retryOnTimeout, ...opts } = {}
) => {
  if (!input?.trim()) {
    throw new Error("URL is empty");
  }

  if (useCache) {
    const resCache = await getHttpCachePolyfill(input, init);
    if (resCache) {
      return resCache;
    }
  }

  if (usePool) {
    const fetchPool = getFetchPool(fetchInterval, fetchLimit);
    return fetchPool.push(
      fnPolyfill,
      { fn: fetchHandle, input, init, opts },
      { retryOnTimeout }
    );
  }

  return fnPolyfill({ fn: fetchHandle, input, init, opts });
};

/**
 * 发起 SSE 流式网络请求，并按调用方配置应用缓存与并发池。
 *
 * @param {string} input 请求 URL。
 * @param {Object} init Fetch 初始化参数。
 * @param {Object} [options={}] 请求选项。
 * @param {boolean} [options.useCache] 是否读取本地 HTTP 缓存。
 * @param {boolean} [options.usePool] 是否进入全局请求池。
 * @param {number} [options.fetchInterval] 请求池启动间隔。
 * @param {number} [options.fetchLimit] 请求池并发限制。
 * @param {AbortSignal} [options.signal] 外部取消信号，会传递到流式读取链路。
 * @yields {string} SSE data 字段内容。
 */
export async function* fetchStream(
  input,
  init,
  { useCache, usePool, fetchInterval, fetchLimit, ...opts } = {}
) {
  if (!input?.trim()) {
    throw new Error("URL is empty");
  }

  if (useCache) {
    const resCache = await getHttpCachePolyfill(input, init);
    if (resCache) {
      yield resCache;
      return;
    }
  }

  if (usePool) {
    const fetchPool = getFetchPool(fetchInterval, fetchLimit);
    const asyncQueue = createAsyncQueue();
    const streamController = new AbortController();
    const streamOpts = {
      ...opts,
      signal: mergeAbortSignals([opts.signal, streamController.signal]),
    };

    const streamPromise = fetchPool
      .push(async () => {
        try {
          for await (const chunk of requestStream(input, init, streamOpts)) {
            asyncQueue.push(chunk);
          }
          asyncQueue.finish();
        } catch (e) {
          // 串流任務自己接住錯誤，請求池看不到串流的限流（429）；先讓請求池冷卻，
          // 上層改用非串流重送時才會等冷卻結束，而不是馬上又打一次
          noteRateLimit(e);
          asyncQueue.error(e);
        }
        return null;
      })
      .catch((e) => {
        // 請求池在這個串流任務開始前就被清空（clear）時，任務根本不會執行；
        // 要直接通知消費端，否則它會一直等下去，這個拒絕也沒人接
        asyncQueue.error(e);
      });

    try {
      yield* asyncQueue.iterate();
    } finally {
      // 消费方提前停止读取时，主动中止池内任务，避免长连接继续占用请求额度。
      streamController.abort();
      await streamPromise.catch(() => {});
    }
    return;
  }

  yield* requestStream(input, init, opts);
}
