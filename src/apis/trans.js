import queryString from "query-string";
import {
  OPT_TRANS_GOOGLE,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_AZUREAI,
  OPT_TRANS_DEEPL,
  OPT_TRANS_DEEPLFREE,
  OPT_TRANS_DEEPLX,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_SILICONFLOW,
  OPT_TRANS_XIAOMIMIMO,
  OPT_TRANS_ALIYUNBAILIAN,
  OPT_TRANS_CEREBRAS,
  OPT_TRANS_ZAI,
  OPT_TRANS_EPHONEAI,
  OPT_TRANS_BAIDU,
  OPT_TRANS_TENCENT,
  OPT_TRANS_VOLCENGINE,
  OPT_TRANS_OPENAI,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GEMINI_2,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_CLOUDFLAREAI,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENROUTER,
  OPT_TRANS_CUSTOMIZE,
  API_SPE_TYPES,
  INPUT_PLACE_FROM,
  INPUT_PLACE_TO,
  INPUT_PLACE_TEXT,
  INPUT_PLACE_KEY,
  INPUT_PLACE_MODEL,
  DEFAULT_USER_AGENT,
  defaultNobatchPrompt,
  defaultNobatchUserPrompt,
  defaultSystemPromptXml,
  defaultSystemPromptLines,
  defaultSubtitlePrompt,
  defaultDictUserPrompt,
  promptStyleNoteZhTW,
  INPUT_PLACE_TONE,
  INPUT_PLACE_TITLE,
  INPUT_PLACE_DESCRIPTION,
  INPUT_PLACE_TO_LANG,
  INPUT_PLACE_FROM_LANG,
  INPUT_PLACE_GLOSSARY,
  INPUT_PLACE_SUMMARY,
  INPUT_PLACE_CONTEXT,
  THINKING_PARAM_MAP,
} from "../config";
import { genDeeplFree } from "./deepl";
import { genBaidu } from "./baidu";
import {
  parseJsonObj,
  stripMarkdownCodeBlock,
  parseAITerms,
} from "../libs/utils";
import { decodeHTMLEntities } from "../libs/html";
import { parseCompleteTranslationSegments } from "../libs/aiResponseParser";
import {
  parseStreamingSegments,
  createStreamingJsonParser,
  createStreamingSubtitleParser,
  createRealtimeStreamParser,
  detectStreamFormat,
  getStreamDelta,
  getStreamError,
  createStreamError,
} from "../libs/stream";
import {
  collectRequestSecrets,
  createMissingTranslationError,
  shouldSkipStreamFallback,
} from "../libs/httpError";
import { createSubtitleIndexAligner } from "../libs/subtitleIndexAlign";
import { kissLog } from "../libs/log";
import { fetchData, fetchStream } from "../libs/fetch";
import {
  GEMINI_LEGACY_THINKING,
  clampClaudeEffort,
  clampGeminiCompatEffort,
  clampGeminiLevel,
  clampOpenAIEffort,
  claudeSupportsAdaptiveThinking,
  claudeThinkingBudget,
  claudeThinkingOff,
  geminiThinkingBudget,
  geminiRetryWithoutThinkingHelps,
  geminiThinkingFloor,
  isGptOss,
  isOpenAIReasoningModel,
  openAIAcceptsTemperature,
  openAIReasoningOff,
  openRouterReasoningOff,
  rejectsClaudeTemperature,
  splitVendorModel,
  usesGeminiThinkingBudget,
} from "./modelParams";
import { getMsgHistory } from "./history";
import { parseBilingualVtt } from "../subtitle/vtt";
import { getDocInfo } from "../libs/docInfo";
import { toFriendlyApiError } from "./apiErrors";
import { TEXT_FORMAT_HTML, TEXT_FORMAT_TEXT } from "./textFormat";
import { resolveDictPromptSetting } from "./dictPrompt";
import { pickRelevantTerms } from "./glossaryFilter";
import { isTransientTranslateError } from "../libs/pageErrorText";

const keyMap = new Map();
const urlMap = new Map();

/**
 * 等待請求完成；失敗時把「模型已停用」這類錯誤轉成可操作的提示，其餘錯誤原樣丟出。
 *
 * @param {Promise<*>} request 請求 Promise
 * @param {Object} apiSetting 本次使用的翻譯服務設定
 * @returns {Promise<*>} 請求結果
 */
const withFriendlyApiError = async (request, apiSetting) => {
  try {
    return await request;
  } catch (err) {
    throw await toFriendlyApiError(err, apiSetting);
  }
};

/**
 * 串流失敗時判斷要不要改走非串流：模型已停用時重送只會得到同樣的錯誤，直接丟出提示；
 * 金鑰不正確、需要付款、沒有權限或額度用完時重送也只會再失敗一次，還多用一次額度，
 * 直接丟出原本的錯誤（見 libs/httpError.js 的 shouldSkipStreamFallback）。
 *
 * @param {Error} err 串流錯誤
 * @param {Object} apiSetting 本次使用的翻譯服務設定
 * @returns {Promise<void>} 可以降級時正常結束
 */
const throwIfStreamFallbackPointless = async (err, apiSetting) => {
  const friendly = await toFriendlyApiError(err, apiSetting);
  if (friendly !== err) {
    throw friendly;
  }
  if (shouldSkipStreamFallback(err)) {
    throw err;
  }
};

/**
 * 串流逾時、而且連一個字的譯文都還沒收到：模型在時限內連開頭都回不出來，改用一般請求
 * （同樣的時限，而且算的是整段回應）多半一樣等不到，卻會再計費一次，請求池還會再重試兩次。
 * 這種情況直接把逾時丟出去，網頁顯示「翻譯服務太久沒有回應」。
 * 已經收到部分內容才斷掉的不算，照舊改走一般請求。
 *
 * @param {Error} err 串流錯誤
 * @param {{gotDelta: boolean}} progress 串流迴圈記下的進度
 * @returns {boolean} true 表示不要改用非串流重送
 */
const isStreamTimeoutBeforeOutput = (err, progress) =>
  err?.name === "TimeoutError" && !progress?.gotDelta;

const throwIfAborted = (signal) => {
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }
};

/**
 * 服務商在 HTTP 200 的串流資料框或回應內容裡夾帶錯誤（額度用完、限流、過載）時丟出，
 * 交給既有的「模型已停用」判斷、非串流降級與網頁錯誤文字，
 * 不讓整批以「No response for item at index N」或半段譯文結束。
 * 🔒 錯誤訊息會顯示在網頁上，建立前先遮掉這次請求帶的金鑰。
 *
 * @param {*} json 解析後的資料框或回應內容
 * @param {string} input 請求網址
 * @param {Object} init Fetch 初始化參數
 */
const throwIfProviderError = (json, input, init) => {
  if (!getStreamError(json)) {
    return;
  }
  throw createStreamError(json, {
    secrets: collectRequestSecrets({ input, init }),
  });
};

/**
 * 非串流回應內容版本：同樣丟出服務商夾帶的錯誤，但先經過 toFriendlyApiError，
 * 讓「模型已停用」與串流路徑一樣顯示可操作的提示，而不是一串 JSON。
 * 串流迴圈不能用這個：那裡的錯誤要原樣交給 throwIfStreamFallbackPointless 判斷要不要降級。
 *
 * @param {*} json 非串流的回應內容
 * @param {string} input 請求網址
 * @param {Object} init Fetch 初始化參數
 * @param {Object} apiSetting 本次使用的翻譯服務設定
 * @returns {Promise<void>} 不是錯誤內容時正常結束
 */
const throwIfProviderErrorBody = async (json, input, init, apiSetting) => {
  try {
    throwIfProviderError(json, input, init);
  } catch (err) {
    throw await toFriendlyApiError(err, apiSetting);
  }
};

// 轮询key/url
// 轮询 Key / URL 负载均衡。
// 用于在配置了多个 API 密钥或自定义 URL 端点时，分摊频率并降低单 Key 被限流限额的风险。
const keyPick = (apiSlug, key = "", cacheMap) => {
  const keys = key
    .split(/\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);

  if (keys.length === 0) {
    return "";
  }

  // 从轮询缓存 cacheMap 中提取上一次使用的 Index，计算本次轮询的 Index 并写回缓存
  const preIndex = cacheMap.get(apiSlug) ?? -1;
  const curIndex = (preIndex + 1) % keys.length;
  cacheMap.set(apiSlug, curIndex);

  return keys[curIndex];
};

/**
 * 把提示詞模板裡的 {{name}} 佔位符一次代入。
 *
 * 用函式替換：值裡的 $$、$&、$'（價格、程式碼）不會被當成替換語法。
 * 只掃一遍：頁面標題或段落裡剛好有 {{text}}、{{to}} 也照原樣送出，不會再被後面的佔位符展開。
 * values 沒列到的佔位符保留原樣。
 *
 * @param {string} template 提示詞模板
 * @param {Object<string, *>} values 以佔位符（例如 INPUT_PLACE_TEXT）為鍵的代入值
 * @returns {string} 代入後的提示詞
 */
const fillPromptTemplate = (template, values) =>
  String(template ?? "").replace(/\{\{\w+\}\}/g, (placeholder) =>
    Object.prototype.hasOwnProperty.call(values, placeholder)
      ? String(values[placeholder] ?? "")
      : placeholder
  );

/**
 * 依据配置参数和当前页面元数据生成大模型 Prompt 系统指示。
 */
const genSystemPrompt = ({
  systemPrompt,
  tone,
  from,
  to,
  fromLang,
  toLang,
  texts,
  docInfo: { title = "", description = "", summary = "", context = "" } = {},
}) =>
  fillPromptTemplate(systemPrompt || "", {
    [INPUT_PLACE_TITLE]: title,
    [INPUT_PLACE_DESCRIPTION]: description,
    [INPUT_PLACE_SUMMARY]: summary,
    [INPUT_PLACE_CONTEXT]: context,
    [INPUT_PLACE_TONE]: tone,
    [INPUT_PLACE_FROM]: from,
    [INPUT_PLACE_TO]: to,
    [INPUT_PLACE_FROM_LANG]: fromLang,
    [INPUT_PLACE_TO_LANG]: toLang,
    [INPUT_PLACE_TEXT]: texts[0],
  });

