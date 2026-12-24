/**
 * @file requestStream.js
 * @description 流式网络请求的跨环境适配层。负责 native fetch stream、油猴 stream、
 * WebExtension Port 代理，以及 SSE 数据帧的增量解包与取消传播。
 */

import browser from "webextension-polyfill";
import { isExt, isGm } from "./client";
import { isBg } from "./browser";
import { PORT_STREAM_FETCH } from "../config";
import { createSSEParser, createAsyncQueue } from "./stream";
import { collectRequestSecrets, createHttpError } from "./httpError";
import { CONTEXT_INVALIDATED_MESSAGE, isExtContextLost } from "./extContext";
import {
  mergeAbortSignals,
  normalizeHttpTimeout,
  resolveHttpTimeout,
} from "./request";

/**
 * 油猴环境下的 SSE 流式请求。
 *
 * @param {string} input 请求 URL。
 * @param {Object} [init] 请求初始化参数。
 * @param {string} [init.method="GET"] HTTP 方法。
 * @param {Object} [init.headers] 请求头。
 * @param {*} [init.body] 请求体。
 * @param {number} [init.timeout] 超时时间。
 * @param {AbortSignal} [init.signal] 外部取消信号。
 * @returns {AsyncGenerator<string>} 逐条产出 SSE data 字段。
 */
async function* fetchStreamGM(
  input,
  { method = "GET", headers, body, timeout, signal } = {}
) {
  const asyncQueue = createAsyncQueue();
  let parseSSE = createSSEParser();
  let readerStarted = false;
  let readerFallbackError = null;
  let pushedChunk = false;
  let lastResponseTextLength = 0;
  let settled = false;
  let responseTextEncoding = "unknown";
  let pendingResponseText = "";
  const responseTextDecoder = new TextDecoder();

  const finish = () => {
    if (settled) return;
    settled = true;
    asyncQueue.finish();
  };

  const fail = (error) => {
    if (settled) return;
    settled = true;
    asyncQueue.error(error);
  };

  const isXrayTypedArrayError = (error) =>
    String(error?.message || error).includes(
      "Accessing TypedArray data over Xrays"
    );

  const getResponseText = (event = {}) => {
    if (typeof event.responseText === "string") return event.responseText;
    if (typeof event.response?.responseText === "string") {
      return event.response.responseText;
    }
    if (typeof event.response === "string") return event.response;
    return "";
  };

  const pushSSEText = (text) => {
    for (const data of parseSSE(text)) {
      pushedChunk = true;
      asyncQueue.push(data);
    }
  };

  const hasWideChar = (text) => {
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) > 0xff) return true;
    }
    return false;
  };
  const hasHighByte = (text) => /[\u0080-\u00ff]/.test(text);
  const looksLikeUtf8ByteString = (text) =>
    /[\u00c2-\u00f4][\u0080-\u00bf]/.test(text);

  const decodeBinaryString = (text, options) => {
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) {
      bytes[i] = text.charCodeAt(i) & 0xff;
    }
    return responseTextDecoder.decode(bytes, options);
  };

  const pushDecodedResponseText = (text, isFinal = false) => {
    if (!text && !isFinal) return;

    if (responseTextEncoding === "utf8-bytes") {
      pushSSEText(decodeBinaryString(text, { stream: !isFinal }));
      return;
    }

    pendingResponseText += text;
    if (responseTextEncoding === "unknown") {
      if (hasWideChar(pendingResponseText)) {
        responseTextEncoding = "text";
      } else if (looksLikeUtf8ByteString(pendingResponseText)) {
        responseTextEncoding = "utf8-bytes";
      } else if (hasHighByte(pendingResponseText) && !isFinal) {
        return;
      } else {
        responseTextEncoding = "text";
      }
    }

    if (responseTextEncoding === "utf8-bytes") {
      pushSSEText(
        decodeBinaryString(pendingResponseText, { stream: !isFinal })
      );
    } else {
      pushSSEText(pendingResponseText);
    }
    pendingResponseText = "";
  };

  const pushResponseTextDelta = (event, isFinal = false) => {
    if (readerStarted || settled) return;

    const responseText = getResponseText(event);
    if (responseText.length <= lastResponseTextLength) {
      pushDecodedResponseText("", isFinal);
      return;
    }

    const delta = responseText.slice(lastResponseTextLength);
    lastResponseTextLength = responseText.length;
    pushDecodedResponseText(delta, isFinal);
  };

  const gmRequest = window.KISS_GM?.xmlHttpRequest || GM.xmlHttpRequest;
  const requestHandle = gmRequest({
    method,
    url: input,
    headers,
    data: body,
    anonymous: true,
    timeout,
    responseType: "stream",
    onloadstart: async ({ response } = {}) => {
      if (!response?.getReader) {
        return;
      }

      readerStarted = true;
      let reader;
      try {
        reader = response.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const { done: readerDone, value } = await reader.read();
          if (readerDone) break;
          for (const data of parseSSE(
            decoder.decode(value, { stream: true })
          )) {
            pushedChunk = true;
            asyncQueue.push(data);
          }
        }
      } catch (e) {
        if (!pushedChunk && isXrayTypedArrayError(e)) {
          readerStarted = false;
          readerFallbackError = e;
          parseSSE = createSSEParser();
          try {
            await reader?.cancel?.();
          } catch {
            // The broken cross-realm reader may also reject cancellation.
          }
          return;
        }
        fail(e);
        return;
      }
      finish();
    },
    onprogress: (event) => pushResponseTextDelta(event),
    onload: (event) => {
      if (readerStarted || settled) return;

      pushResponseTextDelta(event, true);
      if (!pushedChunk) {
        fail(
          readerFallbackError ||
            new Error("GM stream response is not readable.")
        );
        return;
      }
      finish();
    },
    onerror: (e) => fail(e),
    onabort: () =>
      fail(new DOMException("The operation was aborted.", "AbortError")),
    ontimeout: () => fail(new Error("GM stream request timeout")),
  });

  const abortBySignal = () => requestHandle?.abort?.();
  if (signal?.aborted) abortBySignal();
  signal?.addEventListener?.("abort", abortBySignal, { once: true });

  try {
    yield* asyncQueue.iterate();
  } finally {
    signal?.removeEventListener?.("abort", abortBySignal);
    requestHandle?.abort?.();
  }
}

