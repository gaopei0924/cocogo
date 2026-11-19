/**
 * @file models.js
 * @description AI 翻譯服務的模型登錄表：下拉建議清單、已停用模型對照，以及套用到使用者
 *              已存設定的遷移邏輯。
 *
 * 為什麼需要遷移：設定讀取是淺層合併（{...DEFAULT_SETTING, ...saved}），使用者已存的
 * transApis 會整包保留。只改預設模型時，既有使用者存著的已停用模型不會更新，翻譯請求會
 * 直接失敗（例如 404 model_not_found）。因此在每個讀取點套用 normalizeTransApis。
 *
 * ⚠️ 維護規則
 * - 只放在官方文件上查證過、可直接用於 API 呼叫的精確 ID（產品名稱 ≠ API ID）。
 * - 停用對照的替代目標必須出現在同一服務的 MODEL_SUGGESTIONS 中（由 models.test.js 把關）。
 * - 曾被本專案放進建議清單、實際上不存在的 ID，也要列入對照，讓選過它的使用者自動修正。
 */
import {
  OPT_TRANS_OPENAI,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GEMINI_2,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_OPENROUTER,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_SILICONFLOW,
  OPT_TRANS_ZAI,
  OPT_TRANS_XIAOMIMIMO,
  OPT_TRANS_ALIYUNBAILIAN,
  OPT_TRANS_CEREBRAS,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_EPHONEAI,
  DEFAULT_API_LIST,
  normalizeApiModelListUrls,
} from "./api";

// Gemini 原生接口與 OpenAI 相容接口共用同一份模型建議
const GEMINI_MODEL_SUGGESTIONS = [
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
  "gemini-4-argon",
  "gemini-3.1-pro-preview",
];

/**
 * 各 AI 服務的內建模型建議清單：無需先填 Key 即可下拉選擇。
 * 填入 Key 並成功拉取服務商的即時模型列表（modelListUrl）後，設定頁會改以即時列表為準。
 * 已排定停用日期的型號（例如 gpt-4o-mini、gpt-5.4-nano）不放進來。
 */
export const MODEL_SUGGESTIONS = {
  [OPT_TRANS_OPENAI]: [
    "gpt-5.5",
    "gpt-6-sol",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.4-mini",
    "gpt-6-luna",
    "gpt-5.6-luna",
  ],
  [OPT_TRANS_CLAUDE]: [
    "claude-haiku-5-5",
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "claude-haiku-4-5-20251001",
    "claude-sonnet-4-6",
    "claude-opus-4-6",
  ],
  [OPT_TRANS_GEMINI]: GEMINI_MODEL_SUGGESTIONS,
  [OPT_TRANS_GEMINI_2]: GEMINI_MODEL_SUGGESTIONS,
  [OPT_TRANS_DEEPSEEK]: ["deepseek-flash", "deepseek-v4-pro"],
  [OPT_TRANS_OPENROUTER]: [
    "openai/gpt-5.4-mini",
    "openai/gpt-5.5",
    "openai/gpt-6-luna",
    "openai/gpt-5.6-luna",
    "openai/gpt-5.6-terra",
    "anthropic/claude-haiku-4.5",
    "anthropic/claude-sonnet-4.6",
  ],
  [OPT_TRANS_OLLAMA]: ["llama3.1", "qwen3.5", "qwen3.8", "gemma4"],
  [OPT_TRANS_SILICONFLOW]: [
    "deepseek-ai/DeepSeek-V4.1-Flash",
    "deepseek-ai/DeepSeek-V4-Flash",
    "Pro/zai-org/GLM-5.1",
    "Qwen/Qwen3.8-27B",
    "deepseek-ai/DeepSeek-V3",
  ],
  [OPT_TRANS_ZAI]: ["glm-5.1", "glm-4.7-flashx", "glm-4.7-flash", "glm-4.7"],
  [OPT_TRANS_XIAOMIMIMO]: ["mimo-v2.6-flash", "mimo-v2.6-pro"],
  [OPT_TRANS_ALIYUNBAILIAN]: [
    "qwen3.7-flash",
    "qwen3.8-flash",
    "qwen3.7-plus",
    "qwen3.7-max",
    "qwen3.8-max",
    "qwen-plus",
    "qwen-max",
  ],
  [OPT_TRANS_CEREBRAS]: ["gpt-oss-120b", "qwen-3.8-27b"],
  [OPT_TRANS_OPENCODEGO]: ["deepseek-v4-flash"],
  [OPT_TRANS_EPHONEAI]: [
    "gpt-5.4-mini",
    "gpt-6-luna",
    "gemini-3.1-flash-lite",
    "qwen3.7-flash",
    "grok-4.20-0309-non-reasoning",
  ],
};

