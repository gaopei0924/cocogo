import { toDocumentLang } from "../libs/uiLanguage.js";

/**
 * 播放器上 Cocogo 字幕選單最下面那一行：現在有沒有雙語字幕，沒有的話是為什麼、要不要使用者做什麼。
 * 以前沒有字幕時一律寫「等待字幕中 [0%]」：CC 沒開、影片字幕本來就是目標語言、載入失敗看起來都像還在跑，
 * 等再久也不會出來。
 */

// 選單狀態的種類（YouTubeCaptionProvider 判斷，Menus 寫成文字）
export const CAPTION_CC_OFF = "cc_off"; // YouTube 的 CC 沒開
export const CAPTION_NONE = "no_captions"; // 這部影片沒有字幕
export const CAPTION_SAME_LANG = "same_lang"; // 字幕已經是目標語言，不用翻譯
export const CAPTION_FAILED = "failed"; // 載入失敗
export const CAPTION_STOPPED = "stopped"; // 金鑰、額度這類錯誤，這部影片不再送出翻譯
export const CAPTION_PROCESSING = "processing"; // 收到字幕，還在斷句、分析
export const CAPTION_READY = "ready"; // 雙語字幕準備好了
export const CAPTION_WAITING = "waiting"; // 還沒收到字幕，也看不出原因

// YouTube 的 CC 按鈕看得出來的狀態
export const YT_CC_ON = "on";
export const YT_CC_OFF = "off";
export const YT_CC_NONE = "none"; // 影片沒有字幕，按了也不會有反應
export const YT_CC_UNKNOWN = "unknown";

/**
 * CC 按鈕的圖示是不是變淡了（影片沒有字幕時 YouTube 的畫法）。
 *
 * @param {HTMLElement} button YouTube 的 CC 按鈕。
 * @returns {boolean}
 */
const isIconDimmed = (button) =>
  Array.from(
    button.querySelectorAll(
      "svg[fill-opacity], .ytp-subtitles-button-icon[fill-opacity]"
    )
  ).some((icon) => Number(icon.getAttribute("fill-opacity")) < 0.5);

/**
 * 從 YouTube 的 CC 按鈕看出字幕是開著、關著，還是這部影片沒有字幕。
 *
 * 2026-12 在真的 YouTube 上看過（沒登入）：影片沒有字幕時按鈕照樣在、照樣按得下去，aria-pressed
 * 也一樣是 false，差別只有圖示變淡（<svg fill-opacity="0.3">）。提示文字跟著介面語言變，
 * aria-label 在有字幕的影片上也寫著「未提供字幕」，都不能拿來判斷。
 * 播廣告時按鈕是廣告的狀態（一律變淡、沒有按下去），看不出影片本身有沒有字幕。
 * 認不出來的一律回傳 unknown：選單維持「等待字幕中」，寧可少說也不要說錯。
 *
 * @param {HTMLElement|null} button YouTube 的 CC 按鈕。
 * @returns {string} YT_CC_ON、YT_CC_OFF、YT_CC_NONE 或 YT_CC_UNKNOWN。
 */
export function readYtCcState(button) {
  if (!button) return YT_CC_UNKNOWN;

  const pressed = button.getAttribute("aria-pressed");
  if (pressed === "true") return YT_CC_ON;
  if (
    pressed !== "false" ||
    button.disabled ||
    button.getAttribute("aria-disabled") === "true" ||
    button.closest(".html5-video-player")?.classList.contains("ad-showing") ||
    window.getComputedStyle(button).display === "none"
  ) {
    return YT_CC_UNKNOWN;
  }
  return isIconDimmed(button) ? YT_CC_NONE : YT_CC_OFF;
}

/**
 * 語言代碼在介面語言裡的名稱，例如介面是繁體中文時 "en-US" → 「英文」。
 * 只看前兩碼，和「字幕是不是已經是目標語言」的判斷（isSameLang）同一個寬度：
 * 簡體字幕、目標是繁體時算同一種語言，說「中文」才對，不能說是「繁體中文」。
 *
 * @param {string} lang 語言代碼。
 * @param {string} [uiLang] 介面語言代碼，例如 "zh_TW"。
 * @returns {string} 語言名稱；瀏覽器給不出來時是空字串。
 */
export function getCaptionLangName(lang, uiLang) {
  try {
    const names = new Intl.DisplayNames([toDocumentLang(uiLang)], {
      type: "language",
      fallback: "none",
    });
    return names.of(String(lang).slice(0, 2)) || "";
  } catch {
    // 不認得的代碼會丟 RangeError；很舊的瀏覽器（油猴腳本版）沒有 Intl.DisplayNames
    return "";
  }
}
