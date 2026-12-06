import { DEFAULT_FETCH_INTERVAL, DEFAULT_FETCH_LIMIT } from "../config";
import { kissLog } from "./log";
import { isQuotaExhausted, parseHttpError } from "./httpError";
import { isContextInvalidatedError } from "./extContext";

// 金鑰錯、權限不足、請求格式錯、模型不存在：再送幾次結果都一樣，只會多花錢、晚兩秒才看到錯誤
// 402（Payment Required）：OpenRouter、DeepSeek 等餘額用完時回這個，儲值前重送幾次都一樣
const NO_RETRY_STATUSES = new Set([400, 401, 402, 403, 404, 422]);

// 🔒 取消是最終決定，不能重試：內容腳本裡 fnPolyfill 會把請求交給背景代發，
// 每次重試都是一筆真的（付費的）API 請求，而呼叫端早就拿到取消、不會再讀結果
const isAbortError = (err) => err?.name === "AbortError";

const createAbortError = (message = "The operation was aborted.") =>
  new DOMException(message, "AbortError");

// 請求逾時（AbortSignal.timeout）。經背景代發時，背景頁先換成同名的 Error（toBgMessageError），
// 前台再由 normalizeBgError 還原名稱（都在 libs/msg.js）
const isTimeoutError = (err) => err?.name === "TimeoutError";

// 閘道逾時：504（Gateway Timeout）、524（Cloudflare 等太久沒有回應）。
// 是服務商前面的代理先放棄，模型多半還在跑、照樣計費，對標明逾時不重試的任務來說跟逾時一樣
const GATEWAY_TIMEOUT_STATUSES = new Set([504, 524]);

// 服務商限流（429）或暫時過載（503；Anthropic 用 529）：要等久一點，而且整個請求池一起等，
// 否則其他排隊的批次照樣連發，限流只會更久
const RATE_LIMIT_STATUSES = new Set([429, 503, 529]);
const RATE_LIMIT_MAX_RETRY = 3; // 限流時多給一次重試
const RATE_LIMIT_BASE_DELAY = 2000; // 沒有 Retry-After 時依序等 2、4、8 秒；最後一次失敗後也只再等 8 秒
const RATE_LIMIT_MIN_DELAY = 1000;
const RATE_LIMIT_MAX_DELAY = 60000;

// OpenAI（與照它格式回錯誤的相容服務）額度用完時也回 429，但等多久都不會恢復（isQuotaExhausted）：
// 當成金鑰錯誤那類，不重試、也不讓整個請求池冷卻，錯誤才會馬上出現

// 重送幾次結果都一樣的 HTTP 錯誤
const isHopelessHttpError = (detail) =>
  NO_RETRY_STATUSES.has(detail?.status) || isQuotaExhausted(detail);

/**
 * 限流錯誤要冷卻多久：照 Retry-After，沒有就指數退避，限制在 1 到 60 秒之間。
 * @param {*} err - 請求層丟出的錯誤
 * @param {number} retry - 這個任務已經重試幾次
 * @returns {number} 冷卻毫秒數；不是限流錯誤時為 0
 */
const getRateLimitDelay = (err, retry) => {
  const detail = parseHttpError(err);
  if (!RATE_LIMIT_STATUSES.has(detail?.status) || isQuotaExhausted(detail)) {
    return 0;
  }
  // 退避的次方以最後一次重試為上限：任務放棄時，請求池不會比最後一段退避等得更久
  const backoffStep = Math.min(retry, RATE_LIMIT_MAX_RETRY - 1);
  const wait =
    detail.retryAfter !== undefined
      ? detail.retryAfter * 1000
      : RATE_LIMIT_BASE_DELAY * 2 ** backoffStep;
  return Math.min(RATE_LIMIT_MAX_DELAY, Math.max(RATE_LIMIT_MIN_DELAY, wait));
};

/**
 * 任务池（TaskPool）
 * 用于控制异步任务（如网络请求）的并发数、最小执行间隔和重试机制，防止请求过于密集被翻译服务封禁。
 */
export class TaskPool {
  #pool = []; // 待执行的任务队列

  #maxRetry = 2; // 最大重试次数
  #retryInterval = 1000; // 发生错误时的重试间隔时间（毫秒）
  #limit; // 最大并发限制数
  #interval; // 任务最小启动时间间隔（毫秒），防止请求过于高频

  #currentConcurrent = 0; // 当前正在执行的任务数
  #lastExecutionTime = 0; // 上一个任务的启动时间戳，用于计算延迟
  #schedulerTimer = null; // 用于调度下一个任务的延迟定时器
  #retrying = new Set(); // 失敗後正在等重試計時器的任務；clear() 要一起取消
  #generation = 0; // 每次 clear() 加一；清空前就在執行的任務失敗時不再重試
  #pausedUntil = 0; // 限流冷卻結束的時間戳；在這之前不啟動任何任務