/**
 * 浏览器原生 fetch 的 SSE 流式请求。
 *
 * 逾時是「閒置逾時」：超過 timeout 沒收到任何資料才中止，而不是限制整段回應的總時長。
 * 長批次的 AI 回應可能要串流好幾十秒，只要資料（含 SSE 的保活註解）持續進來就不該被切斷。
 * 計時器在 fetch() 之前就開始算，所以等第一個位元組的時間一樣有上限；
 * 每次讀到資料後重新計時，把資料交給呼叫端處理的時間不算在內。
 * 逾時以 TimeoutError 結束（不是 AbortError），background 才會把它當成錯誤轉給網頁。
 *
 * @param {string} input 请求 URL。
 * @param {Object} [init={}] Fetch 初始化参数。
 * @param {Object|number} [opts] 请求选项；兼容旧调用传入 timeout number。
 * @param {number} [opts.httpTimeout] 閒置逾時時間。
 * @param {AbortSignal} [opts.signal] 外部取消信号。
 * @returns {AsyncGenerator<string>} 逐条产出 SSE data 字段。
 */
export async function* fetchStreamNative(input, init = {}, opts = {}) {
  const options = typeof opts === "number" ? { httpTimeout: opts } : opts || {};
  const timeout = normalizeHttpTimeout(options.httpTimeout);
  const idleController = new AbortController();
  let idleTimer = null;
  let idleError = null;
  const stopIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = null;
  };
  const startIdleTimer = () => {
    stopIdleTimer();
    idleTimer = setTimeout(() => {
      idleError = new DOMException("Stream idle timeout", "TimeoutError");
      idleController.abort(idleError);
    }, timeout);
  };
  const signal = mergeAbortSignals([
    init.signal,
    options.signal,
    idleController.signal,
  ]);

  let reader;
  startIdleTimer();
  try {
    // 🔒 不附 Cookie、也不存對方給的 Cookie，理由見 request.js 的 fetchPatcher
    const response = await fetch(input, {
      ...init,
      signal,
      credentials: "omit",
    });

    if (!response.ok) {
      // 讀出回應內容，上層才分辨得出「模型已停用」這類可處理的錯誤；
      // 同時遮掉請求帶的金鑰，避免經由錯誤訊息流到網頁 DOM
      throw await createHttpError(response, {
        secrets: collectRequestSecrets({ input, init }),
      });
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parseSSE = createSSEParser();

    while (true) {
      startIdleTimer();
      const { done, value } = await reader.read();
      stopIdleTimer();
      if (done) break;

      for (const data of parseSSE(decoder.decode(value, { stream: true }))) {
        yield data;
      }
    }
  } catch (error) {
    // 閒置逾時中止後，fetch 或 reader 丟出的可能只是一般的 AbortError，統一換成 TimeoutError
    if (idleError && (error === idleError || error?.name === "AbortError")) {
      throw idleError;
    }
    throw error;
  } finally {
    stopIdleTimer();
    // 当调用方提前结束 async generator 时，主动释放 reader 锁并推动底层连接关闭。
    try {
      await reader?.cancel?.();
    } catch {
      // 已中止的串流 cancel 也會丟錯，不能蓋掉上面真正的錯誤
    }
  }
}

// background 轉來的錯誤名稱只認得像錯誤型別的字串（TimeoutError、TypeError…）
const PORT_ERROR_NAME_RE = /^[A-Za-z]*(?:Error|Exception)$/;

