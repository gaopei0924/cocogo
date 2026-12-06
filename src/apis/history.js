import { DEFAULT_CONTEXT_SIZE } from "../config";

// 全局缓存各 AI 翻译平台实例的对话上下文历史
const historyMap = new Map();

/**
 * 上下文紀錄的長度上限：各回合訊息序列化（JSON）後的字元數總和。
 * 一回合是一整批的原文加譯文，20 段的批次就有上萬字；不設上限的話「保留 3 回合」
 * 會讓每個請求多帶好幾萬字的輸入。最新的一回合不受這個上限限制（一定會帶），
 * 更早的回合只在總長度還在上限內時才保留。
 */
export const CONTEXT_CHAR_BUDGET = 12000;

// 設定值不是數字時用預設值；0 或負數等於不保留任何回合
const normalizeMaxRounds = (maxSize) => {
  const rounds = Math.floor(Number(maxSize));
  return Number.isFinite(rounds) ? Math.max(0, rounds) : DEFAULT_CONTEXT_SIZE;
};

// 以序列化後的長度計算：OpenAI 的 content 字串、Gemini 的 parts、Claude 的 content 都適用
const measure = (message) => {
  try {
    return JSON.stringify(message)?.length ?? 0;
  } catch {
    return 0;
  }
};

/**
 * 闭包封装的单通道消息历史记录队列。
 * 用于大模型翻译时提供历史对话上下文，以便 AI 能够根据前后文进行更自然的语境翻译。
 *
 * 以「回合」為單位保存：一回合是 [使用者訊息, 模型回覆] 一對，成對加入、成對移除。
 * 以前是照訊息則數截斷，設定 3 實際只留下「一個半」回合，紀錄開頭是一句沒有問題的回答
 * （[回覆1, 問題2, 回覆2]）；設定 1 更只剩一則回覆。現在設定幾回合就帶幾回合，
 * 而且取出的紀錄一定從使用者訊息開始。
 *
 * @param {number} maxSize 最多保留幾回合，超出時自動剔除最早的回合
 */
const MsgHistory = (maxSize = DEFAULT_CONTEXT_SIZE) => {
  let maxRounds = normalizeMaxRounds(maxSize);
  const rounds = []; // 每項 { messages: [userMsg, modelMsg], size, texts }

  /**
   * 依回合數與長度上限剔除最早的回合；最新的一回合不因長度被剔除
   */
  const trim = () => {
    const extra = rounds.length - maxRounds;
    if (extra > 0) {
      rounds.splice(0, extra);
    }
    let total = rounds.reduce((sum, round) => sum + round.size, 0);
    while (rounds.length > 1 && total > CONTEXT_CHAR_BUDGET) {
      total -= rounds.shift().size;
    }
  };

  /**
   * 追加一回合对话，并自动维护回合数与长度上限。
   * 缺任何一則就不存：半回合會讓紀錄的問答順序錯開。
   * @param {Object} userMsg 這次請求的使用者訊息
   * @param {Object} modelMsg 模型的回覆
   * @param {string[]} [sourceTexts] 這一回合送出的原文段落：重新翻譯時用來挑掉含有同一段的回合
   */
  const add = (userMsg, modelMsg, sourceTexts) => {
    if (!userMsg || !modelMsg) {
      return;
    }
    rounds.push({
      messages: [userMsg, modelMsg],
      size: measure(userMsg) + measure(modelMsg),
      texts: Array.isArray(sourceTexts) ? [...sourceTexts] : [],
    });
    trim();
  };

  /**
   * 克隆并获取当前存留的所有历史消息数组（依時間順序，使用者訊息與模型回覆交替）
   *
   * excludeTexts：重新翻譯畫面上的段落時傳入這次重送的原文。原文含有其中任何一段的回合不帶：
   * 那一回合裡就是上次的譯文，模型看到會照抄，重新翻譯等於沒有重翻。
   * 只拿掉回合，不新增、不調換順序；一般的請求不傳，帶的紀錄和以前一樣。
   * @param {{excludeTexts?: string[]}} [options]
   */
  const getAll = ({ excludeTexts } = {}) => {
    const targets = Array.isArray(excludeTexts)
      ? excludeTexts.filter((text) => typeof text === "string" && text)
      : [];
    const kept = targets.length
      ? rounds.filter(
          (round) =>
            !round.texts.some((src) =>
              targets.some((text) => String(src ?? "").includes(text))
            )
        )
      : rounds;
    return kept.flatMap((round) => round.messages);
  };

  /**
   * 彻底清空历史消息
   */
  const clear = () => {
    rounds.length = 0;
  };

  /**
   * 套用新的回合數上限（使用者在設定頁改了數字），多出來的舊回合馬上剔除
   */
  const setMaxSize = (nextMaxSize) => {
    maxRounds = normalizeMaxRounds(nextMaxSize);
    trim();
  };

  return {
    add,
    getAll,
    clear,
    setMaxSize,
  };
};

/**
 * 单例模式获取指定翻译服务的历史上下文队列。
 * 已經有紀錄時也套用這次給的回合數：設定改了不必等重新整理頁面才生效。
 * @param {string} apiSlug 翻译服务的唯一标识 (如 "gemini", "openai")
 * @param {number} maxSize 最多保留幾回合
 * @returns {Object} 消息历史控制器实例
 */
export const getMsgHistory = (apiSlug, maxSize) => {
  const existing = historyMap.get(apiSlug);
  if (existing) {
    existing.setMaxSize(maxSize);
    return existing;
  }

  const msgHistory = MsgHistory(maxSize);
  historyMap.set(apiSlug, msgHistory);
  return msgHistory;
};

/**
 * 销毁并清除指定翻译服务的历史上下文。
 * @param {string} apiSlug 翻译服务唯一标识
 */
export const clearMsgHistory = (apiSlug) => {
  historyMap.delete(apiSlug);
};