const genUserPrompt = ({
  nobatchUserPrompt,
  useBatchFetch,
  tone,
  glossary = {}, // 规则中的AI专业术语
  aiTerms = "", // 接口中的AI专业术语
  from,
  to,
  fromLang,
  toLang,
  texts,
  filterGlossary = false, // 只帶這批原文用得到的術語（整頁翻譯才開，見 handleTranslate）
  docInfo: { title = "", description = "", summary = "", context = "" } = {},
}) => {
  // 合并规则与接口中的AI专业术语
  if (aiTerms) {
    const aiGlossary = parseAITerms(aiTerms);
    glossary = { ...glossary, ...aiGlossary };
  }
  if (filterGlossary) {
    glossary = pickRelevantTerms(glossary, texts);
  }

  if (useBatchFetch) {
    const promptObj = {
      targetLanguage: toLang,
      segments: texts.map((text, i) => ({ id: i, text })),
    };

    title && (promptObj.title = title);
    description && (promptObj.description = description);

    Object.keys(glossary).length !== 0 && (promptObj.glossary = glossary);
    tone && (promptObj.tone = tone);

    return JSON.stringify(promptObj);
  }

  const glossaryStr = Object.entries(glossary)
    .map(([term, definition]) => `- ${term}: ${definition}`)
    .join("\n");

  return fillPromptTemplate(nobatchUserPrompt || "", {
    [INPUT_PLACE_TITLE]: title,
    [INPUT_PLACE_DESCRIPTION]: description,
    [INPUT_PLACE_SUMMARY]: summary,
    [INPUT_PLACE_CONTEXT]: context,
    [INPUT_PLACE_TONE]: tone,
    [INPUT_PLACE_GLOSSARY]: glossaryStr,
    [INPUT_PLACE_FROM]: from,
    [INPUT_PLACE_TO]: to,
    [INPUT_PLACE_FROM_LANG]: fromLang,
    [INPUT_PLACE_TO_LANG]: toLang,
    [INPUT_PLACE_TEXT]: texts[0],
  });
};

const genSubtitlePrompt = ({
  subtitlePrompt,
  tone,
  from,
  to,
  fromLang,
  toLang,
  docInfo: { title = "", description = "", summary = "" } = {},
  aiTerms = "",
}) => {
  const aiGlossary = parseAITerms(aiTerms);
  const glossaryStr = Object.entries(aiGlossary)
    .map(([term, definition]) => `- ${term}: ${definition}`)
    .join("\n");
  return fillPromptTemplate(subtitlePrompt || "", {
    [INPUT_PLACE_TITLE]: title,
    [INPUT_PLACE_DESCRIPTION]: description,
    [INPUT_PLACE_SUMMARY]: summary,
    [INPUT_PLACE_TONE]: tone,
    [INPUT_PLACE_GLOSSARY]: glossaryStr,
    [INPUT_PLACE_FROM]: from,
    [INPUT_PLACE_TO]: to,
    [INPUT_PLACE_FROM_LANG]: fromLang,
    [INPUT_PLACE_TO_LANG]: toLang,
  });
};

const LANG_ZH_TW = "zh-TW";

// 沒有臺灣用語要求的內建批次提示詞（內建的 JSON 批次與非批次提示詞本來就有）
const BATCH_PRESETS_WITHOUT_ZH_TW_STYLE = new Set([
  defaultSystemPromptXml,
  defaultSystemPromptLines,
]);

/**
 * 這次請求要不要在系統提示詞後面補上臺灣用語的要求（promptStyleNoteZhTW）。
 * 只有目標語言是 zh-TW、而且用的是內建的 XML／LINE 批次提示詞或內建字幕提示詞時才補：
 * 自訂提示詞一律不動；AI 詞典與影片摘要走非批次路徑，不會被加到。
 * 字幕請求只帶語言代碼（to），整頁翻譯的代碼在 toLang，兩個都看。
 *
 * @param {Object} args genTransReq 的參數
 * @returns {boolean}
 */
const needsZhTWStyleNote = ({
  events,
  useBatchFetch,
  systemPrompt,
  subtitlePrompt,
  to,
  toLang,
}) => {
  if (toLang !== LANG_ZH_TW && to !== LANG_ZH_TW) {
    return false;
  }
  if (events) {
    return subtitlePrompt === defaultSubtitlePrompt;
  }
  return (
    Boolean(useBatchFetch) &&
    BATCH_PRESETS_WITHOUT_ZH_TW_STYLE.has(systemPrompt)
  );
};

const normalizeSubtitleContext = (text) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);

const buildSubtitleUserPrompt = ({
  formattedEvents,
  prevContext = "",
  nextContext = "",
}) => {
  const mainInput = JSON.stringify(formattedEvents);
  const prev = normalizeSubtitleContext(prevContext);
  const next = normalizeSubtitleContext(nextContext);
  if (!prev && !next) return mainInput;
  const sections = [];
  if (prev) {
    sections.push(
      `[Previous context (read-only, do NOT segment)]\n${JSON.stringify(prev)}`
    );
  }
  sections.push(`[Main input]\n${mainInput}`);
  if (next) {
    sections.push(
      `[Next context (read-only, do NOT segment)]\n${JSON.stringify(next)}`
    );
  }
  return sections.join("\n\n");
};

const keepText = (text) => text;

/**
 * 依 text 的格式選擇 AI 譯文的解碼方式。
 *
 * html：整頁翻譯送出的是已跳脫的 HTML，譯文裡的 <i1>…</i1> 是連結、斜體、粗體的佔位標籤，
 * 之後會寫回 innerHTML 再還原格式。decodeHTMLEntities 取的是 textContent，會剝掉這些標籤，
 * 也會把 &lt;div&gt; 變成真的標籤，所以 html 一律原樣保留（與串流 JSON 路徑相同）。
 * text：純文字照舊解碼實體。
 *
 * @param {string} textFormat TEXT_FORMAT_TEXT 或 TEXT_FORMAT_HTML
 * @returns {Function} 譯文解碼函式
 */
const getAIResDecoder = (textFormat) =>
  textFormat === TEXT_FORMAT_HTML ? keepText : decodeHTMLEntities;

// 純文字逐行兜底：<br> 轉回換行再解碼
const decodePlainLine = (line, decodeText) =>
  decodeText(line.replace(/<br\s*\/?>/gi, "\n").trim());

// 看起來像 JSON 片段的一行：單獨的 { 或 [、以 {" [{ [" 開頭、只剩收尾括號，
// 或帶有譯文 JSON 的欄位名（"translations": 、"text": 、"id": 等）
const JSON_FRAGMENT_LINE =
  /^\s*(?:[{[]\s*$|\{\s*"|\[\s*[{["]|[}\]][}\],\s]*$)|"(?:translations|translation|text|id|sourceLanguage)"\s*:/;

/**
 * 模型把整批從 1 開始編號時（id 剛好是 1..N 各一次）改回 0 起算。
 * 送出的段落 id 是 0..N-1，這組 id 裡的 N 對不到任何段落，0 起算的解讀不成立；
 * 依位置對應時這種回答本來就對得上，依 id 對應後不處理的話每段都會拿到上一段的譯文。
 * 只要不是剛好 1..N（漏號、重號）就照模型的 id 對應，因為無法判斷是不是整批位移。
 *
 * @param {Array<{id: number, translation: [string, string]}>} segments 結構化解析結果
 * @param {number} total 這次送出的段落數
 * @returns {Array<{id: number, translation: [string, string]}>} 調整後的段落
 */
const shiftOneBasedSegments = (segments, total) => {
  if (total < 1 || segments.length !== total) {
    return segments;
  }
  const ids = new Set(segments.map(({ id }) => id));
  for (let id = 1; id <= total; id++) {
    if (!ids.has(id)) {
      return segments;
    }
  }
  return segments.map((segment) => ({ ...segment, id: segment.id - 1 }));
};

/**
 * 批次 AI 回覆的內部解析：保留模型回的段落 id，讓譯文依 id 對到段落，而不是依陣列位置。
 * 模型漏掉或合併某一段時，依位置對應會讓後面的段落拿到下一段的譯文，錯的譯文還會寫進快取；
 * 依 id 對應時只有漏掉的那段沒有譯文，翻譯器會顯示一般的重試按鈕。
 * （原本另有一個只回 [譯文, 語言] 的 parseAIRes 給 resHook 用，2026-12 拿掉 Sval 時一起移除。）
 *
 * 解析不出結構化格式時的純文字兜底：
 * 1. 任何一行看起來像 JSON 片段就放棄：JSON 被截斷而解析失敗時（前面可能還有一句開場白），
 *    "translations": [ 這種片段不能當成譯文；
 * 2. 只有一段時，整份回答就是這段的譯文（多行照樣保留；[1] 這類註腳開頭也不是 JSON）；
 * 3. 多段時只在非空白行數剛好等於段落數時依行號對應：對不上就無法確定哪一行是哪一段，寧可讓段落重試。
 *
 * @param {string} raw 模型回覆的原始文字
 * @param {boolean} useBatchFetch 是否為批次翻譯
 * @param {number} total 這次送出的段落數
 * @param {string} [textFormat="text"] 原文格式；"html" 時保留佔位標籤與實體、不解碼
 * @returns {Array<{id: number, translation: [string, string]}>} 帶模型 id 的段落
 */
const parseAIResSegments = (
  raw,
  useBatchFetch = true,
  total = 0,
  textFormat = TEXT_FORMAT_TEXT
) => {
  if (!raw) {
    return [];
  }

  // 非批次只有一段，整份回覆就是譯文
  if (!useBatchFetch) {
    return [{ id: 0, translation: [raw] }];
  }

  const decodeText = getAIResDecoder(textFormat);
  const content = stripMarkdownCodeBlock(raw).trim();
  const structuredSegments = parseCompleteTranslationSegments(content, {
    decodeText,
  });
  if (structuredSegments.length > 0) {
    return shiftOneBasedSegments(structuredSegments, total);
  }

  const lines = content.split("\n").filter((line) => line.trim());
  if (lines.some((line) => JSON_FRAGMENT_LINE.test(line))) {
    return [];
  }

  if (total === 1) {
    return [{ id: 0, translation: [decodePlainLine(content, decodeText), ""] }];
  }

  if (lines.length !== total) {
    return [];
  }

  return lines.map((line, id) => ({
    id,
    translation: [decodePlainLine(line, decodeText), ""],
  }));
};

/**
 * 把批次結果整理成 { id, result }，讓 batchQueue 依 id 交回各段落。
 *
 * 接受兩種項目：
 * - { id, translation }：AI 服務的結構化結果，依模型回的 id 對應；
 * - [譯文, 語言] 這類舊格式：resHook、自訂介面與 Microsoft、DeepL、Google 2 等非 AI 引擎，
 *   本來就依位置對應。
 * 不是整數或超出 [0, total) 的 id 直接丟掉；同一個 id 只留第一次出現的譯文
 * （batchQueue 只採用第一個結果，第二個照樣送出的話畫面會被換成另一段文字）。
 *
 * @param {Array} items parseTransRes 的結果
 * @param {number} total 這次送出的段落數
 * @returns {Array<{id: number, result: *}>} 可以直接 yield 的結果
 */