/**
 * 把 background 經由 Port 轉來的串流錯誤還原成 Error，連名稱一起（與 libs/msg.js 的
 * normalizeBgError 同一個用意）。Port 只能傳純資料，不帶名稱的話閒置逾時（TimeoutError）
 * 會變成一般的 Error，上層分不出來，就會改用一般請求把整批重送。
 * 舊版 background 不會帶 name（分頁開著時擴充功能更新），那就維持一般的 Error。
 * AbortError 不還原：取消是前台自己發起的，background 不會轉送，別人給的也不能當成取消。
 *
 * @param {{error?: string, name?: string}} message Port 收到的錯誤訊息
 * @returns {Error} 還原後的錯誤
 */
const restorePortError = ({ error, name } = {}) => {
  const restored = new Error(error);
  if (
    typeof name === "string" &&
    name !== "AbortError" &&
    PORT_ERROR_NAME_RE.test(name)
  ) {
    restored.name = name;
  }
  return restored;
};

/**
 * WebExtension content script 通过 Port 代理发起 SSE 请求。
 *
 * @param {string} input 请求 URL。
 * @param {Object} init Fetch 初始化参数。
 * @param {Object} opts 请求选项。
 * @returns {AsyncGenerator<string>} 逐条产出 background 推送的 SSE data 字段。
 */
async function* fetchStreamViaPort(input, init, opts) {
  const asyncQueue = createAsyncQueue();
  const { signal, ...serializableOpts } = opts || {};

  let port;
  try {
    port = browser.runtime.connect({ name: PORT_STREAM_FETCH });
  } catch (e) {
    throw new Error("Failed to connect to background: " + e.message);
  }
  const disconnectPort = () => {
    try {
      port.disconnect();
    } catch {
      // Port 可能已被对端关闭，重复断开不应覆盖真正的流式请求错误。
    }
  };

  // 串流已經有結果（完成、出錯或被取消）；之後的斷線不能再把它改成錯誤
  let settled = false;

  port.onMessage.addListener((message) => {
    switch (message.type) {
      case "delta":
        asyncQueue.push(message.data);
        break;
      case "done":
        settled = true;
        asyncQueue.finish();
        break;
      case "error":
        settled = true;
        asyncQueue.error(restorePortError(message));
        break;
      default:
        break;
    }
  });

  // 背景的 service worker 被終止、當掉，或擴充功能被重新載入時，Port 會斷開，
  // 而且不一定有 runtime.lastError。沒結果就斷線一律當成錯誤，
  // 否則這批段落會一直轉圈，請求池的名額也永遠還不回來。
  port.onDisconnect.addListener(() => {
    if (settled) return;
    settled = true;
    // runtime 只在這個 try 裡讀一次：失效的執行環境連讀 runtime 或 lastError 都可能丟錯，
    // 這個監聽器一丟錯就不會走到下面的 asyncQueue.error，串流又會永遠等下去
    let runtime;
    let message;
    let lost = false;
    try {
      runtime = browser.runtime;
      message = runtime.lastError?.message;
    } catch {
      lost = true;
    }
    if (!message) {
      message =
        lost || isExtContextLost(runtime)
          ? CONTEXT_INVALIDATED_MESSAGE
          : "Background disconnected before the stream finished";
    }
    asyncQueue.error(new Error(message));
  });

  const abortBySignal = () => {
    settled = true;
    asyncQueue.error(
      new DOMException("The operation was aborted.", "AbortError")
    );
    disconnectPort();
  };

  const alreadyAborted = signal?.aborted;
  if (alreadyAborted) {
    abortBySignal();
  } else {
    signal?.addEventListener?.("abort", abortBySignal, { once: true });
  }

  if (!alreadyAborted) {
    port.postMessage({
      action: "start",
      // AbortSignal 不能可靠穿过 Port 结构化克隆，background 端会为本次连接重新创建控制器。
      args: { input, init, opts: serializableOpts },
    });
  }

  try {
    yield* asyncQueue.iterate();
  } finally {
    signal?.removeEventListener?.("abort", abortBySignal);
    // 前台停止消费流时断开 Port，background 会据此 abort 底层 fetch，避免请求继续空跑。
    disconnectPort();
  }
}

/**
 * 根据当前运行环境选择合适的 SSE 流式请求通道。
 *
 * @param {string} input 请求 URL。
 * @param {Object} init Fetch 初始化参数。
 * @param {Object} opts 请求选项。
 * @returns {AsyncGenerator<string>} 逐条产出 SSE data 字段。
 */
export async function* requestStream(input, init, opts = {}) {
  const httpTimeout = await resolveHttpTimeout(opts);
  opts = {
    ...opts,
    httpTimeout,
  };

  if (isExt && !isBg()) {
    yield* fetchStreamViaPort(input, init, opts);
    return;
  }

  if (isGm) {
    yield* fetchStreamGM(input, {
      ...init,
      timeout: opts.httpTimeout,
      signal: opts.signal,
    });
    return;
  }

  yield* fetchStreamNative(input, init, opts);
}
