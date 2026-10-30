/**
 * @file httpError.js
 * @description HTTP 錯誤的建立與判讀。串流與非串流請求失敗時都丟出同一種格式的錯誤
 * （message 為 JSON 字串，含 url、status、statusText 與回應內容），
 * 因為錯誤經過 background 轉送時只會保留 message，上層必須能從 message 讀回狀態碼與回應。
 */

const UNREADABLE_BODY = "Unable to read error body";

// 舊版串流錯誤只有狀態碼，沒有回應內容
const LEGACY_STREAM_ERROR_RE = /HTTP error! status: (\d{3})/;

// 停用或不存在的模型，服務商會回 400 或 404
const MODEL_ERROR_STATUSES = new Set([400, 404]);

// 只認明確的「模型不存在／已停用」字樣。404 不能只看有沒有提到模型：
// OpenRouter 的隱私設定擋掉免費模型、供應商路由排除所有供應商，也都回 404 且提到 model，
// 誤判成模型停用會蓋掉服務商真正的原因（例如要去哪個設定頁調整）
const MODEL_GONE_PATTERNS = [
  /model_not_found/i,
  /model[\s\S]{0,120}?(?:does not exist|doesn't exist|not exist|not found|deprecated|decommissioned|discontinued|retired|no longer (?:available|supported))/i,
  /(?:invalid|unknown|no such)\s+model/i,
  /not a valid model/i,
  /模型[\s\S]{0,20}?(?:不存在|已下线|已下線|已停用|已下架)/,
];

// 只有 404 才認得的寫法（還要同時提到模型）：Anthropic 的 not_found_error 只寫「model: <名稱>」
const MODEL_MENTION_RE = /model|模型/i;
const MODEL_NOT_FOUND_404_PATTERNS = [/not_found_error/i, /\bis not found\b/i];

// 附在提示後面的服務商原始訊息上限，太長會把提示擠到看不見
export const PROVIDER_MESSAGE_MAX_LENGTH = 200;

/**
 * 讀取失敗回應的內容：能解析成 JSON 就回傳物件，否則回傳原始文字。
 *
 * @param {Response} res 失敗的 Fetch Response
 * @returns {Promise<Object|string>} 回應內容
 */
export const readErrorBody = async (res) => {
  try {
    // 先 clone，避免呼叫端之後還需要讀取同一個 body
    const source = typeof res.clone === "function" ? res.clone() : res;
    const text = await source.text();
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } catch {
    return UNREADABLE_BODY;
  }
};

/**
 * 依失敗的回應建立錯誤物件，message 為可被 parseHttpError 讀回的 JSON 字串。
 *
 * @param {Response} res 失敗的 Fetch Response
 * @returns {Promise<Error>} 帶 status 屬性的錯誤
 */
export const createHttpError = async (res) => {
  const detail = {
    url: res.url,
    status: res.status,
    statusText: res.statusText,
    response: await readErrorBody(res),
  };
  return Object.assign(new Error(JSON.stringify(detail)), {
    status: res.status,
  });
};

/**
 * 從錯誤（或錯誤訊息）讀回 HTTP 狀態碼與回應內容。
 *
 * @param {Error|string|null|undefined} error 請求層丟出的錯誤
 * @returns {{status: number, response: *}|null} 不是 HTTP 錯誤時回傳 null
 */
export const parseHttpError = (error) => {
  const message = typeof error === "string" ? error : error?.message;
  if (typeof message !== "string" || !message) {
    return null;
  }

  try {
    const detail = JSON.parse(message);
    if (Number.isInteger(detail?.status)) {
      return { status: detail.status, response: detail.response };
    }
  } catch {
    // 不是 JSON 格式，改試舊版串流錯誤
  }

  const legacy = message.match(LEGACY_STREAM_ERROR_RE);
  return legacy ? { status: Number(legacy[1]), response: "" } : null;
};

const matchesAny = (patterns, body) =>
  patterns.some((pattern) => pattern.test(body));

const stringifyBody = (response) => {
  if (typeof response === "string") {
    return response;
  }
  try {
    return JSON.stringify(response ?? "");
  } catch {
    return "";
  }
};

/**
 * 判斷 HTTP 錯誤是否代表「模型已停用或不存在」。
 *
 * @param {{status: number, response: *}|null|undefined} detail parseHttpError 的結果
 * @returns {boolean}
 */
export const isModelUnavailableError = (detail) => {
  if (!detail || !MODEL_ERROR_STATUSES.has(detail.status)) {
    return false;
  }

  const body = stringifyBody(detail.response);
  if (matchesAny(MODEL_GONE_PATTERNS, body)) {
    return true;
  }
  return (
    detail.status === 404 &&
    MODEL_MENTION_RE.test(body) &&
    matchesAny(MODEL_NOT_FOUND_404_PATTERNS, body)
  );
};

// 各家錯誤訊息放的位置：OpenAI／Anthropic／Gemini／OpenRouter 在 error.message，
// SiliconFlow 在 message，Ollama 的 error 直接是字串，也有服務直接回純文字
const pickProviderMessage = (response) => {
  if (typeof response === "string") {
    return response;
  }
  if (typeof response?.error === "string") {
    return response.error;
  }
  return response?.error?.message ?? response?.message;
};

/**
 * 取出服務商回應裡給人看的錯誤訊息，壓成一行並限制長度；找不到時回傳空字串。
 *
 * @param {*} response parseHttpError 讀回的回應內容
 * @returns {string} 服務商的錯誤訊息
 */
export const extractProviderMessage = (response) => {
  const message = pickProviderMessage(response);
  if (typeof message !== "string") {
    return "";
  }
  const text = message.replace(/\s+/g, " ").trim();
  return text.length > PROVIDER_MESSAGE_MAX_LENGTH
    ? `${text.slice(0, PROVIDER_MESSAGE_MAX_LENGTH - 1)}…`
    : text;
};