/**
 * 官方公告的模型停用時程。
 * - shutdown：官方停用日（UTC 日期）；null 表示 ID 從未存在、應立即修正。
 * - 停用日之前不遷移：舊型號在那之前仍可用，提早換掉只會改變使用者的成本與譯文風格。
 * - 替代目標優先採官方指定、同價位的型號，不一律換成預設模型（避免把便宜型號換成貴的）。
 * 資料來源：各家 deprecations 頁與公告，2026-10-21 查證，2026-10-25 補查別名與快照，
 *           2026-11-17 補查 Gemini 2.5 Flash / Pro 停用日。
 */
export const MODEL_RETIREMENTS = [
  {
    apiTypes: [OPT_TRANS_OPENAI],
    shutdown: null,
    models: { "gpt-5.5-mini": "gpt-5.4-mini" },
  },
  {
    apiTypes: [OPT_TRANS_OPENAI],
    shutdown: "2026-07-23",
    models: {
      "gpt-5-chat-latest": "gpt-5.6-sol",
      "gpt-5.1-chat-latest": "gpt-5.6-sol",
    },
  },
  {
    apiTypes: [OPT_TRANS_OPENAI],
    shutdown: "2026-08-10",
    models: {
      "gpt-5.2-chat-latest": "gpt-5.6-sol",
      "gpt-5.3-chat-latest": "gpt-5.6-sol",
    },
  },
  {
    apiTypes: [OPT_TRANS_OPENAI],
    shutdown: "2026-09-28",
    models: { "gpt-3.5-turbo-1106": "gpt-5.6-terra" },
  },
  {
    apiTypes: [OPT_TRANS_OPENAI],
    shutdown: "2026-10-23",
    models: {
      "gpt-4.1-nano": "gpt-5.6-luna",
      "gpt-4.1-nano-2025-04-14": "gpt-5.6-luna",
      "gpt-3.5-turbo": "gpt-5.6-terra",
      "gpt-3.5-turbo-0125": "gpt-5.6-terra",
      "o4-mini": "gpt-5.6-terra",
      "o4-mini-2025-04-16": "gpt-5.6-terra",
      "gpt-4": "gpt-5.6-sol",
      "gpt-4-turbo": "gpt-5.6-sol",
      "gpt-4-1106-preview": "gpt-5.6-sol",
      "gpt-4o-2024-05-13": "gpt-5.6-sol",
      o1: "gpt-5.6-sol",
      "o1-2024-12-17": "gpt-5.6-sol",
      "o1-pro": "gpt-5.6-sol",
      "o3-mini": "gpt-5.6-sol",
      "o3-mini-2025-01-31": "gpt-5.6-sol",
    },
  },
  {
    apiTypes: [OPT_TRANS_OPENAI],
    shutdown: "2026-12-11",
    models: {
      "gpt-5-mini": "gpt-5.6-terra",
      "gpt-5-mini-2025-08-07": "gpt-5.6-terra",
      "gpt-5-nano": "gpt-5.6-luna",
      "gpt-5-nano-2025-08-07": "gpt-5.6-luna",
      "gpt-5": "gpt-5.6-sol",
      "gpt-5-2025-08-07": "gpt-5.6-sol",
      "gpt-5-pro": "gpt-5.6-sol",
      "gpt-5-pro-2025-10-06": "gpt-5.6-sol",
      o3: "gpt-5.6-sol",
      "o3-2025-04-16": "gpt-5.6-sol",
      "o3-pro": "gpt-5.6-sol",
      "o3-pro-2025-06-10": "gpt-5.6-sol",
    },
  },
  {
    apiTypes: [OPT_TRANS_OPENAI],
    shutdown: "2027-01-14",
    models: {
      "gpt-4o-mini": "gpt-6-luna",
      "gpt-4o-mini-2024-07-18": "gpt-6-luna",
      "gpt-4o": "gpt-6-luna",
      "gpt-4o-2024-08-06": "gpt-6-luna",
      "gpt-4o-2024-11-20": "gpt-6-luna",
      "gpt-4.1": "gpt-6-luna",
      "gpt-4.1-2025-04-14": "gpt-6-luna",
      "gpt-4.1-mini": "gpt-6-luna",
      "gpt-4.1-mini-2025-04-14": "gpt-6-luna",
    },
  },
  {
    apiTypes: [OPT_TRANS_OPENAI],
    shutdown: "2027-04-01",
    models: {
      "gpt-5.4-nano": "gpt-6-luna",
      "gpt-5.4-nano-2026-03-17": "gpt-6-luna",
      "gpt-5.1": "gpt-6-sol",
      "gpt-5.1-2025-11-13": "gpt-6-sol",
      "gpt-5.3-codex": "gpt-6-sol",
    },
  },
  // Claude：Sonnet / Opus 舊型號換到同價位、仍接受 temperature 的 4.6，
  // 不換到官方建議的 5.x（無法關閉推理，速度與費用都不同）
  {
    apiTypes: [OPT_TRANS_CLAUDE],
    shutdown: "2025-10-28",
    models: {
      "claude-3-5-sonnet-20240620": "claude-sonnet-4-6",
      "claude-3-5-sonnet-20241022": "claude-sonnet-4-6",
      "claude-3-5-sonnet-latest": "claude-sonnet-4-6",
    },
  },
  {
    apiTypes: [OPT_TRANS_CLAUDE],
    shutdown: "2026-01-05",
    models: {
      "claude-3-opus-20240229": "claude-opus-4-6",
      "claude-3-opus-latest": "claude-opus-4-6",
    },
  },
  {
    apiTypes: [OPT_TRANS_CLAUDE],
    shutdown: "2026-02-19",
    models: {
      "claude-3-7-sonnet-20250219": "claude-sonnet-4-6",
      "claude-3-7-sonnet-latest": "claude-sonnet-4-6",
      "claude-3-5-haiku-20241022": "claude-haiku-4-5-20251001",
      "claude-3-5-haiku-latest": "claude-haiku-4-5-20251001",
    },
  },
  {
    apiTypes: [OPT_TRANS_CLAUDE],
    shutdown: "2026-04-20",
    models: { "claude-3-haiku-20240307": "claude-haiku-4-5-20251001" },
  },
  {
    apiTypes: [OPT_TRANS_CLAUDE],
    shutdown: "2026-06-15",
    models: {
      "claude-sonnet-4-20250514": "claude-sonnet-4-6",
      "claude-sonnet-4-0": "claude-sonnet-4-6",
      "claude-opus-4-20250514": "claude-opus-4-6",
      "claude-opus-4-0": "claude-opus-4-6",
    },
  },
  {
    apiTypes: [OPT_TRANS_CLAUDE],
    shutdown: "2026-08-05",
    models: {
      "claude-opus-4-1-20250805": "claude-opus-4-6",
      "claude-opus-4-1": "claude-opus-4-6",
    },
  },
  {
    apiTypes: [OPT_TRANS_CLAUDE],
    shutdown: "2026-11-30",
    models: {
      "claude-sonnet-4-5-20250929": "claude-sonnet-4-6",
      "claude-sonnet-4-5": "claude-sonnet-4-6",
    },
  },
  {
    apiTypes: [OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2],
    shutdown: "2026-02-17",
    // 官方頁面兩種拼法都出現過，兩個都列
    models: {
      "gemini-2.5-flash-preview-09-2025": "gemini-3.6-flash",
      "gemini-2.5-flash-preview-09-25": "gemini-3.6-flash",
    },
  },
  {
    apiTypes: [OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2],
    shutdown: "2026-03-09",
    models: { "gemini-3-pro-preview": "gemini-3.1-pro-preview" },
  },
  {
    apiTypes: [OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2],
    shutdown: "2026-03-31",
    models: {
      "gemini-2.5-flash-lite-preview-09-2025": "gemini-3.1-flash-lite",
    },
  },
  {
    apiTypes: [OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2, OPT_TRANS_EPHONEAI],
    shutdown: "2026-05-25",
    models: { "gemini-3.1-flash-lite-preview": "gemini-3.1-flash-lite" },
  },
  {
    apiTypes: [OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2],
    shutdown: "2027-05-07",
    models: { "gemini-3.1-flash-lite": "gemini-3.5-flash-lite" },
  },
  // Google deprecations 頁（2026-11-17 查證）：停用日後請求會被自動導向替代型號，
  // 不會直接失敗；仍明確改掉設定，避免請求端還照 2.5 的方式送思考參數
  {
    apiTypes: [OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2],
    shutdown: "2026-12-01",
    models: {
      "gemini-2.5-flash": "gemini-3.5-flash-lite",
      "gemini-2.5-pro": "gemini-3.8-flash",
    },
  },
  {
    apiTypes: [OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2],
    shutdown: "2026-06-01",
    models: {
      "gemini-2.0-flash": "gemini-3.6-flash",
      "gemini-2.0-flash-001": "gemini-3.6-flash",
      "gemini-2.0-flash-lite": "gemini-3.1-flash-lite",
      "gemini-2.0-flash-lite-001": "gemini-3.1-flash-lite",
    },
  },
  // deepseek-v4-flash 只是暫時導向 deepseek-flash 的舊名，隨時可能失效；指向同一個模型，直接改名
  {
    apiTypes: [OPT_TRANS_DEEPSEEK],
    shutdown: null,
    models: { "deepseek-v4-flash": "deepseek-flash" },
  },
  {
    apiTypes: [OPT_TRANS_DEEPSEEK],
    shutdown: "2026-07-24",
    models: {
      "deepseek-chat": "deepseek-flash",
      "deepseek-reasoner": "deepseek-flash",
    },
  },
  {
    apiTypes: [OPT_TRANS_CEREBRAS],
    shutdown: "2026-01-20",
    models: { "zai-glm-4.6": "gpt-oss-120b" },
  },
  {
    apiTypes: [OPT_TRANS_CEREBRAS],
    shutdown: "2026-02-16",
    models: {
      "qwen-3-32b": "gpt-oss-120b",
      "llama-3.3-70b": "gpt-oss-120b",
    },
  },
  {
    apiTypes: [OPT_TRANS_CEREBRAS],
    shutdown: "2026-05-27",
    models: {
      "llama3.1-8b": "gpt-oss-120b",
      "qwen-3-235b-a22b-instruct-2507": "gpt-oss-120b",
    },
  },
  {
    apiTypes: [OPT_TRANS_CEREBRAS],
    shutdown: "2026-08-17",
    models: { "zai-glm-4.7": "gpt-oss-120b" },
  },
  {
    apiTypes: [OPT_TRANS_CEREBRAS],
    shutdown: "2026-09-03",
    models: { "gemma-4-31b": "qwen-3.8-27b" },
  },
  {
    apiTypes: [OPT_TRANS_ALIYUNBAILIAN],
    shutdown: "2026-05-13",
    models: {
      "qwen-turbo-latest": "qwen3.7-flash",
      "qwen-turbo-2025-07-15": "qwen3.7-flash",
      "qwen-turbo-2025-04-28": "qwen3.7-flash",
      "qwen-turbo-2025-02-11": "qwen3.7-flash",
      "qwen-turbo-2024-11-01": "qwen3.7-flash",
      "qwen-turbo-1101": "qwen3.7-flash",
      "qwen-max-latest": "qwen-max",
      "qwen-max-2025-01-25": "qwen-max",
      "qwen-max-0919": "qwen-max",
      "qwen-max-0428": "qwen-max",
    },
  },
  {
    apiTypes: [OPT_TRANS_ALIYUNBAILIAN],
    shutdown: "2026-10-10",
    models: {
      "qwen-turbo": "qwen3.7-flash",
      "qwen-plus-0112": "qwen3.7-plus",
      "qwen-plus-1220": "qwen3.7-plus",
      "qwen-plus-2025-07-28": "qwen3.7-plus",
      "qwen-plus-2025-09-11": "qwen3.7-plus",
      "qwen3-max": "qwen3.7-max",
      "qwen3-max-preview": "qwen3.7-max",
      "qwen3.6-max-preview": "qwen3.7-max",
      "qwen3-max-2025-09-23": "qwen3.7-max",
      "qwen3-max-2026-01-23": "qwen3.7-max",
    },
  },
  // SiliconFlow 多數下線公告沒有指定替代，改用預設的 DeepSeek-V4.1-Flash
  {
    apiTypes: [OPT_TRANS_SILICONFLOW],
    shutdown: "2025-12-31",
    models: {
      "zai-org/GLM-4.5": "deepseek-ai/DeepSeek-V4.1-Flash",
      "Qwen/Qwen3-235B-A22B": "deepseek-ai/DeepSeek-V4.1-Flash",
    },
  },
  {
    apiTypes: [OPT_TRANS_SILICONFLOW],
    shutdown: "2026-05-15",
    models: { "zai-org/GLM-4.6": "deepseek-ai/DeepSeek-V4.1-Flash" },
  },
  {
    apiTypes: [OPT_TRANS_SILICONFLOW],
    shutdown: "2026-09-11",
    models: {
      "Qwen/Qwen3.5-397B-A17B": "deepseek-ai/DeepSeek-V4.1-Flash",
      "MiniMaxAI/MiniMax-M2.5": "deepseek-ai/DeepSeek-V4.1-Flash",
      "Pro/MiniMaxAI/MiniMax-M2.5": "deepseek-ai/DeepSeek-V4.1-Flash",
    },
  },
  {
    apiTypes: [OPT_TRANS_SILICONFLOW],
    shutdown: "2026-06-11",
    models: {
      "Pro/zai-org/GLM-4.7": "deepseek-ai/DeepSeek-V4.1-Flash",
      "Pro/zai-org/GLM-5": "Pro/zai-org/GLM-5.1",
    },
  },
  {
    apiTypes: [OPT_TRANS_XIAOMIMIMO],
    shutdown: "2026-06-30",
    models: {
      "mimo-v2-pro": "mimo-v2.6-pro",
      "mimo-v2-omni": "mimo-v2.6-flash",
      "mimo-v2-flash": "mimo-v2.6-flash",
    },
  },
  {
    apiTypes: [OPT_TRANS_XIAOMIMIMO],
    shutdown: "2026-10-21",
    models: {
      "mimo-v2.5-pro": "mimo-v2.6-pro",
      "mimo-v2.5": "mimo-v2.6-flash",
    },
  },
  // OpenRouter 上游停用後仍可能繼續列出一段時間（o4-mini 到 10-25 都還在），
  // 只收錄已確認從 OpenRouter 下架、或有明確上游日期的型號
  {
    apiTypes: [OPT_TRANS_OPENROUTER],
    shutdown: "2026-10-23",
    models: { "openai/gpt-3.5-turbo": "openai/gpt-5.6-terra" },
  },
  {
    apiTypes: [OPT_TRANS_OPENROUTER],
    shutdown: "2026-11-30",
    models: { "anthropic/claude-sonnet-4.5": "anthropic/claude-sonnet-4.6" },
  },
  {
    apiTypes: [OPT_TRANS_OPENROUTER],
    shutdown: "2026-12-11",
    models: {
      "openai/gpt-5-mini": "openai/gpt-5.6-terra",
      "openai/gpt-5-nano": "openai/gpt-5.6-luna",
    },
  },
  {
    apiTypes: [OPT_TRANS_OPENROUTER],
    shutdown: "2027-01-14",
    models: { "openai/gpt-4o-mini": "openai/gpt-6-luna" },
  },
  {
    apiTypes: [OPT_TRANS_OPENROUTER],
    shutdown: "2027-04-01",
    models: { "openai/gpt-5.4-nano": "openai/gpt-6-luna" },
  },
  {
    apiTypes: [OPT_TRANS_EPHONEAI],
    shutdown: null,
    models: {
      "grok-4.20-beta-0309-non-reasoning": "grok-4.20-0309-non-reasoning",
    },
  },
];

