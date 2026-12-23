/**
 * @file pageErrorText.js
 * @description 翻譯失敗時的錯誤文字。網頁上的重試浮層、懸停氣泡與劃詞翻譯框（open shadow root）
 * 網頁腳本都讀得到，所以只放 HTTP 狀態碼、一句說明與服務商的簡短訊息；請求網址、原始回應與堆疊
 * 只寫進 kissLog。兩邊都會先去掉網址的查詢字串與帳密，並遮掉使用者設定的金鑰。
 */

import { API_SPE_TYPES, newI18n } from "../config";
import {
  API_KEY_MESSAGE_RE,
  MISSING_API_KEY_ERROR,
  MISSING_TRANSLATION_ERROR,
  MISSING_SERVICE_ERROR,
  MODEL_UNAVAILABLE_ERROR,
  PROVIDER_MESSAGE_MAX_LENGTH,
  extractProviderMessage,
  isModelForbidden,
  isQuotaExhausted,
  parseHttpError,
  redactErrorBody,
  redactSecrets,
  redactUrl,
} from "./httpError";
import { DEFAULT_UI_LANG } from "./uiLanguage";
import { isContextInvalidatedError } from "./extContext";

// 文字裡的網址（含 chrome-extension:// 之類），遇到空白或引號就結束。
// scheme 限定 32 字以內：不限長度時，一長串「a.a.a.」這類沒有 :// 的文字會讓每個起點都掃到底，
// 變成平方時間，幾百 KB 的失敗回應就能卡住分頁。不要求單字邊界，黏在長單字後面的網址也抓得到
const URL_IN_TEXT_RE = /[a-z\d+.-]{0,32}:\/\/[^\s"'<>]+/gi;

// 網頁上的錯誤文字裡，網址整段換成這個標記
export const URL_PLACEHOLDER = "[URL]";

// 多組金鑰在設定裡用逗號或換行分隔（與 trans.js 的 keyPick 相同）
const KEY_SEPARATOR_RE = /\n|,/;

// 文字裡的網址只留 scheme、主機與路徑（寫進 kissLog 用）
const scrubUrls = (text) =>
  text.replace(URL_IN_TEXT_RE, (url) => redactUrl(url));

// 網頁上連主機與路徑都不留：金鑰可能放在路徑裡，又沒填在金鑰欄位（例如 DeepLX 中繼站）
const hideUrls = (text) => text.replace(URL_IN_TEXT_RE, URL_PLACEHOLDER);

const toOneLine = (text) => text.replace(/\s+/g, " ").trim();

const truncate = (text) =>
  text.length > PROVIDER_MESSAGE_MAX_LENGTH
    ? `${text.slice(0, PROVIDER_MESSAGE_MAX_LENGTH - 1)}…`
    : text;

// 代入 {name} 參數；用函式替換，避免訊息裡的 $& 之類字元被當成替換語法
const fillTemplate = (template, values) =>
  template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(values, name)
      ? String(values[name])
      : match
  );

