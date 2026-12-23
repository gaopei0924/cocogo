/**
 * @file httpError.js
 * @description HTTP 錯誤的建立與判讀。串流與非串流請求失敗時都丟出同一種格式的錯誤
 * （message 為 JSON 字串，含 url、status、statusText 與回應內容），
 * 因為錯誤經過 background 轉送時只會保留 message，上層必須能從 message 讀回狀態碼與回應。
 *
 * 🔒 錯誤訊息最後可能寫進網頁讀得到的 DOM，所以建立錯誤時就先去掉網址的查詢字串、
 * 片段與帳密，並把請求帶的金鑰（標頭、查詢參數、請求體）從網址與回應內容裡遮掉。
 */

const UNREADABLE_BODY = "Unable to read error body";

// 舊版串流錯誤只有狀態碼，沒有回應內容
const LEGACY_STREAM_ERROR_RE = /HTTP error! status: (\d{3})/;
// Chrome 原生訊息通道替背景頁拒絕的錯誤加上的前綴（"Uncaught Error: " 或只有 "Uncaught "）
const UNCAUGHT_PREFIX_RE = /^Uncaught (?:[A-Za-z]*(?:Error|Exception): )?/;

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

// 「模型已停用」友善錯誤的名稱；網頁上的錯誤文字要靠它認出不必再加工的提示
export const MODEL_UNAVAILABLE_ERROR = "ModelUnavailableError";

// 「選用的服務沒有金鑰、又不准改用 Google」：送出前就停下時丟的錯誤（見 apis/keyFallback.js）
export const MISSING_API_KEY_ERROR = "MissingApiKeyError";

// 「這一段沒有拿到譯文」：模型漏掉或合併了某一段、輸出被截斷，或回覆裡解析不出譯文。
// 網頁上依這個名稱換成介面語言的一句說明，原本的英文句子只留在 message 裡給 kissLog
export const MISSING_TRANSLATION_ERROR = "MissingTranslationError";

/**
 * 建立「沒有拿到譯文」的錯誤。
 *
 * @param {string} message 給 kissLog 看的原因（英文，照舊）
 * @returns {Error} name 是 MISSING_TRANSLATION_ERROR
 */
export const createMissingTranslationError = (message) =>
  Object.assign(new Error(message), { name: MISSING_TRANSLATION_ERROR });
// 「規則選的翻譯服務已經不在清單裡、又不准改用 Google」：送出前就停下時丟的錯誤（見 libs/missingService.js）
export const MISSING_SERVICE_ERROR = "MissingServiceError";

// 附在提示後面的服務商原始訊息上限，太長會把提示擠到看不見
export const PROVIDER_MESSAGE_MAX_LENGTH = 200;

// 金鑰被遮掉後顯示的文字
export const REDACTED = "[REDACTED]";

// 太短的值不當成金鑰，避免把 auto、sse 這類一般字詞也遮掉
const MIN_SECRET_LENGTH = 6;

// 本機模型伺服器的文件要使用者隨便填的「金鑰」（Ollama 的 ollama、LM Studio 的 lm-studio、
// llama.cpp 的 sk-no-key-required）。這些不是秘密，遮掉反而會把 http://ollama:11434 這類主機名稱
// 與「ollama pull llama3」這種排錯指令一起蓋掉
const PLACEHOLDER_SECRETS = new Set([
  "ollama",
  "lm-studio",
  "lmstudio",
  "sk-no-key-required",
  "no-key-required",
  "not-needed",
]);

// 名稱像是放憑證的標頭、查詢參數與請求體欄位
const SECRET_NAME_RE = /key|token|secret|auth|sign|pass|cred|session|cookie/i;

// 「Bearer xxx」「DeepL-Auth-Key xxx」這類標頭值，去掉前面的驗證方式只留憑證本身
const AUTH_SCHEME_RE = /^[\w-]+\s+(\S[\s\S]*)$/;

// 只有驗證方式、沒有憑證的標頭值（金鑰沒填時送出的「Bearer 」）
const AUTH_SCHEME_ONLY_RE = /^(?:bearer|basic|digest|token|deepl-auth-key)$/i;

// 網址裡的帳密（https://user:pass@host）
const USERINFO_RE = /^([a-z][a-z\d+.-]*:\/\/)[^/@]*@/i;

// 網址開頭的 scheme、主機與連接埠（帳密已先去掉）
const URL_ORIGIN_RE = /^[a-z][a-z\d+.-]*:\/\/[^/]*/i;

// 解析相對網址用的基準，只用來讀查詢參數
const URL_PARSE_BASE = "http://localhost";