const shutdownTime = (shutdown) =>
  shutdown === null ? -Infinity : Date.parse(`${shutdown}T00:00:00Z`);

/**
 * 依時間點把停用時程整理成 apiType → { 舊 ID: 新 ID } 對照表。
 * @param {Array<object>} [rules] 停用時程
 * @param {number} [now] 時間戳；傳 Infinity 可取得含未來排程的完整表
 * @returns {Record<string, Record<string, string>>}
 */
export function buildDeprecatedTable(
  rules = MODEL_RETIREMENTS,
  now = Date.now()
) {
  const table = {};
  rules
    .filter(({ shutdown }) => shutdownTime(shutdown) <= now)
    .forEach(({ apiTypes, models }) => {
      apiTypes.forEach((apiType) => {
        table[apiType] = { ...table[apiType], ...models };
      });
    });
  return table;
}

// 目前已到停用日的對照表；每次讀取都重算，背景頁長時間執行也能跨過停用日
export const getDeprecatedModels = (now = Date.now()) =>
  buildDeprecatedTable(MODEL_RETIREMENTS, now);

// 含未來排程的完整對照表：給完整性檢查用，確保建議清單與預設值不會選到即將停用的型號
export const ALL_DEPRECATED_MODELS = buildDeprecatedTable(
  MODEL_RETIREMENTS,
  Infinity
);

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

