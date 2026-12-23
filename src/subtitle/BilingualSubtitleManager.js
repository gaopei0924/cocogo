import { logger } from "../libs/log.js";
import { truncateWords, throttle } from "../libs/utils.js";
import { decodeHTMLEntities } from "../libs/html.js";
import { apiTranslate } from "../apis/index.js";
import { resolveApiPromptSettings } from "../config/prompt.js";
import { isKeyFallbackEnabled } from "../config/setting.js";
import { API_SPE_TYPES } from "../config/api.js";
import { newI18n } from "../config/i18n.js";
import { trustedTypesHelper } from "../libs/trustedTypes.js";
import { DEFAULT_UI_LANG } from "../libs/uiLanguage.js";
import {
  MISSING_API_KEY_ERROR,
  MODEL_UNAVAILABLE_ERROR,
  isQuotaExhausted,
  parseHttpError,
  shouldSkipStreamFallback,
} from "../libs/httpError.js";
import { isContextInvalidatedError } from "../libs/extContext.js";
import { canRetryServiceError } from "../libs/serviceRetry.js";
import { isQueueDestroyedError } from "../libs/batchQueue.js";
import { isSubtitleModeEnabled } from "./modes.js";
import { normalizeCaptionZoom, toCssZoom } from "./captionZoom.js";
import { watchRealHover } from "./realHover.js";
import {
  findLineSeekTarget,
  listenLineShortcuts,
  readLineShortcuts,
} from "./subtitleShortcuts.js";
import {
  addWordHoverStyles,
  WordTooltipController,
  wrapWordsWithSpans,
} from "./wordHover.js";

// 一句字幕翻譯失敗後，字幕管理器最多再自己重送幾次。請求池已經在幾秒內重試過連線錯誤與限流，
// 這裡只是隔一個節流週期（throttleTrans）再給一次機會，失敗的句子才不會整部影片都不再翻。
// 重送也一樣的失敗不給這次機會（見 #isPointlessToResend）：AI 服務逾時（服務商可能已經在產生、照樣計費）、
// 請求本身有問題（400、404、422 這類）
const MAX_LINE_RETRIES = 1;
// AI 服務的閘道逾時：服務商前面的代理先放棄，模型多半還在跑、照樣計費（同 libs/pool.js）
const GATEWAY_TIMEOUT_STATUSES = new Set([504, 524]);
// 連續這麼多句失敗（還沒到整個停止送出的程度）就先不送新的句子，
// 等下一個節流週期、拖曳進度，或還在路上的句子有一句成功後再試
const MAX_CONSECUTIVE_FAILURES = 5;

// 節流計時器可能比預定時間早或晚幾毫秒觸發，判斷「隔了一個節流週期」時留的餘裕上限
const RETRY_TIMER_SLACK_MS = 1000;
// 一定是金鑰或帳戶的問題、跟送出的是哪一句無關的狀態碼：金鑰不正確（401）、需要付款（402）
const ACCOUNT_ERROR_STATUSES = new Set([401, 402]);
// 在時間軸上跳轉後，停在同一個位置這麼久才送出翻譯（與 AI 斷句）。找片段時連點好幾個位置，
// 只停一下的位置就不會各花一次費用；畫面上的字幕照樣馬上換
const SEEK_SETTLE_MS = 500;
// 取消舊位置的請求後，最多等這麼久讓它們結束，再送新位置的句子（見 #abortAbandonedTranslations）
const SEEK_DRAIN_MAX_MS = 1500;
// 本來就停在字幕上的滑鼠（字幕自己跑過來、停在上面時自己按了播放）動了，還在字幕上這麼久才暫停影片：
// 多半是要移開，馬上暫停的話影片會頓一下。和單字查詢等的時間一樣
const HOVER_PAUSE_DELAY_MS = 300;
// 字幕框預設離播放器底部的距離，佔播放器高度的比例
const DEFAULT_CAPTION_BOTTOM_RATIO = 0.05;

// 存下來的字幕位置可能是壞的（別的版本寫的、手動改過）：不是 0～1 的數字就不用
const isValidBottomRatio = (ratio) =>
  typeof ratio === "number" && ratio >= 0 && ratio <= 1;

/**
 * 不管哪一句、哪一把金鑰，再送都不會成功的錯誤：沒填金鑰、模型已停用，
 * 或擴充功能更新後這個分頁要重新整理。第一次遇到就停止送出。
 * 錯誤從背景轉送過來只剩 message，所以靠 name 與 message 判讀，不用 instanceof。
 *
 * @param {*} error 翻譯流程丟出的錯誤
 * @returns {boolean}
 */
const isHardStopError = (error) =>
  error?.name === MISSING_API_KEY_ERROR ||
  error?.name === MODEL_UNAVAILABLE_ERROR ||
  isContextInvalidatedError(error);

/**
 * 這個服務填了幾把輪流使用的金鑰。拆法跟請求層的輪替（apis/trans.js 的 keyPick）一致：
 * 只有支援多把金鑰的服務才拆，用逗號或換行分隔。
 *
 * @param {object} apiSetting 翻譯服務設定
 * @returns {number} 至少是 1
 */
const countApiKeys = (apiSetting) => {
  if (!API_SPE_TYPES.mulkeys.has(apiSetting?.apiType)) return 1;
  const keys = String(apiSetting?.key || "")
    .split(/\n|,/)
    .filter((key) => key.trim());
  return Math.max(1, keys.length);
};

/**
 * @class BilingualSubtitleManager
 * @description 负责控制在 YouTube 原生视频播放器上悬浮渲染双语字幕，以及对字幕进行预翻译缓存管理的核心逻辑类
 */
export class BilingualSubtitleManager {
  // --- 私有成员变量 ---
  #videoEl; // 当前绑定的 HTMLVideoElement 播放器实例
  #formattedSubtitles = []; // 已经分句整理好的全部字幕数组
  #captionWindowEl = null; // 悬浮字幕窗口的内部 DOM 引用
  #paperEl = null; // 悬浮字幕外层背景画布 DOM 引用
  #currentSubtitleIndex = -1; // 当前正在显示的字幕在数组中的索引，-1 代表无字幕显示
  #currentProvisionalCue = null; // 這個時間點沒有正式字幕時，暫時顯示的內建斷句原文（AI 斷句還沒處理到這裡）
  #setting = {}; // 全局设置项副本
  #i18n = () => ""; // 字幕上的說明文字（翻譯失敗）跟著介面語言
  #isAdPlaying = false; // 当前视频是否正在播放 YouTube 广告
  #throttledTriggerTranslations; // 预翻译请求防抖节流函数
  #wordTooltipController = null; // 划词查义气泡弹窗控制器
  #seekSyncRafId = null; // 控制进度 seek 完毕后强制同步的 requestAnimationFrame ID
  #translationSessionId = 0; // 当前翻译会话版本 ID，用于防竞态过滤过期异步请求
  #abortController = null; // 用于在实例销毁时中止所有尚未返回的网络请求
  // 這個管理器送出、還沒回來的句子 → 送出前的狀態 { translation, isDraft }；
  // 銷毀或跳到別處取消時要把 isTranslating 清掉，串流到一半的譯文也靠它還原
  #inFlightSubtitles = new Map();
  #seekSettleTimer = null; // 跳轉後等使用者停下來的計時器；等待期間不送翻譯
  #drainingEntries = new Set(); // 跳到別處時取消、還沒真正結束的請求（#inFlightSubtitles 裡的那筆紀錄）
  #drainTimer = null; // 等被取消的請求結束的上限計時器
  #failStates = new WeakMap(); // 每一句的失敗紀錄 { count, at }（at 是送出的時間）；只記在這個管理器，重開字幕就重新計算
  #retryDelayMs = 30000; // 失敗的句子從送出起至少隔這麼久才重送（跟著 throttleTrans）
  #consecutiveFailures = 0; // 連續失敗的句數，任何一句成功就歸零
  #translationPaused = false; // 連續失敗太多，暫時不送新的句子
  #keyErrorStreak = 0; // 連續幾句（各自第一次送出）遇到金鑰、額度這類錯誤，任何一句成功就歸零
  #translationBlocked = false; // 金鑰、額度這類錯誤：這個管理器不再送出任何句子
  #captionText = null; // 畫面上這一句的原文：同一句會重畫好幾次（譯文回來），要和換了一句分開
  #wasPlayingBeforeHover = false; // 记录鼠标 hover 单词前视频是否原本处于播放状态，用于离开时恢复播放；停著的時候使用者自己按了播放就清掉
  #playerControlBarObserver = null; // 监听播放器底部控制条显隐突变的 MutationObserver
  #syncPaperBottomAfterDrag = null; // 拖拽结束后按当前控制条状态修正字幕位置
  #syncPaperBottom = null; // 照控制列現在的狀態放字幕（上移或往下放）；滑鼠移開、放開之後補做用
  // 滑鼠停在字幕上、按著字幕：控制列收起來時字幕先留在原地，不要從滑鼠底下掉走（見 #observePlayerControlBar）
  #isPointerOnCaption = false;
  #isCaptionPressed = false;
  #captionHover = null; // 滑鼠有沒有真的停到字幕上（watchRealHover）；使用者按了播放要重新等滑鼠移動
  #hoverPauseTimer = null; // 等著暫停影片（見 HOVER_PAUSE_DELAY_MS）
  // 字幕框離播放器底部的距離佔播放器高度的比例：記比例不記像素，全螢幕、劇院模式切換後才會留在同樣的相對位置
  #captionBottomRatio = DEFAULT_CAPTION_BOTTOM_RATIO;
  #hasDraggedCaption = false; // 使用者在這個管理器拖過字幕框：之後才讀到的儲存位置不再套用
  #applyCaptionBottomRatio = null; // 照比例重算字幕框位置（播放器大小改變、晚到的儲存位置）
  #placePaper = null; // 換了一句（字幕框變高變矮）時，確認它沒有超出播放器
  #captionZoom = 1; // 使用者在播放器選單選的字幕大小（倍率，見 captionZoom.js）
  #customWindowZoom = ""; // 設定頁自訂的字幕框樣式裡寫的 zoom：倍率以它為準去乘
  #playerResizeObserver = null; // 播放器大小改變（全螢幕、劇院模式、視窗縮放）時重算字幕位置
  #stopLineShortcuts = null; // 停止監聽句子快速鍵（上一句、重聽這一句、下一句）