// 走訪 JSON 的最大深度；正常的請求體與錯誤回應都很淺，超過就整段遮掉
const MAX_REDACT_DEPTH = 20;

// 整份 HTML 錯誤頁（反向代理、CDN）不是給人看的一句話
const MARKUP_RE = /^\s*<[a-z!?][\s\S]*>\s*$/i;

/**
 * 去掉網址的查詢字串、片段與帳密，只留 scheme、主機與路徑。
 *
 * @param {*} url 原始網址
 * @returns {string} 可以放進錯誤訊息的網址；不是字串時回傳空字串
 */
export const redactUrl = (url) => {
  if (typeof url !== "string" || !url) {
    return "";
  }
  const [withoutHash] = url.split("#", 1);
  const [withoutQuery] = withoutHash.split("?", 1);
  return withoutQuery.replace(USERINFO_RE, "$1");
};

// 「Bearer ollama」這種標頭值也要拿掉驗證方式再比對
const isPlaceholderSecret = (value) => {
  const credential = value.match(AUTH_SCHEME_RE)?.[1] ?? value;
  return PLACEHOLDER_SECRETS.has(credential.trim().toLowerCase());
};

const uniqueSecrets = (values) => [
  ...new Set(
    values
      .filter((value) => typeof value === "string")
      .map((value) => value.trim())
      .filter(
        (value) =>
          value.length >= MIN_SECRET_LENGTH && !isPlaceholderSecret(value)
      )
  ),
];

const decodeSafe = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

// 網址的帳密與名稱像金鑰的查詢參數
const collectUrlSecrets = (url) => {
  if (typeof url !== "string" || !url) {
    return [];
  }
  try {
    const parsed = new URL(url, URL_PARSE_BASE);
    const params = Array.from(parsed.searchParams.entries())
      .filter(([name]) => SECRET_NAME_RE.test(name))
      .map(([, value]) => value);
    const userinfo = [parsed.username, parsed.password].flatMap((value) =>
      value ? [value, decodeSafe(value)] : []
    );
    return [...params, ...userinfo];
  } catch {
    return [];
  }
};

// 標頭可能是物件、Headers 或 [名稱, 值] 陣列
const headerEntries = (headers) => {
  if (!headers || typeof headers !== "object") {
    return [];
  }
  if (Array.isArray(headers)) {
    return headers.filter((pair) => Array.isArray(pair) && pair.length >= 2);
  }
  if (typeof headers.entries === "function") {
    return Array.from(headers.entries());
  }
  return Object.entries(headers);
};

const collectHeaderSecrets = (headers) =>
  headerEntries(headers)
    .filter(
      ([name, value]) => SECRET_NAME_RE.test(name) && typeof value === "string"
    )
    .flatMap(([, value]) => {
      const trimmed = value.trim();
      if (AUTH_SCHEME_ONLY_RE.test(trimmed)) {
        return [];
      }
      const credential = trimmed.match(AUTH_SCHEME_RE)?.[1];
      return credential ? [trimmed, credential] : [trimmed];
    });

// 走訪 JSON 請求體，取出名稱像金鑰的字串欄位（例如小牛翻譯的 apikey）
const collectFieldSecrets = (value, depth = 0) => {
  if (!value || typeof value !== "object" || depth > MAX_REDACT_DEPTH) {
    return [];
  }
  const entries = Array.isArray(value)
    ? value.map((item) => ["", item])
    : Object.entries(value);
  return entries.flatMap(([name, item]) => {
    if (typeof item === "string") {
      return SECRET_NAME_RE.test(name) ? [item] : [];
    }
    return collectFieldSecrets(item, depth + 1);
  });
};

const parseJsonSafe = (text) => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

// 請求體可能是 JSON 或表單字串（DeepL 舊版的 auth_key）；其他型別讀不到就略過
const collectBodySecrets = (body) => {
  if (typeof body !== "string" || !body) {
    return [];
  }
  const json = parseJsonSafe(body);
  if (json.ok) {
    return collectFieldSecrets(json.value);
  }
  if (!body.includes("=")) {
    return [];
  }
  return Array.from(new URLSearchParams(body).entries())
    .filter(([name]) => SECRET_NAME_RE.test(name))
    .map(([, value]) => value);
};

/**
 * 從請求本身找出要遮掉的憑證：驗證類標頭、名稱像金鑰的查詢參數與請求體欄位、網址帳密。
 *
 * @param {{input?: string|{url?: string}, init?: Object}} [request] 發出的請求
 * @returns {string[]} 不重複的憑證值
 */