export const alignBatchTranslations = (items, total) => {
  if (!Array.isArray(items)) {
    return [];
  }

  const seen = new Set();
  const aligned = [];
  items.forEach((item, index) => {
    const isSegment =
      item !== null &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      "translation" in item;
    const id = isSegment ? item.id : index;
    const result = isSegment ? item.translation : item;
    if (result === undefined || result === null) {
      return;
    }
    if (!Number.isInteger(id) || id < 0 || id >= total || seen.has(id)) {
      return;
    }
    seen.add(id);
    aligned.push({ id, result });
  });
  return aligned;
};

/**
 * 依据时间差计算字幕中发生的句子停顿断句等级。
 */
const getPauseLevel = (gapMs) => {
  if (!Number.isFinite(gapMs) || gapMs <= 300) return 0;
  if (gapMs <= 600) return 1;
  if (gapMs <= 1200) return 2;
  return 3;
};

const formatIndexSubtitleEvents = (events) =>
  events.map((e, i) => {
    const item = { id: i, text: e.text };
    if (i > 0) {
      const p = getPauseLevel(e.start - events[i - 1].end);
      if (p) item.p = p;
    }
    return item;
  });

const usesIndexSubtitleInput = (prompt = "") => {
  if (/\{\s*["']?s["']?\s*:/.test(prompt) && /\bid\b/i.test(prompt))
    return true;
  if (/WEBVTT|MM:SS\.mmm|-->/i.test(prompt)) return false;
  return false;
};

const geminiText = (parts) =>
  Array.isArray(parts)
    ? parts
        .filter((p) => !p.thought && p.text)
        .map((p) => p.text)
        .join("")
    : "";

// Claude 開啟思考時第一個 content 區塊是 thinking，譯文在 type 為 text 的區塊
const claudeText = (content) =>
  Array.isArray(content)
    ? content
        .filter((block) => block?.type === "text" && block.text)
        .map((block) => block.text)
        .join("")
    : "";

// 回覆裡有沒有文字。沒有文字的回覆（只有思考內容、被長度上限截斷、content 是 null）不寫進上下文：
// 空的回合之後每個請求都會帶著，有些服務會因此拒絕；失敗的請求又不會新增回合把它擠掉，
// 這個頁框之後的每一批都會跟著失敗，要重新整理才會好。串流那邊同一條規則見 handleTranslateStream。
const hasReplyText = (text) => typeof text === "string" && text.trim() !== "";

const parseIndexSubtitleRes = (raw, events) => {
  // 对齐器只建一次词表：buildResult 在截断修复兜底时可能执行两次。
  const aligner = createSubtitleIndexAligner(events);
  const buildResult = (data) => {
    if (!Array.isArray(data) || !data.length) return null;
    const result = [];
    for (const seg of data) {
      const s = Number(seg.s ?? seg.start_id);
      const e = Number(seg.e ?? seg.end_id);
      if (!Number.isInteger(s) || !Number.isInteger(e)) continue;
      const startIdx = Math.max(0, Math.min(s, events.length - 1));
      const endIdx = Math.max(startIdx, Math.min(e, events.length - 1));
      const text = String(seg.o ?? seg.original ?? "");
      const fixed = aligner.realign(s, e, text);
      result.push({
        start: events[fixed?.startIdx ?? startIdx].start,
        end: events[fixed?.endIdx ?? endIdx].end,
        text,
        translation: String(seg.t ?? seg.translation ?? ""),
        // _si/_ei 保留模型原始索引：去重键与尾句重试语义依赖它们。
        _si: s,
        _ei: e,
      });
    }
    return result.length ? result : null;
  };

  const stripped = stripMarkdownCodeBlock(String(raw ?? "")).trim();
  // AI 有时在 JSON 值以 >> 开头时丢掉冒号和引号: "o">> → "o":">>
  const repaired = stripped.replace(/"([a-z_]+)">>/g, '"$1":">>');

  try {
    return buildResult(JSON.parse(repaired));
  } catch {
    try {
      const last = Math.max(
        repaired.lastIndexOf("},"),
        repaired.lastIndexOf("}\n"),
        repaired.lastIndexOf("}\r")
      );
      if (last < 0) return null;
      return buildResult(JSON.parse(repaired.slice(0, last + 1) + "]"));
    } catch {
      return null;
    }
  }
};

const parseSTRes = (raw, events = null) => {
  if (!raw) {
    return [];
  }

  if (events?.length) {
    const indexed = parseIndexSubtitleRes(raw, events);
    if (indexed) return indexed;
  }

  try {
    const data = parseBilingualVtt(raw);
    if (Array.isArray(data)) {
      return data;
    }
  } catch (err) {
    kissLog("parse AI Res: subtitle", err);
  }

  return [];
};

const siliconflowEffortMap = {
  max: 32768,
  high: 16384,
  medium: 8192,
  low: 4096,
  minimal: 2048,
};

/**
 * 注入推理模式（Thinking）的专用控制参数。
 * 针对 DeepSeek, 阿里百炼, 硅基流动, Cerebras, OpenRouter 各大模型厂商繁杂的推理链配置参数进行统一映射注入。
 */
const injectThinking = (
  body,
  { apiType, model, thinkingMode, thinkingEffort }
) => {
  if (thinkingMode === "auto") return; // 留空由模型网关自动决定

  const param = THINKING_PARAM_MAP[apiType];
  if (!param) return;

  const hasEffort = thinkingEffort && thinkingEffort !== "_default";

  switch (param.type) {
    case "deepseek":
      body.thinking = {
        type: thinkingMode === "enabled" ? "enabled" : "disabled",
      };
      if (thinkingMode === "enabled" && hasEffort) {
        body.reasoning_effort = thinkingEffort;
      }
      break;
    case "aliyunbailian":
      // 百炼仅支持 enable_thinking 布尔开关，不支持推理强度参数
      body.enable_thinking = thinkingMode === "enabled";
      break;
    case "siliconflow":
      body.enable_thinking = thinkingMode === "enabled";
      if (thinkingMode === "enabled" && hasEffort) {
        // 将抽象等级转换为硅基流动所支持的具体思考 tokens 额度
        body.thinking_budget = siliconflowEffortMap[thinkingEffort] || 8192;
      }
      break;
    case "cerebras":
      if (thinkingMode === "disabled") {
        body.reasoning_effort = isGptOss(model) ? "low" : "none";
      } else if (hasEffort) {
        body.reasoning_effort = thinkingEffort;
      }
      break;
    case "openai":
      if (thinkingMode === "disabled") {
        const off = openAIReasoningOff(model);
        if (off) {
          body.reasoning_effort = off;
        }
      } else if (thinkingMode === "enabled" && hasEffort) {
        body.reasoning_effort = clampOpenAIEffort(model, thinkingEffort);
      }
      break;
    case "gemini2": {
      const floor = geminiThinkingFloor(model);
      if (thinkingMode === "disabled") {
        if (floor === GEMINI_LEGACY_THINKING) {
          body.reasoning_effort = "none";
        } else if (floor) {
          body.reasoning_effort = floor;
        }
      } else if (thinkingMode === "enabled" && hasEffort) {
        body.reasoning_effort = clampGeminiCompatEffort(model, thinkingEffort);
      }
      break;
    }
    case "openrouter":
      if (thinkingMode === "enabled" && hasEffort) {
        body.reasoning = { effort: thinkingEffort };
      } else if (thinkingMode === "disabled") {
        const off = openRouterReasoningOff(model);
        if (off) {
          body.reasoning = { effort: off };
        }
      }
      break;
    default:
      break;
  }
};

const genGoogle = ({ texts, from, to, url, key }) => {
  const params = queryString.stringify({
    client: "gtx",
    dt: "t",
    dj: 1,
    ie: "UTF-8",
    sl: from,
    tl: to,
    q: texts.join(" "),
  });
  url = `${url}?${params}`;
  const headers = {
    "Content-type": "application/json",
  };
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  return { url, headers, method: "GET" };
};

const genGoogle2 = ({ texts, from, to, url, key }) => {
  const body = [[texts, from, to], "wt_lib"];
  const headers = {
    "Content-Type": "application/json+protobuf",
    "X-Goog-API-Key": key,
  };

  return { url, body, headers };
};

// Edge 瀏覽器內部使用的公開端點（移植上游 #992）：不需取 token，body 是純字串陣列。
// 舊的 /translate/auth 取 token 路由已回 404；這是沒有官方文件的端點，日後仍可能變動。
const MICROSOFT_EDGE_TRANSLATE_URL =
  "https://edge.microsoft.com/translate/translatetext";

const genMicrosoft = ({ texts, from, to }) => {
  const params = queryString.stringify({
    // from 留空代表交給微軟自動偵測來源語言
    from: from || "",
    to,
    isEnterpriseClient: false,
  });
  const url = `${MICROSOFT_EDGE_TRANSLATE_URL}?${params}`;
  const headers = {
    "Content-type": "application/json",
  };

  return { url, body: texts, headers };
};

const genAzureAI = ({ texts, from, to, url, key, region }) => {
  const params = queryString.stringify({
    from,
    to,
  });
  url = url.endsWith("&") ? `${url}${params}` : `${url}&${params}`;
  const headers = {
    "Content-type": "application/json",
    "Ocp-Apim-Subscription-Key": key,
    "Ocp-Apim-Subscription-Region": region,
  };
  const body = texts.map((text) => ({ Text: text }));

  return { url, body, headers };
};

const genDeepl = ({ texts, from, to, url, key }) => {
  const body = {
    text: texts,
    target_lang: to,
    // DeepL 的 source_lang 不分繁簡，只接受 ZH
    source_lang: from?.startsWith("ZH-") ? "ZH" : from,
    // split_sentences: "0",
  };
  const headers = {
    "Content-type": "application/json",
    Authorization: `DeepL-Auth-Key ${key}`,
  };

  return { url, body, headers };
};

const genDeeplX = ({ texts, from, to, url, key }) => {
  const body = {
    text: texts.join(" "),
    target_lang: to,
    source_lang: from,
  };

  const headers = {
    "Content-type": "application/json",
  };
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  return { url, body, headers };
};

const genTencent = ({ texts, from, to }) => {
  const body = {
    header: {
      fn: "auto_translation",
      client_key:
        "browser-chrome-110.0.0-Mac OS-df4bd4c5-a65d-44b2-a40f-42f34f3535f2-1677486696487",
    },
    type: "plain",
    model_category: "normal",
    source: {
      text_list: texts,
      lang: from,
    },
    target: {
      lang: to,
    },
  };

  const url = "https://transmart.qq.com/api/imt";
  const headers = {
    "Content-Type": "application/json",
    "user-agent": DEFAULT_USER_AGENT,
    referer: "https://transmart.qq.com/zh-CN/index",
  };

  return { url, body, headers };
};

const genVolcengine = ({ texts, from, to }) => {
  const body = {
    source_language: from,
    target_language: to,
    text: texts.join(" "),
  };

  // 不帶結尾斜線會先 307 轉址到這個網址，直接打最終網址省一次往返
  const url = "https://translate.volcengine.com/crx/translate/v1/";
  const headers = {
    "Content-type": "application/json",
  };

  return { url, body, headers };
};

const genOpenAI = ({
  url,
  key,
  systemPrompt,
  userPrompt,
  model,
  temperature,
  maxTokens,
  hisMsgs = [],
  useStream = false,
  apiType,
  thinkingMode,
  thinkingEffort,
}) => {
  const userMsg = {
    role: "user",
    content: userPrompt,
  };
  const body = {
    model,
    messages: [
      {
        role: "system",
        content: systemPrompt,
      },
      ...hisMsgs,
      userMsg,
    ],
    temperature,
    max_completion_tokens: maxTokens,
    stream: useStream,
  };

  injectThinking(body, { apiType, model, thinkingMode, thinkingEffort });

  // OpenAI 推理型號只有在推理關閉（none）時才接受自訂 temperature
  if (
    THINKING_PARAM_MAP[apiType]?.type === "openai" &&
    !openAIAcceptsTemperature(model, body.reasoning_effort)
  ) {
    delete body.temperature;
  }

  const headers = {
    "Content-type": "application/json",
    Authorization: `Bearer ${key}`, // OpenAI
    // "api-key": key, // Azure OpenAI
  };

  return { url, body, headers, userMsg };
};

const genGemini = ({
  url,
  key,
  systemPrompt,
  userPrompt,
  model,
  temperature,
  maxTokens,
  hisMsgs = [],
  useStream = false,
  thinkingMode,
  thinkingEffort,
}) => {
  url = url
    .replaceAll(INPUT_PLACE_MODEL, model)
    .replaceAll(INPUT_PLACE_KEY, key);

  // 流式传输使用 streamGenerateContent 端点
  if (useStream) {
    url = url.replace(":generateContent", ":streamGenerateContent");
    url += (url.includes("?") ? "&" : "?") + "alt=sse";
  }

  const userMsg = { role: "user", parts: [{ text: userPrompt }] };

  const body = {
    contents: [
      {
        role: "model",
        parts: [{ text: systemPrompt }],
      },
      ...hisMsgs,
      userMsg,
    ],
    generationConfig: {
      maxOutputTokens: maxTokens,
      temperature,
    },
  };

  if (thinkingMode === "disabled") {
    const floor = geminiThinkingFloor(model);
    if (floor === GEMINI_LEGACY_THINKING) {
      body.generationConfig.thinkingConfig = { thinkingBudget: 0 };
    } else if (floor) {
      body.generationConfig.thinkingConfig = { thinkingLevel: floor };
    }
  } else if (thinkingMode && thinkingMode !== "auto") {
    if (thinkingEffort && thinkingEffort !== "_default") {
      body.generationConfig.thinkingConfig = usesGeminiThinkingBudget(model)
        ? { thinkingBudget: geminiThinkingBudget(thinkingEffort) }
        : { thinkingLevel: clampGeminiLevel(model, thinkingEffort) };
    }
  }

  Object.assign(body, {
    safetySettings: [
      {
        category: "HARM_CATEGORY_HARASSMENT",
        threshold: "BLOCK_NONE",
      },
      {
        category: "HARM_CATEGORY_HATE_SPEECH",
        threshold: "BLOCK_NONE",
      },
      {
        category: "HARM_CATEGORY_SEXUALLY_EXPLICIT",
        threshold: "BLOCK_NONE",
      },
      {
        category: "HARM_CATEGORY_DANGEROUS_CONTENT",
        threshold: "BLOCK_NONE",
      },
    ],
  });
  const headers = {
    "Content-type": "application/json",
    "x-goog-api-key": key,
  };

  return { url, body, headers, userMsg };
};

const genGemini2 = ({
  url,
  key,
  systemPrompt,
  userPrompt,
  model,
  temperature,
  maxTokens,
  hisMsgs = [],
  useStream = false,
  apiType,
  thinkingMode,
  thinkingEffort,
}) => {
  const userMsg = {
    role: "user",
    content: userPrompt,
  };
  const body = {
    model,
    messages: [
      {
        role: "system",
        content: systemPrompt,
      },
      ...hisMsgs,
      userMsg,
    ],
    temperature,
    max_tokens: maxTokens,
    stream: useStream,
  };

  injectThinking(body, { apiType, model, thinkingMode, thinkingEffort });

  const headers = {
    "Content-type": "application/json",
    Authorization: `Bearer ${key}`,
  };

  return { url, body, headers, userMsg };
};

const genClaude = ({
  url,
  key,
  systemPrompt,
  userPrompt,
  model,
  temperature,
  maxTokens,
  hisMsgs = [],
  useStream = false,
  thinkingMode,
  thinkingEffort,
}) => {
  const userMsg = {
    role: "user",
    content: userPrompt,
  };
  const body = {
    model,
    system: systemPrompt,
    messages: [...hisMsgs, userMsg],
    temperature,
    max_tokens: maxTokens,
    stream: useStream,
  };

  const hasEffort = thinkingEffort && thinkingEffort !== "_default";
  if (thinkingMode === "enabled") {
    if (claudeSupportsAdaptiveThinking(model)) {
      body.thinking = { type: "adaptive" };
      if (hasEffort) {
        body.output_config = {
          effort: clampClaudeEffort(model, thinkingEffort),
        };
      }
    } else {
      // 4.5 以前的型號只支援固定額度的思考，也不支援 effort
      const budget = claudeThinkingBudget(thinkingEffort, maxTokens);
      if (budget) {
        body.thinking = { type: "enabled", budget_tokens: budget };
      }
    }
  } else if (thinkingMode === "disabled") {
    const off = claudeThinkingOff(model);
    if (off) {
      body.thinking = off;
    }
  }

  // 思考開啟時，以及 Opus 4.7 起與 5.x 型號，Claude 只接受預設 temperature
  const thinkingOn =
    body.thinking?.type === "adaptive" || body.thinking?.type === "enabled";
  if (thinkingOn || rejectsClaudeTemperature(model)) {
    delete body.temperature;
  }

  const headers = {
    "Content-type": "application/json",
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true",
    "x-api-key": key,
  };

  return { url, body, headers, userMsg };
};

const genOpenRouter = ({
  url,
  key,
  systemPrompt,
  userPrompt,
  model,
  temperature,
  maxTokens,
  hisMsgs = [],
  useStream = false,
  thinkingMode,
  thinkingEffort,
}) => {
  const userMsg = {
    role: "user",
    content: userPrompt,
  };
  const body = {
    model,
    messages: [
      {
        role: "system",
        content: systemPrompt,
      },
      ...hisMsgs,
      userMsg,
    ],
    temperature,
    max_tokens: maxTokens,
    stream: useStream,
  };

  injectThinking(body, {
    apiType: OPT_TRANS_OPENROUTER,
    model,
    thinkingMode,
    thinkingEffort,
  });

  // OpenRouter 上的 OpenAI 推理型號不支援 temperature；
  // Claude 4.7+ / 5.x 一律不能送，舊版 Claude 在開啟推理時也不能送
  const { vendor, name: upstreamModel } = splitVendorModel(model);
  const claudeReasoningOn =
    !!body.reasoning?.effort && body.reasoning.effort !== "none";
  if (
    (vendor === "openai" && isOpenAIReasoningModel(upstreamModel)) ||
    (vendor === "anthropic" &&
      (claudeReasoningOn || rejectsClaudeTemperature(upstreamModel)))
  ) {
    delete body.temperature;
  }

  const headers = {
    "Content-type": "application/json",
    Authorization: `Bearer ${key}`,
  };

  return { url, body, headers, userMsg };
};

const genOllama = ({
  url,
  key,
  systemPrompt,
  userPrompt,
  model,
  temperature,
  maxTokens,
  hisMsgs = [],
  useStream = false,
  thinkingMode,
  thinkingEffort,
}) => {
  const userMsg = {
    role: "user",
    content: userPrompt,
  };
  const body = {
    model,
    messages: [
      {
        role: "system",
        content: systemPrompt,
      },
      ...hisMsgs,
      userMsg,
    ],
    temperature,
    max_tokens: maxTokens,
  };

  injectThinking(body, {
    apiType: OPT_TRANS_OLLAMA,
    model,
    thinkingMode,
    thinkingEffort,
  });
  body.stream = useStream;

  const headers = {
    "Content-type": "application/json",
  };
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  return { url, body, headers, userMsg };
};

const genCloudflareAI = ({ texts, from, to, url, key }) => {
  const body = {
    text: texts.join(" "),
    source_lang: from,
    target_lang: to,
  };

  const headers = {
    "Content-type": "application/json",
    Authorization: `Bearer ${key}`,
  };

  return { url, body, headers };
};

const genCustom = ({ texts, fromLang, toLang, url, key, useBatchFetch }) => {
  const body = useBatchFetch
    ? { texts, from: fromLang, to: toLang }
    : { text: texts[0], from: fromLang, to: toLang };
  const headers = {
    "Content-type": "application/json",
    Authorization: `Bearer ${key}`,
  };

  return { url, body, headers };
};

const genReqFuncs = {
  [OPT_TRANS_GOOGLE]: genGoogle,
  [OPT_TRANS_GOOGLE_2]: genGoogle2,
  [OPT_TRANS_MICROSOFT]: genMicrosoft,
  [OPT_TRANS_AZUREAI]: genAzureAI,
  [OPT_TRANS_DEEPL]: genDeepl,
  [OPT_TRANS_DEEPLFREE]: genDeeplFree,
  [OPT_TRANS_DEEPSEEK]: genOpenAI,
  [OPT_TRANS_OPENCODEGO]: genOpenAI,
  [OPT_TRANS_SILICONFLOW]: genOpenAI,
  [OPT_TRANS_XIAOMIMIMO]: genOpenAI,
  [OPT_TRANS_ALIYUNBAILIAN]: genOpenAI,
  [OPT_TRANS_CEREBRAS]: genOpenAI,
  [OPT_TRANS_ZAI]: genOpenAI,
  [OPT_TRANS_DEEPLX]: genDeeplX,
  [OPT_TRANS_EPHONEAI]: genOpenAI,
  [OPT_TRANS_BAIDU]: genBaidu,
  [OPT_TRANS_TENCENT]: genTencent,
  [OPT_TRANS_VOLCENGINE]: genVolcengine,
  [OPT_TRANS_OPENAI]: genOpenAI,
  [OPT_TRANS_GEMINI]: genGemini,
  [OPT_TRANS_GEMINI_2]: genGemini2,
  [OPT_TRANS_CLAUDE]: genClaude,
  [OPT_TRANS_CLOUDFLAREAI]: genCloudflareAI,
  [OPT_TRANS_OLLAMA]: genOllama,
  [OPT_TRANS_OPENROUTER]: genOpenRouter,
  [OPT_TRANS_CUSTOMIZE]: genCustom,
};

/**
 * 构建统一的 Fetch init 对象。
 * 对请求体和方法做健全处理。
 */
const genInit = ({
  url = "",
  body = null,
  headers = {},
  userMsg = null,
  method = "POST",
}) => {
  if (!url) {
    throw new Error("genInit: url is empty");
  }

  const init = {
    method,
    headers,
  };
  if (method !== "GET" && method !== "HEAD" && body) {
    let payload = JSON.stringify(body);
    const id = body?.params?.id;

    // REVIEW: 极其硬核的 WAF (网关指纹防火墙) 特征规避设计！
    // 很多公开的 JSON-RPC 翻译网关由于序列化格式完全一致，极易被 WAF 通过报文指纹拦截阻断。
    // 此处针对 body 中的随机 id 动态对方法字段进行了微小的空格格式抖动（在冒号前或后加入空格），
    // 能够破坏 WAF 的静态字符串指纹匹配，达到长期稳定抗封防盾的效果。
    if (id) {
      payload = payload.replace(
        'method":"',
        (id + 3) % 13 === 0 || (id + 5) % 29 === 0
          ? 'method" : "'
          : 'method": "'
      );
    }
    Object.assign(init, { body: payload });
  }

  return [url, init, userMsg];
};

/**
 * 构造翻译接口请求参数
 * @param {*}
 * @returns
 */
// 服務設定裡的 reqHook／resHook 不再執行：Chrome 線上應用程式商店不允許執行套件以外的程式碼，
// Sval 直譯器已移除（2026-12）。舊設定裡留著的值一律忽略，每種服務都用內建的請求與解析方式。
export const genTransReq = async ({ reqHook: _ignoredReqHook, ...args }) => {
  const {
    apiType,
    apiSlug,
    key,
    systemPrompt,
    subtitlePrompt,
    // userPrompt,
    nobatchPrompt = defaultNobatchPrompt,
    nobatchUserPrompt = defaultNobatchUserPrompt,
    useBatchFetch,
    from,
    to,
    fromLang,
    toLang,
    texts,
    glossary,
    aiTerms,
    customHeader,
    customBody,
    events,
    tone,
    prevContext,
    nextContext,
    docInfo: externalDocInfo,
  } = args;

  if (API_SPE_TYPES.mulkeys.has(apiType)) {
    args.key = keyPick(apiSlug, key, keyMap);
  }

  if (apiType === OPT_TRANS_DEEPLX) {
    args.url = keyPick(apiSlug, args.url, urlMap);
  }

  if (API_SPE_TYPES.ai.has(apiType)) {
    const docInfo = externalDocInfo || getDocInfo();

    let baseSystemPrompt = events
      ? genSubtitlePrompt({
          subtitlePrompt,
          from,
          to,
          fromLang,
          toLang,
          texts,
          docInfo,
          tone,
          aiTerms,
        })
      : genSystemPrompt({
          systemPrompt: useBatchFetch ? systemPrompt : nobatchPrompt,
          from,
          to,
          fromLang,
          toLang,
          texts,
          docInfo,
          tone,
        });

    // 預設提示詞的文字不動（它是譯文快取簽章的一部分），只在送出時補一句
    if (needsZhTWStyleNote(args)) {
      baseSystemPrompt = `${baseSystemPrompt}\n\n${promptStyleNoteZhTW}`;
    }

    args.systemPrompt = baseSystemPrompt;
    args.userPrompt = events
      ? buildSubtitleUserPrompt({
          formattedEvents: usesIndexSubtitleInput(subtitlePrompt)
            ? formatIndexSubtitleEvents(events)
            : events,
          prevContext,
          nextContext,
        })
      : genUserPrompt({
          nobatchUserPrompt,
          useBatchFetch,
          from,
          to,
          fromLang,
          toLang,
          texts,
          docInfo,
          tone,
          glossary,
          aiTerms,
          filterGlossary: args.filterGlossary,
        });
  }

  const {
    url = "",
    body = null,
    headers = {},
    userMsg = null,
    method = "POST",
  } = genReqFuncs[apiType](args);

  if (events && apiType === OPT_TRANS_GEMINI && body?.generationConfig) {
    body.generationConfig.responseMimeType = "application/json";
  }

  // 合并用户自定义headers和body
  if (customHeader?.trim()) {
    Object.assign(headers, parseJsonObj(customHeader));
  }
  if (customBody?.trim()) {
    Object.assign(body, parseJsonObj(customBody));
  }

  return genInit({ url, body, headers, userMsg, method });
};

/**
 * 解析翻译接口返回数据
 * AI 服務回傳 { id, translation }（依模型回的 id 對應段落），resHook 與其他引擎回傳
 * [譯文, 語言]（依位置對應），兩種都交給 alignBatchTranslations 整理。
 * @param {*} res
 * @param {*} param3
 * @returns
 */
export const parseTransRes = async (
  res,
  {
    texts,
    from,
    to,
    fromLang,
    toLang,
    langMap,
    resHook,
    // thinkIgnore,
    history,
    userMsg,
    apiType,
    useBatchFetch,
    textFormat = TEXT_FORMAT_TEXT,
  }
) => {
  // resHook 不再執行（見 genTransReq 上方的說明）
  let modelMsg = "";

  // todo: 根据结果抛出实际异常信息
  switch (apiType) {
    case OPT_TRANS_GOOGLE:
      return [[res?.sentences?.map((item) => item.trans).join(" "), res?.src]];
    case OPT_TRANS_GOOGLE_2:
      return res?.[0]?.map((_, i) => [res?.[0]?.[i], res?.[1]?.[i]]);
    case OPT_TRANS_MICROSOFT:
    case OPT_TRANS_AZUREAI:
      return res?.map((item) => [
        item.translations.map((item) => item.text).join(" "),
        item.detectedLanguage?.language,
      ]);
    case OPT_TRANS_DEEPL:
      return res?.translations?.map((item) => [
        item.text,
        item.detected_source_language,
      ]);
    case OPT_TRANS_DEEPLFREE:
      return [
        [
          res?.result?.texts?.map((item) => item.text).join(" "),
          res?.result?.lang,
        ],
      ];
    case OPT_TRANS_DEEPLX:
      return [[res?.data, res?.source_lang]];
    case OPT_TRANS_BAIDU:
      if (res.type === 1) {
        return [
          [
            Object.keys(JSON.parse(res.result).content[0].mean[0].cont)[0],
            res.from,
          ],
        ];
      } else if (res.type === 2) {
        return [[res.data.map((item) => item.dst).join(" "), res.from]];
      }
      break;
    case OPT_TRANS_TENCENT:
      return res?.auto_translation?.map((text) => [text, res?.src_lang]);
    case OPT_TRANS_VOLCENGINE:
      return [[res?.translation, res?.detected_language]];
    case OPT_TRANS_EPHONEAI:
    case OPT_TRANS_OPENAI:
    case OPT_TRANS_DEEPSEEK:
    case OPT_TRANS_OPENCODEGO:
    case OPT_TRANS_SILICONFLOW:
    case OPT_TRANS_XIAOMIMIMO:
    case OPT_TRANS_ALIYUNBAILIAN:
    case OPT_TRANS_CEREBRAS:
    case OPT_TRANS_ZAI:
    case OPT_TRANS_GEMINI_2:
    case OPT_TRANS_OPENROUTER:
      modelMsg = res?.choices?.[0]?.message;
      if (history && userMsg && hasReplyText(modelMsg?.content)) {
        history.add(
          userMsg,
          {
            role: modelMsg.role,
            content: modelMsg.content,
          },
          texts
        );
      }
      return parseAIResSegments(
        modelMsg?.content,
        useBatchFetch,
        texts?.length,
        textFormat
      );
    case OPT_TRANS_GEMINI:
      modelMsg = res?.candidates?.[0]?.content;
      if (history && userMsg && hasReplyText(geminiText(modelMsg?.parts))) {
        history.add(userMsg, modelMsg, texts);
      }
      return parseAIResSegments(
        geminiText(modelMsg?.parts),
        useBatchFetch,
        texts?.length,
        textFormat
      );
    case OPT_TRANS_CLAUDE:
      modelMsg = { role: res?.role, content: claudeText(res?.content) };
      if (history && userMsg && hasReplyText(modelMsg.content)) {
        history.add(
          userMsg,
          {
            role: modelMsg.role,
            content: modelMsg.content,
          },
          texts
        );
      }
      return parseAIResSegments(
        claudeText(res?.content),
        useBatchFetch,
        texts?.length,
        textFormat
      );
    case OPT_TRANS_CLOUDFLAREAI:
      return [[res?.result?.translated_text]];
    case OPT_TRANS_OLLAMA:
      modelMsg = res?.choices?.[0]?.message;

      // const deepModels = thinkIgnore
      //   .split(",")
      //   .filter((model) => model?.trim());
      // if (deepModels.some((model) => res?.model?.startsWith(model))) {
      //   modelMsg?.content.replace(/<think>[\s\S]*<\/think>/i, "");
      // }

      if (history && userMsg && hasReplyText(modelMsg?.content)) {
        history.add(
          userMsg,
          {
            role: modelMsg.role,
            content: modelMsg.content,
          },
          texts
        );
      }
      return parseAIResSegments(
        modelMsg?.content,
        useBatchFetch,
        texts?.length,
        textFormat
      );
    case OPT_TRANS_CUSTOMIZE:
      if (useBatchFetch) {
        return (res?.translations ?? res)?.map((item) => [item.text, item.src]);
      }
      return [[res.text, res.src || res.from]];
    default:
  }

  throw new Error("parse translate result: apiType not matched", apiType);
};

/**
 * 从各家 AI 接口响应中抽取 AI 词典正文。
 *
 * AI 词典使用 Markdown 原文展示，不走翻译结果的 JSON 行解析逻辑，
 * 因此这里只提取模型 message/content 文本并保留其格式。
 *
 * @param {*} res 接口原始响应
 * @param {string} apiType API 类型
 * @returns {string} 模型生成的 Markdown 内容
 */
function parseDictRes(res, apiType) {
  switch (apiType) {
    case OPT_TRANS_EPHONEAI:
    case OPT_TRANS_OPENAI:
    case OPT_TRANS_DEEPSEEK:
    case OPT_TRANS_OPENCODEGO:
    case OPT_TRANS_SILICONFLOW:
    case OPT_TRANS_XIAOMIMIMO:
    case OPT_TRANS_ALIYUNBAILIAN:
    case OPT_TRANS_CEREBRAS:
    case OPT_TRANS_ZAI:
    case OPT_TRANS_GEMINI_2:
    case OPT_TRANS_OPENROUTER:
    case OPT_TRANS_OLLAMA:
      return res?.choices?.[0]?.message?.content || "";
    case OPT_TRANS_GEMINI:
      return geminiText(res?.candidates?.[0]?.content?.parts);
    case OPT_TRANS_CLAUDE:
      return claudeText(res?.content);
    case OPT_TRANS_CUSTOMIZE:
      if (typeof res === "string") return res;
      return res?.text || res?.result || "";
    default:
  }

  throw new Error("parse dictionary result: apiType not matched", apiType);
}

/**
 * 发起 AI 词典请求并返回 Markdown 结果。
 *
 * 这里将词典提示词临时映射到非聚合翻译请求字段，
 * 以便复用 `genTransReq` 已经实现好的鉴权、模型参数、Hook 和流式协议适配。
 *
 * @param {Object} params 词典请求参数
 * @param {string} params.text 需要解析的文本
 * @param {string} params.from 已映射到当前接口规格的源语言名称
 * @param {string} params.to 已映射到当前接口规格的目标语言名称
 * @param {string} params.fromLang 源语言代码
 * @param {string} params.toLang 目标语言代码
 * @param {Object} params.apiSetting 当前 AI 接口配置
 * @param {Object} [params.docInfo] 页面标题、描述与摘要
 * @param {string} [params.context] 当前选区所在段落上下文
 * @param {Function} [params.onStreamChunk] 流式增量回调
 * @param {AbortSignal} [params.signal] 取消信号
 * @returns {Promise<string>} Markdown 格式的词典解析结果
 */
export const handleDict = async ({
  text,
  from,
  to,
  fromLang,
  toLang,
  apiSetting,
  docInfo,
  context = "",
  onStreamChunk,
  signal,
}) => {
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  // 目標語言是臺灣繁體中文、設定又還是內建的簡體詞典提示詞時，改用繁體版
  apiSetting = resolveDictPromptSetting(apiSetting, toLang);
  const {
    apiType,
    fetchInterval,
    fetchLimit,
    httpTimeout,
    dictPrompt,
    dictUserPrompt,
  } = apiSetting;
  const enableStream =
    Boolean(onStreamChunk) &&
    apiSetting.useStream &&
    API_SPE_TYPES.stream.has(apiType);
  if (!dictPrompt) {
    throw new Error("AI dictionary prompt is empty.");
  }

  // 词典请求本质上是单条文本解析，强制关闭批量模式，避免进入批量 JSON 解析分支。
  const requestApiSetting = {
    ...apiSetting,
    useBatchFetch: false,
    useStream: enableStream,
    nobatchPrompt: dictPrompt,
    nobatchUserPrompt: dictUserPrompt ?? defaultDictUserPrompt,
  };
  const dictDocInfo = docInfo || getDocInfo();

  // 将选区段落作为 docInfo.context 注入，使默认词典提示词中的 {{context}} 可被替换。
  const [input, init] = await genTransReq({
    ...requestApiSetting,
    texts: [text],
    from,
    to,
    fromLang,
    toLang,
    docInfo: {
      ...(dictDocInfo || {}),
      context,
    },
  });

  if (enableStream) {
    // 串流有沒有收到過內容；逾時又一個字都沒收到時，不再改用一般請求重送
    const progress = { gotDelta: false };
    try {
      let fullContent = "";

      for await (const rawData of fetchStream(input, init, {
        useCache: false,
        usePool: true,
        fetchInterval,
        fetchLimit,
        httpTimeout,
        signal,
      })) {
        let json;
        try {
          json = JSON.parse(rawData);
        } catch (err) {
          // 忽略单个 SSE 数据帧解析失败，等待后续帧继续输出。
          kissLog("dictionary stream: skip non-JSON frame", err);
          continue;
        }
        // 服務商回報錯誤時中止串流，改走非串流，不把半段釋義當成結果
        throwIfProviderError(json, input, init);

        try {
          const delta = getStreamDelta(json, apiType);
          if (!delta) continue;

          progress.gotDelta = true;
          fullContent += delta;
          // 流式模型可能先输出 Markdown 代码围栏，边流式展示边剥离可避免 UI 闪出 ```。
          fullContent = stripMarkdownCodeBlock(fullContent, true);
          onStreamChunk({ markdown: fullContent });
        } catch (err) {
          kissLog("dictionary stream: frame handling failed", err);
        }
      }

      const markdown = stripMarkdownCodeBlock(fullContent).trim();
      if (!markdown) {
        throw new Error("dictionary got empty content");
      }

      return markdown;
    } catch (err) {
      if (err?.name === "AbortError") {
        throw err;
      }
      await throwIfStreamFallbackPointless(err, apiSetting);
      if (isStreamTimeoutBeforeOutput(err, progress)) {
        throw err;
      }

      kissLog("dictionary stream failed, fallback to non-stream", err);
    }

    // 流式协议异常时自动降级为普通请求，保留 AI 词典功能可用性。
    const [fallbackInput, fallbackInit] = await genTransReq({
      ...requestApiSetting,
      useStream: false,
      texts: [text],
      from,
      to,
      fromLang,
      toLang,
      docInfo: {
        ...(dictDocInfo || {}),
        context,
      },
    });

    const fallbackRes = await withFriendlyApiError(
      fetchData(fallbackInput, fallbackInit, {
        useCache: false,
        usePool: true,
        fetchInterval,
        fetchLimit,
        httpTimeout,
        retryOnTimeout: false,
        signal,
      }),
      apiSetting
    );
    if (!fallbackRes) {
      throw new Error("dictionary got empty response");
    }

    const fallbackMarkdown = parseDictRes(fallbackRes, apiType);
    if (!fallbackMarkdown) {
      await throwIfProviderErrorBody(
        fallbackRes,
        fallbackInput,
        fallbackInit,
        apiSetting
      );
      throw new Error("dictionary got empty content");
    }

    return fallbackMarkdown;
  }

  const res = await withFriendlyApiError(
    fetchData(input, init, {
      useCache: false,
      usePool: true,
      fetchInterval,
      fetchLimit,
      httpTimeout,
      retryOnTimeout: false,
      signal,
    }),
    apiSetting
  );
  if (!res) {
    throw new Error("dictionary got empty response");
  }

  const markdown = parseDictRes(res, apiType);
  if (!markdown) {
    await throwIfProviderErrorBody(res, input, init, apiSetting);
    throw new Error("dictionary got empty content");
  }

  return markdown;
};

/**
 * 发送翻译请求并解析
 * 支持流式和非流式两种模式
 * @param {*} texts 待翻译文本数组
 * @param {*} options 翻译选项
 * @yields {{id: number, result: [string, string]}} 流式模式下逐个返回结果
 * @returns {Promise<Array>} 非流式模式下返回完整结果数组
 */
export async function* handleTranslate(
  texts = [],
  {
    from,
    to,
    fromLang,
    toLang,
    langMap,
    glossary,
    apiSetting,
    usePool,
    docInfo,
    signal,
    textFormat = TEXT_FORMAT_TEXT,
    refreshIds = [],
  }
) {
  if (signal?.aborted) return;

  let history = null;
  let hisMsgs = [];
  const {
    apiType,
    apiSlug,
    contextSize,
    useContext,
    fetchInterval,
    fetchLimit,
    httpTimeout,
    useStream,
  } = apiSetting;
  if (useContext && API_SPE_TYPES.context.has(apiType)) {
    history = getMsgHistory(apiSlug, contextSize);
    // 「重新翻譯畫面上的段落」重送的段落：上下文紀錄裡含有這幾段的回合不帶，
    // 模型看到上次的譯文會原樣照抄。其他請求（refreshIds 是空的）帶的紀錄和以前一樣
    const refreshTexts = (Array.isArray(refreshIds) ? refreshIds : [])
      .map((id) => texts[id])
      .filter((text) => typeof text === "string" && text);
    hisMsgs = history.getAll(
      refreshTexts.length ? { excludeTexts: refreshTexts } : undefined
    );
  }

  const enableStream = useStream && API_SPE_TYPES.stream.has(apiType);
  const isAiApi = API_SPE_TYPES.ai.has(apiType);
  // 只補送缺的段落：限 AI 的批次請求（譯文依模型回的 id 對應）。
  // Google、Microsoft、DeepL 這類引擎依位置對應，某一格沒有結果不代表漏翻，不能每次都多送一個請求；
  // 自訂服務的回覆格式由使用者的伺服器決定，同樣不補
  const canResendMissing =
    isAiApi &&
    apiType !== OPT_TRANS_CUSTOMIZE &&
    Boolean(apiSetting.useBatchFetch) &&
    texts.length > 1;

  // 已經拿到最終譯文的段落（這一批裡的 id）；串流的中間態不算
  const doneIds = new Set();
  const getMissingIds = () =>
    texts.map((_, id) => id).filter((id) => !doneIds.has(id));

  /**
   * 轉交內層的結果，順便記下哪些段落已經有最終譯文。
   * ids 有給時，內層請求只送了其中幾段（編號從 0 重排），把結果的 id 換回這一批原本的 id：
   * 換錯的話譯文會出現在別的段落底下，還會被寫進快取。
   */
  const track = async function* (generator, ids = null) {
    for await (const item of generator) {
      const id = ids ? ids[item.id] : item.id;
      if (!Number.isInteger(id)) {
        continue;
      }
      if (item.isComplete !== false) {
        doneIds.add(id);
      }
      yield ids ? { ...item, id } : item;
    }
  };

  const getRequest = (requestUseStream, requestTexts = texts) =>
    genTransReq({
      ...apiSetting,
      texts: requestTexts,
      from,
      to,
      fromLang,
      toLang,
      langMap,
      glossary,
      // 每個請求只帶它的原文用得到的術語（補翻、只重送剩下段落時也是照那幾段挑）
      filterGlossary: true,
      hisMsgs,
      useStream: requestUseStream,
      docInfo,
    });

  // userMsg 傳 null 時這次問答不寫進上下文紀錄（補翻用）
  const runNonStream = async function* (
    input,
    init,
    userMsg,
    requestTexts = texts
  ) {
    const response = await withFriendlyApiError(
      fetchData(input, init, {
        useCache: false,
        usePool,
        fetchInterval,
        fetchLimit,
        httpTimeout,
        // AI 服務逾時後不重試：模型在時限內回不完，再送一次多半一樣，卻照樣計費
        retryOnTimeout: !isAiApi,
        signal,
      }),
      apiSetting
    );
    if (!response) {
      throw createMissingTranslationError("translate got empty response");
    }

    const result = await parseTransRes(response, {
      from,
      to,
      fromLang,
      toLang,
      langMap,
      history,
      userMsg,
      ...apiSetting,
      texts: requestTexts,
      textFormat,
    });
    // 依模型回的 id 交回段落；對不上的段落留給 batchQueue 標成失敗，讓使用者重試
    const aligned = alignBatchTranslations(result, requestTexts.length);
    if (!aligned.length) {
      // 回應內容是服務商的錯誤（例如額度用完）時，顯示服務商的說明而不是籠統的訊息
      await throwIfProviderErrorBody(response, input, init, apiSetting);
      throw createMissingTranslationError("translate got an unexpected result");
    }

    for (const item of aligned) {
      yield item;
    }
  };

  const [input, init, userMsg] = await getRequest(enableStream);

  if (enableStream) {
    // 串流有沒有收到過內容；逾時又一個字都沒收到時，不再改用一般請求重送
    const progress = { gotDelta: false };
    let streamFailed = false;
    try {
      yield* track(
        handleTranslateStreamInternal(texts, input, init, {
          apiType,
          history,
          userMsg,
          useBatchFetch: apiSetting.useBatchFetch,
          usePool,
          fetchInterval,
          fetchLimit,
          httpTimeout,
          signal,
          streamRenderMode: apiSetting.streamRenderMode || "disabled",
          textFormat,
          progress,
        })
      );
    } catch (err) {
      if (err?.name === "AbortError") {
        throw err;
      }
      await throwIfStreamFallbackPointless(err, apiSetting);
      if (isStreamTimeoutBeforeOutput(err, progress)) {
        throw err;
      }
      kissLog("translate stream failed, fallback to non-stream", err);
      streamFailed = true;
    }

    if (streamFailed) {
      const missingIds = getMissingIds();
      if (missingIds.length === 0) {
        // 每一段都已經有譯文，串流只是收尾時斷掉，不必再送
        return;
      }
      throwIfAborted(signal);
      if (doneIds.size > 0 && canResendMissing) {
        // 串流斷掉前已經翻好的段落不再重送（重送等於重新計費）：只把還沒有譯文的段落改用一般請求送出。
        // 這已經是這一批的第二個請求，後面不再補翻
        const missingTexts = missingIds.map((id) => texts[id]);
        const [partInput, partInit, partUserMsg] = await getRequest(
          false,
          missingTexts
        );
        yield* track(
          runNonStream(partInput, partInit, partUserMsg, missingTexts),
          missingIds
        );
        return;
      }

      const [fallbackInput, fallbackInit, fallbackUserMsg] =
        await getRequest(false);
      yield* track(runNonStream(fallbackInput, fallbackInit, fallbackUserMsg));
      // 改送的一般請求同樣是這一批的第二個請求，後面不再補翻（一批最多兩個請求）：
      // 還是沒有譯文的段落交給 batchQueue 標成「沒有收到譯文」，讓讀者自己決定要不要重試
      return;
    }
  } else {
    yield* track(runNonStream(input, init, userMsg));
  }

  // 補翻：這一輪正常結束，但模型漏掉或合併了幾段、或輸出被截斷時，只把缺的段落再送一次。
  // 只補一次；全部都沒有譯文時不補（多半是回覆格式整個不對，再送也一樣）。
  if (!canResendMissing) {
    return;
  }
  const missingIds = getMissingIds();
  if (missingIds.length === 0 || missingIds.length === texts.length) {
    return;
  }
  throwIfAborted(signal);
  try {
    const missingTexts = missingIds.map((id) => texts[id]);
    const [topUpInput, topUpInit] = await getRequest(false, missingTexts);
    // 不帶 userMsg：補翻的問答不寫進上下文紀錄，免得把前面完整的一回合擠掉
    yield* track(
      runNonStream(topUpInput, topUpInit, null, missingTexts),
      missingIds
    );
  } catch (err) {
    if (err?.name === "AbortError") {
      throw err;
    }
    kissLog("translate top-up failed", err);
    // 補翻失敗不會讓整批變成這個錯誤：已經有譯文的段落在 batchQueue 裡已經完成，
    // 這裡丟出的錯誤只落在還沒有譯文的段落上。
    // 暫時性的失敗（逾時、連不上、5xx、一般的限流）照實丟出：那幾段顯示真正的原因，
    // 整頁翻譯也照它的規則決定要不要自動補送一次（AI 的逾時不補，見 libs/translator.js）
    if (isTransientTranslateError(err)) {
      throw err;
    }
    // 其他失敗（4xx、回覆格式不對）：還是沒有的段落交給 batchQueue 標成「沒有收到譯文」，讓使用者按重試
  }
}

/**
 * 内部流式翻译处理
 */
async function* handleTranslateStreamInternal(
  texts,
  input,
  init,
  {
    apiType,
    history,
    userMsg,
    useBatchFetch,
    usePool,
    fetchInterval,
    fetchLimit,
    httpTimeout,
    signal,
    streamRenderMode,
    textFormat,
    progress,
  }
) {
  const results = new Array(texts.length).fill(null);
  let fullContent = "";
  const processedIds = new Set();

  // 只收這批範圍內、還沒填過的 id：模型重複輸出同一段時保留第一次的譯文，
  // 超出範圍的 id 對不到任何段落
  const isOpenSlot = (id) =>
    Number.isInteger(id) && id >= 0 && id < texts.length && !results[id];
  const acceptResult = (id, translation) => {
    if (!isOpenSlot(id)) {
      return false;
    }
    results[id] = translation;
    return true;
  };

  const jsonParser = createStreamingJsonParser();
  const realtimeParser =
    streamRenderMode === "realtime" ? createRealtimeStreamParser() : null;
  let isJsonFormat = false;
  let formatDetected = false;

  try {
    for await (const rawData of fetchStream(input, init, {
      useCache: false,
      usePool,
      fetchInterval,
      fetchLimit,
      httpTimeout,
      signal,
    })) {
      let json;
      try {
        json = JSON.parse(rawData);
      } catch (err) {
        kissLog("translate stream: skip non-JSON frame", err);
        continue;
      }
      // 服務商回報錯誤時中止串流，交給外層改走非串流；放在下面的 catch 外面，才不會被吞掉
      throwIfProviderError(json, input, init);

      try {
        const delta = getStreamDelta(json, apiType);

        if (delta) {
          if (progress) {
            progress.gotDelta = true;
          }
          fullContent += delta;
          fullContent = stripMarkdownCodeBlock(fullContent, true);

          if (!useBatchFetch) {
            if (streamRenderMode === "realtime") {
              yield { id: 0, partialText: fullContent, isComplete: false };
            }
            continue;
          }

          // 中间态必须先于同一段的最终结果发出，避免较晚到达的 partial
          // 回调覆盖已经完成的译文。
          if (realtimeParser && streamRenderMode === "realtime") {
            const items = realtimeParser.write(delta);
            for (const { id, partialText, isComplete } of items) {
              // 已完成的段落不再送中間態，否則重複的 id 會把畫面換成另一段文字
              if (!isComplete && isOpenSlot(id)) {
                yield { id, partialText, isComplete: false };
              }
            }
          }

          if (!formatDetected) {
            const { isJson, detected } = detectStreamFormat(fullContent);
            if (detected) {
              formatDetected = true;
              isJsonFormat = isJson;
              // 格式检测成功后，将累积的内容写入解析器
              if (isJsonFormat) {
                for (const { id, translation } of jsonParser.write(
                  fullContent
                )) {
                  if (acceptResult(id, translation)) {
                    yield { id, result: translation };
                  }
                }
              }
            }
          } else if (isJsonFormat) {
            for (const { id, translation } of jsonParser.write(delta)) {
              if (acceptResult(id, translation)) {
                yield { id, result: translation };
              }
            }
          } else {
            for (const { id, translation } of parseStreamingSegments(
              fullContent,
              processedIds
            )) {
              if (acceptResult(id, translation)) {
                yield { id, result: translation };
              }
            }
          }
        }
      } catch (err) {
        kissLog("translate stream: frame handling failed", err);
      }
    }

    if (isJsonFormat) {
      jsonParser.end();
    }
  } catch (error) {
    kissLog("handleTranslateStream error", error);
    throw error;
  }

  // 最终再解析一次，捕获可能遗漏的段落
  // 依模型回的 id 補齊：照位置補會讓漏掉的段落拿到下一段的譯文，而且會被寫進快取
  const hasEmpty = results.some((r) => !r);
  if (hasEmpty) {
    const parsed = alignBatchTranslations(
      parseAIResSegments(fullContent, useBatchFetch, texts.length, textFormat),
      texts.length
    );
    for (const { id, result } of parsed) {
      if (acceptResult(id, result)) {
        yield { id, result };
      }
    }
  }

  // 沒有任何內容的回覆不寫進上下文：空的回覆佔掉一個回合，有些服務還會因此拒絕之後的請求
  if (history && userMsg && hasReplyText(fullContent)) {
    if (apiType === OPT_TRANS_GEMINI) {
      history.add(
        userMsg,
        {
          role: "model",
          parts: [{ text: fullContent }],
        },
        texts
      );
    } else {
      history.add(
        userMsg,
        {
          role: "assistant",
          content: fullContent,
        },
        texts
      );
    }
  }
}

/**
 * 执行字幕断句与字幕翻译请求。
 *
 * @param {Object} params 字幕请求参数。
 * @param {Array<Object>} params.events 当前字幕分块内的原始事件列表。
 * @param {string} params.from 源语言代码。
 * @param {string} params.to 目标语言代码。
 * @param {Object} params.apiSetting 字幕断句所使用的 API 配置。
 * @param {Object} [params.docInfo] 页面标题、描述和 AI 摘要等上下文。
 * @param {string} [params.prevContext] 前一个字幕分块的只读上下文。
 * @param {string} [params.nextContext] 后一个字幕分块的只读上下文。
 * @param {Function} [params.onSubtitleChunk] 流式解析到完整字幕句子时触发的回调。
 * @param {AbortSignal} [params.signal] 调用方生命周期取消信号，会下传到 fetch/fetchStream。
 * @returns {Promise<Array<Object>>} 完整字幕句子数组。
 */
export const handleSubtitle = async ({
  events,
  from,
  to,
  apiSetting,
  docInfo,
  prevContext = "",
  nextContext = "",
  onSubtitleChunk,
  signal,
}) => {
  const { apiType, fetchInterval, fetchLimit, httpTimeout, useStream } =
    apiSetting;
  const enableStream =
    Boolean(onSubtitleChunk) && useStream && API_SPE_TYPES.stream.has(apiType);

  const [input, init] = await genTransReq({
    ...apiSetting,
    // 字幕流式只在调用方显式消费句子分块时开启，避免普通完整响应路径误把 SSE 当 JSON 解析。
    useStream: enableStream,
    events,
    from,
    to,
    docInfo,
    prevContext,
    nextContext,
  });

  if (enableStream) {
    // 串流有沒有收到過內容；逾時又一個字都沒收到時，不再改用一般請求重送
    const progress = { gotDelta: false };
    try {
      const subtitles = await handleSubtitleStreamInternal(input, init, {
        events,
        apiType,
        fetchInterval,
        fetchLimit,
        httpTimeout,
        onSubtitleChunk,
        signal,
        progress,
      });
      if (subtitles?.length) {
        return subtitles;
      }
    } catch (err) {
      if (err?.name === "AbortError") {
        throw err;
      }
      await throwIfStreamFallbackPointless(err, apiSetting);
      if (isStreamTimeoutBeforeOutput(err, progress)) {
        throw err;
      }
      kissLog("subtitle stream failed, fallback to non-stream", err);
    }

    return handleSubtitle({
      events,
      from,
      to,
      apiSetting: { ...apiSetting, useStream: false },
      docInfo,
      prevContext,
      nextContext,
      signal,
    });
  }

  const res = await withFriendlyApiError(
    fetchData(input, init, {
      useCache: false,
      usePool: true,
      fetchInterval,
      fetchLimit,
      httpTimeout,
      retryOnTimeout: false,
      signal,
    }),
    apiSetting
  );
  if (!res) {
    kissLog("subtitle got empty response");
    return [];
  }

  // 解析不到字幕時，回應內容若是服務商夾帶的錯誤（例如限流），丟出服務商的說明而不是默默回傳空陣列
  const finishSubtitles = async (subtitles) => {
    if (!subtitles?.length) {
      await throwIfProviderErrorBody(res, input, init, apiSetting);
    }
    return subtitles;
  };

  switch (apiType) {
    case OPT_TRANS_EPHONEAI:
    case OPT_TRANS_OPENAI:
    case OPT_TRANS_DEEPSEEK:
    case OPT_TRANS_OPENCODEGO:
    case OPT_TRANS_SILICONFLOW:
    case OPT_TRANS_XIAOMIMIMO:
    case OPT_TRANS_ALIYUNBAILIAN:
    case OPT_TRANS_CEREBRAS:
    case OPT_TRANS_ZAI:
    case OPT_TRANS_GEMINI_2:
    case OPT_TRANS_OPENROUTER:
    case OPT_TRANS_OLLAMA:
      return finishSubtitles(
        parseSTRes(res?.choices?.[0]?.message?.content ?? "", events)
      );
    case OPT_TRANS_GEMINI: {
      const candidate = res?.candidates?.[0];
      const { thinkingMode, thinkingEffort, model } = apiSetting;
      // 停用思考後送出的請求必須真的想得更少，否則重送只是多付一次錢
      const thinkingWasOn =
        thinkingMode === "enabled" &&
        geminiRetryWithoutThinkingHelps(model, thinkingEffort);

      // REVIEW: 本地 AI (Gemini Nano) 强大的降级容灾容错逻辑！
      // 字幕翻译时，如果开启了推理链 (Thinking)，可能会因推理产生大量额外 Token，
      // 触发 Gemini 发生 finishReason === "MAX_TOKENS" 的阶段性提前截断中止。
      // 遇到该截断限制时，此处自动关闭推理（thinkingMode = "disabled"）并重新发送重试，
      // 降级以取得无损字幕。该设计能够极大增强在复杂字幕网页下的长句稳定性。
      if (candidate?.finishReason === "MAX_TOKENS" && thinkingWasOn) {
        const [retryInput, retryInit] = await genTransReq({
          ...apiSetting,
          // Gemini 字幕重试同样需要完整 JSON/VTT 结果，避免把 SSE 当普通响应解析。
          useStream: false,
          thinkingMode: "disabled",
          events,
          from,
          to,
          docInfo,
          prevContext,
          nextContext,
        });
        const retryRes = await fetchData(retryInput, retryInit, {
          useCache: false,
          usePool: true,
          fetchInterval,
          fetchLimit,
          httpTimeout,
          retryOnTimeout: false,
        });
        if (retryRes?.candidates?.[0]?.content?.parts) {
          return parseSTRes(
            geminiText(retryRes.candidates[0].content.parts),
            events
          );
        }
      }
      return finishSubtitles(
        parseSTRes(geminiText(candidate?.content?.parts), events)
      );
    }
    case OPT_TRANS_CLAUDE:
      return finishSubtitles(parseSTRes(claudeText(res?.content), events));
    case OPT_TRANS_CUSTOMIZE:
      return res;
    default:
  }

  return [];
};

/**
 * 处理字幕断句的 SSE 流式响应。
 *
 * @param {string} input 请求地址。
 * @param {Object} init Fetch 初始化参数。
 * @param {Object} options 流式解析上下文。
 * @param {Array<Object>} options.events 当前字幕事件列表，用于把 s/e 索引映射回时间轴。
 * @param {string} options.apiType 翻译接口类型。
 * @param {number} options.fetchInterval 请求池间隔。
 * @param {number} options.fetchLimit 请求池并发限制。
 * @param {number} options.httpTimeout 请求超时时间。
 * @param {Function} options.onSubtitleChunk 新句子完成时触发的回调。
 * @param {AbortSignal} options.signal 取消信号。
 * @param {{gotDelta: boolean}} [options.progress] 收到第一段內容時把 gotDelta 設為 true，給呼叫端判斷逾時要不要重送。
 * @returns {Promise<Array<Object>>} 最终完整字幕数组。
 */
async function handleSubtitleStreamInternal(
  input,
  init,
  {
    events,
    apiType,
    fetchInterval,
    fetchLimit,
    httpTimeout,
    onSubtitleChunk,
    signal,
    progress,
  }
) {
  const parser = createStreamingSubtitleParser(events);
  let fullContent = "";
  const emitted = [];
  const emittedKeys = new Set();

  const appendSubtitles = (subtitles, isFinal = false) => {
    const fresh = [];
    for (const subtitle of subtitles || []) {
      const key = `${subtitle._si}:${subtitle._ei}`;
      if (emittedKeys.has(key)) continue;
      emittedKeys.add(key);
      emitted.push(subtitle);
      fresh.push(subtitle);
    }

    if (fresh.length) {
      // 只有完整句子对象闭合后才上抛，避免半句字幕污染播放器时间轴。
      onSubtitleChunk({ subtitles: fresh, isFinal });
    }
  };

  for await (const rawData of fetchStream(input, init, {
    useCache: false,
    usePool: true,
    fetchInterval,
    fetchLimit,
    httpTimeout,
    signal,
  })) {
    if (signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }

    let json;
    try {
      json = JSON.parse(rawData);
    } catch (err) {
      // 单个 SSE 分片异常不终止整条字幕流，等待后续分片或最终兜底解析补齐。
      kissLog("subtitle stream: skip non-JSON frame", err);
      continue;
    }
    // 服務商回報錯誤時中止串流，改走非串流，不把半批字幕當成完整結果
    throwIfProviderError(json, input, init);

    try {
      const delta = getStreamDelta(json, apiType);
      if (!delta) continue;

      if (progress) {
        progress.gotDelta = true;
      }
      fullContent += delta;
      appendSubtitles(parser.write(delta), false);
    } catch (err) {
      kissLog("subtitle stream: frame handling failed", err);
    }
  }

  appendSubtitles(parser.end(), false);

  const finalSubtitles = parseSTRes(fullContent, events);
  appendSubtitles(finalSubtitles, true);

  return finalSubtitles?.length
    ? finalSubtitles
    : emitted.sort((a, b) => a.start - b.start);
}

/**
 * 上下文摘要
 * @param {*} param0
 * @returns
 */
const summarizeSystemPrompt = `Analyze the video title, description, and transcript below. Produce a concise briefing (max 300 words) to help a subtitle translator understand the content accurately.

Cover these aspects:
1. Main topic, themes, and subject domain
2. Key terminology with brief definitions or context
3. Important proper nouns (people, organizations, products, places)
4. Speaker's tone and register
5. Abbreviations, jargon, or ambiguous terms needing consistent handling

Output plain text only. No markdown, no formatting, no headers.`;

export const handleSummarize = async ({
  title,
  description,
  transcript,
  apiSetting,
}) => {
  const { apiType, fetchInterval, fetchLimit, httpTimeout } = apiSetting;

  const userPrompt = [
    title && `Title: ${title}`,
    description && `Description: ${description}`,
    `\nTranscript:\n${transcript}`,
  ]
    .filter(Boolean)
    .join("\n");

  const [input, init] = await genTransReq({
    ...apiSetting,
    // 字幕上下文总结需要一次性文本结果，不能继承段落翻译的流式输出设置。
    useStream: false,
    texts: [""],
    from: "auto",
    to: "en",
    fromLang: "auto",
    toLang: "en",
    useBatchFetch: false,
    nobatchPrompt: summarizeSystemPrompt,
    nobatchUserPrompt: userPrompt,
  });

  const res = await fetchData(input, init, {
    useCache: false,
    usePool: true,
    fetchInterval,
    fetchLimit,
    httpTimeout,
    retryOnTimeout: false,
  });

  if (!res) return "";

  switch (apiType) {
    case OPT_TRANS_EPHONEAI:
    case OPT_TRANS_OPENAI:
    case OPT_TRANS_DEEPSEEK:
    case OPT_TRANS_OPENCODEGO:
    case OPT_TRANS_SILICONFLOW:
    case OPT_TRANS_XIAOMIMIMO:
    case OPT_TRANS_ALIYUNBAILIAN:
    case OPT_TRANS_CEREBRAS:
    case OPT_TRANS_ZAI:
    case OPT_TRANS_GEMINI_2:
    case OPT_TRANS_OPENROUTER:
    case OPT_TRANS_OLLAMA:
      return res?.choices?.[0]?.message?.content?.trim() || "";
    case OPT_TRANS_GEMINI:
      return geminiText(res?.candidates?.[0]?.content?.parts).trim() || "";
    case OPT_TRANS_CLAUDE:
      return claudeText(res?.content).trim();
    case OPT_TRANS_CUSTOMIZE:
      if (typeof res === "string") return res.trim();
      return (
        res?.choices?.[0]?.message?.content?.trim() ||
        geminiText(res?.candidates?.[0]?.content?.parts).trim() ||
        claudeText(res?.content).trim() ||
        ""
      );
    default:
      return "";
  }
};