  /**
   * @param {object} options
   * @param {HTMLVideoElement} options.videoEl - 原生网页 video 节点
   * @param {Array<object>} options.formattedSubtitles - 标准字幕数据列表
   * @param {object} options.setting - 配置对象
   */
  constructor({ videoEl, formattedSubtitles, setting }) {
    this.#setting = setting;
    this.#videoEl = videoEl;
    this.#formattedSubtitles = formattedSubtitles;
    this.#abortController = new AbortController();
    this.#i18n = newI18n(setting.uiLang || DEFAULT_UI_LANG);
    this.#retryDelayMs = (setting.throttleTrans ?? 30) * 1000;
    if (isValidBottomRatio(setting.captionBottomRatio)) {
      this.#captionBottomRatio = setting.captionBottomRatio;
    }
    this.#captionZoom = normalizeCaptionZoom(setting.captionZoom);

    // 绑定事件上下文，确保回调中 this 指向本管理实例
    this.onTimeUpdate = this.onTimeUpdate.bind(this);
    this.onSeeking = this.onSeeking.bind(this);
    this.onSeek = this.onSeek.bind(this);
    this.onPlay = this.onPlay.bind(this);
    this.onFullscreenChange = this.onFullscreenChange.bind(this);

    // 对预翻译机制进行节流控制，以 (setting.throttleTrans 缺省 30秒) 为步长触发，防止频繁向服务端发送翻译请求
    this.#throttledTriggerTranslations = throttle((currentTimeMs) => {
      // 節流週期到了（拖曳進度後會重新計時）：連續失敗造成的暫停到此為止，再試一次
      this.#translationPaused = false;
      this.#consecutiveFailures = 0;
      this.#triggerTranslations(currentTimeMs);
    }, this.#retryDelayMs);