export const collectRequestSecrets = ({ input, init } = {}) => {
  const url = typeof input === "string" ? input : input?.url;
  return uniqueSecrets([
    ...collectUrlSecrets(url),
    ...collectHeaderSecrets(init?.headers),
    ...collectBodySecrets(init?.body),
  ]);
};

/**
 * 把文字裡出現的憑證換成 [REDACTED]；長的先換，避免短憑證只遮掉長憑證的一部分。
 *
 * @param {*} text 要處理的文字；不是字串時原樣回傳
 * @param {string[]} [secrets=[]] 要遮掉的憑證
 * @returns {*} 遮掉憑證後的文字
 */
export const redactSecrets = (text, secrets = []) => {
  if (typeof text !== "string" || !text) {
    return text;
  }
  return uniqueSecrets(Array.isArray(secrets) ? secrets : [])
    .sort((a, b) => b.length - a.length)
    .reduce((result, secret) => result.split(secret).join(REDACTED), text);
};

// 遞迴遮掉回應內容（物件或文字）裡的憑證，回傳新的值、不改動原本的物件
const redactDeep = (value, secrets, depth = 0) => {
  if (typeof value === "string") {
    return redactSecrets(value, secrets);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  if (depth >= MAX_REDACT_DEPTH) {
    return REDACTED;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, secrets, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      redactSecrets(name, secrets),
      redactDeep(item, secrets, depth + 1),
    ])
  );
};

/**
 * 遮掉回應內容（物件或文字）裡的憑證，回傳新的值、不改動原本的物件。
 *
 * @param {*} body parseHttpError 讀回的回應內容
 * @param {string[]} [secrets=[]] 要遮掉的憑證
 * @returns {*} 遮掉憑證後的回應內容
 */
export const redactErrorBody = (body, secrets = []) =>
  redactDeep(body, secrets);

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

// 錯誤網址只在路徑裡遮憑證：主機名稱不是憑證，剛好和金鑰相同時也要留著，排錯時才看得出連到哪台伺服器
const redactUrlPath = (url, secrets) => {
  const origin = url.match(URL_ORIGIN_RE)?.[0] ?? "";
  return `${origin}${redactSecrets(url.slice(origin.length), secrets)}`;
};

// Retry-After 只有兩種寫法：整數秒數，或 HTTP 日期（一定帶英文星期或月份）
const RETRY_AFTER_SECONDS_RE = /^\d+$/;
const RETRY_AFTER_DATE_RE = /[a-z]/i;

/**
 * 讀出限流回應的 Retry-After，換成「還要等幾秒」。
 * 標頭沒有、格式看不懂，或回應物件根本沒有 headers 時回傳 undefined。
 *
 * @param {Response} res 失敗的 Fetch Response
 * @returns {number|undefined} 要等的秒數（已過的日期為 0）
 */
const readRetryAfter = (res) => {
  let value;
  try {
    value = res.headers?.get?.("retry-after");
  } catch {
    return undefined;
  }
  const text = typeof value === "string" ? value.trim() : "";
  if (RETRY_AFTER_SECONDS_RE.test(text)) {
    return Number(text);
  }
  const date = RETRY_AFTER_DATE_RE.test(text) ? Date.parse(text) : NaN;
  return Number.isNaN(date)
    ? undefined
    : Math.max(0, Math.ceil((date - Date.now()) / 1000));
};

/**
 * 依失敗的回應建立錯誤物件，message 為可被 parseHttpError 讀回的 JSON 字串。
 * 有 Retry-After 時一併放進 JSON（retryAfter，單位秒）：錯誤從背景轉送到網頁時只留 message，
 * 請求池要靠它決定限流後等多久。
 * 網址只留到路徑，請求帶的憑證與最終網址查詢參數裡的金鑰都會從網址路徑與回應內容遮掉。
 *
 * @param {Response} res 失敗的 Fetch Response
 * @param {{secrets?: string[]}} [options]
 * @param {string[]} [options.secrets=[]] 要遮掉的憑證，通常來自 collectRequestSecrets
 * @returns {Promise<Error>} 帶 status 屬性的錯誤
 */
export const createHttpError = async (res, { secrets = [] } = {}) => {
  const allSecrets = [
    ...(Array.isArray(secrets) ? secrets : []),
    ...collectUrlSecrets(res.url),
  ];
  const detail = {
    url: redactUrlPath(redactUrl(res.url), allSecrets),
    status: res.status,
    statusText: redactSecrets(res.statusText, allSecrets),
    response: redactDeep(await readErrorBody(res), allSecrets),
  };
  const retryAfter = readRetryAfter(res);
  if (retryAfter !== undefined) {
    detail.retryAfter = retryAfter;
  }
  return Object.assign(new Error(JSON.stringify(detail)), {
    status: res.status,
  });
};

