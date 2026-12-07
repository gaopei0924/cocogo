/**
 * YouTube 字幕攔截器提早裝上（Chrome／Edge 版，由背景頁登記）。
 *
 * 打開影片頁時 CC 已經開著（使用者之前開過，或 YouTube 自動開），播放器在網頁載入初期就要字幕；
 * 內容腳本要等網頁載入完、讀完設定才把攔截器注入網頁（見 subtitle.js），常常晚了一步：
 * 那份字幕沒攔到，字幕選單就停在「等待字幕中 [0%]」，要把 CC 關掉再打開才出來。
 *
 * 所以背景頁用 scripting.registerContentScripts 把同一個攔截器（injector-subtitle.js）登記成
 * www.youtube.com 網頁一開始（document_start）就在網頁裡執行。攔截器記住最後一份字幕，
 * 內容腳本準備好之後再要一次（見 injectors/xmlhttp.js），不多送任何網路請求。
 *
 * 登記的條件和內容腳本注入攔截器的條件相同（shouldHookYouTubeCaptions）：開著「啟用字幕翻譯」、
 * 字幕選的翻譯服務還在清單裡或可以改用 Google 翻譯、網址黑名單沒有擋到 YouTube。
 * 不符合時就取消登記，隱私權政策寫的「不會攔截」照樣成立。
 * 設定一改、擴充功能安裝或更新、瀏覽器啟動時都會重新對一次；已經開著的 YouTube 分頁和其他字幕設定一樣，
 * 重新整理之後才套用。登記不成（例如瀏覽器太舊、不認得 world）時只記錄，照舊由內容腳本注入攔截器。
 */
import {
  DEFAULT_SUBTITLE_SETTING,
  isKeyFallbackActive,
} from "../config/setting.js";
import { isInBlacklist } from "../libs/blacklist.js";

export const YOUTUBE_CAPTION_HOOK_ID = "cocogo-youtube-captions";

/**
 * 登記用的內容腳本設定，每次給一份新的。
 * 只登記頂層頁面（不含 iframe）：內容腳本也只在頂層跑字幕翻譯（見 common.js）。
 * @returns {object} scripting.registerContentScripts 的一個項目
 */
export const youtubeCaptionHookScript = () => ({
  id: YOUTUBE_CAPTION_HOOK_ID,
  js: ["injector-subtitle.js"],
  matches: ["https://www.youtube.com/*"],
  runAt: "document_start",
  world: "MAIN",
  persistAcrossSessions: true,
});

// 拿來比對網址黑名單的 YouTube 網址開頭。黑名單比對的是「網址裡有沒有這一段」（見 libs/utils.js 的
// isMatch），比得到開頭，就比得到所有以它開頭的網址：有一項比到其中任何一個，就當作黑名單擋到 YouTube，
// 不提早裝。只擋某一部影片這種更細的項目比不到：那一頁攔截器會先裝上，但內容腳本不啟動，
// 字幕只留在網頁裡，不會被讀取，也不會送出。
const YOUTUBE_PAGE_PREFIXES = [
  "https://www.youtube.com/",
  "https://www.youtube.com/watch?",
  "https://www.youtube.com/watch?v=",
  "https://www.youtube.com/shorts/",
  "https://www.youtube.com/live/",
  "https://www.youtube.com/embed/",
  "https://www.youtube.com/playlist?list=",
  "https://www.youtube.com/results?search_query=",
  "https://www.youtube.com/feed/",
  "https://www.youtube.com/channel/",
  "https://www.youtube.com/@",
];

/**
 * 字幕選的翻譯服務還在翻譯服務清單裡（沒有被刪除）。
 * @param {object} setting 全域設定
 * @returns {boolean}
 */
export const hasSubtitleService = (setting) => {
  const { apiSlug } = setting?.subtitleSetting || DEFAULT_SUBTITLE_SETTING;
  return (setting?.transApis || []).some((api) => api.apiSlug === apiSlug);
};

/**
 * 照這份設定，內容腳本會不會在 YouTube 影片頁注入字幕攔截器：
 * 網址黑名單沒有擋到（common.js 擋到時整個不啟動），而且 subtitle.js 的 runSubtitle 會啟動字幕翻譯。
 * @param {object} setting 全域設定（含預設值）
 * @returns {boolean}
 */
export const shouldHookYouTubeCaptions = (setting) => {
  const subtitleSetting = setting?.subtitleSetting || DEFAULT_SUBTITLE_SETTING;
  if (!subtitleSetting.enabled) {
    return false;
  }
  if (!hasSubtitleService(setting) && !isKeyFallbackActive(setting)) {
    return false;
  }
  const blacklist = setting?.blacklist ?? "";
  // 格式不對時內容腳本比對黑名單會出錯、整個不啟動：這裡也不裝
  if (typeof blacklist !== "string") {
    return false;
  }
  return !YOUTUBE_PAGE_PREFIXES.some((href) => isInBlacklist(href, blacklist));
};

/**
 * 建立「照設定登記或取消登記」的函式。一次只跑一個（後來的排在前一個後面），
 * 兩次同時看到「還沒登記」再一起登記會出錯。
 *
 * @param {object} deps
 * @param {object|null|undefined} deps.scripting browser.scripting；沒有 registerContentScripts 時什麼都不做
 * @param {() => Promise<object>} deps.getSetting 讀目前的設定（含預設值）
 * @param {(err: unknown) => void} [deps.onError] 登記失敗時呼叫；不會丟出錯誤
 * @returns {(options?: {reset?: boolean}) => Promise<void>}
 *   reset：擴充功能安裝或更新時用，已經登記的也先取消再重新登記，換掉舊版留下的設定
 */
export function createYouTubeCaptionHookSync({
  scripting,
  getSetting,
  onError,
}) {
  let queue = Promise.resolve();

  const sync = async (reset) => {
    if (typeof scripting?.registerContentScripts !== "function") {
      return;
    }
    const wanted = shouldHookYouTubeCaptions(await getSetting());
    const ids = [YOUTUBE_CAPTION_HOOK_ID];
    const found = await scripting.getRegisteredContentScripts({ ids });
    const registered = Array.isArray(found) && found.length > 0;
    if (registered && (reset || !wanted)) {
      await scripting.unregisterContentScripts({ ids });
    }
    if (wanted && (reset || !registered)) {
      await scripting.registerContentScripts([youtubeCaptionHookScript()]);
    }
  };

  return ({ reset = false } = {}) => {
    queue = queue
      .then(() => sync(reset))
      .catch((err) => {
        onError?.(err);
      });
    return queue;
  };
}