    // 如果启用了悬浮背词/查词翻译功能，将所需 CSS 样式表写入 head
    if (this.#isHoverLookupEnabled()) {
      addWordHoverStyles();
      this.#wordTooltipController = new WordTooltipController({
        getArea: () => this.#captionWindowEl,
        getTimestamp: () => this.#getCurrentSubtitleStartTime(),
        onClose: () => this.#onCaptionReleased(),
        uiLang: setting.uiLang || DEFAULT_UI_LANG,
      });
    }
  }

  // 判定是否激活了悬浮查词翻译功能。查字會把單字送到 Microsoft Bing 字典，
  // 使用者同意使用第三方服務才開（allowThirdPartyLookups 由 subtitle.js 帶進來）
  #isHoverLookupEnabled() {
    return (
      this.#setting.allowThirdPartyLookups === true &&
      isSubtitleModeEnabled(
        this.#setting.hoverLookupMode,
        this.#setting.enhanceMode
      )
    );
  }

  /**
   * 启动字幕显示及监听流程
   */
  start() {
    if (this.#formattedSubtitles.length === 0) {
      logger.warn("Bilingual Subtitles: No subtitles to display.");
      return;
    }

    logger.info("Bilingual Subtitle Manager: Starting...");
    this.#createCaptionWindow(); // 1. 创建悬浮字幕 DOM 树并挂载到网页
    this.#attachEventListeners(); // 2. 绑定视频播放事件
    // 句子快速鍵只在雙語字幕顯示時有用；沒設定時不會加任何按鍵監聽
    this.#stopLineShortcuts = listenLineShortcuts(
      readLineShortcuts(this.#setting),
      (action) => this.#handleLineShortcut(action)
    );
    this.onTimeUpdate(); // 3. 触发一次初始化同步渲染
  }

  /**
   * 销毁当前实例，全面清理 DOM 元素、未决请求、事件监听以及轮询定时器，防止内存泄漏
   *
   * @param {Object} [options]
   * @param {boolean} [options.resumePlayback] 滑鼠還停在字幕上時，要不要把暫停的影片接著播
   */
  destroy({ resumePlayback = true } = {}) {
    logger.info("Bilingual Subtitle Manager: Destroying...");
    this.#translationSessionId += 1; // 递增会话 ID，使当前在途的异步请求回调全部失效
    this.#abortController?.abort(); // 中止未返回的底层请求
    this.#abortController = null;
    // 字幕物件由 provider 保留，會交給下一個管理器（關掉再打開 CC、切換「顯示原字幕」）。
    // 中止的請求要等一下才會結束，這裡先把還在翻的句子標回「沒在翻」，下一個管理器才會馬上重翻，
    // 不會永遠停在「...」
    this.#inFlightSubtitles.forEach((_, subtitle) => {
      subtitle.isTranslating = false;
    });
    this.#inFlightSubtitles.clear();
    clearTimeout(this.#seekSettleTimer);
    this.#seekSettleTimer = null;
    clearTimeout(this.#drainTimer);
    this.#drainTimer = null;
    this.#drainingEntries.clear();
    this.onSubtitleUpdate = null;
    this.#removeEventListeners(); // 解绑视频播放监听
    // 每部影片、每次重開字幕都會建新的管理器：舊的不拿掉的話，按一下會跳好幾次
    this.#stopLineShortcuts?.();
    this.#stopLineShortcuts = null;
    this.#throttledTriggerTranslations?.cancel(); // 取消节流触发器
    if (this.#seekSyncRafId !== null) {
      cancelAnimationFrame(this.#seekSyncRafId);
      this.#seekSyncRafId = null;
    }
    // 移除字幕渲染容器
    this.#captionWindowEl?.parentElement?.parentElement?.remove();
    // 滑鼠還停在字幕上時影片是這裡暫停的。字幕框拿掉之後不會再有 pointerleave，要在這裡接著播：
    // 換影片時字幕框剛好在滑鼠底下的話，新影片就會一直停在開頭
    if (resumePlayback) {
      this.#resumeAfterHover();
    } else {
      this.#wasPlayingBeforeHover = false;
    }
    // 释放 MutationObserver 监听器
    this.#playerControlBarObserver?.disconnect();
    this.#playerControlBarObserver = null;
    this.#playerResizeObserver?.disconnect();
    this.#playerResizeObserver = null;
    this.#syncPaperBottomAfterDrag = null;
    this.#syncPaperBottom = null;
    this.#captionHover?.stop();
    this.#captionHover = null;
    this.#forgetPointer();
    this.#isCaptionPressed = false;
    this.#applyCaptionBottomRatio = null;
    this.#placePaper = null;
    this.#formattedSubtitles = [];
    this.#currentProvisionalCue = null;
    this.#wordTooltipController?.destroy();
    this.#wordTooltipController = null;
  }

  /**
   * 更新当前是否处于广告播放阶段
   * 在广告播放时会隐藏我们的双语字幕，广告结束自动恢复
   */
  setIsAdPlaying(isPlaying) {
    this.#isAdPlaying = isPlaying;
    // 強制重畫：廣告開始時畫面上的那一句（或暫時顯示的原文）可能沒換，不重畫就不會藏起來
    this.#syncToCurrentTime({ forceRender: true });
  }

  /**
   * 套用晚一步才讀到的儲存位置（provider 讀儲存空間是非同步的，管理器可能已經先用預設位置建好了）。
   * 使用者已經在這個管理器拖過字幕框的話不動，以他剛拖的位置為準。
   *
   * @param {number} ratio 字幕框離播放器底部的距離佔播放器高度的比例（0～1）。
   */
  setCaptionBottomRatio(ratio) {
    if (this.#hasDraggedCaption || !isValidBottomRatio(ratio)) return;
    this.#captionBottomRatio = ratio;
    this.#applyCaptionBottomRatio?.();
  }

  /**
   * 換字幕大小（播放器選單的「字幕大小」、晚一步才讀到的儲存值）。
   *
   * @param {number} zoom 倍率；不認得的值當成 1。
   */
  setCaptionZoom(zoom) {
    this.#captionZoom = normalizeCaptionZoom(zoom);
    this.#applyCaptionZoom();
    // 字幕框變高了：照使用者放的位置重算一次，不能超出播放器；調小時也回得到原本的位置
    this.#applyCaptionBottomRatio?.();
  }

  /**
   * 倍率用 CSS zoom 套在字幕框上：原文、譯文與留白一起變，換行也跟著重排。
   * 倍率 1 時不加任何樣式，和沒調過一模一樣。
   */
  #applyCaptionZoom() {
    if (!this.#captionWindowEl) return;
    this.#captionWindowEl.style.zoom = toCssZoom(
      this.#captionZoom,
      this.#customWindowZoom
    );
  }

  /**
   * 监听 YouTube 原生控制栏的显示状态突变。
   * 字幕贴近底部时，控制条弹出需要临时上浮，控制条隐退后回到用户确认的基础位置。
   * 基礎位置照比例（#captionBottomRatio）乘上播放器高度算出來，播放器大小改變時重算。
   *
   * 滑鼠停著約 3 秒後 YouTube 就會收起控制列。滑鼠正停在字幕上（查字、慢慢看）或正按著字幕時，
   * 先不往下放，等移開、放開再補做（#settleCaption）：以前字幕自己掉下去、離開滑鼠，
   * 單字說明跟著不見，影片也接著播了。只擋往下，控制列出現時照常馬上往上移：
   * 字幕在下面的位置時，進度條透明的邊會蓋在字上，滑鼠碰不到。
   */
  #observePlayerControlBar() {
    const player = this.#videoEl.closest(".html5-video-player");
    // 找不到播放器外框時用字幕自己的容器量高度，字幕框一樣要有位置
    const sizeEl = player || this.#paperEl.parentElement;
    if (!sizeEl) return;

    // 控制列可能還沒出現，也會跟著播放器大小變高變矮，所以每次重算時再量
    const readControlBarHeight = () => {
      const controlBar = player?.querySelector(".ytp-left-controls");
      return controlBar
        ? parseFloat(getComputedStyle(controlBar).height) || 0
        : 0;
    };
    let controlBarHeight = readControlBarHeight();

    let baseBottomWhenControlsHidden = 0;
    let lastControlBarHiddenState = null;

    // 字幕框不能超出播放器：在大畫面拖到很上面再縮小、放大字幕、換到比較長的一句，字幕框都會相對變高。
    // 只在擺上去的時候收回來，不改基礎位置，換回短的句子、調小字幕時才會回到使用者放的地方。
    // 兩句字幕之間字幕框是藏起來的，量到的高度是 0，所以每次顯示都再擺一次（#updateCaptionDisplay）
    const placePaper = () => {
      const shouldFloatAboveControlBar =
        !lastControlBarHiddenState &&
        baseBottomWhenControlsHidden < controlBarHeight * 2;
      const bottom = shouldFloatAboveControlBar
        ? baseBottomWhenControlsHidden + controlBarHeight
        : baseBottomWhenControlsHidden;
      const maxBottom = Math.max(
        0,
        sizeEl.clientHeight - this.#paperEl.offsetHeight
      );

      this.#paperEl.style.bottom = `${Math.min(bottom, maxBottom)}px`;
    };

    const syncPaperElBottom = ({ force = false } = {}) => {
      const isHidden = player
        ? player.classList.contains("ytp-autohide")
        : true;
      if (!force && isHidden === lastControlBarHiddenState) return;
      // 不更新 lastControlBarHiddenState：移開時才會認出還沒往下放過；這之前控制列又出現的話，什麼都不用做
      if (!force && isHidden && this.#isCaptionHeld()) return;
      lastControlBarHiddenState = isHidden;
      placePaper();
    };

    this.#applyCaptionBottomRatio = () => {
      baseBottomWhenControlsHidden =
        sizeEl.clientHeight * this.#captionBottomRatio;
      controlBarHeight = readControlBarHeight();
      syncPaperElBottom({ force: true });
    };

    this.#placePaper = placePaper;

    this.#syncPaperBottomAfterDrag = () => {
      baseBottomWhenControlsHidden =
        parseFloat(this.#paperEl.style.bottom) || 0;
      // 拖曳時已經限制在播放器範圍內，這裡直接換算成比例交給 provider 記住
      this.#hasDraggedCaption = true;
      const height = sizeEl.clientHeight;
      if (height > 0) {
        this.#captionBottomRatio = Math.min(
          1,
          baseBottomWhenControlsHidden / height
        );
        this.#setting.onCaptionPositionChange?.(this.#captionBottomRatio);
      }
      syncPaperElBottom({ force: true });
    };

    this.#syncPaperBottom = syncPaperElBottom;

    this.#applyCaptionBottomRatio();

    if (player) {
      const observer = new MutationObserver(() => syncPaperElBottom());
      observer.observe(player, {
        attributes: true,
        attributeFilter: ["class"],
      });
      this.#playerControlBarObserver = observer;
    }

    // 全螢幕、劇院模式、視窗縮放都會改變播放器高度：照比例重算，字幕才不會留在畫面外
    if (typeof ResizeObserver !== "undefined") {
      this.#playerResizeObserver = new ResizeObserver(() => {
        // 進出劇院模式也會搬播放器，但沒有事件可以聽，只看得到大小變了。滑鼠真的還在字幕上就不動
        if (!this.#captionWindowEl.matches(":hover")) this.#onPlayerMoved();
        this.#applyCaptionBottomRatio?.();
      });
      this.#playerResizeObserver.observe(sizeEl);
    }
  }

  // 滑鼠停在字幕上，或單字的說明還開著（滑鼠可能已經移進說明裡看例句）
  #isReadingCaption() {
    return (
      this.#isPointerOnCaption || this.#wordTooltipController?.isOpen === true
    );
  }

  // 使用者正在用字幕：控制列收起來時不往下放
  #isCaptionHeld() {
    return this.#isReadingCaption() || this.#isCaptionPressed;
  }

  /**
   * 滑鼠移開、放開，或字幕框藏起來之後：補做剛才沒做的「往下放」。
   */
  #settleCaption() {
    if (!this.#isCaptionHeld()) this.#syncPaperBottom?.();
  }

  /**
   * 滑鼠離開字幕，或單字的說明關了。兩個都結束才算看完：字幕往下放，影片接著播。
   */
  #onCaptionReleased() {
    this.#settleCaption();
    if (!this.#isReadingCaption()) this.#resumeAfterHover();
  }

  /**
   * 滑鼠不算停在字幕上了，還在等的暫停也不做了。滑鼠其實還在上面的話，真的再移動才又算。
   */
  #forgetPointer() {
    clearTimeout(this.#hoverPauseTimer);
    this.#hoverPauseTimer = null;
    this.#isPointerOnCaption = false;
    this.#captionHover?.rest();
  }

  /**
   * 把字幕框藏起來（兩句之間、播廣告）。藏起來之後不一定會有 pointerleave，當作滑鼠已經移開；
   * 按著字幕時不用另外處理，放開滑鼠一定收得到（聽的是整個網頁）。
   */
  #hideCaption() {
    this.#paperEl.style.display = "none";
    this.#captionText = null;
    this.#forgetPointer();
    this.#settleCaption();
  }

  /**
   * 创建用于渲染双语字幕的 DOM 层次结构，并附加拖拽和查词动作监听器
   */
  #createCaptionWindow() {
    // 1. 最外层全屏透明容器，用于做拖拽的边界范围
    const container = document.createElement("div");
    container.className = `kiss-caption-container notranslate`;
    Object.assign(container.style, {
      position: "absolute",
      width: "100%",
      height: "100%",
      left: "0",
      top: "0",
      pointerEvents: "none", // 允许穿透，不阻碍原生播放器点击
    });

    // 2. 字幕承载背景板 (paper)
    const paper = document.createElement("div");
    paper.className = `kiss-caption-paper`;
    Object.assign(paper.style, {
      position: "absolute",
      width: "80%",
      left: "50%",
      transform: "translateX(-50%)",
      textAlign: "center",
      containerType: "inline-size",
      // 長句折行時每一行差不多長，不會第二行只剩一兩個字
      textWrap: "balance",
      zIndex: "50",
      pointerEvents: "auto", // 自身拦截点击，用来做拖拽操作
      display: "none", // 缺省隐藏，有字幕时显示
    });
    this.#paperEl = paper;

    // 3. 字幕文字展示窗口
    this.#captionWindowEl = document.createElement("div");
    this.#captionWindowEl.className = `kiss-caption-window`;
    // 读取并注入用户自定义的字幕窗口 CSS 样式参数
    this.#captionWindowEl.style.cssText = this.#setting.windowStyle;
    this.#captionWindowEl.style.pointerEvents = "auto";
    this.#captionWindowEl.style.cursor = "grab";
    this.#captionWindowEl.style.opacity = "1";
    this.#customWindowZoom = this.#captionWindowEl.style.zoom || "";
    if (this.#captionZoom !== 1) this.#applyCaptionZoom();

    this.#paperEl.appendChild(this.#captionWindowEl);
    container.appendChild(this.#paperEl);

    // 寻找到 YouTube 原生的视频包裹容器节点，以将其挂载进去
    const videoContainer = this.#videoEl.parentElement?.parentElement;
    if (!videoContainer) {
      logger.warn("could not find videoContainer");
      return;
    }

    videoContainer.style.position = "relative";
    videoContainer.appendChild(container);

    const isHoverLookupEnabled = this.#isHoverLookupEnabled();

    // 4. 为字幕框启用拖拽交互
    this.#enableDragging(this.#paperEl, container, this.#captionWindowEl, () =>
      this.#syncPaperBottomAfterDrag?.()
    );

    // 滑鼠在不在字幕上（沒開停留查字也要記：控制列收起來時字幕要不要留在原地）。
    // 字幕自己跑到沒有動的滑鼠底下不算：以前那樣影片會自己停住，要動滑鼠才再播
    this.#captionHover = watchRealHover(this.#captionWindowEl, {
      onEnter: (_event, { wasResting }) => {
        this.#isPointerOnCaption = true;
        // 5. 如果开启了悬浮查词，则在鼠标 hover 字幕窗口时暂停视频，方便用户稳妥查词；移开鼠标、說明也關了時自动恢复播放。
        if (!isHoverLookupEnabled) return;
        if (!wasResting) this.#pauseForHover();
        else {
          this.#hoverPauseTimer = setTimeout(
            () => this.#pauseForHover(),
            HOVER_PAUSE_DELAY_MS
          );
        }
      },
      onLeave: () => {
        this.#forgetPointer();
        this.#onCaptionReleased();
      },
    });

    // 6. 开启底部控制栏显隐监听
    this.#observePlayerControlBar();
  }

  /**
   * 滑鼠停在字幕上：影片停住，記下是這裡暫停的，離開時才接著播。
   * 從單字的說明移回來時影片本來就停著，原來記的留著。
   */
  #pauseForHover() {
    if (this.#videoEl.paused) return;
    this.#wasPlayingBeforeHover = true;
    this.#videoEl.pause();
  }

  onFullscreenChange() {
    this.#onPlayerMoved();
  }

  /**
   * 進出全螢幕、劇院模式時 YouTube 會把整個播放器搬到網頁的另一個地方，瀏覽器不一定會送「滑鼠離開」，
   * 字幕也換了位置：當作滑鼠已經離開，不然影片會一直停著，移開滑鼠也不接著播。
   * 說明和還在等的查詢一起收掉：它們對著原來的位置，留著只會擋在影片中間。
   */
  #onPlayerMoved() {
    if (!this.#isPointerOnCaption) return;
    this.#forgetPointer();
    this.#wordTooltipController?.rest();
    this.#onCaptionReleased();
  }

  /**
   * 滑鼠還停在字幕上，影片又播起來了（使用者按了播放鍵）：之後停或播都是他自己決定的，
   * 移開滑鼠、關掉 CC 時不再替他接著播。
   * 要看 paused：換影片時 YouTube 先播、滑鼠碰到字幕框再由 Cocogo 暫停，play 事件這時才到（12/15 量過），
   * 影片已經是暫停的，不能清掉，否則新影片會停在開頭。
   *
   * 按了播放就是看完了：說明收掉、字幕照常往下放，滑鼠真的再移動、停在字幕上才又暫停、查字
   * （手還放在滑鼠上，動個一兩 px 不算）。以前說明一直開著，之後每換一句又查一次滑鼠底下的字。
   * 滑鼠在說明裡看例句的時候（不在字幕上）不收。
   */
  onPlay() {
    if (this.#videoEl.paused) return;
    this.#wasPlayingBeforeHover = false;
    if (!this.#isPointerOnCaption) return;
    this.#forgetPointer();
    this.#wordTooltipController?.rest();
    this.#settleCaption();
  }

  /**
   * 滑鼠停在字幕上而暫停的影片接著播；原本就暫停的、或使用者已經自己按了播放的不動。
   */
  #resumeAfterHover() {
    const videoEl = this.#videoEl;
    const shouldPlay =
      this.#wasPlayingBeforeHover && videoEl?.isConnected && videoEl.paused;
    this.#wasPlayingBeforeHover = false;
    // 影片正在換來源時 play() 會被中斷而 reject，之後由 YouTube 自己播放，不必處理
    if (shouldPlay) videoEl.play()?.catch?.(() => {});
  }

  /**
   * 为翻译分词后产生的每一个单词标签绑 hover 移入/移出事件
   */
  #attachSpanListeners() {
    this.#wordTooltipController?.attachSpanListeners(this.#captionWindowEl);
  }

  /**
   * 为指定的 DOM 元素实现垂直物理边界拖拽算法
   *
   * @param {HTMLElement} dragElement - 被移动的目标节点 (即 paperEl 背景板)
   * @param {HTMLElement} boundaryContainer - 拖拽的绝对视口容器 (限制其不滑出边界)
   * @param {HTMLElement} handleElement - 触发拖拽的鼠标把手区域 (即字面框区域本身)
   * @param {Function} dragEndCallback - 拖拽完成时的通知回调
   */
  #enableDragging(
    dragElement,
    boundaryContainer,
    handleElement,
    dragEndCallback
  ) {
    let isDragging = false;
    let hasDragged = false;
    let startY;
    let initialBottom;
    let dragElementHeight;

    const onDragStart = (e) => {
      // 限制仅允许鼠标左键拖拽
      if (e.type === "mousedown" && e.button !== 0) return;

      e.preventDefault();

      isDragging = true;
      hasDragged = false;
      this.#isCaptionPressed = true;
      handleElement.style.cursor = "grabbing";
      // 兼容触屏端拖拽
      startY = e.type === "touchstart" ? e.touches[0].clientY : e.clientY;

      // 记录开始拖动时，字幕框底部与包裹容器底部的绝对间距数值 (bottom)
      initialBottom =
        boundaryContainer.getBoundingClientRect().bottom -
        dragElement.getBoundingClientRect().bottom;

      dragElementHeight = dragElement.offsetHeight;

      // 全局捕获鼠标与触控事件，防止拖拽过快导致指针移出把手时拖拽中断
      document.addEventListener("mousemove", onDragMove, { capture: true });
      document.addEventListener("touchmove", onDragMove, {
        capture: true,
        passive: false,
      });
      document.addEventListener("mouseup", onDragEnd, { capture: true });
      document.addEventListener("touchend", onDragEnd, { capture: true });
    };

    const onDragMove = (e) => {
      if (!isDragging) return;

      e.preventDefault();

      // 字幕要離開原來的位置了：說明是對著原來那個字放的，拖的時候也不查
      this.#wordTooltipController?.clearHoverState();

      const currentY =
        e.type === "touchmove" ? e.touches[0].clientY : e.clientY;
      const deltaY = currentY - startY; // 垂直位移差值
      let newBottom = initialBottom - deltaY;

      // 进行物理视口边界约束计算，防止将字幕框拉出视频范围之外
      const containerHeight = boundaryContainer.clientHeight;
      newBottom = Math.max(0, newBottom);
      newBottom = Math.min(containerHeight - dragElementHeight, newBottom);
      if (dragElementHeight > containerHeight) {
        newBottom = Math.max(0, newBottom);
      }

      hasDragged = true;
      dragElement.style.bottom = `${newBottom}px`;
    };

    const onDragEnd = (e) => {
      if (!isDragging) return;

      e.preventDefault();

      isDragging = false;
      handleElement.style.cursor = "grab";

      // 卸载全局移动监听，避免内存泄漏与事件漂移
      document.removeEventListener("mousemove", onDragMove, { capture: true });
      document.removeEventListener("touchmove", onDragMove, { capture: true });
      document.removeEventListener("mouseup", onDragEnd, { capture: true });
      document.removeEventListener("touchend", onDragEnd, { capture: true });

      this.#isCaptionPressed = false;
      if (
        hasDragged &&
        dragEndCallback &&
        typeof dragEndCallback === "function"
      )
        dragEndCallback();
      else this.#settleCaption();
    };

    handleElement.addEventListener("mousedown", onDragStart);
    handleElement.addEventListener("touchstart", onDragStart, {
      passive: false,
    });
  }

  /**
   * 绑定原生视频事件
   */
  #attachEventListeners() {
    this.#videoEl.addEventListener("timeupdate", this.onTimeUpdate);
    this.#videoEl.addEventListener("seeking", this.onSeeking);
    this.#videoEl.addEventListener("seeked", this.onSeek);
    this.#videoEl.addEventListener("play", this.onPlay);
    document.addEventListener("fullscreenchange", this.onFullscreenChange);
  }

  /**
   * 卸载原生视频事件
   */
  #removeEventListeners() {
    this.#videoEl.removeEventListener("timeupdate", this.onTimeUpdate);
    this.#videoEl.removeEventListener("seeking", this.onSeeking);
    this.#videoEl.removeEventListener("seeked", this.onSeek);
    this.#videoEl.removeEventListener("play", this.onPlay);
    document.removeEventListener("fullscreenchange", this.onFullscreenChange);
  }

  /**
   * 句子快速鍵：跳到上一句、這一句的開頭或下一句。播放或暫停的狀態不變，跟 YouTube 自己的快轉鍵一樣。
   * 廣告播放中、還沒有字幕時不處理，按鍵照常交給 YouTube。
   * 跳過去之後由 seeking／seeked 重畫字幕與安排翻譯，這裡不用另外處理。
   *
   * @param {string} action 快速鍵動作（subtitleShortcuts.js 的 LINE_SHORTCUT_*）
   * @returns {boolean} 這個按鍵是不是由字幕處理了
   */
  #handleLineShortcut(action) {
    const videoEl = this.#videoEl;
    if (!videoEl || !this.#formattedSubtitles.length) return false;
    // 廣告和影片共用同一個 video 節點：廣告播放時跳轉會跳到廣告裡
    if (
      this.#isAdPlaying ||
      videoEl.closest(".html5-video-player")?.classList.contains("ad-showing")
    ) {
      return false;
    }

    const currentMs = videoEl.currentTime * 1000;
    const targetMs = findLineSeekTarget(
      this.#formattedSubtitles,
      currentMs,
      action
    );
    // 沒有可以跳的句子（例如最後一句按「下一句」）：什麼都不做，但這個鍵還是字幕的，不交給 YouTube
    if (targetMs === null) return true;
    // 中間夾著 AI 斷句還沒處理的地方：那裡的句子還不在陣列裡，跳過去會一口氣跳好幾分鐘。
    // 一樣不跳、也不交給 YouTube，等處理好再按就能一句一句走
    if (
      this.#setting.isLineSpanReady?.(
        Math.min(currentMs, targetMs),
        Math.max(currentMs, targetMs)
      ) === false
    ) {
      return true;
    }
    videoEl.currentTime = targetMs / 1000;
    return true;
  }

  /**
   * 视频播放进度时间点前进回调，促使更新字幕与预翻译抓取
   */
  onTimeUpdate() {
    this.#syncToCurrentTime();
  }

  /**
   * 视频正在被拖拽进度条过程中触发
   */
  onSeeking() {
    this.#throttledTriggerTranslations.cancel(); // 暂停预翻译，防止产生大量断续的无效预翻译网络请求
    // 强制高亮展示对应处的字幕，且不在此触发翻译
    this.#syncToCurrentTime({ forceRender: true, triggerTranslations: false });
    this.#scheduleSeekSettle();
  }

  /**
   * 进度条拖动完毕，落定后触发
   */
  onSeek() {
    this.#throttledTriggerTranslations.cancel();
    // 畫面馬上換成新位置的那一句；翻譯等使用者停下來（#scheduleSeekSettle）再送，
    // 連續點好幾個位置時，只停一下的位置就不會各送一次 90 秒的字幕
    this.#syncToCurrentTime({ forceRender: true, triggerTranslations: false });
    this.#scheduleSeekSettledSync(); // 调度下一帧做一次确认位置同步
    this.#scheduleSeekSettle();
  }

  // 跳轉後還在等使用者停下來，或還在等舊位置被取消的請求結束：這段時間不送翻譯、不回報播放窗口
  #isSeekSettling() {
    return this.#seekSettleTimer !== null || this.#drainingEntries.size > 0;
  }

  // 每次跳轉都重新計時，停在同一個位置 SEEK_SETTLE_MS 之後才送出那個位置的翻譯
  #scheduleSeekSettle() {
    clearTimeout(this.#seekSettleTimer);
    this.#seekSettleTimer = setTimeout(() => {
      this.#seekSettleTimer = null;
      this.#onSeekSettled();
    }, SEEK_SETTLE_MS);
  }

  /**
   * 使用者停在新的位置了：先取消舊位置已經用不到的請求，再送出這個位置的翻譯。
   */
  #onSeekSettled() {
    this.#abortAbandonedTranslations(this.#videoEl.currentTime * 1000);

    if (this.#drainingEntries.size > 0) {
      // 等被取消的請求結束（最後一筆結束時會呼叫 #finishSeekDrain），等太久就不等了
      if (this.#drainTimer === null) {
        this.#drainTimer = setTimeout(
          () => this.#finishSeekDrain(),
          SEEK_DRAIN_MAX_MS
        );
      }
      return;
    }

    this.#triggerAfterSeek();
  }

  /**
   * 還在路上的句子如果全部都不在新位置的預翻譯範圍裡，就整批取消，
   * 還在排隊的不會送出，串流中的也停止。只要有一句還用得到就不動：
   * 小幅度的快轉、倒退不會把馬上要看的句子取消掉再送一次。
   *
   * 取消後要等這些請求真的結束才送新位置的句子：批次佇列（libs/batchQueue.js）
   * 是用每一批第一筆的取消信號送出整批，新舊句子排進同一批的話，新的句子會跟著被取消。
   *
   * @param {number} currentTimeMs 播放器目前時間，單位毫秒。
   */
  #abortAbandonedTranslations(currentTimeMs) {
    if (this.#inFlightSubtitles.size === 0) return;

    const endTimeMs = currentTimeMs + (this.#setting.preTrans ?? 90) * 1000;
    for (const subtitle of this.#inFlightSubtitles.keys()) {
      if (subtitle.end >= currentTimeMs && subtitle.start <= endTimeMs) return;
    }

    // 換一個會話與取消控制器：舊請求之後不管成功、失敗還是被中止，回來時都不再處理
    this.#translationSessionId += 1;
    this.#abortController?.abort();
    this.#abortController = new AbortController();

    this.#inFlightSubtitles.forEach((entry, subtitle) => {
      subtitle.isTranslating = false;
      // 串流到一半的譯文不完整：回到送出前的樣子，播放回到這裡時整句重翻
      if (subtitle.translation !== entry.translation) {
        subtitle.translation = entry.translation;
        subtitle._isDraftTranslation = entry.isDraft;
        this.#publishSubtitle(subtitle);
      }
      this.#drainingEntries.add(entry);
    });
    this.#inFlightSubtitles.clear();
  }

  // 被取消的請求都結束了（或等太久）：送出目前位置的翻譯
  #finishSeekDrain() {
    clearTimeout(this.#drainTimer);
    this.#drainTimer = null;
    this.#drainingEntries.clear();
    // 這期間又跳了一次：等那一次停下來再送
    if (this.#seekSettleTimer !== null) return;
    this.#triggerAfterSeek();
  }

  // 跳轉後第一次送出翻譯：節流重新計時（馬上放行一次），連續失敗造成的暫停也到此為止
  #triggerAfterSeek() {
    this.#throttledTriggerTranslations.cancel();
    this.#syncToCurrentTime();
  }

  // 通过两轮 requestAnimationFrame 确认视频底层解码已经落定，执行再次字幕位置校正，防止偶发性的字幕延迟错位
  #scheduleSeekSettledSync() {
    if (typeof requestAnimationFrame !== "function") return;
    if (this.#seekSyncRafId !== null) {
      cancelAnimationFrame(this.#seekSyncRafId);
    }
    this.#seekSyncRafId = requestAnimationFrame(() => {
      this.#seekSyncRafId = requestAnimationFrame(() => {
        this.#seekSyncRafId = null;
        this.#syncToCurrentTime({ forceRender: true });
      });
    });
  }

  /**
   * 同步当前视频时间，计算出应当渲染的那条字幕块
   */
  #syncToCurrentTime({
    forceRender = false,
    triggerTranslations = true,
    forceTriggerTranslations = false,
  } = {}) {
    const currentTimeMs = this.#videoEl.currentTime * 1000;
    const subtitleIndex = this.#findSubtitleIndexForTime(currentTimeMs);
    // 這個時間點沒有正式字幕：AI 斷句還沒處理到這裡時，provider 會給一句內建斷句的原文先頂著。
    // 它不在字幕陣列裡，索引一直是 -1，所以要另外比對是不是換了一句
    const provisionalCue =
      subtitleIndex === -1
        ? this.#setting.getProvisionalCue?.(currentTimeMs) || null
        : null;

    // 如果强制重绘，或者是当前计算出的字幕索引与窗口上展示的字幕行不匹配，执行重画 DOM
    if (
      forceRender ||
      subtitleIndex !== this.#currentSubtitleIndex ||
      provisionalCue !== this.#currentProvisionalCue
    ) {
      this.#currentSubtitleIndex = subtitleIndex;
      this.#currentProvisionalCue = provisionalCue;
      this.#updateCaptionDisplay(
        subtitleIndex !== -1
          ? this.#formattedSubtitles[subtitleIndex]
          : provisionalCue
      );
    }

    // 触发预翻译加载（跳轉後還在等使用者停下來時先不送，停下來後會補送一次）
    if (triggerTranslations && !this.#isSeekSettling()) {
      // 将播放前瞻窗口同步给上层 provider，用于按需触发后续 AI 断句 chunk。
      // 这里跟随预翻译触发路径，避免 seeking 过程中产生无效的 AI 断句请求。
      this.#setting.onSubtitleTimeWindow?.({
        currentTimeMs,
        preTrans: this.#setting.preTrans ?? 90,
      });

      if (forceTriggerTranslations) {
        this.#triggerTranslations(currentTimeMs);
      } else {
        this.#throttledTriggerTranslations(currentTimeMs);
      }
    }
  }

  /**
   * 根据时间（毫秒）查找对应的字幕索引。
   * 使用二分查找算法，复杂度为 O(log n)，替代原先 findIndex 的 O(n)，大幅降低了播放器 timeupdate 高频回调下的 CPU 耗能。
   *
   * @param {number} videoTimeMs - 视频当前播放的毫秒数
   * @returns {number} 匹配到的字幕元素在有序数组中的索引。-1 表示该时刻无任何字幕。
   */
  #findSubtitleIndexForTime(videoTimeMs) {
    // 多加 1 毫秒，和字幕清單一樣：字幕一句接一句、中間沒有空檔時，跳到一句的開頭也正好是上一句的結尾，
    // 影片停著的話畫面上會一直是上一句；秒換算成毫秒也可能少一點點
    const currentTimeMs = videoTimeMs + 1;
    const arr = this.#formattedSubtitles;
    const len = arr.length;
    if (len === 0) return -1;

    // 快速边界截断，防止无谓的二分检索
    if (currentTimeMs < arr[0].start || currentTimeMs > arr[len - 1].end) {
      return -1;
    }

    let left = 0;
    let right = len - 1;
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const sub = arr[mid];
      if (currentTimeMs >= sub.start && currentTimeMs <= sub.end) {
        return mid;
      } else if (currentTimeMs < sub.start) {
        right = mid - 1;
      } else {
        left = mid + 1;
      }
    }

    return -1;
  }

  /**
   * 更新字幕展示 DOM 树
   *
   * @param {object | null} subtitle - 字幕条目对象，若为 null 则隐藏字幕窗口
   */
  #updateCaptionDisplay(subtitle) {
    if (!this.#paperEl || !this.#captionWindowEl) return;

    // 播放广告时隐去我们的双语字幕框，避免遮挡广告
    if (this.#isAdPlaying) {
      this.#hideCaption();
      return;
    }

    if (subtitle) {
      const isSameLine = subtitle.text === this.#captionText;
      this.#captionText = subtitle.text;

      const { isBilingual, blurTranslation } = this.#setting;
      const hasTranslation = Boolean(subtitle.translation);
      // 這一句翻譯失敗，或金鑰、額度這類錯誤後不再送出：譯文那一行改顯示說明。
      // 說明只畫在畫面上，不寫進 subtitle.translation（清單與重翻的判斷都讀那個欄位）
      const isFailed = this.#isFailedLine(subtitle);
      // 只看譯文、譯文還沒回來：先放淡色的原文，不要只有「...」。
      // 模糊譯文是練聽力用的，維持「...」
      const showOriginAsPending =
        !hasTranslation && !isFailed && !isBilingual && !blurTranslation;

      // 1. 创建字幕原文 (text) 显示节点
      const p1 = document.createElement("p");
      p1.style.cssText = this.#setting.originStyle;
      p1.style.margin = "0";

      const isHoverLookupEnabled = this.#isHoverLookupEnabled();

      // 原文：开启划词查词时用 span 标记每个单词，否则只做常规安全截断后展示
      const fillOriginText = (el) => {
        if (isHoverLookupEnabled) {
          el.innerHTML = trustedTypesHelper.createHTML(
            wrapWordsWithSpans(subtitle.text)
          );
        } else {
          el.textContent = truncateWords(subtitle.text);
        }
      };
      fillOriginText(p1);

      // 2. 创建字幕译文 (translation) 显示节点
      const p2 = document.createElement("p");
      p2.style.cssText = this.#setting.translationStyle;
      p2.style.margin = "0";
      if (isFailed) {
        p2.textContent = this.#i18n("subtitle_translate_failed");
        p2.style.opacity = "0.6";
      } else if (showOriginAsPending) {
        fillOriginText(p2);
        p2.style.opacity = "0.6";
      } else if (isHoverLookupEnabled) {
        p2.innerHTML = trustedTypesHelper.createHTML(
          wrapWordsWithSpans(subtitle.translation || "...")
        );
      } else {
        p2.textContent = truncateWords(subtitle.translation) || "...";
      }

      // 3. 根据用户设置，决定显示双语对照还是仅显示翻译。
      //    翻譯失敗時就算只看譯文也把原文放出來，畫面上才有字可讀（模糊譯文模式除外）
      if (isBilingual || (isFailed && !blurTranslation)) {
        const children =
          this.#setting.displayOrder === "translation-first"
            ? [p2, p1]
            : [p1, p2];
        this.#captionWindowEl.replaceChildren(...children);
      } else {
        this.#captionWindowEl.replaceChildren(p2);
      }

      // 4. 背词背句模式（模糊译文，鼠标悬停时才显现翻译）；失敗說明沒有要藏的內容，不模糊
      if (blurTranslation && !isFailed) {
        const blurValue = "blur(6px)";
        p2.style.setProperty("filter", blurValue);
        p2.addEventListener("pointerenter", () => {
          p2.style.removeProperty("filter");
        });
        p2.addEventListener("pointerleave", () => {
          p2.style.setProperty("filter", blurValue);
        });
      }

      // 5. 重新为新生成的 span 单词绑定 hover 查词动作
      if (isHoverLookupEnabled) {
        this.#attachSpanListeners();
      }

      this.#paperEl.style.display = "block";
      // 每一句的高度不一樣，擺上去之後確認沒有超出播放器；正在拖的時候位置由滑鼠決定，不動
      if (!this.#isCaptionPressed) this.#placePaper?.();
      // 開著的說明要跟著換上的字：等字幕擺好了位置才對
      this.#wordTooltipController?.handleWordsReplaced({ isSameLine });
    } else {
      this.#hideCaption();
    }
  }

  /**
   * 主动预测性翻译：提前翻译并缓存未来一定时间内 (preTrans 默认90秒) 视频将播放到的字幕
   *
   * @param {number} currentTimeMs - 当前视频播放毫秒
   */
  #triggerTranslations(currentTimeMs) {
    // 金鑰、額度這類錯誤之後不再送；連續失敗太多時等下一個節流週期
    if (this.#translationBlocked || this.#translationPaused) return;

    const { preTrans = 90 } = this.#setting;
    const endTimeMs = currentTimeMs + preTrans * 1000;
    const subs = this.#formattedSubtitles;

    // 使用二分法定位到当前播放时间对应的起始字幕索引，避免在长字幕列表中进行全量 for 检索
    let lo = 0,
      hi = subs.length - 1,
      startIdx = subs.length;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (subs[mid].end >= currentTimeMs) {
        startIdx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    // 从当前索引开始往后扫描，将未来 90 秒内尚未发起翻译的字幕抛入异步队列执行翻译与缓存
    for (let i = startIdx; i < subs.length; i++) {
      const sub = subs[i];
      if (sub.start > endTimeMs) break; // 超出了预翻译时间窗口，退出扫描
      if (
        (!sub.translation || sub._isDraftTranslation) &&
        !sub.isTranslating &&
        this.#canAttempt(sub)
      ) {
        this.#translateAndStore(sub);
      }
    }
  }

  /**
   * 這一句現在能不能送出翻譯。沒失敗過的句子一律可以；失敗過的最多再送 MAX_LINE_RETRIES 次，
   * 而且要隔一個節流週期：AI 斷句每回來一句都會觸發一次預翻譯，不看時間的話失敗的句子會被連續重送。
   *
   * @param {object} subtitle 字幕條目
   * @returns {boolean}
   */
  #canAttempt(subtitle) {
    const state = this.#failStates.get(subtitle);
    if (!state) return true;
    if (state.count > MAX_LINE_RETRIES) return false;
    // at 是送出的時間，不是失敗的時間：節流的觸發點固定每隔一個週期一次，失敗一定比送出晚，
    // 從失敗起算的話下一個觸發點永遠「還差一點」，要等到再下一個週期才重送
    const slack = Math.min(RETRY_TIMER_SLACK_MS, this.#retryDelayMs / 10);
    return Date.now() - state.at >= this.#retryDelayMs - slack;
  }

  // 這一句是不是該顯示「翻譯失敗」：沒有譯文，而且這一句失敗過，或整個管理器已經停止送出
  #isFailedLine(subtitle) {
    return (
      !subtitle.translation &&
      (subtitle._translateFailed === true || this.#translationBlocked)
    );
  }

  #needsRepairTranslation(subtitle) {
    return subtitle?._translateFailed === true && !subtitle.translation;
  }

  /**
   * 把一句字幕目前的狀態（譯文或翻譯失敗）同步到播放器上的字幕與右側清單。
   *
   * @param {object} subtitle 字幕條目
   */
  #publishSubtitle(subtitle) {
    const currentSubtitleIndexNow = this.#findSubtitleIndexForTime(
      this.#videoEl.currentTime * 1000
    );
    if (this.#formattedSubtitles[currentSubtitleIndexNow] === subtitle) {
      this.#updateCaptionDisplay(subtitle);
    }

    if (this.onSubtitleUpdate) {
      this.onSubtitleUpdate({
        start: subtitle.start,
        end: subtitle.end,
        text: subtitle.text,
        translation: subtitle.translation,
        // 失敗說明不放進 translation，另外帶一個旗標讓清單顯示同一句說明
        ...(this.#needsRepairTranslation(subtitle) && { failed: true }),
      });
    }
  }

  // 重畫目前畫面上的那一句（設定變了，或剛停止送出、還沒翻的句子要改顯示失敗說明）
  #rerenderCurrentCaption() {
    const current =
      this.#formattedSubtitles[this.#currentSubtitleIndex] ||
      this.#currentProvisionalCue;
    if (current) {
      this.#updateCaptionDisplay(current);
    }
  }

  /**
   * 這次失敗之後，這個管理器是不是該停止送出所有句子。
   *
   * 沒填金鑰、模型停用、分頁失效：第一次就停。
   * 金鑰、付款、權限、額度這類錯誤（shouldSkipStreamFallback）要看情況：
   * - 只有一把金鑰、而且是 401／402／額度用完：第一次就停，再送只會每一句都再失敗一次。
   * - 403 與「訊息提到金鑰的 400」不一定是金鑰問題（有的服務對單獨一句的內容回 403，
   *   中繼站偶爾也會），要連續兩句都遇到才停。
   * - 同一個服務填了多把金鑰輪流用：只壞一把時其他句子照樣翻得出來，
   *   要連續失敗到輪過兩圈、中間沒有任何一句成功才停。
   * 需要累計的情況還要等同一批送出的句子都回來：失敗通常比成功早回來，
   * 只看先回來的幾句會把「只有一句被擋」「只壞一把金鑰」誤判成全部不能用。
   *
   * @param {*} error 翻譯流程丟出的錯誤（不含中止）
   * @param {boolean} isFirstFailure 這一句是不是第一次失敗（重試又失敗的不重複累計）
   * @returns {boolean}
   */
  #shouldStopSending(error, isFirstFailure) {
    if (isHardStopError(error)) return true;
    if (!shouldSkipStreamFallback(error)) return false;

    if (isFirstFailure) {
      this.#keyErrorStreak += 1;
    }

    const keyCount = countApiKeys(this.#setting.apiSetting);
    const detail = parseHttpError(error);
    const isAccountError =
      ACCOUNT_ERROR_STATUSES.has(detail?.status) || isQuotaExhausted(detail);
    if (keyCount === 1 && isAccountError) return true;

    const threshold = Math.max(2, keyCount * 2);
    // 這一句還在集合裡（finally 才移除），所以只剩 1 表示沒有其他句子還在路上
    return (
      this.#keyErrorStreak >= threshold && this.#inFlightSubtitles.size <= 1
    );
  }

  /**
   * 這一句失敗之後，隔一個節流週期自動重送也不會有不同結果、或重送要多付一次錢的錯誤：
   * - AI 服務逾時（含閘道逾時 504、524）：模型在時限內回不完，服務商可能已經在產生、照樣計費，
   *   整頁翻譯與請求池也都不自動重送（見 libs/pageErrorText.js、libs/pool.js）；
   * - 請求本身有問題（400、404、422 這類，canRetryServiceError 說不值得重試的）。
   * 金鑰、付款、權限、額度這類（shouldSkipStreamFallback）不算在這裡，照舊隔一個節流週期重送一次：
   * 403 與提到金鑰的 400 不一定跟這一句有關、多把金鑰輪流用時換一把可能就好了，
   * 停不停由 #shouldStopSending 判斷，跟以前一樣。
   *
   * @param {*} error 翻譯流程丟出的錯誤（不含中止）
   * @returns {boolean}
   */
  #isPointlessToResend(error) {
    if (API_SPE_TYPES.ai.has(this.#setting.apiSetting?.apiType)) {
      if (error?.name === "TimeoutError") return true;
      if (GATEWAY_TIMEOUT_STATUSES.has(parseHttpError(error)?.status)) {
        return true;
      }
    }
    return !shouldSkipStreamFallback(error) && !canRetryServiceError(error);
  }

  /**
   * 記錄一句字幕翻譯失敗，並決定之後還送不送。
   *
   * @param {object} subtitle 失敗的字幕條目
   * @param {*} error 翻譯流程丟出的錯誤（不含中止）
   * @param {number} sentAt 這一句送出的時間（毫秒），重試的間隔從這裡起算
   */
  #handleTranslateError(subtitle, error, sentAt) {
    let isFirstFailure = true;
    if (subtitle.translation) {
      // 已經有譯文（AI 斷句附的草稿，或串流到一半的內容）：留著當最後結果，不標成失敗
      subtitle._isDraftTranslation = false;
    } else {
      subtitle._translateFailed = true;
      const count = (this.#failStates.get(subtitle)?.count || 0) + 1;
      // 重送也一樣的失敗直接用完重試次數，這一句不再自動重送（讀者重開字幕會重新計算）
      this.#failStates.set(subtitle, {
        count: this.#isPointlessToResend(error) ? MAX_LINE_RETRIES + 1 : count,
        at: sentAt,
      });
      isFirstFailure = count === 1;
    }

    // 已經停止送出：同一批的其他句子還會各自失敗一次，不用再判斷、再通知
    if (this.#translationBlocked) return;

    if (this.#shouldStopSending(error, isFirstFailure)) {
      this.#translationBlocked = true;
      this.#setting.onTranslateError?.(error, { permanent: true });
      // 畫面上那一句可能不是失敗的這一句，也要改成失敗說明
      this.#rerenderCurrentCaption();
      return;
    }

    this.#consecutiveFailures += 1;
    if (this.#consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.#translationPaused = true;
    }
    this.#setting.onTranslateError?.(error, { permanent: false });
  }

  /**
   * 调用大模型或常规翻译 API 对单个字幕进行翻译，并将翻译成功的译文缓存到字幕对象上。
   *
   * 跳到別的位置後，這裡送出、已經用不到的請求會整批取消（#abortAbandonedTranslations）：
   * 會話編號與取消控制器都換新的，舊請求回來時靠下面的 sessionId 與 signal 檢查丟掉。
   *
   * @param {object} subtitle - 待翻译的目标字幕数据条目
   */
  async #translateAndStore(subtitle) {
    const sessionId = this.#translationSessionId;
    const signal = this.#abortController?.signal;
    if (signal?.aborted) return;

    const normalizeStreamText = (text) =>
      Array.isArray(text) ? text[0] || "" : text || "";

    // 送出時的原文。AI 斷句的完整結果回來時會就地更新同一個字幕物件，
    // 原文要是變了，這次的譯文就對不上，丟掉讓下一輪重翻
    const sourceText = subtitle.text;
    const sentAt = Date.now();

    const updateSubtitleTranslation = (translation) => {
      if (!translation || sessionId !== this.#translationSessionId) return;
      if (signal?.aborted) return;
      if (subtitle.text !== sourceText) return;

      subtitle.translation = decodeHTMLEntities(translation);
      subtitle._isDraftTranslation = false;
      subtitle._translateFailed = false;

      this.#publishSubtitle(subtitle);
    };

    // 送出前的狀態：這個請求如果因為跳到別處被取消，串流寫到一半的譯文要還原
    const entry = {
      translation: subtitle.translation,
      isDraft: subtitle._isDraftTranslation,
    };
    subtitle.isTranslating = true;
    this.#inFlightSubtitles.set(subtitle, entry);
    try {
      const {
        fromLang,
        toLang,
        apiSetting: rawApiSetting,
        docInfo,
        prompts,
      } = this.#setting;

      const apiSetting = resolveApiPromptSettings(
        rawApiSetting,
        prompts,
        this.#setting
      );

      const { trText } = await apiTranslate({
        text: subtitle.text,
        fromLang,
        toLang,
        apiSetting,
        docInfo,
        signal,
        // 由 runSubtitle 帶入基本設定的開關；關閉時沒填金鑰就報錯，不改送 Google
        fallbackOnMissingKey: isKeyFallbackEnabled(this.#setting),
        onStreamChunk: ({ text }) => {
          // 字幕单句翻译的流式 chunk 只更新当前字幕对象，不改时间轴结构。
          updateSubtitleTranslation(normalizeStreamText(text));
        },
      });
      // 竞态校验：如翻译异步返回时会话 ID 已过时，丢弃结果防止脏数据覆盖
      if (sessionId !== this.#translationSessionId) return;
      // 有一句成功就表示服務是通的：連續失敗的計數與暫停都到此為止
      this.#consecutiveFailures = 0;
      this.#keyErrorStreak = 0;
      this.#translationPaused = false;
      updateSubtitleTranslation(trText);
    } catch (error) {
      if (sessionId !== this.#translationSessionId) return;
      if (error?.name === "AbortError") return; // 属于 Abort 中止，静默退出
      // 還在批次佇列裡排隊時佇列被清掉（同一個分頁關掉整頁翻譯、重新掃描或凍結）：
      // 這一句根本還沒送出，不算失敗，下一次觸發預翻譯時照常再送
      if (isQueueDestroyedError(error)) return;
      logger.info("Translation failed for:", subtitle.text, error);
      this.#handleTranslateError(subtitle, error, sentAt);
    } finally {
      // 這一句是這個管理器標成「翻譯中」的，不管會話有沒有過期都要標回來；
      // 已經在 destroy() 或跳到別處時清掉的（找不到這次送出的紀錄）就不動，
      // 那時旗標可能已經屬於下一個管理器，或同一句後來又送了一次
      if (this.#inFlightSubtitles.get(subtitle) === entry) {
        this.#inFlightSubtitles.delete(subtitle);
        subtitle.isTranslating = false;
      }
      // 跳到別處時被取消的請求全部結束了：可以送新位置的句子了
      if (
        this.#drainingEntries.delete(entry) &&
        this.#drainingEntries.size === 0
      ) {
        this.#finishSeekDrain();
      }

      // 发布最终状态更新事件；流式阶段已经推送过部分译文，这里保证失败态或最终态也同步给侧栏。
      if (sessionId === this.#translationSessionId && !signal?.aborted) {
        this.#publishSubtitle(subtitle);
      }
    }
  }

  /**
   * 增量追加新的分段字幕（用于流式加载或 AI 异步分块翻译追加）
   *
   * @param {Array<object>} newSubtitlesChunk - 待追加的字幕段块
   */
  appendSubtitles(newSubtitlesChunk) {
    if (!newSubtitlesChunk || newSubtitlesChunk.length === 0) {
      return;
    }

    logger.info(
      `Bilingual Subtitle Manager: Appending ${newSubtitlesChunk.length} new subtitles...`
    );

    // 由于上层 provider 在 processRemainingChunksAsync 时直接 push 了全局 subtitles 数组，
    // 这里指向的是同一个底层数组引用，无需重复 push 和 sort 排序，直接将当前索引置 -1 强制触发一次 timeupdate 重刷即可。
    this.#currentSubtitleIndex = -1;
    this.#syncToCurrentTime({
      forceRender: true,
      forceTriggerTranslations: true,
    });
  }

  repairChunkTranslations(subtitles) {
    if (this.#translationBlocked || this.#translationPaused) return;
    // 跳轉後還在等使用者停下來：先不送，停下來後範圍內的句子會一起送
    if (this.#isSeekSettling()) return;

    for (const subtitle of subtitles || []) {
      if (
        !this.#needsRepairTranslation(subtitle) ||
        subtitle.isTranslating ||
        !this.#canAttempt(subtitle)
      ) {
        continue;
      }

      this.#translateAndStore(subtitle);
    }
  }

  // 更新配置项
  updateSetting(obj) {
    this.#setting = { ...this.#setting, ...obj };
    this.#rerenderCurrentCaption();
  }

  // 获取当前字幕的开始时间（以重新分段分句后的时间轴为准）
  #getCurrentSubtitleStartTime() {
    const currentTimeMs = this.#videoEl.currentTime * 1000;
    const idx = this.#findSubtitleIndexForTime(currentTimeMs);
    return idx !== -1 ? this.#formattedSubtitles[idx].start : currentTimeMs;
  }
}