  /**
   * 构造函数
   * @param {number} interval - 任务最小启动间隔
   * @param {number} limit - 最大并发数
   * @param {number} retryInterval - 失败重试间隔
   */
  constructor(
    interval = DEFAULT_FETCH_INTERVAL,
    limit = DEFAULT_FETCH_LIMIT,
    retryInterval = 1000
  ) {
    this.#interval = interval;
    this.#limit = limit;
    this.#retryInterval = retryInterval;
  }

  /**
   * 调度器
   * 负责从队列中取出任务，并在满足并发限制和时间间隔约束时执行它。
   */
  #scheduleNext() {
    // 如果已经有调度定时器正在等待，则不再重复调度
    if (this.#schedulerTimer) {
      return;
    }

    // 如果当前并发数已达上限，或者队列中已无任务，则无需调度
    if (this.#currentConcurrent >= this.#limit || this.#pool.length === 0) {
      return;
    }

    const now = Date.now();
    const timeSinceLast = now - this.#lastExecutionTime;
    // 计算距离上一次任务启动是否已满足最小间隔，如果不满足则计算所需延迟；限流冷卻期間也要等
    const delay = Math.max(
      0,
      this.#interval - timeSinceLast,
      this.#pausedUntil - now
    );

    this.#schedulerTimer = setTimeout(() => {
      this.#schedulerTimer = null;
      // 排程之後才遇到限流：冷卻還沒結束就先不啟動任務，等冷卻結束再排
      if (Date.now() < this.#pausedUntil) {
        this.#scheduleNext();
        return;
      }
      // 在定时器触发后，重新检查并发限制和队列状态
      if (this.#currentConcurrent < this.#limit && this.#pool.length > 0) {
        const task = this.#pool.shift();
        if (task?.args?.opts?.signal?.aborted) {
          // 🔒 排隊（或等重試）期間就被取消的任務直接結束，不再送出請求
          task.reject(createAbortError());
        } else if (task) {
          this.#lastExecutionTime = Date.now();
          this.#execute(task);
        }
      }

