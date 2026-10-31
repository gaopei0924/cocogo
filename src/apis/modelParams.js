/**
 * 各家模型對請求參數的限制（依 2026-10-25 官方文件，研究後經獨立核對）。
 * 型號判斷集中在這裡，trans.js 只負責套用結果。
 * 不認得的型號一律沿用舊行為或不送參數，寧可用模型預設，也不送出會被拒絕的值。
 */

const normalizeModel = (model) =>
  typeof model === "string"
    ? model
        .trim()
        .toLowerCase()
        .replace(/^models\//, "")
    : "";

// OpenRouter 的模型 ID 形如 "openai/gpt-5.5"，拆成供應商與原始型號；
// 一併去掉別名標記（~anthropic/...）與路由變體後綴（:nitro、:floor、:free 等）
export const splitVendorModel = (model) => {
  const name = normalizeModel(model);
  const slash = name.indexOf("/");
  if (slash < 0) {
    return { vendor: "", name };
  }
  return {
    vendor: name.slice(0, slash).replace(/^~/, ""),
    name: name.slice(slash + 1).replace(/:[a-z0-9-]+$/, ""),
  };
};

// ---------- Claude ----------

/**
 * Opus 4.7 起與所有 5.x 的 Claude 只接受預設 temperature，送其他值會回 400。
 * 移植自上游 fishjar/kiss-translator cadd5df；另外接受 OpenRouter 的點號寫法（claude-haiku-5.5）。
 */
export const rejectsClaudeTemperature = (model) => {
  const name = normalizeModel(model);
  return (
    /^claude-(?:opus-4[-.][7-9]|(?:opus|sonnet|haiku|fable|mythos)-[5-9]|mythos-preview)(?:[-.]|$)/.test(
      name
    ) ||
    // OpenRouter 的 ~anthropic/claude-*-latest 別名永遠指向最新一代
    /^claude-(?:opus|sonnet|haiku|fable|mythos)-latest$/.test(name)
  );
};

// 支援 thinking: { type: "adaptive" } 的型號；4.5 以前只能用 enabled + budget_tokens
const CLAUDE_ADAPTIVE =
  /^claude-(?:(?:opus|sonnet)-4-6|opus-4-[7-9]|(?:opus|sonnet|haiku|fable|mythos)-[5-9]|mythos-preview)(?:-|$)/;

export const claudeSupportsAdaptiveThinking = (model) => {
  const name = normalizeModel(model);
  // 非 Claude 官方 ID（例如代理自訂名稱）沿用原本的 adaptive
  return !/^claude-/.test(name) || CLAUDE_ADAPTIVE.test(name);
};

// 4.6 與 Mythos Preview 有 max 但沒有 xhigh
export const clampClaudeEffort = (model, effort) =>
  effort === "xhigh" &&
  /^claude-(?:(?:opus|sonnet)-4-6|mythos-preview)(?:-|$)/.test(
    normalizeModel(model)
  )
    ? "high"
    : effort;

const CLAUDE_THINKING_BUDGETS = {
  max: 32768,
  xhigh: 24576,
  high: 16384,
  medium: 8192,
  low: 4096,
};
const CLAUDE_MIN_THINKING_BUDGET = 1024;

/**
 * 舊型號 enabled 思考的 budget_tokens：思考額度算在 max_tokens 內，
 * 最多用一半，保留另一半給譯文；低於官方下限 1024 時回傳 null（不開思考）。
 */
export const claudeThinkingBudget = (effort, maxTokens) => {
  const wanted =
    CLAUDE_THINKING_BUDGETS[effort] || CLAUDE_THINKING_BUDGETS.medium;
  const budget = Math.min(wanted, Math.floor((Number(maxTokens) || 0) / 2));
  return budget >= CLAUDE_MIN_THINKING_BUDGET ? budget : null;
};

/**
 * 停用思考時該送的 thinking 參數。5.x 預設開啟思考：
 * Haiku 5.5、Opus 5、Sonnet 5 接受 disabled；Sonnet 5.5 只接受 between_tools；
 * Opus 5.5、Fable、Mythos 無法關閉。4.x 預設就是關閉，不必送。
 */
export const claudeThinkingOff = (model) => {
  const name = normalizeModel(model);
  if (/^claude-sonnet-5-5(?:-|$)/.test(name)) return { type: "between_tools" };
  if (
    /^claude-haiku-[5-9](?:-|$)/.test(name) ||
    /^claude-(?:opus|sonnet)-5(?:-\d{8})?$/.test(name)
  ) {
    return { type: "disabled" };
  }
  return null;
};

// ---------- Gemini ----------

const GEMINI_LEVEL_ORDER = ["minimal", "low", "medium", "high"];

export const GEMINI_LEGACY_THINKING = "legacy";

// Gemini 3.x 起改用 thinkingLevel，各型號可接受的最低等級不同；
// 不在表上的型號沒有可靠資料，不送思考參數交給模型預設
const GEMINI_THINKING_FLOORS = [
  [/^gemini-3\.[15]-flash-lite(?:-|$)/, "minimal"],
  [/^gemini-3\.6-flash(?:-|$)/, "minimal"],
  [/^gemini-3\.5-flash(?:-|$)/, "minimal"], // 官方自動轉送到 3.6-flash
  [/^gemini-3\.7-flash(?:-|$)/, "low"], // 官方自動轉送到 3.8-flash
  [/^gemini-3-flash-preview(?:-|$)/, "minimal"],
  [/^gemini-3\.8-flash(?:-|$)/, "low"],
  [/^gemini-3\.1-pro(?:-|$)/, "low"],
  [/^gemini-4-argon(?:-|$)/, "low"],
];

// 2.5 系列用 thinkingBudget；送 thinkingLevel 會被拒絕
export const usesGeminiThinkingBudget = (model) =>
  /^gemini-2\.5-/.test(normalizeModel(model));

/**
 * 停用思考時 Gemini 該送的等級：
 * 2.5 Flash / Flash-Lite 回傳 GEMINI_LEGACY_THINKING（thinkingBudget 0 / reasoning_effort none），
 * 已知的 3.x 以後型號回傳最低等級；2.5 Pro（無法關閉）與未知型號回傳 null（不送參數）。
 */
export const geminiThinkingFloor = (model) => {
  const name = normalizeModel(model);
  if (/^gemini-2\.5-flash(?:-|$)/.test(name)) return GEMINI_LEGACY_THINKING;
  const match = GEMINI_THINKING_FLOORS.find(([pattern]) => pattern.test(name));
  return match ? match[1] : null;
};

// 使用者選的強度低於型號下限時改用下限，避免送出型號不接受的等級
export const clampGeminiLevel = (model, level) => {
  const floor = geminiThinkingFloor(model);
  if (!floor || floor === GEMINI_LEGACY_THINKING) return level;
  const floorIndex = GEMINI_LEVEL_ORDER.indexOf(floor);
  const levelIndex = GEMINI_LEVEL_ORDER.indexOf(level);
  return levelIndex >= 0 && levelIndex < floorIndex ? floor : level;
};

/**
 * 字幕因 MAX_TOKENS 截斷時，改用「停用思考」重送是否真的能減少思考：
 * 停用後送出的設定與原本相同（已在最低等級），或停用時根本不送參數（可能想得更多），就不重送。
 */
export const geminiRetryWithoutThinkingHelps = (model, effort) => {
  const floor = geminiThinkingFloor(model);
  if (!floor) return false;
  if (floor === GEMINI_LEGACY_THINKING) return true;
  if (!effort || effort === "_default") return true;
  return (
    GEMINI_LEVEL_ORDER.indexOf(floor) <
    GEMINI_LEVEL_ORDER.indexOf(clampGeminiLevel(model, effort))
  );
};

// OpenAI 相容接口只接受 none/minimal/low/medium/high
export const clampGeminiCompatEffort = (model, effort) =>
  clampGeminiLevel(
    model,
    effort === "xhigh" || effort === "max" ? "high" : effort
  );

// 官方 OpenAI 相容接口對 2.5 的換算表
const GEMINI_THINKING_BUDGETS = {
  minimal: 1024,
  low: 1024,
  medium: 8192,
  high: 24576,
};

export const geminiThinkingBudget = (effort) =>
  GEMINI_THINKING_BUDGETS[effort] || GEMINI_THINKING_BUDGETS.medium;

// ---------- OpenAI 與 OpenAI 相容型號 ----------

// gpt-oss 沒有 none 推理等級，最低為 low
export const isGptOss = (model) =>
  /(?:^|\/)gpt-oss(?:[-:]|$)/.test(normalizeModel(model));

export const isOpenAIReasoningModel = (model) =>
  /^(?:o\d|gpt-[5-9])(?:[-.]|$)/.test(normalizeModel(model));

// 原版 GPT-5 / mini / nano：最低 minimal，沒有 none 與 xhigh，任何情況都不接受 temperature
const isOriginalGpt5 = (name) =>
  /^gpt-5(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/.test(name);

// 不送 reasoning_effort 時預設就是 none 的型號
const defaultsToNoReasoning = (name) =>
  /^gpt-5\.[124](?:-|$)/.test(name);

// 只有 none/low/medium/high，沒有 xhigh
const lacksXhigh = (name) =>
  isOriginalGpt5(name) || /^(?:gpt-5\.1|o\d)(?:-|$)/.test(name);

/**
 * 停用推理時 OpenAI 型號該送的 reasoning_effort；null 表示不送。
 * 不是 OpenAI 型號名稱（例如 ePhone 轉送的其他模型）時維持原本的 none。
 */
export const openAIReasoningOff = (model) => {
  const name = normalizeModel(model);
  if (isGptOss(name)) return "low";
  if (/^(?:gpt-4|gpt-3\.5|chatgpt-)/.test(name)) return null; // 非推理型號不接受此參數
  if (isOriginalGpt5(name)) return "minimal";
  // o 系列、pro、codex、image 型號強制推理，沒有可關閉的等級
  if (
    /^o\d(?:-|$)/.test(name) ||
    /-(?:pro|codex)(?:-|$)/.test(name) ||
    /^gpt-5-image(?:-|$)/.test(name)
  ) {
    return null;
  }
  if (/^(?:gpt-6\.1-sol|gpt-6-astra)(?:-|$)/.test(name)) return "low";
  return "none";
};

// 把介面上的強度換成型號支援的值：minimal 在 GPT-5 之後已移除，xhigh 不是每個型號都有
export const clampOpenAIEffort = (model, effort) => {
  const name = normalizeModel(model);
  if (!isOpenAIReasoningModel(name)) return effort;
  if (effort === "minimal" && !isOriginalGpt5(name)) return "low";
  if (effort === "xhigh" && lacksXhigh(name)) return "high";
  return effort;
};

/**
 * OpenAI 推理型號只有在實際推理等級為 none 時接受自訂 temperature。
 * @param {string} model
 * @param {string} [effort] 實際送出的 reasoning_effort；未送時依型號預設判斷
 */
export const openAIAcceptsTemperature = (model, effort) => {
  const name = normalizeModel(model);
  if (!isOpenAIReasoningModel(name)) return true;
  if (isOriginalGpt5(name)) return false;
  const effective = effort ?? (defaultsToNoReasoning(name) ? "none" : "");
  return effective === "none";
};

// OpenRouter 上確認接受 effort "none" 的 OpenAI 型號家族（2026-10-25 /api/v1/models）
const OPENROUTER_ACCEPTS_NONE =
  /^gpt-(?:5\.[1-9]|6)(?:\.\d+)?(?:-(?:luna|sol|terra|mini|nano))?$/;

/**
 * OpenRouter 停用推理時的 reasoning.effort：只處理 OpenAI 型號（可對應官方規則），
 * 其他供應商的型號不送，交給 OpenRouter 的模型預設。
 * 強制推理的型號送 none 會被 OpenRouter 直接回 400，所以 none 只送給確認支援的家族。
 */
export const openRouterReasoningOff = (model) => {
  const { vendor, name } = splitVendorModel(model);
  if (vendor !== "openai") return null;
  const off = openAIReasoningOff(name);
  return off === "none" && !OPENROUTER_ACCEPTS_NONE.test(name) ? null : off;
};