// 各服務官方端點的 host；使用者改成代理或自架網址時，型號由對方決定，不自動遷移
const OFFICIAL_HOSTS = Object.fromEntries(
  DEFAULT_API_LIST.filter((api) => api.url).map((api) => [
    api.apiType,
    hostOf(api.url),
  ])
);

// 官方文件建議的其他同區域端點
const OFFICIAL_HOST_ALIASES = {
  [OPT_TRANS_ALIYUNBAILIAN]: /^[\w-]+\.cn-beijing\.maas\.aliyuncs\.com$/,
};

const usesOfficialEndpoint = ({ apiType, url }) => {
  if (!url) return true;
  const host = hostOf(url);
  return (
    host === OFFICIAL_HOSTS[apiType] ||
    !!OFFICIAL_HOST_ALIASES[apiType]?.test(host)
  );
};

// 原本不推理、或預設不推理的型號（GPT-4 / 3.5、GPT-5.1 / 5.2 / 5.4、Gemini 2.0）
const NON_REASONING_SOURCE =
  /^(?:openai\/)?(?:gpt-4|gpt-3\.5|chatgpt-|gpt-5\.[124](?:-|$))|^gemini-2\.0-/;

// 追鏈上限：防止資料誤寫成循環時無限迴圈
const MAX_REPLACEMENT_HOPS = 8;

