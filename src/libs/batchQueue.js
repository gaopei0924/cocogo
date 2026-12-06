import {
  DEFAULT_BATCH_INTERVAL,
  DEFAULT_BATCH_SIZE,
  DEFAULT_BATCH_LENGTH,
} from "../config";
import { createMissingTranslationError } from "./httpError";

/**
 * 批处理队列工厂函数
 * 支持生成器模式：当 taskFn 是一个异步生成器时，它会 yield {id, result} 逐个异步返回结果；
 * 同时也支持传统的普通 Promise 模式，期待 taskFn 返回一个包含所有结果的数组。
 *
 * @param {Function} taskFn - 执行批处理翻译的函数
 * @param {object} options - 批处理配置项
 * @param {number} [options.batchInterval] - 触发批处理的最大延迟等待时间（毫秒）。
 *   一波任務停止進來超過 QUIET_INTERVAL 毫秒就先送出，不必等滿這段時間。
 * @param {number} [options.batchSize] - 触发批处理的最大任务条数上限
 * @param {number} [options.batchLength] - 整个批次中所有文本内容的最大字符长度上限，防止超长报错
 * @param {number} [options.maxConcurrent] - 最多同時有幾批在等回應，預設 1（一批接一批）。
 *   大於 1 時，前面的批次還沒回來、佇列裡又已經湊滿一批，就先把這一批送出；
 *   沒湊滿的照舊等前面的批次都結束。同時到齊的段落分批方式與請求數都不變；
 *   之後才陸續進來的段落（捲動、翻頁）因為前面回來得早，可能多分成一兩批小的。
 * 任務可以帶 args.isUrgent()（整頁翻譯：段落現在還在畫面上）：要組下一批時，回答是的任務先挑進去，
 * 其餘照進佇列的順序補滿。只改「哪幾筆進下一批」：一批裡面照舊是進佇列的先後（整頁翻譯就是文件順序），
 * 什麼時候送、一批最多幾筆幾個字都不變，也不丟掉任何任務；
 * 沒帶這個判斷的任務（劃詞翻譯框、字幕、字典）照舊完全先進先出。
 * @returns {object} 返回具有 addTask 和 destroy 方法的实例对象
 */
// 同一波段落（整頁翻譯的一次捲動、劃詞翻譯的一段文字）通常在幾毫秒內陸續進佇列，
// 安靜超過這段時間就當作這一波到齊，先送出；batchInterval 只當作最長等待時間。
export const QUIET_INTERVAL = 50;

// 佇列被銷毀（關掉翻譯、重新掃描、凍結）時，還在排隊的任務收到的錯誤訊息。
// 這不是翻譯失敗：呼叫端用 isQueueDestroyedError 認出來，不要當成服務出錯顯示給讀者
export const QUEUE_DESTROYED_MESSAGE = "Queue instance was destroyed.";
export const isQueueDestroyedError = (err) =>
  err?.message === QUEUE_DESTROYED_MESSAGE;