      // 如果队列中还有任务，继续调度下一个
      if (this.#pool.length > 0) {
        this.#scheduleNext();
      }
    }, delay);
  }

  /**
   * 执行单个任务
   * @param {object} task - 任务对象，包含执行函数、参数、Promise的回调和当前重试次数
   */
  async #execute(task) {
    this.#currentConcurrent++;
    const { fn, args } = task;
    const generation = this.#generation;

    try {
      // 执行传入的异步任务函数
      const res = await fn(args);
      task.resolve(res);
    } catch (err) {
      kissLog("task pool", err);
      this.#retryOrReject(task, err, generation);
    } finally {
      // 任务结束，并发数递减，触发下一次调度
      this.#currentConcurrent--;
      this.#scheduleNext();
    }
  }

  /**
   * 決定失敗的任務要不要重試。
   * 取消（AbortError）、執行期間請求池被清空、或重送也不會成功的 HTTP 錯誤（含額度用完的 429），直接拒絕；
   * 任務標明逾時不重試（retryOnTimeout: false，AI 服務用）時，逾時與閘道逾時（504、524）也直接拒絕：
   * 模型在時限內回不完，馬上再送一次多半一樣回不完，每一次卻都照樣計費；
   * 限流錯誤先讓整個請求池冷卻，再依冷卻時間重試（最多 3 次）；
   * 其他錯誤（網路錯誤、逾時、5xx）照舊延遲重試，等待中的任務記在 #retrying，clear() 才找得到。
   * @param {object} task - 任務物件
   * @param {*} err - 這次執行丟出的錯誤
   * @param {number} generation - 任務開始執行時的 clear() 次數
   */
  #retryOrReject(task, err, generation) {
    // 擴充功能已重新載入或更新：這個分頁的請求一定失敗，隔一秒重送兩次只是晚兩秒才收工
    if (isContextInvalidatedError(err)) {
      task.reject(err);
      return;
    }

    const { retry } = task;
    // 不論這個任務還重不重試，限流都要讓整個請求池先冷卻
    const rateLimitDelay = this.noteRateLimit(err, retry);
    const maxRetry = rateLimitDelay ? RATE_LIMIT_MAX_RETRY : this.#maxRetry;
    if (
      isAbortError(err) ||
      generation !== this.#generation ||
      isHopelessHttpError(parseHttpError(err)) ||
      (task.retryOnTimeout === false &&
        (isTimeoutError(err) ||
          GATEWAY_TIMEOUT_STATUSES.has(parseHttpError(err)?.status))) ||
      task.settled ||
      retry >= maxRetry
    ) {
      // 已達重試上限，或不該重試時，直接拒絕
      task.reject(err);
      return;
    }

    this.#retrying.add(task);
    task.retryTimer = setTimeout(() => {
      this.#retrying.delete(task);
      if (task.settled) return;
      // 将重试的任务重新放入队列头部，以保证重试任务优先被执行
      task.retry = retry + 1;
      this.#pool.unshift(task);
      this.#scheduleNext();
    }, rateLimitDelay || this.#retryInterval);
  }

  /**
   * 遇到限流錯誤時，讓整個請求池暫停到冷卻結束：排隊中的任務都要等，不只出錯的那一個。
   * @param {*} err - 請求層丟出的錯誤
   * @param {number} [retry=0] - 這個任務已經重試幾次（決定沒有 Retry-After 時的退避時間）
   * @returns {number} 冷卻毫秒數；不是限流錯誤時為 0
   */
  noteRateLimit(err, retry = 0) {
    const delay = getRateLimitDelay(err, retry);
    if (delay > 0) {
      this.#pausedUntil = Math.max(this.#pausedUntil, Date.now() + delay);
    }
    return delay;
  }

  /**
   * 向任务池中添加一个新任务
   * @param {Function} fn - 要执行的异步函数
   * @param {*} args - 函数的参数
   * @param {object} [options] - 這個任務自己的重試設定；不放在 args 裡，
   *   args 會原樣交給 fn（內容腳本裡還會轉送給背景頁）
   * @param {boolean} [options.retryOnTimeout=true] - 逾時（TimeoutError）或閘道逾時（504、524）後要不要重試
   * @returns {Promise} 返回一个在任务完成后 resolve 的 Promise
   */
  push(fn, args, { retryOnTimeout = true } = {}) {
    return new Promise((resolve, reject) => {
      const task = {
        fn,
        args,
        retry: 0,
        settled: false,
        retryTimer: null,
        retryOnTimeout,
      };
      // 只結算一次：結算時一併取消重試計時器，已結束的任務不會再被排回佇列
      const settle = (callback, value) => {
        if (task.settled) return;
        task.settled = true;
        clearTimeout(task.retryTimer);
        this.#retrying.delete(task);
        callback(value);
      };
      task.resolve = (value) => settle(resolve, value);
      task.reject = (error) => settle(reject, error);
      this.#pool.push(task);
      this.#scheduleNext();
    });
  }

  /**
   * 动态更新任务池的配置参数
   * @param {number} interval - 新的最小任务间隔（毫秒）
   * @param {number} limit - 新的最大并发数
   */
  update(interval, limit) {
    if (interval >= 0) {
      this.#interval = interval;
    }
    if (limit >= 1) {
      this.#limit = limit;
    }

    this.#scheduleNext();
  }

  /**
   * 清空任务池
   * 🔒 排隊中與等重試的任務都要拒絕，並取消重試計時器；否則關掉翻譯（或重新掃描）一秒後，
   * 等重試的請求又會被排回佇列送出（殭屍重試）。用 AbortError 拒絕，呼叫端會當成取消、不顯示錯誤。
   * 清空時正在執行的任務照常結束，但失敗後不再重試。
   * 限流冷卻（#pausedUntil）刻意保留：限流是服務商那端的狀態，不會因為關掉再打開翻譯就解除，
   * 馬上重送只會再吃一次 429；冷卻最多 60 秒。
   */
  clear() {
    this.#generation++;
    // 拒絕佇列中與等重試的所有任務（settle 會順便清掉重試計時器）
    for (const task of [...this.#pool, ...this.#retrying]) {
      task.reject(createAbortError("The task pool was cleared."));
    }

    // 清空任务队列
    this.#pool.length = 0;
    this.#retrying.clear();
    // 取消挂起的调度定时器
    if (this.#schedulerTimer) {
      clearTimeout(this.#schedulerTimer);
      this.#schedulerTimer = null;
    }
  }
}

/**
 * 全局共享的请求池实例
 */
let fetchPool;

/**
 * 获取请求池实例（单例模式）
 * @param {number} [interval] - 任务最小启动间隔
 * @param {number} [limit] - 最大并发数
 * @returns {TaskPool}
 */
export const getFetchPool = (interval, limit) => {
  if (!fetchPool) {
    fetchPool = new TaskPool(
      interval ?? DEFAULT_FETCH_INTERVAL,
      limit ?? DEFAULT_FETCH_LIMIT
    );
  } else if (interval >= 0 && limit >= 1) {
    // 間隔 0 是設定頁允許的值，不能被當成「沒給」而略過更新
    updateFetchPool(interval, limit);
  }
  return fetchPool;
};

/**
 * 更新全局请求池参数
 * @param {number} interval - 最小间隔（毫秒）
 * @param {number} limit - 并发限制数
 */
export const updateFetchPool = (interval, limit) => {
  fetchPool?.update(interval, limit);
};

/**
 * 串流請求遇到限流時，讓全域請求池冷卻。串流任務自己接住錯誤、不經過請求池的重試，
 * 不在這裡記下來的話，上層改用非串流重送時會馬上又打一次。
 * @param {*} err - 請求層丟出的錯誤
 * @returns {number} 冷卻毫秒數；不是限流錯誤或請求池還沒建立時為 0
 */
export const noteRateLimit = (err) => fetchPool?.noteRateLimit(err) ?? 0;

/**
 * 清空全局请求池中的所有任务
 */
export const clearFetchPool = () => {
  fetchPool?.clear();
};