/**
 * 查詢某個已存模型應被替換成什麼。
 * @param {string} apiType 翻譯服務類型（OPT_TRANS_*）
 * @param {unknown} model 使用者設定中儲存的模型 ID
 * @param {Record<string, Record<string, string>>} [table] 停用對照表
 * @returns {string|null} 最終替代模型；不需替換時回傳 null
 */
export function resolveModelReplacement(
  apiType,
  model,
  table = getDeprecatedModels()
) {
  const replacements = table?.[apiType];
  if (!replacements || typeof model !== "string") {
    return null;
  }

  let current = model.trim();
  if (
    !current ||
    !Object.prototype.hasOwnProperty.call(replacements, current)
  ) {
    return null;
  }

  const visited = new Set();
  while (
    Object.prototype.hasOwnProperty.call(replacements, current) &&
    !visited.has(current) &&
    visited.size < MAX_REPLACEMENT_HOPS
  ) {
    visited.add(current);
    current = replacements[current];
  }

  return current && current !== model ? current : null;
}

/**
 * 將單一翻譯接口設定中的已停用模型換成替代模型。
 * @param {object} apiSetting 單一翻譯接口設定
 * @param {Record<string, Record<string, string>>} [table] 停用對照表
 * @returns {object} 需要替換時回傳新物件，否則回傳原物件引用
 */
