import { logger } from "../libs/log.js";
import { apiSubtitle, apiSummarizeContext } from "../apis/index.js";
import {
  KEY_STATUS_MISSING,
  describeMissingKey,
  formatMissingKeyLabel,
} from "../apis/keyFallback.js";
import { BilingualSubtitleManager } from "./BilingualSubtitleManager.js";
import { YouTubeSubtitleList } from "./YouTubeSubtitleList.js";
import {
  API_SPE_TYPES,
  MSG_XHR_REPLAY_YOUTUBE,
  isKeyFallbackEnabled,
} from "../config";
import { newI18n } from "../config";
import { DEFAULT_UI_LANG } from "../libs/uiLanguage.js";
import { getDocInfo } from "../libs/docInfo.js";
import {
  getSubtitlePos,
  putSubtitlePos,
  debouncePutSubtitlePos,
} from "../libs/storage.js";
import {
  collectConfiguredKeys,
  formatPageErrorText,
} from "../libs/pageErrorText.js";
import { isSubtitleModeEnabled } from "./modes.js";
import { clearMsgHistory } from "../apis/history.js";
import {
  buildTrackKey,
  findCaptionTrack,
  getCaptionTracks,
  getInterceptedSourceUrl,
  getSubtitleEvents,
  isChatCaptionTrack,
  isSameLang,
} from "./youtubeCaptionTracks.js";
import { eventsToSubtitles } from "./youtubeAiSegmentation.js";
import { parseTimedTextMessage } from "./youtubeMessages.js";
import {
  builtinSegment,
  findCueAtTime,
  formatSubtitles,
  genFlatEvents,
  getFromLang,
  hasOverlappingCue,
  normalizeTimedTextEvents,
} from "./youtubeSubtitleProcessing.js";
import {
  CONTROLS_SELECTOR,
  VIDEO_SELECTOR,
  YT_AD_SELECTOR,
  YT_SUBTITLE_BUTTON_SELECTOR,
  YouTubePlayerUi,
  waitForElement,
} from "./youtubePlayerUi.js";
import { normalizeCaptionZoom } from "./captionZoom.js";
import {
  CAPTION_CC_OFF,
  CAPTION_FAILED,
  CAPTION_NONE,
  CAPTION_PROCESSING,
  CAPTION_READY,
  CAPTION_SAME_LANG,
  CAPTION_STOPPED,
  CAPTION_WAITING,
  YT_CC_NONE,
  YT_CC_OFF,
  getCaptionLangName,
  readYtCcState,
} from "./captionStatus.js";

// 錯誤說明在播放器上停留的時間：比一般通知（2 秒）久，才來得及讀完原因
const ERROR_NOTICE_DURATION_MS = 8000;
// 同一段錯誤說明最快多久再顯示一次，避免每一句失敗都跳通知
const ERROR_NOTICE_INTERVAL_MS = 60000;
// 「雙語字幕載入失敗」停留的時間：一般通知的 2 秒常常還沒看到就消失了
const LOAD_FAILED_NOTICE_DURATION_MS = 6000;

/**
 * YouTube 字幕翻译与双语渲染入口。
 * 负责页面生命周期、字幕轨处理调度、异步竞态保护，并把结果交给播放器渲染器。
 */
class YouTubeCaptionProvider {
  // 扩展配置选项对象
  #setting = {};

  // 最终处理合并、翻译好的双语字幕数组（包含开始/结束时间、原文、翻译）
  #subtitles = [];
  // YouTube 返回的原生字幕事件流数据，直接保存以备重处理/降级使用
  #events = [];
  #rawSubtitleEvents = [];
  // 展平并排好序的细粒度单词级别字幕流
  #flatEvents = [];
  // 翻译处理进度百分比 (0-100)
  #progressedNum = 0;
  // 视频原字幕的源语言编码，默认 auto
  #fromLang = "auto";
  // 网页上下文及大模型提炼的大纲信息，辅助提高翻译专有名词与句式准确率
  #docInfo = {};
  // 原生视频的完整 shortDescription 描述文本
  #fullDescription = "";

  // 当前正在处理的字幕轨唯一标识 Key
  #processingId = null;
  // 递增的版本号，用于避免前一视频异步翻译返回污染当前新视频的竞态条件
  #processingVersion = 0;
  // 当前已成功激活并运行的字幕轨唯一标识 Key
  #activeTrackKey = null;
  // AI 断句后续 chunk 的按需调度器；为 null 表示当前使用内置断句或尚未生成后续 chunk。
  #aiChunkScheduler = null;
  // 当前字幕断句/分块处理的取消控制器，用于视频或字幕轨切换时中止旧流式请求
  #subtitleAbortController = null;

  // 控制双语字幕渲染、显示和位置计算的管理器实例
  #managerInstance = null;
  // 国际化文案翻译辅助函数
  #i18n = () => "";
  // YouTube 播放器按钮、菜单、通知等 DOM 操作管理器
  #playerUi = null;
  // YouTube 底部控制条原生字幕激活状态的 DOM 监听器
  #ytSubtitleStateObserver = null;
  // 上面那個監聽器正在看的字幕按鈕
  #observedSubtitleBtn = null;
  // YouTube 字幕（CC）關著時收到的字幕 { url, response }：先留著不處理，使用者打開 CC 才處理。
  // 只留目前這部影片最後收到的一份，換影片時清掉（見 #receiveTimedText）
  #pendingTimedText = null;

  // 挂载在视频右侧/下方的双语字幕列表面板管理器实例
  #subtitleListManager = null;
  // 使用者在這個分頁對字幕清單的選擇：null 表示還沒動過，照設定頁的「顯示字幕清單」；
  // 按了清單的「×」或選單上的開關後記在這裡（不寫進設定），換影片、重開字幕時照用
  #listVisible = null;
  // 已經顯示過的錯誤說明：key → { time, once }，換影片或換字幕軌時清空
  #errorNotices = new Map();
  // 「雙語字幕載入失敗」說明會在畫面上留到這個時間（0 表示沒有）。下一次載入開始時要把它收掉：
  // 錯誤說明顯示期間進度通知會被擋住，不收的話重試成功了，畫面上還掛著「載入失敗」
  #loadFailedNoticeUntil = 0;
  // AI 斷句進行中：第一塊還在處理，或後面還有沒處理到的區塊
  #aiSegmenting = false;
  // AI 斷句還沒處理到的區段先顯示用的內建斷句結果；用到時才算，換影片、換字幕軌、重新處理時清掉
  #provisionalCues = null;
  // 這部影片的字幕處理到哪裡、為什麼停下來（處理中、已經是目標語言、載入失敗），選單最下面那一行用。
  // null 表示還沒收到字幕；收到新的字幕、換影片時重來
  #captionState = null;
  // 使用者拖好的字幕框位置（離播放器底部的距離佔播放器高度的比例）；null 表示用預設位置。
  // 記在 provider，換影片、重開字幕時新的管理器直接沿用，不必再讀一次儲存空間
  #captionBottomRatio = null;
  // 這個分頁拖過字幕框之後，晚一步才讀到的儲存位置就不再套用
  #captionDragged = false;
  // 使用者在選單選的字幕大小（倍率，見 captionZoom.js）；一樣記在 provider，換影片直接沿用
  #captionZoom = 1;
  // 這個分頁調過大小之後，晚一步才讀到的儲存值就不再套用
  #captionZoomChosen = false;

