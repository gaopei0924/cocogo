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

// 404 只要提到模型就足以判斷；400 涵蓋的錯誤太廣，必須是明確的「模型不存在／已停用」字樣
const MODEL_MENTION_RE = /model|模型/i;
const MODEL_GONE_PATTERNS = [
  /model_not_found/i,
  /model[\s\S]{0,120}?(?:does not exist|doesn't exist|not exist|not found|deprecated|decommissioned|discontinued|retired|no longer (?:available|supported))/i,
  /(?:invalid|unknown|no such)\s+model/i,
  /not a valid model/i,
  /模型[\s\S]{0,20}?(?:不存在|已下线|已下線|已停用|已下架)/,
];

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
  if (detail.status === 404) {
    return MODEL_MENTION_RE.test(body);
  }
  return MODEL_GONE_PATTERNS.some((pattern) => pattern.test(body));
};
