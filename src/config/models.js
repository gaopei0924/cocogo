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
  normalizeApiModelListUrls,
} from "./api";

// Gemini 原生接口與 OpenAI 相容接口共用同一份模型建議
const GEMINI_MODEL_SUGGESTIONS = [
  "gemini-3.1-pro-preview",
  "gemini-3.1-flash-lite-preview",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
];

/**
 * 各 AI 服務的內建模型建議清單：無需先填 Key 即可下拉選擇。
 * 填入 Key 並成功拉取服務商的即時模型列表（modelListUrl）後，設定頁會改以即時列表為準。
 */
export const MODEL_SUGGESTIONS = {
  [OPT_TRANS_OPENAI]: [
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.4-mini",
    "gpt-5.4-nano",
    "gpt-5-mini",
    "gpt-5-nano",
    "gpt-4o-mini",
  ],
  [OPT_TRANS_CLAUDE]: [
    "claude-fable-5",
    "claude-sonnet-5",
    "claude-opus-4-8",
    "claude-haiku-4-5-20251001",
  ],
  [OPT_TRANS_GEMINI]: GEMINI_MODEL_SUGGESTIONS,
  [OPT_TRANS_GEMINI_2]: GEMINI_MODEL_SUGGESTIONS,
  [OPT_TRANS_DEEPSEEK]: [
    "deepseek-v4-flash",
    "deepseek-chat",
    "deepseek-reasoner",
  ],
  [OPT_TRANS_OPENROUTER]: [
    "openai/gpt-5.5",
    "openai/gpt-5.4-mini",
    "openai/gpt-4o-mini",
    "anthropic/claude-sonnet-5",
    "google/gemini-2.5-flash",
    "deepseek/deepseek-chat",
  ],
  [OPT_TRANS_OLLAMA]: ["llama3.1", "qwen3", "gemma3"],
  [OPT_TRANS_SILICONFLOW]: ["Pro/zai-org/GLM-4.7", "deepseek-ai/DeepSeek-V3"],
  [OPT_TRANS_ZAI]: ["glm-5.1", "glm-4.7"],
  [OPT_TRANS_XIAOMIMIMO]: ["mimo-v2.5-pro"],
  [OPT_TRANS_ALIYUNBAILIAN]: ["qwen-plus", "qwen-turbo", "qwen-max"],
  [OPT_TRANS_CEREBRAS]: ["gpt-oss-120b"],
  [OPT_TRANS_OPENCODEGO]: ["deepseek-v4-flash"],
  [OPT_TRANS_EPHONEAI]: [
    "gpt-5.4-mini",
    "gpt-5.4-nano",
    "gemini-3.1-flash-lite-preview",
    "grok-4.20-beta-0309-non-reasoning",
  ],
};

/**
 * 已停用（或從未存在）的模型 → 替代模型，依 apiType 分表。
 * 替代目標若本身也被停用，resolveModelReplacement 會沿鏈追到最終值。
 */
export const DEPRECATED_MODELS = {};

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
  table = DEPRECATED_MODELS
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
export function migrateDeprecatedModel(apiSetting, table = DEPRECATED_MODELS) {
  if (!apiSetting || typeof apiSetting !== "object") {
    return apiSetting;
  }

  const replacement = resolveModelReplacement(
    apiSetting.apiType,
    apiSetting.model,
    table
  );
  return replacement ? { ...apiSetting, model: replacement } : apiSetting;
}

/**
 * 批次遷移翻譯接口列表中的已停用模型。
 * 沒有任何變更時回傳原陣列引用，方便呼叫端以引用比較略過多餘的寫回與重渲染。
 * @param {Array<object>} transApis 翻譯接口設定列表
 * @param {Record<string, Record<string, string>>} [table] 停用對照表
 * @returns {Array<object>} 遷移後的列表
 */
export function migrateDeprecatedModels(transApis, table = DEPRECATED_MODELS) {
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
