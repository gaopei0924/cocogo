import { newI18n } from "../config";
import { DEFAULT_UI_LANG } from "../libs/uiLanguage.js";
import {
  VIDEO_SELECTOR,
  YT_SUBTITLE_BUTTON_SELECTOR,
  waitForElement,
} from "./youtubePlayerUi.js";

// 說明要讀完、照著做，留 10 秒（與設定頁、Popup 的錯誤提示相同）
export const MISSING_SERVICE_NOTICE_MS = 10000;
export const MISSING_SERVICE_NOTICE_CLASS = "kiss-subtitle-missing-service";

/**
 * 字幕翻譯選的服務已經不在清單裡、又不准改用 Google 時，字幕翻譯不會啟動（見 subtitle.js）。
 * 播放器上沒有按鈕、沒有選單，使用者只會覺得雙語字幕不見了，所以在播放器上說明一次原因與去哪裡改。
 *
 * 只在使用者打開 YouTube 字幕的時候說（原本字幕翻譯也是這時候才開始），每次載入頁面最多一次：
 * 不看字幕的人不會被打擾。這裡不注入攔截腳本，也不讀取字幕內容，只看字幕按鈕是不是按下的狀態。
 *
 * @param {string} [uiLang] 介面語言
 * @returns {void}
 */
export function showMissingServiceNotice(uiLang) {
  const text = newI18n(uiLang || DEFAULT_UI_LANG)("subtitle_missing_service");
  let shown = false;

  waitForElement(YT_SUBTITLE_BUTTON_SELECTOR, (ytSubtitleBtn) => {
    let observer = null;
    const check = () => {
      if (shown || ytSubtitleBtn.getAttribute("aria-pressed") !== "true") {
        return;
      }
      // 與字幕翻譯的通知氣泡放在同一個地方（播放器容器），見 youtubePlayerUi.js
      const container =
        document.querySelector(VIDEO_SELECTOR)?.parentElement?.parentElement;
      if (!container) {
        return;
      }
      shown = true;
      observer?.disconnect();

      const noticeEl = document.createElement("div");
      // notranslate：整頁翻譯不要把這段說明拿去翻
      noticeEl.className = `notranslate ${MISSING_SERVICE_NOTICE_CLASS}`;
      noticeEl.setAttribute("role", "status");
      noticeEl.textContent = text;
      Object.assign(noticeEl.style, {
        position: "absolute",
        top: "16px",
        left: "50%",
        transform: "translateX(-50%)",
        // 比一般通知深一點：這段字比較長，要在亮的畫面上也讀得清楚
        background: "rgba(0, 0, 0, 0.8)",
        color: "#fff",
        padding: "8px 12px",
        borderRadius: "8px",
        zIndex: "2147483647",
        pointerEvents: "none",
        fontSize: "16px",
        lineHeight: "1.4",
        width: "auto",
        maxWidth: "min(360px, calc(100% - 32px))",
        textAlign: "left",
        boxSizing: "border-box",
        boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
      });
      container.appendChild(noticeEl);
      setTimeout(() => noticeEl.remove(), MISSING_SERVICE_NOTICE_MS);
    };

    observer = new MutationObserver(check);
    observer.observe(ytSubtitleBtn, {
      attributes: true,
      attributeFilter: ["aria-pressed"],
    });
    check();
  });
}