const BatchQueue = (
  taskFn,
  {
    batchInterval = DEFAULT_BATCH_INTERVAL,
    batchSize = DEFAULT_BATCH_SIZE,
    batchLength = DEFAULT_BATCH_LENGTH,
    maxConcurrent = 1,
  } = {}
) => {
  const queue = []; // 存储待处理翻译任务的队列
  let inFlight = 0; // 已經送出、還在等回應的批次數
  const concurrency = Math.max(1, Math.floor(Number(maxConcurrent)) || 1);
  let timer = null; // 用于延迟处理任务的定时器
  let destroyed = false; // 銷毀後不再接收或處理任務（移植上游 9afcf27）
  const maxWait = Math.max(0, Number(batchInterval) || 0);
  const quietWait = Math.min(QUIET_INTERVAL, maxWait);

  /**
   * 從佇列開頭算出下一批要打包幾筆任務（貪心：不超過 batchSize 筆、batchLength 個字），
   * 以及這一批是不是已經湊滿。湊滿是指之後再進來的任務都排不進這一批：
   * 現在送和等前面的批次結束再送，內容一模一樣。
   * @returns {{endIndex: number, isFull: boolean}}
   */
  const measureNextBatch = () => {
    let currentBatchLength = 0;
    let endIndex = 0;

    for (const task of queue) {
      const textLength = task.payload?.length || 0;
      if (
        endIndex >= batchSize ||
        (currentBatchLength + textLength > batchLength && endIndex > 0)
      ) {
        break;
      }
      currentBatchLength += textLength;
      endIndex++;
    }

    const isFull =
      endIndex >= batchSize ||
      endIndex < queue.length ||
      currentBatchLength >= batchLength;
    return { endIndex, isFull };
  };

  /**
   * 任務現在急不急：呼叫端給了 args.isUrgent（整頁翻譯問的是「段落還在不在畫面上」），而且回答是。
   * 判斷丟錯一律當成不急，不影響送出
   * @param {object} task 佇列裡的任務
   * @returns {boolean}
   */
  const isUrgentTask = (task) => {
    const isUrgent = task.args?.isUrgent;
    if (typeof isUrgent !== "function") return false;
    try {
      return isUrgent() === true;
    } catch {
      return false;
    }
  };

  /**
   * 挑下一批時任務的先後：急的（例如讀者翻到的那一頁的段落）排前面，其餘照進佇列的順序，各自維持原本的先後。
   * 快速連翻好幾頁時，前面幾頁的段落早就排在佇列裡；先進先出的話，讀者停下來看的這一頁要等它們都送完。
   * 只用來挑、不改佇列：沒選上的任務照原本的先後留著，下一批再重新問一次
   * （讀者可能又翻走了）。都不急或全部都急時就是佇列本身，跟以前一模一樣
   * @returns {Array} 排好的任務
   */
  const orderForNextBatch = () => {
    const urgent = [];
    const rest = [];
    for (const task of queue) {
      (isUrgentTask(task) ? urgent : rest).push(task);
    }
    return urgent.length && rest.length ? urgent.concat(rest) : queue;
  };

  /**
   * 這些任務照先進先出、用同樣的上限（batchSize 筆、batchLength 個字）打包，要送幾個請求
   * @param {Array} tasks
   * @returns {number}
   */
  const countFifoBatches = (tasks) => {
    let count = 0;
    let size = 0;
    let length = 0;
    for (const task of tasks) {
      const textLength = task.payload?.length || 0;
      if (
        size === 0 ||
        size >= batchSize ||
        (length + textLength > batchLength && size > 0)
      ) {
        count++;
        size = 0;
        length = 0;
      }
      size++;
      length += textLength;
    }
    return count;
  };

  /**
   * 從佇列取出下一批要送的任務。fifoEnd 是照先進先出算出來的筆數（沒有急件時就是取這幾筆）。
   * 有急件時照 orderForNextBatch 的順序挑，上限一樣；字數放不下的那一筆跳過、往後找放得下的。
   * 一批裡面再照進佇列的先後排：整頁翻譯進佇列時就照文件順序（畫面上的先），
   * 同一個請求裡的段落要連續，AI 才有前後文可以參考；換成急的排前面的話，畫面邊緣的段落會被移到後面。
   * 字數上限先到時，這樣挑可能讓剩下的段落湊不成整批：算起來整個佇列要多送請求的話（AI 服務每個請求
   * 都要再算一次系統提示與上下文的費用），這一批照先進先出。選上的從佇列拿掉，其餘維持原本的先後
   * @param {number} fifoEnd
   * @returns {Array} 這一批的任務
   */
  const takeNextBatch = (fifoEnd) => {
    const ordered = orderForNextBatch();
    if (ordered === queue) {
      return queue.splice(0, fifoEnd);
    }
    const pickedSet = new Set();
    let pickedLength = 0;
    for (const task of ordered) {
      if (pickedSet.size >= batchSize) break;
      const textLength = task.payload?.length || 0;
      if (pickedLength + textLength > batchLength && pickedSet.size > 0) {
        continue;
      }
      pickedSet.add(task);
      pickedLength += textLength;
    }
    const picked = [];
    const remaining = [];
    for (const task of queue) {
      (pickedSet.has(task) ? picked : remaining).push(task);
    }
    if (1 + countFifoBatches(remaining) > countFifoBatches(queue)) {
      return queue.splice(0, fifoEnd);
    }
    queue.splice(0, queue.length, ...remaining);
    return picked;
  };

  /**
   * 处理当前队列中的任务
   * // REVIEW: 1. 异步生成器中断与对齐隐患。这里强依赖底层 taskFn 异步生成器产出的每一项 item.id 能与 tasksToProcess 数组的索引精确对应。
   * // 如果翻译源 API 在内部产生错误、提前 break 退出或返回了错误的 id（越界或不合法），会导致部分段落无法 resolve。
   * // 并且如果流式迭代器由于任意异常（如超时）意外中断，在 catch 块中，所有未被 resolve 的任务都会被统一 reject 报错。
   */
  const processQueue = async () => {
    // 每次开始处理，清除延迟定时器
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }

    // 如果队列为空、同時處理的批次已達上限或已銷毀，则直接返回
    if (destroyed || queue.length === 0 || inFlight >= concurrency) {
      return;
    }

    // 贪心策略：根据 batchSize 和字符长度 batchLength 计算本批次可以打包执行的任务范围
    const { endIndex, isFull } = measureNextBatch();

    // 前面還有批次在等回應時，只有已經湊滿的一批才提早送出。
    // 沒湊滿的等前面的批次都結束再送（跟以前一樣），才不會把原本併成一個請求的段落拆成好幾個
    if (inFlight > 0 && !isFull) {
      return;
    }

    // 从全局队列中截取要处理的任务：畫面上的段落先挑進這一批（見 takeNextBatch）。
    // 要不要送是上面照佇列順序決定的，這裡才問各任務急不急：一次組批只問一輪
    const tasksToProcess = takeNextBatch(endIndex);
    if (tasksToProcess.length === 0) {
      return;
    }

    inFlight++;
    // 還有空位時，佇列裡剩下的可能也已經湊滿一批（例如字數上限先到，一次加進來的段落分成了兩批），
    // 不必等下一筆任務進來或這一批回來才送
    if (inFlight < concurrency && queue.length > 0) {
      processFullBatchSoon();
    }

    try {
      const payloads = tasksToProcess.map((item) => item.payload);
      // 「重新翻譯畫面上的段落」重送的任務帶 args.refresh：告訴 taskFn 這一批裡哪幾段是重送的
      // （trans.js 據此不帶含有這幾段的上下文回合）。沒有重送的段落時照舊只傳第一筆任務的 args
      const refreshIds = tasksToProcess.flatMap((item, id) =>
        item.args?.refresh ? [id] : []
      );
      const batchArgs = refreshIds.length
        ? { ...tasksToProcess[0].args, refreshIds }
        : tasksToProcess[0].args;

      // 调用具体的翻译函数（可能返回 AsyncGenerator 或 Promise）
      const generator = taskFn(payloads, batchArgs);

      // 检查是否是异步生成器（用于流式逐句返回结果的翻译源，如 OpenAI/Gemini）
      if (generator && typeof generator[Symbol.asyncIterator] === "function") {
        for await (const item of generator) {
          const id = item.id;
          const isComplete = item.isComplete !== false; // 默认完成状态为 true
          const taskItem = tasksToProcess[id];

          if (taskItem) {
            // 流式渲染的中间状态回调（当 isComplete 为 false 且有分块回调时）
            if (!isComplete && taskItem.args?.onStreamChunk) {
              taskItem.args.onStreamChunk({
                id,
                text: item.partialText,
                isComplete: false,
              });
            }
            // 单个段落完全翻译结束：触发回调并 resolve 对应任务的 Promise
            if (isComplete) {
              if (taskItem.args?.onStreamChunk) {
                taskItem.args.onStreamChunk({
                  id,
                  text: item.result,
                  isComplete: true,
                });
              }
              if (!taskItem.resolved) {
                taskItem.resolved = true;
                taskItem.resolve(item.result);
              }
            }
          }
        }

        // 兜底：处理生成器执行完毕后，仍未收到翻译结果的任务（标注异常）
        // 用具名的錯誤：網頁上顯示「這一段沒有拿到譯文」，不顯示這句英文
        tasksToProcess.forEach((taskItem, index) => {
          if (!taskItem.resolved) {
            taskItem.reject(
              createMissingTranslationError(
                `No response for item at index ${index}`
              )
            );
          }
        });
      } else {
        // 非生成器模式（兼容旧的 Promise 模式，一次性返回所有翻译结果）
        const responses = await generator;
        if (!Array.isArray(responses)) {
          throw new Error("responses format error");
        }

        tasksToProcess.forEach((taskItem, index) => {
          const response = responses[index];
          if (response) {
            taskItem.resolve(response);
          } else {
            taskItem.reject(
              createMissingTranslationError(
                `No response for item at index ${index}`
              )
            );
          }
        });
      }
    } catch (error) {
      // 捕获异常，确保把这一批次尚未 resolved 的任务全部以 reject 异常形式结束
      tasksToProcess.forEach((taskItem) => {
        if (!taskItem.resolved) {
          taskItem.resolved = true;
          taskItem.reject(error);
        }
      });
    } finally {
      inFlight--;
      // 如果队列中还有残留任务，判断是否立即继续处理还是延迟等待
      if (!destroyed && queue.length > 0) {
        if (queue.length >= batchSize) {
          setTimeout(processQueue, 0); // 达到批尺寸，立即起新的事件循环继续处理
        } else if (inFlight > 0) {
          // 還有別的批次在等回應：空出來的位置只給湊滿的一批（含字數湊滿的），沒湊滿的等那一批回來
          processFullBatchSoon();
        } else {
          scheduleProcessing(); // 未达批尺寸，安排延迟防抖执行
        }
      }
    }
  };

  /**
   * 前面還有批次在等回應時，看佇列裡是不是已經湊滿一批可以先送（沒湊滿的 processQueue 會留著）。
   * 延到這一輪事件之後才看；到時候批次都回來了就不做：最後回來的那一批已經安排好下一次送出，
   * 這裡再呼叫 processQueue 會清掉它安排的等待，沒湊滿的段落就不等安靜時間、可能被拆成兩個請求。
   */
  const processFullBatchSoon = () => {
    setTimeout(() => {
      if (inFlight > 0) {
        processQueue();
      }
    }, 0);
  };

  /**
   * 安排下一次队列的延迟防抖执行：
   * 新任務進來就重新等 quietWait；但從最早那筆任務算起，最多只等 maxWait。
   * 上一批送出期間累積的任務通常已等超過 maxWait，批次結束後會立刻接著送。
   */
  const scheduleProcessing = () => {
    if (destroyed || inFlight > 0 || queue.length === 0) {
      return;
    }
    if (timer) {
      clearTimeout(timer);
    }
    const waited = Date.now() - queue[0].addedAt;
    const delay = Math.max(0, Math.min(quietWait, maxWait - waited));
    timer = setTimeout(processQueue, delay);
  };

  /**
   * 向批处理队列添加一个新的翻译任务
   * @param {string} data - 需要翻译的原文本内容
   * @param {object} args - 附加参数（如流式回调等）
   * @returns {Promise<string>}
   */
  const addTask = (data, args) => {
    // 已銷毀的實例不會再處理任務，直接拒絕，避免呼叫端永遠等不到結果
    if (destroyed) {
      return Promise.reject(new Error(QUEUE_DESTROYED_MESSAGE));
    }
    return new Promise((resolve, reject) => {
      const payload = data;
      queue.push({ payload, resolve, reject, args, addedAt: Date.now() });

      // 如果当前积压的任务量已达批处理阈值，则立即开始处理。
      // 前面有批次在等回應、又還有空位時也問一次 processQueue：這筆任務可能剛好讓下一批湊滿
      if (
        queue.length >= batchSize ||
        (inFlight > 0 && inFlight < concurrency)
      ) {
        processQueue();
      } else {
        scheduleProcessing();
      }
    });
  };

  /**
   * 销毁队列实例，拒绝所有队列中未决的任务并清理定时器
   */
  const destroy = () => {
    destroyed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    queue.forEach((task) => task.reject(new Error(QUEUE_DESTROYED_MESSAGE)));
    queue.length = 0;
  };

  return { addTask, destroy };
};

// 全局注册的队列字典，key 通常是翻译服务标识 (apiSlug)，实现多引擎队列隔离
const queueMap = new Map();

/**
 * 获取指定 Key 的批处理队列实例（单例模式）
 * @param {string} key - 队列标识
 * @param {Function} taskFn - 执行函数
 * @param {object} options - 配置参数
 * @returns {object} BatchQueue 实例
 */
export const getBatchQueue = (key, taskFn, options) => {
  if (queueMap.has(key)) {
    return queueMap.get(key);
  }

  const queue = BatchQueue(taskFn, options);
  queueMap.set(key, queue);
  return queue;
};

/**
 * 銷毀並清除所有批處理佇列（移植上游 9afcf27）。
 * 先從表中移除再銷毀，之後同一個 key 呼叫 getBatchQueue 會拿到全新的佇列，
 * 不會再拿到已銷毀的實例。
 */
export const clearAllBatchQueue = () => {
  const queues = [...queueMap.values()];
  queueMap.clear();
  queues.forEach((queue) => queue.destroy());
};