export function migrateDeprecatedModel(
  apiSetting,
  table = getDeprecatedModels()
) {
  if (
    !apiSetting ||
    typeof apiSetting !== "object" ||
    !usesOfficialEndpoint(apiSetting)
  ) {
    return apiSetting;
  }

  const replacement = resolveModelReplacement(
    apiSetting.apiType,
    apiSetting.model,
    table
  );
  if (!replacement) {
    return apiSetting;
  }
  // 原本不推理的型號換到預設會推理的替代型號時，沿用 auto 會讓費用與速度悄悄改變，
  // 所以沒明確設定思考模式時改為停用；原本就會推理、或明確選過思考模式的照舊
  const pinThinkingOff =
    apiSetting.thinkingMode !== "enabled" &&
    apiSetting.thinkingMode !== "disabled" &&
    NON_REASONING_SOURCE.test(String(apiSetting.model).trim());
  return {
    ...apiSetting,
    model: replacement,
    ...(pinThinkingOff && { thinkingMode: "disabled" }),
  };
}

/**
 * 批次遷移翻譯接口列表中的已停用模型。
 * 沒有任何變更時回傳原陣列引用，方便呼叫端以引用比較略過多餘的寫回與重渲染。
 * @param {Array<object>} transApis 翻譯接口設定列表
 * @param {Record<string, Record<string, string>>} [table] 停用對照表
 * @returns {Array<object>} 遷移後的列表
 */
export function migrateDeprecatedModels(
  transApis,
  table = getDeprecatedModels()
) {
  if (!Array.isArray(transApis)) {
    return transApis;
  }

  let hasChanges = false;
  const nextApis = transApis.map((api) => {
    const nextApi = migrateDeprecatedModel(api, table);
    if (nextApi !== api) {
      hasChanges = true;
    }
    return nextApi;
  });

  return hasChanges ? nextApis : transApis;
}

/**
 * 翻譯接口設定的統一正規化入口：補齊舊資料缺漏欄位，並遷移已停用模型。
 * 所有讀取 transApis 的路徑（背景頁、內容腳本、設定頁）都應經過此函式。
 * @param {Array<object>} transApis 翻譯接口設定列表
 * @returns {Array<object>} 無變更時回傳原陣列引用
 */
export function normalizeTransApis(transApis) {
  return migrateDeprecatedModels(normalizeApiModelListUrls(transApis));
}