/**
 * 從錯誤（或錯誤訊息）讀回 HTTP 狀態碼與回應內容；回應帶了 Retry-After 時也讀回 retryAfter（秒）。
 *
 * @param {Error|string|null|undefined} error 請求層丟出的錯誤
 * @returns {{status: number, response: *, retryAfter?: number}|null} 不是 HTTP 錯誤時回傳 null
 */
export const parseHttpError = (error) => {
  const message = typeof error === "string" ? error : error?.message;
  if (typeof message !== "string" || !message) {
    return null;
  }

  try {
    // 背景頁經 Chrome 原生訊息通道拒絕的錯誤會多一段 "Uncaught Error: "（見 libs/msg.js normalizeBgError）；
    // sendBgMsg 已經還原過，這裡再容錯一次，避免其他路徑漏掉。
    const detail = JSON.parse(message.replace(UNCAUGHT_PREFIX_RE, ""));
    if (Number.isInteger(detail?.status)) {
      const parsed = { status: detail.status, response: detail.response };
      if (Number.isFinite(detail.retryAfter) && detail.retryAfter >= 0) {
        parsed.retryAfter = detail.retryAfter;
      }
      return parsed;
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

/**
 * 這把金鑰不能用這個模型：OpenAI 的專案沒有開放某個模型時，回的是 403 與 model_not_found。
 * 和 isModelUnavailableError 分開：那個會說成「模型已停用」，這裡的模型還在，換一個、或到服務商開放就能用。
 *
 * @param {{status: number, response: *}|null|undefined} detail parseHttpError 的結果
 * @returns {boolean}
 */
export const isModelForbidden = (detail) =>
  detail?.status === 403 &&
  matchesAny(MODEL_GONE_PATTERNS, stringifyBody(detail.response));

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
 * 取出服務商回應裡給人看的錯誤訊息，壓成一行並限制長度；找不到或是整份 HTML 錯誤頁時回傳空字串。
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
  if (MARKUP_RE.test(text)) {
    return "";
  }
  return text.length > PROVIDER_MESSAGE_MAX_LENGTH
    ? `${text.slice(0, PROVIDER_MESSAGE_MAX_LENGTH - 1)}…`
    : text;
};

// Gemini 等服務金鑰錯誤回 400，只能從服務商訊息認出來
export const API_KEY_MESSAGE_RE = /api[\s_-]?key/i;

// OpenAI（與照它格式回錯誤的相容服務）要讀者去付款或調高上限時的代碼：
// 額度用完、帳號還沒付款（都是 429）、用到自己設的上限（400）
const QUOTA_EXHAUSTED_CODES = new Set([
  "insufficient_quota",
  "billing_not_active",
  "billing_hard_limit_reached",
]);

/**
 * 額度用完或還沒付款：狀態碼可能和一般限流一樣是 429，但等多久都不會恢復，重送幾次都一樣。
 *
 * @param {{status: number, response: *}|null|undefined} detail parseHttpError 的結果
 * @returns {boolean}
 */
export const isQuotaExhausted = (detail) => {
  const apiError = detail?.response?.error;
  return (
    QUOTA_EXHAUSTED_CODES.has(apiError?.code) ||
    QUOTA_EXHAUSTED_CODES.has(apiError?.type)
  );
};

// 金鑰不正確（401）、需要付款或餘額用完（402）、沒有權限（403）
const NO_STREAM_FALLBACK_STATUSES = new Set([401, 402, 403]);

/**
 * 串流失敗後，改用一般（非串流）請求重送也不會成功的錯誤：金鑰不正確、需要付款、沒有權限、
 * 額度用完，以及服務商訊息提到金鑰的 400。這些情況重送只會再失敗一次，還多用一次額度。
 * 一般的限流（429）不算：改走一般請求時，請求池會照 Retry-After 等一下再送，限流過了就能翻完。
 * 讀不到狀態碼的錯誤（連線中斷、資料框格式不對）也照樣重送。
 *
 * @param {Error|string|null|undefined} error 串流請求丟出的錯誤
 * @returns {boolean} true 表示不要改用非串流重送
 */
export const shouldSkipStreamFallback = (error) => {
  const detail = parseHttpError(error);
  if (!detail) {
    return false;
  }
  if (
    NO_STREAM_FALLBACK_STATUSES.has(detail.status) ||
    isQuotaExhausted(detail)
  ) {
    return true;
  }
  return (
    detail.status === 400 &&
    API_KEY_MESSAGE_RE.test(extractProviderMessage(detail.response))
  );
};