  /**
   * 创建 YouTube 字幕处理器实例，并初始化用户配置、国际化和播放器 UI 管理器。
   *
   * @param {object} [setting={}] 字幕模块运行配置。
   */
  constructor(setting = {}) {
    this.#setting = { ...setting, showOrigin: false };
    this.#i18n = newI18n(setting.uiLang || DEFAULT_UI_LANG);
    this.#playerUi = new YouTubePlayerUi({
      getSetting: () => this.#setting,
      getMenuProps: () => this.#getMenuProps(),
      getVideoEl: () => this.#videoEl,
      i18n: this.#i18n,
    });
  }

  /**
   * 当前 YouTube 播放页 URL 中的视频 ID。
   *
   * @returns {string|null} URL 查询参数 v 的值；非视频页返回 null。
   */
  get #videoId() {
    const docUrl = new URL(document.location.href);
    return docUrl.searchParams.get("v");
  }

  /**
   * 当前页面中 YouTube 原生 video 播放器节点。
   *
   * @returns {HTMLVideoElement|null} 匹配到的播放器 DOM 节点。
   */
  get #videoEl() {
    return document.querySelector(VIDEO_SELECTOR);
  }

  /**
   * 更新字幕处理进度，并同步刷新已展开的菜单状态。
   *
   * @param {number} num 新的处理进度百分比。
   */
  set #progressed(num) {
    this.#progressedNum = num;
    this.#playerUi.updateMenuProps();
  }

  /**
   * 当前字幕处理进度百分比。
   *
   * @returns {number} 处理进度，取值通常为 0-100。
   */
  get #progressed() {
    return this.#progressedNum;
  }

  /**
   * 初始化 YouTube 页面监听器和字幕按钮注入流程。
   * 只注册事件与 DOM 观察器，真正的字幕处理由拦截到 timedtext 请求后触发。
   *
   * @public
   * @returns {void}
   */
  initialize() {
    // 讀出上次拖好的字幕位置與選的字幕大小。讀取是非同步的：讀到之前建立的管理器先用預設值，讀到後再補上
    this.#loadCaptionLayout();

    // 🔒 只收同一個視窗、格式正確的攔截資料；網頁仍能偽造同視窗訊息，
    //    殘留風險與影響範圍見 youtubeMessages.js
    window.addEventListener("message", (event) => {
      const message = parseTimedTextMessage(event);
      if (message) {
        this.#receiveTimedText(message.url, message.response);
      }
    });

    // 打開影片時 CC 已經開著：播放器的第一個字幕請求常常比 Cocogo 啟動早，回應來的時候還沒人在聽。
    // 上面開始聽之後，請頁面裡的攔截器把已經收到的那份再送一次（不會多送網路請求）
    this.#requestReplay();

    window.addEventListener("yt-navigate-finish", () => {
      logger.debug("Youtube Provider: yt-navigate-finish", this.#videoId);

      this.#destroyManager();
      clearMsgHistory(this.#setting.apiSlug);

      this.#subtitles = [];
      this.#events = [];
      this.#rawSubtitleEvents = [];
      this.#flatEvents = [];
      this.#progressed = 0;
      this.#fromLang = "auto";
      this.#docInfo = {};
      this.#fullDescription = "";
      this.#processingId = null;
      this.#processingVersion += 1;
      this.#activeTrackKey = null;
      this.#aiChunkScheduler = null;
      this.#aiSegmenting = false;
      this.#provisionalCues = null;
      this.#errorNotices.clear();
      this.#captionState = null;
      this.#pendingTimedText = null;
      this.#subtitleAbortController?.abort();
      this.#subtitleAbortController = null;
      this.#playerUi.updateMenuProps();

      // 新影片的字幕可能在這個事件之前就回來了：當時網址還是上一部影片、或處理到一半被上面清掉，
      // 播放器不會再要一次，不補的話一樣停在「等待字幕中 [0%]」
      this.#requestReplay();
    });

    waitForElement(CONTROLS_SELECTOR, (ytControls) => {
      const ytSubtitleBtn = ytControls.querySelector(
        YT_SUBTITLE_BUTTON_SELECTOR
      );
      if (ytSubtitleBtn) {
        this.#observeYtSubtitleState(ytSubtitleBtn);
      }

      this.#playerUi.injectToggleButton(ytControls);
    });

    waitForElement(YT_AD_SELECTOR, (adContainer) => {
      this.#moAds(adContainer);
    });
  }

  /**
   * 請頁面裡的字幕攔截器（injectors/xmlhttp.js）把目前這部影片已經收到的字幕再送一次。
   * 攔截器只重送頁面裡已經拿到的回應，不會多送網路請求；沒收過、或收到的是別部影片的就不回。
   * 回來的資料照一般攔截到的字幕處理：同一條字幕軌已經處理好或正在處理時會略過。
   *
   * @private
   * @returns {void}
   */
  #requestReplay() {
    const videoId = this.#videoId;
    if (!videoId) return;
    try {
      window.postMessage(
        { type: MSG_XHR_REPLAY_YOUTUBE, videoId },
        window.location.origin
      );
    } catch (error) {
      logger.debug("Youtube Provider: request timedtext replay", error);
    }
  }

  /**
   * 收到頁面送來的字幕：CC 開著才處理，關著時先留著，等使用者打開 CC。
   *
   * CC 關著也會收到字幕：滑鼠停在縮圖上時，YouTube 的預覽播放器不管 CC 有沒有開都會去要那部影片的
   * 字幕；點進影片之後，攔截器把那一份重送過來，網址的影片 ID 又對得上。以前收到就處理：
   * 使用者沒開字幕，也會把字幕送去 AI 斷句、產生上下文。
   *
   * 留著而不是丟掉：播放器已經拿到的字幕不會再要一次，丟掉的話打開 CC 會一直停在「等待字幕中」。
   *
   * @private
   * @param {string} url timedtext 請求的網址。
   * @param {string} response 請求的回應文字。
   * @returns {void}
   */
  #receiveTimedText(url, response) {
    if (this.#isYtSubtitleEnabled()) {
      this.#pendingTimedText = null;
      this.#handleInterceptedRequest(url, response);
      return;
    }

    // 別部影片的不留：預覽縮圖的字幕會蓋掉這部影片的
    if (new URL(url).searchParams.get("v") !== this.#videoId) return;

    logger.debug("Youtube Provider: CC is off, keep timedtext for later");
    this.#pendingTimedText = { url, response };
    // 之後靠字幕按鈕的狀態知道 CC 打開了，所以要確定看的是現在這一顆
    const ytSubtitleBtn = document.querySelector(YT_SUBTITLE_BUTTON_SELECTOR);
    if (ytSubtitleBtn && ytSubtitleBtn !== this.#observedSubtitleBtn) {
      this.#observeYtSubtitleState(ytSubtitleBtn);
    }
  }

  /**
   * 讀出存下來的字幕框位置與字幕大小，交給現在的管理器（如果已經建立）與之後建立的管理器。
   * 沒存過、存的值不能用或讀取失敗都不處理，字幕框留在預設的位置與大小。
   *
   * @private
   * @returns {Promise<void>}
   */
  async #loadCaptionLayout() {
    try {
      const saved = await getSubtitlePos();
      // 讀到之前使用者已經拖過、調過：各自以他剛做的為準
      if (!this.#captionDragged && typeof saved?.bottomRatio === "number") {
        this.#captionBottomRatio = saved.bottomRatio;
        this.#managerInstance?.setCaptionBottomRatio(saved.bottomRatio);
      }
      if (!this.#captionZoomChosen) this.#setCaptionZoom(saved?.zoom);
    } catch (error) {
      logger.debug("Youtube Provider: load caption layout", error);
    }
  }

  /**
   * 使用者拖完字幕框：記住位置給這個分頁之後的管理器用，並存起來給之後的影片與分頁用。
   * 只存在這台裝置的擴充功能儲存空間，不放進同步的設定。
   *
   * @private
   * @param {number} ratio 字幕框離播放器底部的距離佔播放器高度的比例。
   * @returns {void}
   */
  #saveCaptionPosition(ratio) {
    this.#captionDragged = true;
    this.#captionBottomRatio = ratio;
    debouncePutSubtitlePos({ bottomRatio: ratio });
  }

  /**
   * 使用者在選單按了「字幕大小」的 − 或 ＋：畫面上的字幕馬上變，並存起來給之後的影片與分頁用。
   * 和位置存在同一筆，但不用位置那個延遲寫入：它只留最後一次給的內容，
   * 拖完馬上改大小的話，先給的位置就不見了。
   *
   * @private
   * @param {number} zoom 倍率（見 captionZoom.js）。
   * @returns {void}
   */
  #saveCaptionZoom(zoom) {
    this.#captionZoomChosen = true;
    this.#setCaptionZoom(zoom);
    putSubtitlePos({ zoom: this.#captionZoom });
  }

  #setCaptionZoom(value) {
    const zoom = normalizeCaptionZoom(value);
    if (zoom === this.#captionZoom) return;
    this.#captionZoom = zoom;
    this.#managerInstance?.setCaptionZoom(zoom);
    this.#playerUi.updateMenuProps();
  }

  /**
   * 建立对 YouTube 原生字幕按钮状态的 MutationObserver 观察器。
   *
   * @private
   * @param {HTMLButtonElement} ytSubtitleBtn YouTube 原生控制栏中的字幕切换按钮 DOM。
   * @returns {void}
   */
  #observeYtSubtitleState(ytSubtitleBtn) {
    this.#observedSubtitleBtn = ytSubtitleBtn;
    this.#ytSubtitleStateObserver?.disconnect();
    this.#ytSubtitleStateObserver = new MutationObserver(() => {
      this.#syncYtSubtitleState(ytSubtitleBtn);
    });
    this.#ytSubtitleStateObserver.observe(ytSubtitleBtn, {
      attributes: true,
      attributeFilter: ["aria-pressed"],
    });
    this.#syncYtSubtitleState(ytSubtitleBtn);
  }

  /**
   * 同步本插件的双语字幕状态至原生的字幕开关属性。
   * 打開 CC 時，關著的期間收到的字幕從這裡開始處理。
   *
   * @private
   * @param {HTMLButtonElement} ytSubtitleBtn YouTube 原生字幕按钮 DOM。
   * @returns {void}
   */
  #syncYtSubtitleState(ytSubtitleBtn) {
    // 選單最下面那一行跟著換成「CC 沒開」或字幕的進度
    this.#playerUi.updateMenuProps();

    if (ytSubtitleBtn.getAttribute("aria-pressed") !== "true") {
      this.#destroyManager();
      return;
    }

    const pending = this.#pendingTimedText;
    if (pending) {
      this.#pendingTimedText = null;
      this.#handleInterceptedRequest(pending.url, pending.response);
      // 已經開始處理：處理完會自己啟動管理器，這裡不必再顯示「等待字幕中」
      if (this.#processingId) return;
    }
    this.#startManager();
  }

  /**
   * 检测当前 YouTube 视频上原生字幕按钮是否处于开启状态。
   *
   * @private
   * @returns {boolean} 开启返回 true，未开启返回 false；找不到按鈕時當作開著（不能因為按鈕換了寫法就不顯示字幕）。
   */
  #isYtSubtitleEnabled() {
    const ytSubtitleBtn = document.querySelector(YT_SUBTITLE_BUTTON_SELECTOR);
    return (
      !ytSubtitleBtn || ytSubtitleBtn.getAttribute("aria-pressed") === "true"
    );
  }

  /**
   * 使用者在選單上按了「CC 字幕沒開，按這裡打開」：替他按一下 YouTube 的 CC 按鈕，
   * 接下來和自己按 CC 完全一樣（播放器去要字幕、或用關著的期間收到的那一份）。
   * 已經開著就不按：連按兩下會把它又關掉。
   *
   * @private
   * @returns {void}
   */
  #turnOnYtCc() {
    const ytSubtitleBtn = document.querySelector(YT_SUBTITLE_BUTTON_SELECTOR);
    if (readYtCcState(ytSubtitleBtn) !== YT_CC_OFF) return;

    // 之後靠字幕按鈕的狀態知道 CC 打開了，所以要確定看的是現在這一顆
    if (ytSubtitleBtn !== this.#observedSubtitleBtn) {
      this.#observeYtSubtitleState(ytSubtitleBtn);
    }
    ytSubtitleBtn.click();
  }

  /**
   * 监听 YouTube 广告 DOM 状态，并在广告开始/结束时同步字幕渲染器状态。
   *
   * @private
   * @param {HTMLElement} adContainer YouTube 广告容器 DOM 节点。
   * @returns {void}
   */
  #moAds(adContainer) {
    const adLayoutSelector = ".ytp-ad-player-overlay-layout";
    const skipBtnSelector =
      ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern";
    const observer = new MutationObserver((mutations) => {
      const { skipAd = false } = this.#setting;
      for (const mutation of mutations) {
        if (mutation.type !== "childList") continue;

        const videoEl = this.#videoEl;
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType !== Node.ELEMENT_NODE) return;

          if (node.matches(adLayoutSelector)) {
            logger.debug("Youtube Provider: AD start playing!", node);
            if (videoEl && skipAd) {
              // REVIEW: 沿用原有直接 16 倍速并跳到广告末尾的行为，可能触发 YouTube 风控。
              // REVIEW: 广告结束时仍会重置到 1 倍速，可能覆盖用户自定义倍速；后续应单独修复。
              videoEl.playbackRate = 16;
              videoEl.currentTime = videoEl.duration;
            }
            this.#managerInstance?.setIsAdPlaying(true);
          } else if (node.matches(skipBtnSelector) && skipAd) {
            logger.debug("Youtube Provider: AD skip button!", node);
            node.click();
          }

          if (skipAd) {
            const skipBtn = node?.querySelector(skipBtnSelector);
            if (skipBtn) {
              logger.debug("Youtube Provider: AD skip button!!", skipBtn);
              skipBtn.click();
            }
          }
        });

        mutation.removedNodes.forEach((node) => {
          if (node.nodeType !== Node.ELEMENT_NODE) return;

          if (node.matches(adLayoutSelector)) {
            logger.debug("Youtube Provider: Ad ends!");
            // 播完廣告後再藏一次 YouTube 自己的字幕，免得和雙語字幕疊在一起。Cocogo 沒有字幕可顯示時
            // 不藏（影片本來就是目標語言、字幕載入失敗、還在等 AI），否則畫面上什麼字幕都沒有
            if (this.#managerInstance) {
              this.#playerUi.hideYtCaption();
            }
            if (videoEl && skipAd) {
              videoEl.playbackRate = 1;
            }
            this.#managerInstance?.setIsAdPlaying(false);
          }
        });
      }
    });

    observer.observe(adContainer, {
      childList: true,
      subtree: true,
    });
  }

  /**
   * 外部 UI 设置变更响应总入口。
   *
   * @public
   * @param {object} param0 参数对象。
   * @param {string} param0.name 设置项属性键名。
   * @param {*} param0.value 设置项的新值。
   * @returns {void}
   */
  updateSetting({ name, value }) {
    if (name === "listVisible") {
      // 字幕清單的開關不是設定值（showList 是開／關／手機關閉三種模式），另外處理
      this.#setListVisible(value === true);
      return;
    }

    if (this.#setting[name] === value) return;

    logger.debug("Youtube Provider: update setting", name, value);
    this.#setting[name] = value;

    this.#playerUi.updateMenuProps();

    if (
      name === "isBilingual" ||
      name === "blurTranslation" ||
      name === "displayOrder"
    ) {
      this.#managerInstance?.updateSetting({ [name]: value });
    } else if (name === "segSlug" || name === "forceSubtitleRetranslate") {
      this.#reProcessEvents();
    } else if (name === "showOrigin") {
      this.#toggleShowOrigin();
    } else if (name === "aiContextSlug") {
      this.#reProcessEventsWithContext();
    } else if (name === "showLoadNotification" && value === false) {
      this.#playerUi.hideNotification();
    } else if (name === "hideSubtitleButton") {
      if (value === true) {
        this.#playerUi.removeToggleButton();
      } else {
        this.#playerUi.injectToggleButton(
          document.querySelector(CONTROLS_SELECTOR)
        );
      }
    }
  }

  /**
   * 根据“显示原版字幕”的切换配置，执行字幕渲染管理器的挂载与销毁。
   *
   * @private
   * @returns {void}
   */
  #toggleShowOrigin() {
    if (this.#setting.showOrigin) {
      this.#destroyManager();
    } else {
      this.#startManager();
    }
  }

  /**
   * 字幕清單現在該不該顯示：使用者在這個分頁動過就照他的選擇，否則照設定頁的「顯示字幕清單」。
   *
   * @private
   * @returns {boolean}
   */
  #isListVisible() {
    return (
      this.#listVisible ??
      isSubtitleModeEnabled(this.#setting.showList, this.#setting.enhanceMode)
    );
  }

  /**
   * 選單上的「顯示字幕清單」開關：打開時顯示（還沒有清單就建立），關掉時只是收起來。
   * 設定頁關掉清單的人也可以用它在這個分頁臨時打開。
   *
   * @private
   * @param {boolean} visible 要不要顯示清單。
   * @returns {void}
   */
  #setListVisible(visible) {
    if (this.#isListVisible() === visible) return;

    this.#listVisible = visible;
    this.#playerUi.updateMenuProps();

    if (!visible) {
      this.#subtitleListManager?.hide();
    } else if (this.#subtitleListManager) {
      this.#subtitleListManager.show();
    } else if (this.#managerInstance) {
      this.#createSubtitleList(this.#videoEl);
    }
  }

  /**
   * 建立字幕清單。使用者把清單收起來時照樣建立、只是先不顯示：生詞照常記錄，再打開時馬上有內容。
   *
   * @private
   * @param {HTMLVideoElement|null} videoEl 目前的 video 節點。
   * @returns {void}
   */
  #createSubtitleList(videoEl) {
    if (!videoEl || this.#subtitleListManager) return;

    this.#subtitleListManager = new YouTubeSubtitleList(videoEl, this.#i18n, {
      uiLang: this.#setting.uiLang || DEFAULT_UI_LANG,
      // 字幕清單的查字一樣送到 Bing 字典：使用者同意使用第三方服務才開
      enableHoverLookup:
        this.#setting.allowThirdPartyLookups === true &&
        isSubtitleModeEnabled(
          this.#setting.hoverLookupMode,
          this.#setting.enhanceMode
        ),
      hidden: !this.#isListVisible(),
      // 按了清單的「×」：記住這個分頁先不顯示，選單上的開關跟著關掉
      onClose: () => {
        this.#listVisible = false;
        this.#playerUi.updateMenuProps();
      },
    });
    this.#subtitleListManager.initialize(
      this.#subtitles,
      this.#rawSubtitleEvents,
      this.#progressed
    );
    this.#subtitleListManager.turnOnAutoSub();
  }

  /**
   * 把錯誤整理成可以放上播放器的幾行說明（標題、原因提示、服務商訊息）。
   * 🔒 通知掛在 YouTube 的 DOM 上，網頁腳本讀得到：一律走 formatPageErrorText，
   *    網址換成 [URL]、設定過的金鑰全部遮掉，不放原始回應。
   *
   * @private
   * @param {*} error 翻譯、斷句或上下文分析丟出的錯誤。
   * @returns {string[]} 一行一句的說明。
   */
  #errorLines(error) {
    const secrets = collectConfiguredKeys([
      this.#setting.apiSetting,
      ...(this.#setting.transApis || []),
    ]);
    return formatPageErrorText(error, { i18n: this.#i18n, secrets })
      .split("\n")
      .filter(Boolean);
  }

  /**
   * 在播放器上顯示錯誤說明。同一個 key 一分鐘內只顯示一次；once 的（金鑰、額度、AI 斷句失敗）
   * 整部影片只說一次。使用者關掉「字幕載入通知」時錯誤照樣顯示，否則字幕翻不出來卻沒有任何說明。
   *
   * @private
   * @param {string} key 用來判斷是不是同一則說明。
   * @param {string} text 要顯示的文字。
   * @param {boolean} [once=false] 這部影片是不是只顯示一次。
   * @returns {void}
   */
  #showErrorNotice(key, text, once = false) {
    if (!text) return;

    const now = Date.now();
    const shown = this.#errorNotices.get(key);
    if (shown && (shown.once || now - shown.time < ERROR_NOTICE_INTERVAL_MS)) {
      return;
    }

    this.#errorNotices.set(key, { time: now, once });
    this.#playerUi.showNotification(text, ERROR_NOTICE_DURATION_MS, {
      isError: true,
    });
    // 畫面上換成了翻譯錯誤說明：下一次載入開始時不能把它收掉
    this.#loadFailedNoticeUntil = 0;
  }

  /**
   * 字幕逐句翻譯失敗：告訴使用者原因（標題加一句提示）。
   *
   * @private
   * @param {*} error 翻譯流程丟出的錯誤。
   * @param {object} [info]
   * @param {boolean} [info.permanent=false] 金鑰、額度這類再送也不會成功的錯誤。
   * @returns {void}
   */
  #notifyTranslateError(error, { permanent = false } = {}) {
    const lines = this.#errorLines(error).slice(0, 2);
    // 停止送出之後每一句都會顯示翻譯失敗：說清楚已經停了，以及修好之後要怎麼恢復
    if (permanent && lines.length) {
      lines.push(this.#i18n("subtitle_translate_stopped"));
      // 通知停 8 秒就收掉、整部影片只說一次：錯過的人從選單也看得到原因。
      // 選單窄，有提示就不放標題（「翻譯失敗（HTTP 429）」）
      this.#setCaptionState({ kind: CAPTION_STOPPED, lines: lines.slice(-2) });
    }
    const text = lines.join("\n");
    this.#showErrorNotice(text, text, permanent);
  }

  /**
   * AI 斷句或影片內容分析失敗：先說哪個功能失敗、會怎麼處理，再附上原因。整部影片只說一次。
   *
   * @private
   * @param {string} headKey 第一行說明的 i18n key。
   * @param {*} error 丟出的錯誤。
   * @returns {void}
   */
  #notifyFeatureError(headKey, error) {
    const lines = this.#errorLines(error);
    // 有提示就用提示（第二行）；只有一行時，「翻譯失敗」這種沒有資訊的標題不放
    const reason =
      lines.length > 1
        ? lines[1]
        : lines[0] !== this.#i18n("page_error_generic")
          ? lines[0]
          : "";
    const text = [this.#i18n(headKey), reason].filter(Boolean).join("\n");
    this.#showErrorNotice(headKey, text, true);
  }

  /**
   * 字幕資料拿不到或是空的：說「雙語字幕載入失敗」，下一行接一句原因。
   * 以前這幾種情況只閃過「開始處理字幕資料...」就沒有下文，使用者只能猜是不是壞了。
   * 這是載入通知：使用者關掉「字幕載入通知」就不顯示（跟其他載入通知一樣）。
   * 顯示時用錯誤說明的樣式（停 8 秒、期間不被「載入成功」這類進度通知蓋掉），
   * 但每次失敗都說：每一次都是 YouTube 重新送來的字幕，不說的話又回到沒有下文。
   *
   * @private
   * @param {string} reasonKey 原因的 i18n key。
   * @returns {void}
   */
  #notifyLoadFailed(reasonKey) {
    // 關掉通知的人也要能在選單上看到原因，所以先記下來
    this.#setCaptionState({ kind: CAPTION_FAILED, reasonKey });
    if (this.#setting.showLoadNotification === false) return;

    const text = [
      this.#i18n("subtitle_load_failed"),
      this.#i18n(reasonKey),
    ].join("\n");
    this.#playerUi.showNotification(text, ERROR_NOTICE_DURATION_MS, {
      isError: true,
    });
    this.#loadFailedNoticeUntil = Date.now() + ERROR_NOTICE_DURATION_MS;
  }

  /**
   * 新的一次載入開始了：上一次的「雙語字幕載入失敗」說明還在畫面上就收掉，
   * 讓「開始處理字幕資料...」「雙語字幕載入成功！」照常顯示。只收載入失敗這一種，
   * 翻譯錯誤說明（金鑰、額度等）不動。
   *
   * @private
   * @returns {void}
   */
  #clearLoadFailedNotice() {
    if (!this.#loadFailedNoticeUntil) return;
    const stillShown = Date.now() < this.#loadFailedNoticeUntil;
    this.#loadFailedNoticeUntil = 0;
    if (stillShown) this.#playerUi.hideNotification();
  }

  /**
   * AI 斷句還沒處理到目前播放位置時，先給一句內建斷句的原文讓字幕不要空白。
   * 只在這一塊還沒處理完、而且這個時間範圍完全沒有正式字幕時才給：
   * 已經有正式字幕的地方，句子之間的空檔不能閃出沒翻譯的原文。
   * 這些句子只拿來顯示，不放進字幕陣列與清單，也不會送去翻譯。
   *
   * @private
   * @param {number} timeMs 播放器目前時間，單位毫秒。
   * @returns {object|null} 內建斷句的字幕條目；不需要時回傳 null。
   */
  #getProvisionalCue(timeMs) {
    if (!this.#aiSegmenting || !this.#flatEvents.length) return null;
    // 這一塊已經處理完：AI 沒給字幕的地方（例如它略過的片段）維持空白，
    // 補上原文的話會一直停在「...」等不到翻譯
    if (this.#aiChunkScheduler?.isSettledAt?.(timeMs)) return null;

    if (!this.#provisionalCues) {
      this.#provisionalCues = formatSubtitles(
        this.#flatEvents,
        this.#fromLang,
        { longSentenceThreshold: this.#setting.longSentenceThreshold }
      );
    }

    const cue = findCueAtTime(this.#provisionalCues, timeMs);
    if (!cue || hasOverlappingCue(this.#subtitles, cue.start, cue.end)) {
      return null;
    }
    return cue;
  }

  /**
   * 兩個時間點之間的字幕是不是都已經處理好，句子快速鍵才能照句子跳。
   * AI 斷句先處理播放位置那一段，前後還沒處理的地方沒有正式字幕；
   * 不擋的話在那裡按「下一句」會直接跳到幾十分鐘後第一句處理好的字幕。
   *
   * @private
   * @param {number} fromMs 較早的時間，單位毫秒。
   * @param {number} toMs 較晚的時間，單位毫秒。
   * @returns {boolean}
   */
  #isLineSpanReady(fromMs, toMs) {
    if (!this.#aiSegmenting || !this.#aiChunkScheduler?.isSettledBetween) {
      return true;
    }
    return this.#aiChunkScheduler.isSettledBetween(fromMs, toMs);
  }

  /**
   * 這次處理會不會用 AI 斷句（與 eventsToSubtitles 的判斷相同：選了斷句服務，而且服務還在清單裡）。
   *
   * @private
   * @returns {boolean}
   */
  #usesAiSegmentation() {
    const { segSlug, transApis } = this.#setting;
    return Boolean(
      segSlug &&
        segSlug !== "-" &&
        transApis?.some((api) => api.apiSlug === segSlug)
    );
  }

  /**
   * 影片目前播到哪裡（毫秒），給 AI 斷句決定先處理哪一塊。
   * 廣告和影片共用同一個 video 節點，廣告播放時讀到的是廣告自己的時間，這時回傳 0（從開頭處理，跟以前一樣）。
   *
   * @private
   * @returns {number} 播放時間，單位毫秒；讀不到時為 0。
   */
  #getPlaybackTimeMs() {
    const videoEl = this.#videoEl;
    if (!videoEl) return 0;

    const player = videoEl.closest(".html5-video-player");
    if (
      player?.classList.contains("ad-showing") ||
      document.querySelector(`${YT_AD_SELECTOR} .ytp-ad-player-overlay-layout`)
    ) {
      return 0;
    }

    const timeMs = videoEl.currentTime * 1000;
    return Number.isFinite(timeMs) && timeMs > 0 ? timeMs : 0;
  }

  /**
   * 記下這部影片的字幕處理到哪裡、為什麼停下來，並更新選單最下面那一行。
   *
   * @private
   * @param {{kind: string, lang?: string, hasOtherLang?: boolean, reasonKey?: string, lines?: string[]}} state
   *   見 captionStatus.js。
   * @returns {void}
   */
  #setCaptionState(state) {
    this.#captionState = state;
    this.#playerUi.updateMenuProps();
  }

  /**
   * 選單最下面那一行要說什麼。先看 CC：沒開的話，不管之前處理到哪裡都看不到雙語字幕。
   * CC 的狀態每次都直接從 YouTube 的按鈕讀，不另外記：YouTube 自己也會改（換影片、播廣告）。
   *
   * @private
   * @returns {{kind: string, lang?: string, hasOtherLang?: boolean, reasonKey?: string, lines?: string[]}}
   *   見 captionStatus.js。
   */
  #getCaptionStatus() {
    const ccState = readYtCcState(
      document.querySelector(YT_SUBTITLE_BUTTON_SELECTOR)
    );
    if (ccState === YT_CC_OFF) return { kind: CAPTION_CC_OFF };
    if (ccState === YT_CC_NONE) return { kind: CAPTION_NONE };

    const state = this.#captionState;
    if (state && state.kind !== CAPTION_PROCESSING) return state;
    if (this.#progressedNum >= 100) return { kind: CAPTION_READY };
    return state || { kind: CAPTION_WAITING };
  }

  /**
   * 获取字幕菜单 React 组件的 props。
   *
   * @private
   * @returns {object} 传给字幕菜单 React 组件的 props。
   */
  #getMenuProps() {
    const {
      transApis,
      apiSetting,
      segSlug,
      skipAd,
      isBilingual,
      blurTranslation,
      showOrigin,
      aiContextSlug,
    } = this.#setting;
    // 字幕翻譯的服務還沒填金鑰時，選單標出改用 Google 翻譯或不送出。
    // fallbackOnMissingKey 是 subtitle.js 帶進來的 isKeyFallbackActive(setting)，與逐句翻譯的判斷相同
    const keyStatus = describeMissingKey(
      apiSetting,
      isKeyFallbackEnabled(this.#setting)
    );
    return {
      i18n: this.#i18n,
      uiLang: this.#setting.uiLang,
      updateSetting: this.updateSetting.bind(this),
      transApis,
      progressed: this.#progressedNum,
      captionStatus: this.#getCaptionStatus(),
      onTurnOnCc: () => this.#turnOnYtCc(),
      captionZoom: this.#captionZoom,
      onCaptionZoomChange: (zoom) => this.#saveCaptionZoom(zoom),
      keyNotice: keyStatus
        ? {
            text: formatMissingKeyLabel(this.#i18n, keyStatus),
            isError: keyStatus.status === KEY_STATUS_MISSING,
          }
        : null,
      formData: {
        segSlug,
        skipAd,
        isBilingual,
        blurTranslation,
        showOrigin,
        aiContextSlug,
        listVisible: this.#isListVisible(),
      },
    };
  }

  /**
   * 检查异步处理版本是否已经过期。
   *
   * @private
   * @param {number} version 异步任务创建时捕获的版本号。
   * @returns {boolean} 当前实例版本已变化时返回 true。
   */
  #isStaleProcessing(version) {
    return version !== this.#processingVersion;
  }

  /**
   * 处理页面注入脚本拦截到的 YouTube timedtext 请求。
   * 该方法会校验视频与字幕轨、拉取原始字幕事件，并启动后续断句翻译流程。
   *
   * @private
   * @param {string} url 被拦截到的 timedtext 请求 URL。
   * @param {string} responseText 被拦截请求的响应文本。
   * @returns {Promise<void>}
   */
  async #handleInterceptedRequest(url, responseText) {
    const videoId = this.#videoId;
    if (!videoId) {
      logger.debug("Youtube Provider: videoId not found.");
      return;
    }

    const potUrl = new URL(url);
    if (videoId !== potUrl.searchParams.get("v")) {
      logger.debug("Youtube Provider: skip other timedtext:", videoId);
      return;
    }

    const lang = potUrl.searchParams.get("lang");
    if (!lang) {
      logger.debug("Youtube Provider: timedtext lang not found:", url);
      return;
    }

    const interceptedKind = potUrl.searchParams.get("kind") || null;
    const trackKey = buildTrackKey(potUrl);
    const fromLang = getFromLang(lang);

    if (this.#flatEvents.length && trackKey === this.#activeTrackKey) {
      logger.debug("Youtube Provider: track was processed:", trackKey);
      return;
    }

    if (this.#processingId === trackKey) {
      logger.debug("Youtube Provider: track is processing:", trackKey);
      return;
    }

    const processingVersion = (this.#processingVersion += 1);
    this.#processingId = trackKey;
    this.#subtitleAbortController?.abort();
    this.#subtitleAbortController = new AbortController();
    this.#aiChunkScheduler = null;

    if (this.#flatEvents.length) {
      this.#destroyManager();
      clearMsgHistory(this.#setting.apiSlug);
      this.#subtitles = [];
      this.#events = [];
      this.#rawSubtitleEvents = [];
      this.#flatEvents = [];
      this.#progressed = 0;
      this.#activeTrackKey = null;
      this.#aiChunkScheduler = null;
      this.#aiSegmenting = false;
      this.#provisionalCues = null;
      this.#errorNotices.clear();
    }
    this.#setCaptionState({ kind: CAPTION_PROCESSING });

    try {
      this.#clearLoadFailedNotice();
      this.#playerUi.showNotification(
        this.#i18n("starting_to_process_subtitle")
      );

      const { toLang } = this.#setting;
      const { captionTracks, fullDescription } =
        await getCaptionTracks(videoId);
      if (this.#isStaleProcessing(processingVersion)) return;

      this.#fullDescription = fullDescription || "";
      const captionTrack = findCaptionTrack(
        captionTracks,
        lang,
        interceptedKind
      );
      let capUrl;
      if (captionTrack?.baseUrl) {
        if (!captionTrack.baseUrl.startsWith("https")) {
          captionTrack.baseUrl = window.location.origin + captionTrack.baseUrl;
        }
        capUrl = new URL(captionTrack.baseUrl);
      } else {
        // 讀不到影片頁的字幕軌清單（例如頁面格式變了、另外抓影片頁失敗）：
        // 攔截到的請求已經帶著原文字幕的 lang、kind，直接拿它當原文字幕軌。
        // 沒有 tlang 時就用手上這份回應；有 tlang（YouTube 自動翻譯）時照原本的做法向同一個
        // timedtext 網址重新要一次原文。影片說明拿不到，只影響「增強智慧上下文」的參考資料
        logger.debug("Youtube Provider: CaptionTrack not found:", videoId);
        capUrl = getInterceptedSourceUrl(potUrl);
      }
      const events = await getSubtitleEvents(capUrl, potUrl, responseText);
      if (this.#isStaleProcessing(processingVersion)) return;

      if (!events?.length) {
        logger.debug("Youtube Provider: events not got:", videoId);
        this.#notifyLoadFailed(
          events ? "subtitle_load_failed_empty" : "subtitle_load_failed_no_data"
        );
        return;
      }
      this.#rawSubtitleEvents = events;

      logger.debug(
        `Youtube Provider: lang: ${lang}, fromLang: ${fromLang}, toLang: ${toLang}`
      );
      if (isSameLang(fromLang, toLang)) {
        logger.debug("Youtube Provider: skip same lang", fromLang, toLang);
        this.#setCaptionState({
          kind: CAPTION_SAME_LANG,
          lang: getCaptionLangName(fromLang, this.#setting.uiLang),
          // 影片本來就講中文、只有中文字幕時，沒有別的可以改選
          hasOtherLang: Boolean(
            captionTracks?.some(
              (track) =>
                !isChatCaptionTrack(track) &&
                !isSameLang(track.languageCode, toLang)
            )
          ),
        });
        this.#playerUi.showNotification(this.#i18n("subtitle_same_lang"));
        return;
      }

      const subtitleEvents = normalizeTimedTextEvents(events);
      const flatEvents = genFlatEvents(subtitleEvents);
      if (!flatEvents?.length) {
        logger.debug("Youtube Provider: flatEvents not got:", videoId);
        this.#notifyLoadFailed("subtitle_load_failed_empty");
        return;
      }
      if (this.#isStaleProcessing(processingVersion)) return;

      this.#events = subtitleEvents;
      this.#flatEvents = flatEvents;
      this.#fromLang = fromLang;
      this.#activeTrackKey = trackKey;
      this.#docInfo = getDocInfo();
      await this.#enrichDocInfoWithAI(flatEvents, processingVersion);
      if (this.#isStaleProcessing(processingVersion)) return;

      this.#processEvents({
        videoId,
        flatEvents,
        fromLang,
        processingVersion,
        signal: this.#subtitleAbortController.signal,
      });
    } catch (error) {
      logger.warn("Youtube Provider: handle subtitle", error);
      if (!this.#isStaleProcessing(processingVersion)) {
        this.#setCaptionState({ kind: CAPTION_FAILED });
      }
      this.#playerUi.showNotification(
        this.#i18n("subtitle_load_failed"),
        LOAD_FAILED_NOTICE_DURATION_MS
      );
    } finally {
      if (
        !this.#isStaleProcessing(processingVersion) &&
        this.#processingId === trackKey
      ) {
        this.#processingId = null;
      }
    }
  }

  /**
   * 核心断句分句渲染调度器。
   * 负责将展平后的 flatEvents 传递给断句流程，并启动 BilingualSubtitleManager 实例。
   *
   * @private
   * @param {object} param0 参数对象。
   * @param {string} param0.videoId 当前视频 ID。
   * @param {Array<object>} param0.flatEvents 展平清洗后的单词节点流。
   * @param {string} param0.fromLang 字幕源语言代码。
   * @param {number} param0.processingVersion 当前异步任务的版本号快照。
   * @returns {Promise<void>}
   */
  async #processEvents({
    videoId,
    flatEvents,
    fromLang,
    processingVersion,
    signal,
  }) {
    // 第一塊 AI 斷句還在處理時，字幕管理器就可能已經啟動（流式回來的第一句），這時就要能補上暫時的原文
    this.#aiSegmenting = this.#usesAiSegmentation();
    try {
      const [subtitles, progressed, aiChunkScheduler] = await eventsToSubtitles(
        {
          videoId,
          events: this.#events,
          flatEvents,
          fromLang,
          setting: this.#setting,
          processingVersion,
          isStaleProcessing: (version) => this.#isStaleProcessing(version),
          showNotification: (message, duration) =>
            this.#playerUi.showNotification(message, duration),
          i18n: this.#i18n,
          apiSubtitle,
          docInfo: this.#docInfo,
          builtinSegment,
          formatSubtitles: (events, lang) =>
            formatSubtitles(events, lang, {
              longSentenceThreshold: this.#setting.longSentenceThreshold,
            }),
          onAppendSubtitles: ({ subtitles, progressed }) => {
            this.#appendProcessedSubtitles(subtitles, progressed);
          },
          // AI 斷句失敗時會自動改用內建斷句，但要讓使用者知道（例如斷句服務的金鑰不對）
          onSegmentError: (error) => {
            if (this.#isStaleProcessing(processingVersion)) return;
            this.#notifyFeatureError("subtitle_ai_segment_failed", error);
          },
          getCurrentVideoId: () => this.#videoId,
          // AI 斷句從使用者正在看的那一塊開始，不是固定從影片開頭
          getCurrentTimeMs: () => this.#getPlaybackTimeMs(),
          signal,
        }
      );
      if (this.#isStaleProcessing(processingVersion)) return;
      this.#aiChunkScheduler = aiChunkScheduler || null;
      // 沒有後續區塊（只有一塊，或整部改用內建斷句）：字幕已經齊了，不需要暫時的原文
      this.#aiSegmenting = Boolean(aiChunkScheduler);
      if (this.#aiChunkScheduler && this.#videoEl) {
        // 首块完整返回后立即按当前播放点补一次调度，避免暂停或低频 timeupdate 时后续 chunk 不启动。
        this.#scheduleAiChunks(
          this.#videoEl.currentTime * 1000,
          this.#setting.preTrans ?? 90
        );
      }

      if (!subtitles?.length && !this.#subtitles.length) {
        logger.debug(
          "Youtube Provider: events to subtitles got empty",
          videoId
        );
        this.#setCaptionState({ kind: CAPTION_FAILED });
        return;
      }

      if (videoId !== this.#videoId) {
        logger.debug(
          "Youtube Provider: videoId changed!",
          videoId,
          this.#videoId
        );
        return;
      }

      const managedSubtitles = this.#upsertProcessedSubtitles(
        subtitles,
        progressed
      );
      this.#startManager();
      this.#managerInstance?.repairChunkTranslations(managedSubtitles);
    } catch (error) {
      if (error?.name === "AbortError") return;
      logger.info("Youtube Provider: process events", error);
      if (!this.#isStaleProcessing(processingVersion)) {
        this.#aiSegmenting = false;
        this.#setCaptionState({ kind: CAPTION_FAILED });
      }
      this.#playerUi.showNotification(
        this.#i18n("subtitle_load_failed"),
        LOAD_FAILED_NOTICE_DURATION_MS
      );
    }
  }

  /**
   * 按时间轴合并已经处理出的字幕句子，并同步进度。
   *
   * @private
   * @param {Array<object>} subtitles 新返回的字幕条目。
   * @param {number} progressed 后台处理进度百分比。
   * @returns {Array<object>} 本次新增的字幕条目。
   */
  #upsertProcessedSubtitles(subtitles, progressed) {
    if (!subtitles?.length) {
      this.#progressed = progressed;
      return [];
    }

    const existed = new Map(
      this.#subtitles.map((sub, index) => [`${sub.start}:${sub.end}`, index])
    );
    const changed = [];

    for (const subtitle of subtitles) {
      const key = `${subtitle.start}:${subtitle.end}`;
      const index = existed.get(key);
      if (index !== undefined) {
        // 完整 chunk 回来时用最终结果覆盖同一时间轴句子，保留数组引用给 manager/list 使用。
        // 就地更新、不換成新物件：這一句可能正在翻譯，換掉的話譯文會寫到沒人用的舊物件上，
        // 新物件又帶著「翻譯中」的標記，之後永遠停在「...」
        Object.assign(this.#subtitles[index], subtitle);
        changed.push(this.#subtitles[index]);
      } else {
        existed.set(key, this.#subtitles.length);
        this.#subtitles.push(subtitle);
        changed.push(subtitle);
      }
    }

    this.#subtitles.sort((a, b) => a.start - b.start);
    this.#progressed = progressed;
    return changed;
  }

  /**
   * 合并后台 AI 分块返回的字幕，并同步增量渲染到播放器与字幕列表。
   *
   * @private
   * @param {Array<object>} subtitles 当前分块生成的字幕条目。
   * @param {number} progressed 后台处理进度百分比。
   * @returns {void}
   */
  #appendProcessedSubtitles(subtitles, progressed) {
    const managedSubtitles = this.#upsertProcessedSubtitles(
      subtitles,
      progressed
    );

    if (!this.#managerInstance && this.#subtitles.length) {
      // 首个流式句子到达时立即启动字幕管理器，不再等待整个 AI chunk 返回。
      this.#startManager();
    }

    this.#managerInstance?.appendSubtitles(managedSubtitles);
    this.#subtitleListManager?.setBilingualSubtitles(
      this.#subtitles,
      this.#progressed
    );
    this.#managerInstance?.repairChunkTranslations(managedSubtitles);
  }

  /**
   * 当用户更改了断句设置时，触发对现有字幕的重新处理与渲染。
   *
   * @private
   * @returns {void}
   */
  #reProcessEvents() {
    this.#progressed = 0;
    this.#subtitles = [];
    this.#aiSegmenting = false;
    this.#provisionalCues = null;
    // 使用者可能是看到說明後換了斷句服務：新的服務也失敗時要再說一次
    this.#errorNotices.delete("subtitle_ai_segment_failed");

    const videoId = this.#videoId;
    const flatEvents = this.#flatEvents;
    const fromLang = this.#fromLang;
    if (!videoId || !flatEvents.length) {
      return;
    }

    this.#setCaptionState({ kind: CAPTION_PROCESSING });
    this.#playerUi.showNotification(this.#i18n("starting_reprocess_events"));

    const processingVersion = (this.#processingVersion += 1);
    this.#processingId = null; // 還沒跑完的那一輪作廢了，它結束時不會自己清掉
    this.#subtitleAbortController?.abort();
    this.#subtitleAbortController = new AbortController();
    this.#aiChunkScheduler = null;
    this.#destroyManager();
    clearMsgHistory(this.#setting.apiSlug);

    this.#processEvents({
      videoId,
      flatEvents,
      fromLang,
      processingVersion,
      signal: this.#subtitleAbortController.signal,
    });
  }

  /**
   * 异步调用 AI 总结 API，提取视频的专有名词、主要大意及语境背景。
   * 提取的信息会保存在 docInfo.summary 中，为之后的翻译步骤提供上下文提示。
   *
   * @private
   * @param {Array<object>} flatEvents 展平后的原始字幕单词节点流。
   * @param {number} processingVersion 当前异步生命周期版本号。
   * @returns {Promise<void>}
   */
  async #enrichDocInfoWithAI(flatEvents, processingVersion) {
    const { aiContextSlug, transApis } = this.#setting;

    if (!aiContextSlug || aiContextSlug === "-") return;
    if (this.#isStaleProcessing(processingVersion)) return;

    const contextApiSetting = transApis?.find(
      (api) => api.apiSlug === aiContextSlug
    );
    if (!contextApiSetting) return;
    if (!API_SPE_TYPES.ai.has(contextApiSetting.apiType)) return;

    const transcript = flatEvents
      .map((e) => e.text)
      .filter(Boolean)
      .join(" ")
      .slice(0, 8000);

    if (transcript.length < 200) return;

    const videoId = this.#videoId;
    const docInfo = this.#docInfo;

    try {
      this.#playerUi.showNotification(this.#i18n("ai_context_analyzing"));

      const summary = await apiSummarizeContext({
        videoId,
        title: docInfo.title,
        description: this.#fullDescription || docInfo.description,
        transcript,
        apiSetting: contextApiSetting,
      });

      if (
        summary &&
        videoId === this.#videoId &&
        !this.#isStaleProcessing(processingVersion)
      ) {
        docInfo.summary = summary;
      }
    } catch (err) {
      logger.info("Youtube Provider: AI context enrichment failed", err);
      // 分析失敗不影響字幕翻譯，但要讓使用者知道這部影片沒有用到（例如金鑰不對）
      if (
        videoId === this.#videoId &&
        !this.#isStaleProcessing(processingVersion)
      ) {
        this.#notifyFeatureError("subtitle_ai_context_failed", err);
      }
    }
  }

  /**
   * 当用户更改了 AI 上下文引擎配置时，清空当前大纲记忆，并带上新上下文重新处理字幕事件。
   *
   * @private
   * @returns {Promise<void>}
   */
  async #reProcessEventsWithContext() {
    this.#progressed = 0;
    this.#subtitles = [];
    this.#aiSegmenting = false;
    this.#provisionalCues = null;
    // 換了分析服務後會重新分析、重新斷句：新的服務也失敗時要再說一次
    this.#errorNotices.delete("subtitle_ai_context_failed");
    this.#errorNotices.delete("subtitle_ai_segment_failed");

    const videoId = this.#videoId;
    const flatEvents = this.#flatEvents;
    if (!videoId || !flatEvents.length) return;

    this.#setCaptionState({ kind: CAPTION_PROCESSING });
    const processingVersion = (this.#processingVersion += 1);
    this.#processingId = null; // 還沒跑完的那一輪作廢了，它結束時不會自己清掉
    this.#subtitleAbortController?.abort();
    this.#subtitleAbortController = new AbortController();
    this.#aiChunkScheduler = null;
    this.#destroyManager();
    clearMsgHistory(this.#setting.apiSlug);
    this.#docInfo = getDocInfo();
    await this.#enrichDocInfoWithAI(flatEvents, processingVersion);
    if (this.#isStaleProcessing(processingVersion)) return;
    this.#processEvents({
      videoId,
      flatEvents,
      fromLang: this.#fromLang,
      processingVersion,
      signal: this.#subtitleAbortController.signal,
    });
  }

  /**
   * 将播放器播放窗口转发给 AI chunk 懒调度器。
   *
   * @private
   * @param {number} currentTimeMs 播放器当前时间，单位毫秒。
   * @param {number} preTrans 复用字幕“提前翻译时长”的前瞻秒数。
   * @returns {void}
   */
  #scheduleAiChunks(currentTimeMs, preTrans) {
    this.#aiChunkScheduler?.scheduleUntil(currentTimeMs, preTrans);
  }

  /**
   * 实例化双语字幕渲染管理器，并在页面和侧边栏初始化显示。
   *
   * @private
   * @returns {void}
   */
  #startManager() {
    if (!this.#isYtSubtitleEnabled()) {
      return;
    }

    if (this.#managerInstance) {
      return;
    }

    if (this.#setting.showOrigin) {
      return;
    }

    if (!this.#subtitles.length) {
      this.#playerUi.showNotification(this.#i18n("waitting_for_subtitle"));
      return;
    }

    const videoEl = this.#videoEl;
    if (!videoEl) {
      logger.warn("Youtube Provider: No video element found");
      return;
    }

    logger.info("Youtube Provider: Starting manager...");

    // 換了一個管理器（關掉再打開 CC、切換「顯示原字幕」）會重新試著翻譯：之前停下來的原因不一定還在
    if (this.#captionState?.kind === CAPTION_STOPPED) {
      this.#setCaptionState({ kind: CAPTION_PROCESSING });
    }

    this.#managerInstance = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: this.#subtitles,
      setting: {
        ...this.#setting,
        fromLang: this.#fromLang,
        docInfo: this.#docInfo,
        // 由渲染管理器按 timeupdate/seeked 上报播放窗口，provider 再决定是否触发后续 AI chunk。
        onSubtitleTimeWindow: ({ currentTimeMs, preTrans }) =>
          this.#scheduleAiChunks(currentTimeMs, preTrans),
        // 逐句翻譯失敗時，由 provider 在播放器上說明原因
        onTranslateError: (error, info) =>
          this.#notifyTranslateError(error, info),
        // AI 斷句還沒處理到播放位置時，先顯示內建斷句的原文
        getProvisionalCue: (timeMs) => this.#getProvisionalCue(timeMs),
        // 句子快速鍵：中間夾著 AI 斷句還沒處理的地方就不跳
        isLineSpanReady: (fromMs, toMs) => this.#isLineSpanReady(fromMs, toMs),
        // 字幕框的位置：沿用拖好的位置，拖完再交回來記住
        captionBottomRatio: this.#captionBottomRatio,
        captionZoom: this.#captionZoom,
        onCaptionPositionChange: (ratio) => this.#saveCaptionPosition(ratio),
      },
    });

    const showList = isSubtitleModeEnabled(
      this.#setting.showList,
      this.#setting.enhanceMode
    );

    // 設定頁開著清單，或使用者在這個分頁用選單打開過，才建立清單
    if (showList || this.#listVisible === true) {
      this.#createSubtitleList(videoEl);
    }

    // 清單可能之後才從選單打開，所以不管現在有沒有清單都接上
    this.#managerInstance.onSubtitleUpdate = (subtitleUpdate) => {
      this.#subtitleListManager?.updateSingleSubtitle(subtitleUpdate);
    };

    this.#managerInstance.start();
    this.#playerUi.showNotification(this.#i18n("subtitle_load_succeed"));
    this.#playerUi.hideYtCaption();
  }

  /**
   * 销毁双语字幕管理器以及字幕侧边栏，恢复网页原生字幕展示状态。
   *
   * @private
   * @returns {void}
   */
  #destroyManager() {
    this.#playerUi.showYtCaption();

    if (!this.#managerInstance) {
      return;
    }

    logger.info("Youtube Provider: Destroying manager...");

    this.#managerInstance.onSubtitleUpdate = null;
    // 已經離開影片頁（網址沒有影片）時不接著播放：畫面上沒有播放器，只會聽到聲音
    this.#managerInstance.destroy({ resumePlayback: Boolean(this.#videoId) });
    this.#managerInstance = null;

    if (this.#subtitleListManager) {
      this.#subtitleListManager.destroy();
      this.#subtitleListManager = null;
    }
  }
}

/**
 * YouTube 字幕模块的单例初始化入口。
 * 多次调用只会创建一个 provider，避免重复注册页面监听器和重复注入控制按钮。
 *
 * @param {object} setting 字幕模块运行配置。
 * @returns {Promise<void>}
 */
export const YouTubeInitializer = (() => {
  let initialized = false;

  return async (setting) => {
    if (initialized) {
      return;
    }
    initialized = true;

    logger.info("Bilingual Subtitle Extension: Initializing...");
    const provider = new YouTubeCaptionProvider(setting);
    provider.initialize();
  };
})();