// 整段是 JSON 的訊息多半是原始回應或事件物件，不是給人看的說明
const looksLikeJson = (text) => {
  if (!/^[[{]/.test(text)) {
    return false;
  }
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

// 非 HTTP 錯誤的訊息：只接受 Error 的 message 或直接丟出的字串，事件物件之類一律不顯示
const pickPlainMessage = (error) => {
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object" && typeof error.message === "string") {
    return error.message;
  }
  return "";
};

// 金鑰是對的，只是沒有開這項權限：OpenAI 的受限金鑰回 401 與「Missing scopes: model.request」
const MISSING_PERMISSION_RE = /missing scopes?|insufficient permissions?/i;

// 常見失敗的下一步：狀態碼對應一句白話說明，放在標題下面。
// 額度用完和一般限流都是 429，只看服務商的錯誤代碼（isQuotaExhausted）分辨，不看訊息文字：
// Gemini 每分鐘的限流也寫「exceeded your current quota」，等一下就會好
const httpHintKey = (detail, providerMessage) => {
  const { status } = detail;
  if (isQuotaExhausted(detail)) {
    return "page_error_hint_billing";
  }
  // 403 不說金鑰不對：多半是專案沒有開放這個模型、地區不支援，照著去換金鑰也不會好
  if (status === 403) {
    return isModelForbidden(detail)
      ? "page_error_hint_not_found"
      : "page_error_hint_refused";
  }
  if (status === 401) {
    return MISSING_PERMISSION_RE.test(providerMessage)
      ? "page_error_hint_refused"
      : "page_error_hint_auth";
  }
  if (status === 400 && API_KEY_MESSAGE_RE.test(providerMessage)) {
    return "page_error_hint_auth";
  }
  if (status === 402) {
    return "page_error_hint_billing";
  }
  if (status === 404) {
    return "page_error_hint_not_found";
  }
  if (status === 429) {
    return "page_error_hint_rate";
  }
  if (status >= 500 && status <= 599) {
    return "page_error_hint_server";
  }
  return "";
};

// 瀏覽器連不上服務時各家的訊息不同（Chrome：Failed to fetch；Firefox：NetworkError…；Safari：Load failed）
const NETWORK_MESSAGE_RE = /failed to fetch|networkerror|load failed/i;

const plainHintKey = (error, message) => {
  if (error?.name === "TimeoutError") {
    return "page_error_hint_timeout";
  }
  if (NETWORK_MESSAGE_RE.test(message)) {
    return "page_error_hint_network";
  }
  return "";
};

/**
 * 這次失敗是不是「暫時性」的：過一會兒照原樣再送一次有機會成功，整頁翻譯才會自動補翻一次
 * （見 libs/translator.js 的 #autoRetryFailedGroups）。
 * 只認逾時、連不上服務、HTTP 5xx，以及不是額度用完的 429。
 * 金鑰錯誤、沒填金鑰、選的服務已不在清單裡、模型已停用、額度用完、其他 4xx、擴充功能已失效，
 * 以及認不出來的錯誤都不算：
 * 重送只會再失敗一次，還可能多花一次額度，留給讀者自己決定要不要重試。
 * AI 服務的逾時也不算：服務商可能已經開始產生內容、照樣計費，所以請求池不重試
 * （trans.js 傳 retryOnTimeout: false），這裡也不自動補送，等讀者自己按重試。
 *
 * @param {*} error 翻譯流程丟出的錯誤
 * @param {object} [options]
 * @param {string} [options.apiType] 這次用的翻譯服務類型；AI 服務的逾時不算暫時性
 * @returns {boolean}
 */
export const isTransientTranslateError = (error, { apiType } = {}) => {
  if (isContextInvalidatedError(error)) {
    return false;
  }
  if (
    error?.name === MISSING_API_KEY_ERROR ||
    error?.name === MISSING_SERVICE_ERROR ||
    error?.name === MODEL_UNAVAILABLE_ERROR
  ) {
    return false;
  }
  const detail = parseHttpError(error);
  if (detail) {
    // AI 服務的閘道逾時（504、Cloudflare 的 524）跟逾時一樣不自動重送：
    // 服務商前面的代理先放棄了，模型多半還在跑、照樣計費，馬上再送一次多半也一樣回不完
    if (
      (detail.status === 504 || detail.status === 524) &&
      API_SPE_TYPES.ai.has(apiType)
    ) {
      return false;
    }
    return detail.status === 429
      ? !isQuotaExhausted(detail)
      : detail.status >= 500 && detail.status <= 599;
  }
  if (error?.name === "TimeoutError") {
    return !API_SPE_TYPES.ai.has(apiType);
  }
  return NETWORK_MESSAGE_RE.test(pickPlainMessage(error));
};

// 金鑰要在截短前遮掉：截斷後的半把金鑰就對不上了
const formatHttpLines = (detail, i18n, secrets) => {
  const head = fillTemplate(i18n("page_error_http"), { status: detail.status });
  const providerMessage = extractProviderMessage(
    redactErrorBody(detail.response, secrets)
  );
  const hintKey = httpHintKey(detail, providerMessage || "");
  // 呼叫端自帶的 i18n 可能沒有提示文案（回傳空字串），那就不加這一行
  const hint = hintKey ? i18n(hintKey) : "";
  const lines = [head];
  if (hint) {
    lines.push(hint);
  }
  if (providerMessage) {
    lines.push(
      fillTemplate(i18n("page_error_provider"), { detail: providerMessage })
    );
  }
  return lines;
};

const formatPlainLines = (error, i18n, secrets) => {
  const rawMessage = pickPlainMessage(error);
  const message = truncate(
    toOneLine(redactSecrets(hideUrls(rawMessage), secrets))
  );
  const head = i18n("page_error_generic");
  const hintKey = plainHintKey(error, rawMessage);
  const hint = hintKey ? i18n(hintKey) : "";
  const lines = [head];
  if (hint) {
    lines.push(hint);
  }
  if (message && !looksLikeJson(message)) {
    lines.push(message);
  }
  return lines;
};

// AI 詞典這類不能改用 Google 的功能（canFallback: false）只請讀者填金鑰
const missingKeyText = (error) =>
  error.canFallback === false
    ? "page_error_missing_key_only"
    : "page_error_missing_key";

const pageErrorLines = (error, i18n, secrets) => {
  // 擴充功能重新載入或更新後，舊分頁的翻譯一定失敗，重試也沒用；
  // 與其顯示英文原文「Extension context invalidated.」，直接請讀者重新整理分頁
  if (isContextInvalidatedError(error)) {
    return [i18n("popup_unavailable_not_ready_desc")];
  }
  if (error?.name === MODEL_UNAVAILABLE_ERROR && error.message) {
    return [toOneLine(error.message)];
  }
  // 沒有金鑰、文字也沒送出：告訴讀者去哪裡填金鑰，或打開改用 Google 的開關
  if (error?.name === MISSING_API_KEY_ERROR) {
    return [
      fillTemplate(i18n(missingKeyText(error)), {
        name: toOneLine(String(error.apiName ?? "")),
      }),
    ];
  }
  // 這一段沒有拿到譯文（模型漏段、輸出被截斷、回覆解析不出譯文）：自動補翻過一次還是沒有，
  // 只請讀者按重試。原本的英文句子（No response for item at index N）對讀者沒有用，留在 kissLog
  if (error?.name === MISSING_TRANSLATION_ERROR) {
    return [i18n("page_error_generic"), i18n("page_error_hint_missing")].filter(
      Boolean
    );
  }
  // 規則選的翻譯服務已經不在清單裡（被刪除、或匯入了別台電腦的規則），文字也沒送出：
  // 請讀者重新選一個服務
  if (error?.name === MISSING_SERVICE_ERROR) {
    return [i18n("page_error_missing_service")];
  }
  const detail = parseHttpError(error);
  return detail
    ? formatHttpLines(detail, i18n, secrets)
    : formatPlainLines(error, i18n, secrets);
};

/**
 * 產生寫進網頁 DOM 的錯誤文字。
 * 「模型已停用」這類已經是友善提示的錯誤原樣顯示；HTTP 錯誤只留狀態碼與服務商訊息（最多 200 字）；
 * 其他錯誤顯示一句說明，再附上單行、截短、網址換成 [URL] 的訊息。
 *
 * @param {*} error 翻譯流程丟出的錯誤
 * @param {{uiLang?: string, i18n?: Function, secrets?: string[]}} [options]
 * @param {string} [options.uiLang] 介面語言，缺少時用繁體中文
 * @param {Function} [options.i18n] 介面文案函式（React 元件的 useI18n），有給就不看 uiLang
 * @param {string[]} [options.secrets=[]] 要遮掉的金鑰
 * @returns {string} 可以放進網頁的錯誤文字
 */
export const formatPageErrorText = (
  error,
  { uiLang, i18n, secrets = [] } = {}
) => {
  const translate =
    typeof i18n === "function" ? i18n : newI18n(uiLang || DEFAULT_UI_LANG);
  const text = pageErrorLines(error, translate, secrets).join("\n");
  return redactSecrets(scrubUrls(text), secrets);
};

// HTTP 錯誤裡，只有這幾種提示會寫在段落旁邊：都要讀者去處理，照原樣再送一次也不會好。
// 限流、服務商出錯過一會兒會自己好（也會自動補翻），不寫
const REASON_HINT_KEYS = new Set([
  "page_error_hint_auth",
  "page_error_hint_refused",
  "page_error_hint_billing",
  "page_error_hint_not_found",
]);

const reasonTextKey = (error) => {
  switch (error?.name) {
    case MODEL_UNAVAILABLE_ERROR:
      return "page_error_hint_not_found";
    case MISSING_API_KEY_ERROR:
      return missingKeyText(error);
    case MISSING_SERVICE_ERROR:
      return "page_error_missing_service";
    default:
  }
  const detail = parseHttpError(error);
  if (!detail) {
    return "";
  }
  const hintKey = httpHintKey(
    detail,
    extractProviderMessage(detail.response) || ""
  );
  return REASON_HINT_KEYS.has(hintKey) ? hintKey : "";
};

// 只留「發生什麼事」：到第一個句號為止；中文把「請到…」接在同一句裡的，切在它前面。
// 英文、韓文的句點後面要有空格才算，不會切在版本號中間
const whatHappened = (text) =>
  text.match(/^.*?(?:。|\.(?=\s)|(?=，[請请]到))/)?.[0] ?? text;

/**
 * 整頁翻不出來時，寫在段落旁邊的一句原因（見 libs/translator.js 的 #updateFailedReason）。
 * 只用介面文案裡現成的那一句，沒有標題、狀態碼、服務商訊息；完整的說明在重試圖示的浮層裡。
 * 只有要讀者去處理的失敗才有：金鑰不對、沒填金鑰、被服務商拒絕、額度用完、找不到網址或模型、服務已刪除。
 * 其他的（逾時、連不上、限流、服務商出錯、漏掉一段、認不出來的）回傳空字串，不寫。
 *
 * @param {*} error 翻譯流程丟出的錯誤
 * @param {{uiLang?: string, secrets?: string[], brief?: boolean}} [options]
 * @param {string} [options.uiLang] 介面語言，缺少時用繁體中文
 * @param {string[]} [options.secrets=[]] 要遮掉的金鑰
 * @param {boolean} [options.brief=false] 地方不夠時只說發生什麼事，不說怎麼處理
 * @returns {string} 可以放進網頁的一行文字；不寫原因時是空字串
 */
export const formatPageErrorReason = (
  error,
  { uiLang, secrets = [], brief = false } = {}
) => {
  const textKey = reasonTextKey(error);
  if (!textKey) {
    return "";
  }
  // 先截短再代入服務名稱：名稱裡也可能有句點
  const text = newI18n(uiLang || DEFAULT_UI_LANG)(textKey);
  const name = truncate(
    toOneLine(redactSecrets(hideUrls(String(error.apiName ?? "")), secrets))
  );
  return fillTemplate(brief ? whatHappened(text) : text, { name });
};

const describeError = (error) => {
  const name = error.name || "UnknownError";
  const message = error.message ? ` ${error.message}` : "";
  return `[${name}]${message}\n${error.stack || ""}`;
};

const stringifyValue = (value) => {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

const describeAny = (error) => {
  if (error instanceof Error) {
    const cause =
      error.cause instanceof Error
        ? `\nCaused by: ${describeError(error.cause)}`
        : "";
    return `${describeError(error)}${cause}`;
  }
  return typeof error === "string" ? error : stringifyValue(error);
};

/**
 * 產生寫進 kissLog 的完整錯誤細節：名稱、訊息、堆疊與上一層原因（cause），
 * 網址去掉查詢字串、金鑰遮掉。
 *
 * @param {*} error 翻譯流程丟出的錯誤
 * @param {{secrets?: string[]}} [options]
 * @param {string[]} [options.secrets=[]] 要遮掉的金鑰
 * @returns {string} 除錯用的錯誤細節
 */
export const formatErrorLogText = (error, { secrets = [] } = {}) =>
  redactSecrets(scrubUrls(describeAny(error)), secrets);

/**
 * 取出所有翻譯服務設定的金鑰（一個服務可填多組，用逗號或換行分隔）。
 *
 * @param {Iterable<Object>} [apiSettings] 翻譯服務設定，例如 apisMap.values()
 * @returns {string[]} 金鑰清單
 */
export const collectConfiguredKeys = (apiSettings) =>
  Array.from(apiSettings || []).flatMap((api) =>
    typeof api?.key === "string"
      ? api.key
          .split(KEY_SEPARATOR_RE)
          .map((key) => key.trim())
          .filter(Boolean)
      : []
  );

/**
 * 劃詞翻譯框、AI 詞典這類 React 介面用的網頁錯誤文字，金鑰取自這次使用的翻譯服務設定。
 *
 * @param {*} error 翻譯流程丟出的錯誤
 * @param {{i18n?: Function, uiLang?: string, apiSetting?: Object}} [options]
 * @param {Function} [options.i18n] 介面文案函式（useI18n）
 * @param {string} [options.uiLang] 沒有 i18n 時用的介面語言
 * @param {Object} [options.apiSetting] 這次使用的翻譯服務設定
 * @returns {string} 可以放進網頁的錯誤文字
 */
export const formatServiceErrorText = (
  error,
  { i18n, uiLang, apiSetting } = {}
) =>
  formatPageErrorText(error, {
    i18n,
    uiLang,
    secrets: collectConfiguredKeys([apiSetting]),
  });

/**
 * 劃詞翻譯框、AI 詞典這類 React 介面寫進 kissLog 的完整錯誤細節，金鑰已遮掉。
 *
 * @param {*} error 翻譯流程丟出的錯誤
 * @param {{apiSetting?: Object}} [options]
 * @param {Object} [options.apiSetting] 這次使用的翻譯服務設定
 * @returns {string} 除錯用的錯誤細節
 */
export const formatServiceErrorLog = (error, { apiSetting } = {}) =>
  formatErrorLogText(error, { secrets: collectConfiguredKeys([apiSetting]) });
