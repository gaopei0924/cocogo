// 設定頁的深層連結：Popup、網頁內的 Cocogo 面板、網頁上的錯誤說明與翻譯框請背景頁打開設定頁時，
// 可以指定要開哪一頁：API 設定可以再指定先選哪個服務，其他頁可以指定要標出哪一格。
// 🔒 網頁裡的畫面也會送這個訊息，所以只接受 OPTIONS_PAGE_PATHS 裡的分頁；服務代號只接受字母、
// 數字、底線與連字號（內建服務如 "OpenAI"，自己新增的是「類型_UUID」），欄位代號也只接受同樣的
// 字元，不能夾帶其他網址或路徑。

export const OPTIONS_API_PATH = "/apis";
export const OPTIONS_TRANBOX_PATH = "/tranbox"; // 選取文字翻譯（AI 字典也在這一頁）
export const OPTIONS_SUBTITLE_PATH = "/subtitle"; // YouTube 字幕翻譯
export const OPTIONS_API_PARAM = "api";
export const OPTIONS_FOCUS_PARAM = "focus";

// 可以直接打開的分頁（hash 路由）
export const OPTIONS_PAGE_PATHS = Object.freeze([
  OPTIONS_API_PATH,
  OPTIONS_TRANBOX_PATH,
  OPTIONS_SUBTITLE_PATH,
]);

const API_SLUG_RE = /^[A-Za-z0-9_-]{1,80}$/;
const FOCUS_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,59}$/;

/**
 * 服務代號的格式是否可以放進設定頁網址。
 * @param {*} slug
 * @returns {boolean}
 */
export const isLinkableApiSlug = (slug) =>
  typeof slug === "string" && API_SLUG_RE.test(slug);

/**
 * 設定頁「API 設定」的 hash 路由；給了合格的服務代號就帶上 `?api=`。
 * @param {string} [apiSlug]
 * @returns {string} 例如 "/apis?api=OpenAI"
 */
export const buildApiSettingPath = (apiSlug) =>
  isLinkableApiSlug(apiSlug)
    ? `${OPTIONS_API_PATH}?${OPTIONS_API_PARAM}=${encodeURIComponent(apiSlug)}`
    : OPTIONS_API_PATH;

/**
 * 欄位代號（設定頁欄位的 name，例如 "aiDictApiSlug"）的格式是否可以放進設定頁網址。
 * @param {*} id
 * @returns {boolean}
 */
export const isLinkableFocusId = (id) =>
  typeof id === "string" && FOCUS_ID_RE.test(id);

/**
 * 設定頁某一頁的 hash 路由。不在 OPTIONS_PAGE_PATHS 裡的一律回傳空字串，由呼叫端改開一般的設定頁。
 * @param {*} path OPTIONS_PAGE_PATHS 裡的分頁
 * @param {{apiSlug?: string, focus?: string}} [options] API 設定要先選的服務；其他頁要捲過去標出來的欄位
 * @returns {string} 例如 "/tranbox?focus=aiDictApiSlug"
 */
export const buildOptionsPath = (path, { apiSlug, focus } = {}) => {
  if (!OPTIONS_PAGE_PATHS.includes(path)) {
    return "";
  }
  if (path === OPTIONS_API_PATH) {
    return buildApiSettingPath(apiSlug);
  }
  return isLinkableFocusId(focus)
    ? `${path}?${OPTIONS_FOCUS_PARAM}=${encodeURIComponent(focus)}`
    : path;
};

const readHashParam = (hash, param) => {
  const query = String(hash || "").split("?")[1];
  return query ? new URLSearchParams(query).get(param) || "" : "";
};

/**
 * 從設定頁的 hash（HashRouter，例如 "#/apis?api=OpenAI"）讀出指定的服務代號；
 * 沒有或格式不合時回傳空字串。直接讀 hash，不依賴路由元件。
 * @param {string} [hash]
 * @returns {string}
 */
export const readRequestedApiSlug = (hash = "") => {
  const slug = readHashParam(hash, OPTIONS_API_PARAM);
  return isLinkableApiSlug(slug) ? slug : "";
};

/**
 * 從設定頁的 hash（例如 "#/tranbox?focus=aiDictApiSlug"）讀出要標出來的欄位；
 * 沒有或格式不合時回傳空字串。
 * @param {string} [hash]
 * @returns {string}
 */
export const readRequestedFocus = (hash = "") => {
  const id = readHashParam(hash, OPTIONS_FOCUS_PARAM);
  return isLinkableFocusId(id) ? id : "";
};

/**
 * 「API 設定」頁一打開要選哪個服務：網址指定的 > 全域規則正在用的 > 清單第一個。
 * 指定的服務不在清單裡（刪掉了、打錯了）就往下一個找。
 * @param {string[]} apiSlugs 清單裡的服務代號，照顯示順序
 * @param {{requested?: string, inUse?: string}} [prefer]
 * @returns {string} 要選的服務代號；清單是空的回傳空字串
 */
export const pickInitialApiSlug = (apiSlugs, { requested, inUse } = {}) => {
  if (!Array.isArray(apiSlugs) || apiSlugs.length === 0) {
    return "";
  }
  for (const slug of [requested, inUse]) {
    if (slug && apiSlugs.includes(slug)) {
      return slug;
    }
  }
  return apiSlugs[0];
};
