import { logger } from "../libs/log.js";
import { downloadBlobFile } from "../libs/utils.js";
import { getSettingWithDefault } from "../libs/storage.js";
import { trustedTypesHelper } from "../libs/trustedTypes.js";
import {
  addWordHoverStyles,
  WordTooltipController,
  wrapWordsWithSpans,
} from "./wordHover.js";
import { alpha, darken } from "@mui/material/styles";
import { BRAND_COLOR, BRAND_COLOR_STRONG } from "../config/brand";
import { parseJumpMessage } from "./youtubeMessages.js";
import { watchRealHover } from "./realHover.js";
import { subscribeAddWord } from "../libs/addWordChannel.js";
import {
  exportColon,
  exportLabels,
  exportLine,
  formatExportTime,
} from "../libs/wordExport.js";

// 字幕清單面板的主題變數。強調色一律取自品牌色票：
// 亮色用 BRAND_COLOR_STRONG（白底 5.36:1），暗色用 BRAND_COLOR（深底約 5.1:1），都過 WCAG AA。
const LIGHT_THEME_VARS = {
  "--kt-bg": "rgba(255, 255, 255, 0.9)",
  "--kt-border": "1px solid rgba(0, 0, 0, 0.1)",
  "--kt-text": "#333",
  "--kt-subtext": "#666",
  "--kt-primary": BRAND_COLOR_STRONG,
  "--kt-time-bg": alpha(BRAND_COLOR, 0.1),
  "--kt-divider": "rgba(240,240,240,0.6)",
  "--kt-active-bg": alpha(BRAND_COLOR, 0.1),
  "--kt-btn-bg": "var(--kt-primary)",
  "--kt-btn-color": "white",
  "--kt-btn-border": "none",
  // hover 改成更深一階，白字對比不降反升
  "--kt-btn-hover-bg": darken(BRAND_COLOR_STRONG, 0.15),
};

const DARK_THEME_VARS = {
  "--kt-bg": "rgba(18,18,18,0.85)",
  "--kt-border": "1px solid rgba(255, 255, 255, 0.06)",
  "--kt-text": "#e6e6e6",
  "--kt-subtext": "#bdbdbd",
  "--kt-primary": BRAND_COLOR,
  "--kt-time-bg": alpha(BRAND_COLOR, 0.1),
  "--kt-divider": "rgba(255,255,255,0.06)",
  "--kt-active-bg": alpha(BRAND_COLOR, 0.12),
  "--kt-btn-bg": "linear-gradient(180deg,#0f0f0f,#1b1b1b)",
  "--kt-btn-color": "#e6e6e6",
  "--kt-btn-border": "1px solid rgba(255,255,255,0.04)",
  "--kt-btn-hover-bg": "linear-gradient(180deg,#141414,#262626)",
};

// 按下到放開移動超過這麼多 px：是在選字，不是在點
const ITEM_CLICK_TOLERANCE_PX = 4;
// 點句子之後等這麼久才跳：連點兩下是選一個字（選字翻譯要用），第一下就跳的話，
// 清單會從滑鼠底下捲走，暫停著看的影片也會自己播起來。按時間標籤不用等
const ITEM_JUMP_DELAY_MS = 250;
// 列高量一次就定下來，重畫兩三次就會停。防的是高度來回變、一直重畫：連續這麼多次還沒停就放棄
const MAX_REMEASURES = 60;
// 滑鼠離開那一句後等這麼久才關單字的說明：說明放在清單外面（不蓋住前後的句子），
// 斜著移過去時會先經過別句和留白，比從字幕移到說明遠
const WORD_TOOLTIP_CLOSE_DELAY_MS = 600;

/**
 * YouTube 字幕列表管理器
 *
 * 主要职责与功能：
 * 1. 负责在 YouTube 原生播放器的右侧/下方“次要推荐内容栏”中动态挂载和管理一个自适应暗黑/浅色主题的双语字幕滚动列表面板。
 * 2. 监听视频播放器的 timeupdate，在 ASR/手动字幕播放时计算高亮并自适应居中滚动对齐（基于 O(log N) 二分搜索）。
 * 3. 拦截鼠标 hover/划词事件广播，实现增量生词本收录功能。
 * 4. 支持将收录的生词以 JSON、CSV（带 Excel BOM 字符防乱码）、纯文本、Markdown 格式导出及下载。
 */
export class YouTubeSubtitleList {
  /**
   * @param {HTMLVideoElement} videoElement YouTube 的原生视频播放器 DOM 节点
   * @param {Function} [i18n] 介面文案函式
   * @param {object} [options]
   * @param {boolean} [options.enableHoverLookup=false] 清單的原文能不能懸停查字
   * @param {string} [options.uiLang=""] 介面語言
   * @param {boolean} [options.hidden=false] 一開始就收起來（使用者在這個分頁關過清單）
   * @param {Function|null} [options.onClose=null] 使用者按「×」收起清單時的通知
   */
  constructor(
    videoElement,
    i18n = () => "",
    {
      enableHoverLookup = false,
      uiLang = "",
      hidden = false,
      onClose = null,
    } = {}
  ) {
    this.videoEl = videoElement;
    this.i18n = i18n;
    this.enableHoverLookup = enableHoverLookup;
    // 匯出生詞本時的日期格式與冒號跟著介面語言
    this.uiLang = uiLang;
    // 按「×」只是收起清單；外層（YouTubeCaptionProvider）靠這個回呼同步選單上的開關
    this.onClose = onClose;

    // --- 数据源缓存 ---
    // 双语字幕主列表数组。结构：{ start: number, end: number, text: string, translation: string }
    this.bilingualSubtitles = [];
    this.rawSubtitleEvents = [];
    // 生词本收录数组。结构：{ word, phonetic, definition, examples: [], timestamp }
    this.vocabulary = [];

    // --- DOM 节点引用缓存 ---
    this.container = null; // 右侧字幕/生词面板的最外层根容器节点
    this.subtitleTabEl = null; // 字幕 Tab 按钮引用，用于随处理进度刷新标题文案
    this.subtitleListEl = null; // 字幕列表面板的 DOM 引用
    this.vocabularyListEl = null; // 生词本面板的 DOM 引用
    this.subtitleScrollContainer = null; // 字幕列表的专用独立纵向滚动容器
    this._cachedSubtitleItems = []; // 缓存每一个字幕行 li 节点引用的数组，避免在滚动同步高亮时高频执行 querySelector 带来的重排 (Reflow) 损耗，提升滚动性能

    // --- 状态管理 ---
    this.subtitleProgress = 0; // 当前字幕断句/处理进度百分比，用于显示在“双语字幕”Tab 后
    this.loopAutoScroll = null; // 自动滚动的定时器 ID
    this.activeTab = "subtitles"; // 当前激活的 Tab: 'subtitles' 或 'vocabulary'
    this._lastActiveIndex = -1; // 上一次高亮的字幕索引位置
    this._virtualHeights = []; // 虚拟列表每一行的缓存高度；未测量行先使用估算值，显示后再用真实高度回写
    this._virtualOffsets = [0]; // 前缀和偏移表，用于通过 scrollTop 快速定位应该渲染的字幕区间
    this._virtualStart = -1; // 当前已渲染窗口的起始字幕索引，避免 scroll 事件重复渲染同一段 DOM
    this._virtualEnd = -1; // 当前已渲染窗口的结束字幕索引（不包含该索引）
    this._virtualRenderRaf = null; // 虚拟列表渲染的 requestAnimationFrame ID，用于把高频滚动合并到下一帧
    this._virtualRenderForce = false; // 是否强制重建当前虚拟窗口；数据或高度变化时需要跳过区间相同的短路判断
    this._estimatedItemHeight = 76; // 字幕行在真实测量前使用的默认高度，保证长列表初始滚动条长度稳定
    this._subtitleItemGap = 4; // li 的 margin-bottom 需要计入虚拟高度，否则偏移量会随行数累积误差
    this._virtualTopPadding = 16; // 模拟原 ul 顶部 padding，保持虚拟化前后的视觉留白一致
    this._virtualBottomPadding = 16; // 模拟原 ul 底部 padding，避免最后一行贴住滚动容器底部
    this._virtualOverscan = 8; // 视口上下额外预渲染的行数，减少快速滚动时的空白闪烁
    this._centeredIndex = -1; // 清單現在對準哪一句：量到的列高和估的不一樣時再置中；使用者自己捲走就放手（-1）
    this._centeredScrollTop = 0; // 對準時捲到的位置；現在的位置不是這裡，就是使用者自己捲的
    this._remeasureCount = 0; // 連續因為列高變了而重畫幾次，見 MAX_REMEASURES
    this._centerSkipped = false; // 使用者在看清單的時候換過句，當時只換標示；看完再捲過去
    this._pointerInside = false; // 滑鼠停在清單上
    this._containerHover = null; // 滑鼠有沒有真的停到清單上（watchRealHover）
    this._keyboardInside = false; // 正在用上下鍵換句
    this._pendingSubtitleTabScrollIndex = -1; // 字幕 Tab 隐藏期间收到跳转请求时，延后到 Tab 恢复可见后再滚动到目标行
    this._eventListenersAttached = false;
    this._hidden = hidden === true; // 清單被收起來：字幕資料與生詞照常更新，只是不顯示、不跟著播放位置捲動
    this._destroyed = false; // destroy() 之後不能再因為新字幕進來而把面板建回來
    this._vocabularyDirty = false; // 惰性重绘标志位：若在生词 Tab 隐藏时收录了生词，先置为 true。当用户切换到生词 Tab 时再按需重绘 DOM，避免隐藏 DOM 的无效绘制开销
    this._chunkRenderCancel = null; // 记录当前分块渲染流程的取消回调函数，用于在重置或卸载时随时中断异步渲染流水线
    this._playerResizeObserver = null; // 监听播放器尺寸变化，使右侧字幕列表高度与播放器高度保持一致
    this._playerSizeListenerAttached = false;
    this._wordTooltipController = null; // 右侧列表英文单词 hover 查词控制器
    this._itemPress = null; // 在句子上按下去的位置，以及當時清單裡有沒有選取的文字；放開時用來分辨是點還是選字
    this._cancelItemJump = null; // 剛點了一句、還沒跳過去：呼叫就取消（連點兩下、換影片）

    // --- 交互事件句柄绑定 ---
    this.handleWordAdded = this.handleWordAdded.bind(this);
    this.handleJumpMessage = this.handleJumpMessage.bind(this);
    this.handleSubtitleScroll = this.handleSubtitleScroll.bind(this);
    this.handleContainerMouseEnter = this.handleContainerMouseEnter.bind(this);
    this.handleContainerMouseLeave = this.handleContainerMouseLeave.bind(this);
    this.handleContainerWheel = this.handleContainerWheel.bind(this);
    this.handleVideoEnded = this.handleVideoEnded.bind(this);
    this.handleVideoPause = this.handleVideoPause.bind(this);
    this.handleVideoPlay = this.handleVideoPlay.bind(this);
    this.handleVideoSeek = this.handleVideoSeek.bind(this);
    this.handleWindowResize = this.handleWindowResize.bind(this);
    this.handleItemKeyDown = this.handleItemKeyDown.bind(this);
    this.handleItemKeyUp = this.handleItemKeyUp.bind(this);
    this.handleItemFocusIn = this.handleItemFocusIn.bind(this);
    this.handleItemFocusOut = this.handleItemFocusOut.bind(this);
    // 訂閱字幕 hover 查詞或劃詞翻譯查到的生詞。
    // 🔒 走模組內的通道而不是 document 事件，網頁無法偽造生詞（見 libs/addWordChannel.js）
    this._unsubscribeAddWord = subscribeAddWord(this.handleWordAdded);

    // 监听来自扩展配置选项页面等第三方发送的消息，用以点击生词时同步跳转视频进度
    window.addEventListener("message", this.handleJumpMessage);

    if (this.enableHoverLookup) {
      addWordHoverStyles();
      this._wordTooltipController = new WordTooltipController({
        getArea: () => this.container,
        besideArea: true,
        closeDelay: WORD_TOOLTIP_CLOSE_DELAY_MS,
        getTimestamp: () => this.videoEl.currentTime * 1000,
        onClose: () => this._resumeFollowing(),
        uiLang: this.uiLang,
      });
    }
  }

  /**
   * 响应外部页面发送的跳转消息，例如从生词本链接跳回视频对应时间点。
   * 使用具名 handler 是为了 destroy 时可以准确 removeEventListener，避免匿名函数残留。
   *
   * 🔒 只收同一個視窗送出、time 為合理毫秒數的訊息（見 youtubeMessages.js）。
   * 網頁腳本仍能送出同視窗訊息讓影片跳轉，影響只限 youtube.com 的播放位置。
   */
  handleJumpMessage(event) {
    const message = parseJumpMessage(event);
    if (message) {
      this.jumpToTime(message.time);
    }
  }

  /**
   * 字幕滚动容器发生滚动时，仅调度下一帧虚拟渲染。
   * 实际 DOM 重建会被 _scheduleVirtualRender 合并，避免滚动过程中每个事件都同步改 DOM。
   */
  handleSubtitleScroll() {
    // 位置和上次對準時不一樣：使用者自己捲的，列高再變也不拉回去
    const moved =
      this.subtitleScrollContainer.scrollTop - this._centeredScrollTop;
    if (Math.abs(moved) > 1) this._centeredIndex = -1;
    this._wordTooltipController?.closeUnlessReading();
    this._scheduleVirtualRender();
  }

  /**
   * 滑鼠停在清單上：正在播哪一句照樣標示，但不捲動，方便使用者瀏覽、選字。
   */
  handleContainerMouseEnter() {
    this._pointerInside = true;
  }

  /**
   * 滑鼠不動、直接用滾輪捲清單，也是在看清單。
   * 一次捲動還沒停下來滑鼠就離開的話，瀏覽器會繼續把滾輪送到清單上，但不會再有「離開」：
   * 算進去的話，清單之後就一直不跟著播放捲。
   */
  handleContainerWheel() {
    if (this._containerHover?.isOver) this._pointerInside = true;
  }

  /**
   * 滑鼠離開清單：恢復跟著影片捲動。
   */
  handleContainerMouseLeave() {
    this._pointerInside = false;
    this._resumeFollowing();
    this.turnOnAutoSub();
  }

  /**
   * 视频播放结束时关闭自动滚动定时器，避免无意义轮询。
   */
  handleVideoEnded() {
    this.turnOffAutoSub();
  }

  /**
   * 视频暂停时关闭自动滚动定时器；恢复播放时再由 play 事件重新开启。
   */
  handleVideoPause() {
    this.turnOffAutoSub();
    // 輪詢 200 毫秒才對一次，剛換句就暫停的話，標示會停在上一句
    this._followVideo();
  }

  /**
   * 视频开始播放时恢复字幕自动跟随。
   */
  handleVideoPlay() {
    this.turnOnAutoSub();
  }

  /**
   * 影片跳到別的時間（拖時間軸、按左右鍵、點清單），不管是在播放還是暫停。
   * 開始跳（seeking）與跳完（seeked）都會走到這裡：跳到還沒載入的地方時，
   * seeked 要等影片載入才來，網路慢的話清單會好幾秒都停在原來那一句。
   */
  handleVideoSeek() {
    this._followVideo({ force: true });
  }

  handleWindowResize() {
    this._syncContainerHeightToPlayer();
  }

  /**
   * 鍵盤停在時間標籤上：上下鍵換到上一句、下一句。
   * Enter 和空白鍵由按鈕自己處理（瀏覽器會送出 click），但不能再往外傳，
   * 否則空白鍵也會被 YouTube 當成播放／暫停；其他快速鍵照常給 YouTube。
   */
  handleItemKeyDown(event) {
    const index = this._indexOfTimeButton(event.target);
    if (index === -1) return;

    if (event.key === "Enter" || event.key === " ") {
      event.stopPropagation();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    this._focusTimeButton(index + step);
  }

  handleItemKeyUp(event) {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  }

  /**
   * 鍵盤焦點在清單裡換句時，和滑鼠停在清單上一樣先不捲動；離開清單再跟上。
   * （用滑鼠按時間標籤不會拿到焦點，所以焦點一定是鍵盤移過來的。）
   */
  handleItemFocusIn() {
    this._keyboardInside = true;
  }

  handleItemFocusOut(event) {
    if (this.subtitleListUl?.contains(event.relatedTarget)) return;
    this._keyboardInside = false;
    this._resumeFollowing();
  }

  // ==================================================================================
  // 公有 API: 挂载初始化与数据响应机制
  // ==================================================================================

  /**
   * 初始化字幕面板并启动首次渲染与事件挂载
   * @param {Array} subtitles 初始格式化完毕的字幕数组
   */
  initialize(subtitles, rawSubtitleEvents = [], progressed = 100) {
    this.bilingualSubtitles = subtitles || [];
    this.rawSubtitleEvents = rawSubtitleEvents || [];
    this.subtitleProgress = this._normalizeProgress(progressed);
    // 收起來的清單先不建立面板，等 show() 再建
    if (this.bilingualSubtitles.length > 0 && !this._hidden) {
      this.createSubtitleList();
      this.setupEventListeners();
    }
  }

  /**
   * 外部更新数据源接口（如：AI 异步分块翻译追加完毕，或者切换了字幕语种）
   * 对面板应用 Diff 增量更新算法以最小化 DOM 操作代价。
   * @param {Array} subtitles 标准双语字幕数组
   */
  setBilingualSubtitles(subtitles, progressed = this.subtitleProgress) {
    // 已經銷毀的清單不再處理：以前 AI 斷句每回來一句都會把關掉的面板建回來，
    // 而且建回來的面板沒有生詞訂閱、不能查字
    if (this._destroyed) return;

    const centered = this.bilingualSubtitles[this._centeredIndex];
    this.bilingualSubtitles = subtitles || [];
    // AI 斷句會在前面補上句子，索引跟著變：清單繼續對準同一句，正在看清單的人眼前才不會跳
    this._centeredIndex = centered
      ? this._findSubtitleIndexByStart(centered.start)
      : -1;
    this.subtitleProgress = this._normalizeProgress(progressed);
    this._updateSubtitleTabLabel();

    if (this.subtitleListEl) {
      // 若列表面板已处于挂载状态，尝试执行增量 Diff 挂载
      this.updateBilingualSubtitles();
    } else if (this.bilingualSubtitles.length > 0 && !this._hidden) {
      // 首次挂载（收起來的清單只更新資料，等 show() 再建立面板）
      this.createSubtitleList();
      this.setupEventListeners();
    }
  }

  /**
   * 收起清單（按「×」或選單上的開關）：只是不顯示，生詞訂閱、跳轉訊息與查字都留著。
   *
   * @returns {void}
   */
  hide() {
    if (this._destroyed) return;

    this._hidden = true;
    // 按「×」時滑鼠或鍵盤焦點就在清單上，收起來之後不一定收得到「離開」
    this._pointerInside = false;
    this._keyboardInside = false;
    this.turnOffAutoSub();
    this._wordTooltipController?.clearHoverState();
    if (this.container) {
      this.container.style.display = "none";
    }
  }

  /**
   * 再把清單顯示出來。收起期間進來的字幕與譯文只更新了資料，這裡重新排一次並捲到目前播放的那一句。
   *
   * @returns {void}
   */
  show() {
    if (this._destroyed) return;

    this._hidden = false;
    if (!this.subtitleListEl) {
      // 一開始就是收起來的，面板還沒建立過
      if (this.bilingualSubtitles.length > 0) {
        this.createSubtitleList();
        this.setupEventListeners();
      }
    } else {
      this.container.style.display = "flex";
      this._syncContainerHeightToPlayer();
      // 行高是顯示時量的，收起期間量不到，顯示後強制重排
      this.updateBilingualSubtitles();
      this._followVideo({ force: true });
    }
    this.turnOnAutoSub();
  }

  /**
   * 将外部传入的处理进度规整为 0-100 的整数百分比。
   *
   * @param {number} progressed 字幕处理进度百分比。
   * @returns {number} 可直接展示的进度百分比。
   */
  _normalizeProgress(progressed) {
    const progress = Number(progressed);
    if (!Number.isFinite(progress)) return 0;
    return Math.min(100, Math.max(0, Math.round(progress)));
  }

  _t(key, fallback) {
    return this.i18n(key) || fallback;
  }

  /**
   * 刷新字幕 Tab 标题，在“双语字幕”后显示当前按需断句处理进度。
   * 處理完就不寫：一直寫著 [100%]，和選單上的「字幕大小」放在一起會看成字幕大小。
   *
   * @returns {void}
   */
  _updateSubtitleTabLabel() {
    if (!this.subtitleTabEl) return;
    const title = this._t("bilingual_subtitles", "双语字幕");
    this.subtitleTabEl.textContent =
      this.subtitleProgress < 100
        ? `${title} [${this.subtitleProgress}%]`
        : title;
  }

  /**
   * 销毁器 - 全面解绑事件监听、注销定时器、强行中断进行中的异步分块渲染并清理 DOM 节点引用以防止内存泄漏
   */
  destroy() {
    this._destroyed = true;
    this.turnOffAutoSub();
    this._cancelItemJump?.();
    this._cancelChunkRender();
    this._cancelVirtualRender();
    this._removeEventListeners();
    this._playerResizeObserver?.disconnect();
    this._playerResizeObserver = null;
    window.removeEventListener("resize", this.handleWindowResize);
    this._playerSizeListenerAttached = false;
    this._wordTooltipController?.destroy();
    this._wordTooltipController = null;
    this._unsubscribeAddWord?.();
    this._unsubscribeAddWord = null;
    window.removeEventListener("message", this.handleJumpMessage);
    if (this.container) {
      this.container.remove();
      this.container = null;
    }
    this.subtitleTabEl = null;
    this.subtitleListEl = null;
    this.vocabularyListEl = null;
    this.subtitleScrollContainer = null;
    this.subtitleListUl = null;
    this.bilingualSubtitles = [];
    this.rawSubtitleEvents = [];
    this._cachedSubtitleItems = [];
    this._virtualHeights = [];
    this._virtualOffsets = [0];
    this._centeredIndex = -1;
    this._pendingSubtitleTabScrollIndex = -1;
    this.subtitleProgress = 0;
    this.vocabulary = [];
  }

  // ==================================================================================
  // Chunk / Virtual Rendering: 分块渲染兼容入口与虚拟列表工具方法
  // ==================================================================================

  /**
   * 中断正在执行中的空闲分块渲染任务
   */
  _cancelChunkRender() {
    if (this._chunkRenderCancel) {
      this._chunkRenderCancel();
      this._chunkRenderCancel = null;
    }
  }

  /**
   * 利用 requestIdleCallback API（在浏览器主线程空闲期间执行低优先级任务），
   * 对于不支持该 API 的旧版浏览器降级为 setTimeout 零延迟执行。
   */
  _scheduleIdle(callback) {
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(callback, { timeout: 100 });
      this._chunkRenderCancel = () => cancelIdleCallback(id);
    } else {
      const id = setTimeout(callback, 0);
      this._chunkRenderCancel = () => clearTimeout(id);
    }
  }

  /**
   * 核心渲染优化算法：虚拟化与分块渲染字幕列表。
   *
   * ASR 自动字幕往往拥有数千行数据，如果一次性渲染几千个复杂的 li 节点，会导致浏览器主线程长任务 (Long Task) 爆表，
   * 页面出现明显卡顿甚至失去响应。虚拟化后仅初始化虚拟列表状态，并按需渲染当前视口附近的字幕行，保障了用户交互的平滑顺畅。
   *
   * @param {HTMLUListElement} ul - 字幕列表的 ul 元素
   */
  _renderSubtitlesInChunks(ul) {
    this.subtitleListUl = ul;
    this._resetVirtualMetrics();
    this._scheduleVirtualRender(true);
  }

  /**
   * 重置虚拟列表的高度和窗口缓存。
   * @param {{ preserveHeights?: boolean }} options preserveHeights 为 true 时尽量沿用旧高度，
   * 用于翻译文本增量更新后保持滚动位置稳定；全量重建时则重新回到估算高度。
   */
  _resetVirtualMetrics({ preserveHeights = false } = {}) {
    const previousHeights = preserveHeights ? this._virtualHeights : [];

    this._cachedSubtitleItems = [];
    this._virtualStart = -1;
    this._virtualEnd = -1;
    this._virtualHeights = this.bilingualSubtitles.map(
      (_, index) => previousHeights[index] || this._estimatedItemHeight
    );
    this._rebuildVirtualOffsets();
  }

  /**
   * 根据每行高度缓存重建前缀和偏移表，并同步 ul 的总高度。
   * 虚拟列表只渲染可见 DOM，但滚动条需要完整列表高度来保持原有滚动体验。
   */
  _rebuildVirtualOffsets() {
    const offsets = [0];
    let totalHeight = 0;

    for (let i = 0; i < this._virtualHeights.length; i++) {
      totalHeight += this._virtualHeights[i] || this._estimatedItemHeight;
      offsets.push(totalHeight);
    }

    this._virtualOffsets = offsets;
    if (this.subtitleListUl) {
      this.subtitleListUl.style.height = `${totalHeight + this._virtualTopPadding + this._virtualBottomPadding}px`;
    }
  }

  /**
   * 调度虚拟列表渲染到下一帧执行。
   * 多次滚动或数据更新只保留一个 RAF；force 会在合并后继续保留，确保下一帧跳过窗口相同的短路逻辑。
   * @param {boolean} force 是否强制重建当前可见窗口
   */
  _scheduleVirtualRender(force = false) {
    this._virtualRenderForce = this._virtualRenderForce || force;
    if (this._virtualRenderRaf) return;

    const schedule =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (callback) => setTimeout(callback, 16);

    this._virtualRenderRaf = schedule(() => {
      this._virtualRenderRaf = null;
      const shouldForce = this._virtualRenderForce;
      this._virtualRenderForce = false;
      this._renderVirtualSubtitles(shouldForce);
    });
  }

  /**
   * 取消尚未执行的虚拟渲染任务。
   * 组件销毁或数据源切换时需要清理，防止 RAF 回调在 DOM 被移除后继续访问旧节点。
   */
  _cancelVirtualRender() {
    if (!this._virtualRenderRaf) return;

    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._virtualRenderRaf);
    } else {
      clearTimeout(this._virtualRenderRaf);
    }
    this._virtualRenderRaf = null;
    this._virtualRenderForce = false;
  }

  /**
   * 判断字幕列表当前是否处于可见且可测量状态。
   * 虚拟列表依赖 offsetHeight / clientHeight 计算行高和偏移量；当字幕 Tab 被 display:none 隐藏时，
   * 浏览器会把子树元素的布局尺寸读成 0，此时如果回写高度缓存，会污染后续滚动定位。
   * @returns {boolean} 当前字幕 Tab 是否可以安全执行 DOM 测量和滚动计算
   */
  _isSubtitleTabVisible() {
    return (
      this.activeTab === "subtitles" &&
      this.subtitleListEl &&
      this.subtitleScrollContainer &&
      this.subtitleListEl.style.display !== "none" &&
      this.subtitleListEl.getClientRects().length > 0
    );
  }

  /**
   * 通过偏移表二分查找某个 scrollTop 所在的字幕索引。
   * @param {number} offset 滚动容器内相对虚拟列表顶部的像素偏移
   * @returns {number} 与该偏移最接近的字幕索引；空列表返回 -1
   */
  _findIndexByOffset(offset) {
    const length = this.bilingualSubtitles.length;
    if (length === 0) return -1;

    let left = 0;
    let right = length - 1;
    let best = 0;
    while (left <= right) {
      const mid = (left + right) >> 1;
      if (this._virtualOffsets[mid] <= offset) {
        best = mid;
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }
    return Math.min(best, length - 1);
  }

  /**
   * 计算当前滚动视口需要渲染的字幕索引区间。
   * 会在视口上下加入 overscan，保证快速滚动时目标行提前出现在 DOM 中。
   * @returns {{ start: number, end: number }} end 为不包含的结束索引
   */
  _getVirtualRange() {
    const container = this.subtitleScrollContainer;
    const length = this.bilingualSubtitles.length;
    if (!container || length === 0) {
      return { start: 0, end: 0 };
    }

    const viewportTop = Math.max(
      0,
      container.scrollTop - this._virtualTopPadding
    );
    const viewportBottom = viewportTop + container.clientHeight;
    const start = Math.max(
      0,
      this._findIndexByOffset(viewportTop) - this._virtualOverscan
    );
    const end = Math.min(
      length,
      this._findIndexByOffset(viewportBottom) + this._virtualOverscan + 1
    );

    return { start, end };
  }

  /**
   * 根据当前滚动位置重建可见字幕 DOM。
   * @param {boolean} force 为 false 且可见区间未变化时直接返回；为 true 时强制重建以反映数据或高度变化。
   */
  _renderVirtualSubtitles(force = false) {
    if (!this.subtitleListUl || !this.subtitleScrollContainer) return;
    // 隐藏状态下只更新数据源，不重建和测量 DOM，避免 display:none 导致虚拟高度缓存被 0 值覆盖。
    if (!this._isSubtitleTabVisible()) return;

    const { start, end } = this._getVirtualRange();
    if (!force && start === this._virtualStart && end === this._virtualEnd) {
      return;
    }

    this._virtualStart = start;
    this._virtualEnd = end;
    this._syncSubtitleItems(start, end);
    this._measureVisibleSubtitleItems();
  }

  /**
   * 讓畫面上的列剛好是 start 到 end（不含）這幾句。還能用的列留在原地、只補上缺的：
   * 整批丟掉重建的話，正在按的那一下、選到一半的文字、停在時間標籤上的鍵盤焦點都會跟著不見，
   * 而翻譯每回來一句、清單每捲一下都會走到這裡。
   *
   * @param {number} start 第一句的索引
   * @param {number} end 最後一句的下一個索引
   */
  _syncSubtitleItems(start, end) {
    const ul = this.subtitleListUl;
    const rendered = new Map(
      Array.from(ul.children, (li) => [Number(li.dataset.index), li])
    );
    const indexes = [];
    for (let i = start; i < end; i++) indexes.push(i);
    // 鍵盤焦點停在畫面外的那一列也留著，否則焦點會掉回整個網頁
    const focused = this._indexOfTimeButton(document.activeElement);
    if (focused !== -1 && focused < start) indexes.unshift(focused);
    if (focused >= end && this.bilingualSubtitles[focused])
      indexes.push(focused);

    const items = [];
    indexes.forEach((i) => {
      const sub = this.bilingualSubtitles[i];
      let li = rendered.get(i);
      if (this._isItemOf(li, sub)) {
        rendered.delete(i);
        this._renderTranslationState(li._translationEl, sub);
      } else {
        li = this._createSubtitleListItem(sub, i);
      }
      li.style.top = `${this._virtualTopPadding + this._virtualOffsets[i]}px`;
      items[i] = li;
    });

    // 留在 rendered 裡的是用不到的列。留下來的列本來就照順序排，補上的插在它們之間
    rendered.forEach((li) => li.remove());
    let next = ul.firstElementChild;
    indexes.forEach((i) => {
      if (items[i] === next) next = next.nextElementSibling;
      else ul.insertBefore(items[i], next);
    });

    this._cachedSubtitleItems = items;
    indexes.forEach((i) => {
      const isActive = i === this._lastActiveIndex;
      if (items[i].classList.contains("active-subtitle") !== isActive)
        this._updateSubtitleItemActive(i, isActive);
    });
    // 停著焦點的那一句換了內容、整列重建：焦點接到新的按鈕上
    if (items[focused] && !items[focused].contains(document.activeElement))
      items[focused]._timeButton.focus({ preventScroll: true });
    this._syncTabStop();
    this._wordTooltipController?.handleWordsReplaced();
  }

  /** 這一列畫的是不是這一句（AI 斷句重排之後，同一個索引可能換成別的句子）。 */
  _isItemOf(li, sub) {
    return (
      li?._subtitle === sub &&
      li._text === sub.text &&
      li.dataset.time === String(sub.start)
    );
  }

  /**
   * 测量当前可见字幕行的真实高度，并在高度变化后重建偏移表。
   * 只测量可见行，避免一次性创建/读取全部字幕 DOM；未显示过的行继续使用估算高度。
   */
  _measureVisibleSubtitleItems() {
    // 只在字幕 Tab 可见时测量真实行高；生词本 Tab 下的字幕列表尺寸不可作为布局依据。
    if (!this._isSubtitleTabVisible()) return;

    let changed = false;

    for (let i = this._virtualStart; i < this._virtualEnd; i++) {
      const item = this._cachedSubtitleItems[i];
      if (!item) continue;

      const measuredHeight = item.offsetHeight + this._subtitleItemGap;
      if (
        Number.isFinite(measuredHeight) &&
        Math.abs((this._virtualHeights[i] || 0) - measuredHeight) > 1
      ) {
        this._virtualHeights[i] = measuredHeight;
        changed = true;
      }
    }

    if (!changed) {
      this._remeasureCount = 0;
      return;
    }

    // 仅测量当前可见行；批量测量后统一重建偏移量，
    // 避免渲染完整列表，同时保持自动滚动定位准确。
    this._rebuildVirtualOffsets();

    this._remeasureCount += 1;
    if (this._remeasureCount > MAX_REMEASURES) return;
    // 清單還對準著某一句的話，照量到的高度再置中。捲過去又會畫出新的列、量到新的高度，
    // 所以要補到都量對為止，不能只補一次
    this._relayout();
  }

  /** 列高或清單的高度變了：重畫；清單還對準著某一句（使用者沒有自己捲走）就讓它留在中間。 */
  _relayout() {
    if (this._centeredIndex === -1) this._scheduleVirtualRender(true);
    else this._scrollIndexIntoView(this._centeredIndex);
  }

  // ==================================================================================
  // 核心逻辑: 跳转、添加单词与字幕包下载
  // ==================================================================================

  /**
   * 跳转视频到指定的毫秒进度
   * @param {number} timeMs - 视频绝对播放点时间戳（毫秒）
   * @param {number|null} exactIndex 已知目标字幕行索引，避免边界时间点命中上一句字幕
   */
  jumpToTime(timeMs, exactIndex = null) {
    // 播廣告時影片的時間是廣告的，跳了也到不了那一句
    if (this._isAdShowing()) return;
    if (this.videoEl && Number.isFinite(timeMs)) {
      this.videoEl.currentTime = timeMs / 1000;
      // 跳過去就是要從那裡接著看：滑鼠還停在清單上也讓清單跟著播放捲，真的再移動才算又在看清單
      this._pointerInside = false;
      this._containerHover?.rest();
      const targetIndex =
        Number.isInteger(exactIndex) &&
        exactIndex >= 0 &&
        exactIndex < this.bilingualSubtitles.length
          ? exactIndex
          : this._binarySearchSubtitle(timeMs);
      if (targetIndex !== -1) {
        // 跳转触发时立即同步焦点；否则居中会等到下一轮自动滚动轮询。
        const shouldScroll = this.activeTab === "subtitles";
        this._setActiveSubtitle(targetIndex, shouldScroll);
        if (!shouldScroll) {
          // 生词本 Tab 内点击时间戳时，字幕列表不可见，不能立即滚动；
          // 先记录目标索引，等用户切回字幕 Tab 后再居中，否则自动滚动会因 _lastActiveIndex 已更新而直接跳过。
          this._pendingSubtitleTabScrollIndex = targetIndex;
        }
      }

      // 若视频原先为暂停状态，跳转后自动触发播放
      if (this.videoEl.paused) {
        this.videoEl.play();
      }
    }
  }

  /**
   * 收到查到的生詞（生詞通道的訂閱者）；word 必須是非空字串，其餘欄位缺少時用預設值
   * @param {{word: string, phonetic?: string, definition?: string, examples?: object[], timestamp?: number|null}} detail
   */
  handleWordAdded(detail) {
    if (typeof detail?.word !== "string" || !detail.word) return;
    this.addWord(
      detail.word,
      detail.phonetic || "",
      detail.definition || "",
      detail.examples || [],
      detail.timestamp || null
    );
  }

  /**
   * 追加或者合并更新一个生词数据到内存中，并依视口 Tab 活跃状态决策重绘
   */
  addWord(
    word,
    phonetic = "",
    definition = "",
    examples = [],
    timestamp = null
  ) {
    if (!word) return;

    // 根据拼写检索该词汇是否已经收录过
    const existingIndex = this.vocabulary.findIndex(
      (item) => item.word === word
    );

    if (existingIndex !== -1) {
      // 若已收录，将可能缺失的信息（如音标、新例句等）进行 Diff 合并补齐
      const currentItem = this.vocabulary[existingIndex];
      if (phonetic) currentItem.phonetic = phonetic;
      if (definition) currentItem.definition = definition;
      if (examples.length > 0) currentItem.examples = examples;
      if (timestamp) currentItem.timestamp = timestamp;
    } else {
      // 否则，新添一条生词本数据记录
      this.vocabulary.push({ word, phonetic, definition, examples, timestamp });
    }

    // 惰性重绘优化：
    // 若生词本 Tab 正被展示在前台，则立即重新执行生词本渲染以给用户直观反馈；
    // 若当前在前台显示的是字幕 Tab，则仅将 dirty 标志置为 true，直到用户主动点击切换 Tab 时才做渲染重绘。
    if (this.activeTab === "vocabulary") {
      this._renderVocabulary();
    } else {
      this._vocabularyDirty = true;
    }
  }

  // ==================================================================================
  // UI 渲染与自适应主题逻辑
  // ==================================================================================

  /**
   * 构建面板外框主干并触发字幕/生词初始化渲染流程
   */
  createSubtitleList() {
    if (!this.videoEl) return;

    // 1. 确保侧边栏包裹容器节点存在并自适应挂载
    this._ensureContainer();

    // 2. 如果容器为新建节点，绘制骨架及 Tab 标题栏结构
    if (this.container.children.length === 0) {
      this._renderTabsAndStructure();
    }

    // 3. 强行终止前序分块渲染
    this._cancelChunkRender();

    // 4. 清理上一次的字幕行，从头开始分块异步挂载字幕行
    const ul = this.subtitleListEl.querySelector("ul");
    ul.replaceChildren();
    this._renderSubtitlesInChunks(ul);

    // 5. 渲染生词本列表卡片
    this._renderVocabulary();

    // 6. 影片暫停著也先對一次；播放中由輪詢接著跟
    this._followVideo({ force: true });
  }

  /**
   * 确保挂载主容器，并利用 CSS 变量系统自适应适配 YouTube 原生页面的 Dark/Light 偏好
   */
  _ensureContainer() {
    this.container = document.getElementById(
      "kiss-youtube-subtitle-list-container"
    );
    if (!this.container) {
      this.container = document.createElement("div");
      this.container.id = "kiss-youtube-subtitle-list-container";
      this.container.className = "notranslate"; // 规避被其他第三方整页翻译插件二次重画
      Object.assign(this.container.style, {
        height: "calc(100vh - 220px)",
        maxHeight: "none",
        zIndex: "999",
        background: "var(--kt-bg, rgba(255, 255, 255, 0.9))",
        backdropFilter: "blur(10px)",
        top: "60px",
        right: "0",
        fontSize: "14px",
        padding: "0",
        border: "var(--kt-border, 1px solid rgba(0, 0, 0, 0.1))",
        borderRadius: "8px",
        minWidth: "320px",
        maxWidth: "600px",
        boxShadow: "0 4px 20px rgba(0,0,0,0.15)",
        fontFamily:
          "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        display: "flex",
        flexDirection: "column",
        marginBottom: "12px",
      });

      // 挂载到右侧推荐流栏的头部
      const secondary = document.getElementById("secondary-inner");
      if (secondary) secondary.prepend(this.container);

      // 自适应主题：异步加载用户暗黑模式偏好，并嗅探原生系统的 prefers-color-scheme，写入对应的全局 CSS 变量系统
      (async () => {
        try {
          const setting = await getSettingWithDefault();
          const darkMode = setting?.darkMode;
          const prefersDark =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-color-scheme: dark)").matches;
          const isDark =
            darkMode === "dark" || (darkMode === "auto" && prefersDark);

          const vars = isDark ? DARK_THEME_VARS : LIGHT_THEME_VARS;
          Object.keys(vars).forEach((k) =>
            this.container.style.setProperty(k, vars[k])
          );
        } catch (err) {
          logger.info("failed to apply subtitle list theme vars", err);
        }
      })();
    }

    this._syncContainerHeightToPlayer();
    this._observePlayerSize();
  }

  _getPlayerElement() {
    return this.videoEl?.closest(".html5-video-player") || this.videoEl;
  }

  _syncContainerHeightToPlayer() {
    // 收起來時不用跟著播放器調整高度，show() 會再對齊一次
    if (!this.container || this._hidden) return;

    const player = this._getPlayerElement();
    const playerHeight = player?.getBoundingClientRect?.().height;
    if (!Number.isFinite(playerHeight) || playerHeight <= 0) return;

    const height = `${Math.round(playerHeight)}px`;
    this.container.style.height = height;
    this.container.style.maxHeight = height;
    // 縮放視窗、換劇院模式時，清單變高變矮，句子折成幾行也可能不一樣
    this._relayout();
  }

  _observePlayerSize() {
    const player = this._getPlayerElement();
    if (!player || this._playerSizeListenerAttached) return;

    window.addEventListener("resize", this.handleWindowResize);
    this._playerSizeListenerAttached = true;
    if (typeof ResizeObserver !== "function") return;

    this._playerResizeObserver = new ResizeObserver(() => {
      this._syncContainerHeightToPlayer();
    });
    this._playerResizeObserver.observe(player);
  }

  /**
   * 绘制骨架、关闭按钮以及 Tab 切换卡
   */
  _renderTabsAndStructure() {
    // 1. 创建头部 Tab 区域
    const tabHeader = document.createElement("div");
    tabHeader.style.cssText = `display: flex; border-bottom: 1px solid var(--kt-divider); padding: 0 16px; flex-shrink: 0;`;

    const subtitleTab = document.createElement("button");
    this.subtitleTabEl = subtitleTab;
    this._updateSubtitleTabLabel();
    const vocabularyTab = document.createElement("button");
    vocabularyTab.textContent = this._t("vocabulary_book", "生词本");

    // 动态控制 Tab 激活态与未激活态 CSS 的映射函数
    const styleTab = (tab, isActive) => {
      tab.style.cssText = `padding: 12px 16px; cursor: pointer; border: none; background: transparent; font-size: 15px; font-weight: ${isActive ? "600" : "500"}; color: ${isActive ? "var(--kt-primary)" : "var(--kt-text)"}; border-bottom: 2px solid ${isActive ? "var(--kt-primary)" : "transparent"}; margin-bottom: -1px;`; // 不寫 outline:none，保留瀏覽器的鍵盤焦點環
    };

    // 关闭侧边列表栏的“×”小按钮
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "×"; // 直接使用纯文本的“×”号，不再需要 HTML 转义
    closeBtn.title = this._t("close", "Close");
    closeBtn.style.cssText = `
      margin-left: auto; 
      background: transparent; 
      border: none; 
      color: var(--kt-subtext); 
      font-size: 22px; 
      line-height: 1;
      cursor: pointer; 
      padding: 0 8px;
      display: flex;
      align-items: center;
      transition: color 0.2s;
    `;

    closeBtn.addEventListener("click", () => {
      // 只是收起來，不卸載：之後可以從播放器上的 Cocogo 選單再打開，生詞也還在
      this.hide();
      this.onClose?.();
    });

    closeBtn.addEventListener(
      "mouseenter",
      () => (closeBtn.style.color = "var(--kt-text)")
    );
    closeBtn.addEventListener(
      "mouseleave",
      () => (closeBtn.style.color = "var(--kt-subtext)")
    );

    // Tab 内容主容器 (控制 overflow 局部滚动，规避页面全局滚动条抖动)
    const tabContentContainer = document.createElement("div");
    tabContentContainer.style.cssText = `overflow: hidden; flex-grow: 1; display: flex; flex-direction: column; height: calc(100% - 40px);`;

    // ----------------------------------------------------
    // [Tab 1]: 字幕列表面板
    // ----------------------------------------------------
    this.subtitleListEl = document.createElement("div");
    this.subtitleListEl.id = "kiss-youtube-subtitle-list";
    this.subtitleListEl.style.cssText = `display: flex; flex-direction: column; height: 100%; overflow: hidden;`;

    // 原本這裡有「下載字幕（VTT）」與「下載源資料（JSON）」兩個按鈕：Chrome 線上應用程式商店
    // 可能把下載字幕視為協助下載受著作權保護的內容，2026-12 起拿掉，只保留雙語字幕的顯示

    // 字幕滚动视口容器
    this.subtitleScrollContainer = document.createElement("div");
    // overflow-anchor: none：捲動位置都由這裡算，不讓瀏覽器在列高改變時自己補，才分得出是不是使用者捲的
    this.subtitleScrollContainer.style.cssText = `overflow-y: auto; overflow-anchor: none; flex: 1; padding: 0 16px; position: relative;`;
    this.subtitleScrollContainer.addEventListener(
      "scroll",
      this.handleSubtitleScroll,
      { passive: true }
    );

    const subUl = document.createElement("ul");
    subUl.style.cssText = `list-style-type: none; padding: 0; margin: 0; position: relative;`;
    subUl.addEventListener("keydown", this.handleItemKeyDown);
    subUl.addEventListener("keyup", this.handleItemKeyUp);
    subUl.addEventListener("focusin", this.handleItemFocusIn);
    subUl.addEventListener("focusout", this.handleItemFocusOut);
    this.subtitleListUl = subUl;

    this.subtitleScrollContainer.appendChild(subUl);
    this.subtitleListEl.appendChild(this.subtitleScrollContainer);

    // ----------------------------------------------------
    // [Tab 2]: 生词本面板
    // ----------------------------------------------------
    this.vocabularyListEl = document.createElement("div");
    this.vocabularyListEl.id = "kiss-youtube-vocabulary-list";
    this.vocabularyListEl.style.cssText = `display: none; flex-direction: column; height: 100%; overflow: hidden;`;

    // Tab 点击事件联动
    subtitleTab.addEventListener("click", () => {
      this.activeTab = "subtitles";
      styleTab(subtitleTab, true);
      styleTab(vocabularyTab, false);
      this.subtitleListEl.style.display = "flex";
      this.vocabularyListEl.style.display = "none";
      // 优先处理隐藏期间记录的跳转目标；没有待滚动目标时，再按当前 scrollTop 正常刷新虚拟窗口。
      if (!this._scrollPendingSubtitleTabIndex()) {
        this._scheduleVirtualRender(true);
      }
    });
    vocabularyTab.addEventListener("click", () => {
      this.activeTab = "vocabulary";
      styleTab(subtitleTab, false);
      styleTab(vocabularyTab, true);
      this.subtitleListEl.style.display = "none";
      this.vocabularyListEl.style.display = "flex";
      // 点击切换时，若是生词被标记为 Dirty (未绘制最新变动)，在此统一重绘
      if (this._vocabularyDirty) {
        this._renderVocabulary();
        this._vocabularyDirty = false;
      }
    });

    // 缺省激活字幕 Tab
    styleTab(subtitleTab, true);
    styleTab(vocabularyTab, false);

    tabHeader.append(subtitleTab, vocabularyTab, closeBtn);
    tabContentContainer.append(this.subtitleListEl, this.vocabularyListEl);
    this.container.append(tabHeader, tabContentContainer);
  }

  /**
   * 绘制单行字幕条目并绑定点击跳转进度事件
   *
   * @param {object} sub - 格式化后的字幕条目
   * @param {number} index - 在数组中的序号
   * @returns {HTMLLIElement} 挂载的字幕行 DOM 节点
   */
  _createSubtitleListItem(sub, index) {
    const li = document.createElement("li");
    li.id = `kiss-youtube-item-${index}`;
    li.className = "kiss-youtube-item";
    li.dataset.index = index;
    li.dataset.time = sub.start;
    // 虛擬清單：每一列照偏移表擺（top 由 _syncSubtitleItems 給）
    li.style.cssText = `position: absolute; left: 0; right: 0; contain: layout paint style; padding: 12px 16px; border-bottom: 1px solid var(--kt-divider); transition: opacity 0.2s ease; opacity: 0.6; border-radius: 6px; margin-bottom: 4px; display: flex; align-items: flex-start; cursor: pointer;`;
    li._subtitle = sub;
    li._text = sub.text;
    li.addEventListener("mousedown", (event) =>
      this._handleItemMouseDown(event)
    );
    li.addEventListener("click", (event) => this._handleItemClick(event, li));

    // 時間標籤：真的按鈕，鍵盤也按得到。整列都可以點，這顆只是讓鍵盤與螢幕閱讀器有東西可以停
    const timeButton = document.createElement("button");
    timeButton.type = "button";
    timeButton.className = "kiss-youtube-time";
    timeButton.tabIndex = -1; // 整張清單只留一個 Tab 停留點，見 _syncTabStop
    timeButton.textContent = this.millisToMinutesAndSeconds(sub.start);
    timeButton.style.cssText = `color: var(--kt-primary); font-family: inherit; font-weight: 600; margin: 0 10px 0 0; font-size: 12px; background: var(--kt-time-bg); border: 0; padding: 2px 6px; border-radius: 4px; flex-shrink: 0; line-height: 20px; cursor: pointer;`;
    // 用滑鼠按不拿焦點：焦點留在上面的話，接下來按空白鍵想暫停會變成又跳回這一句
    timeButton.addEventListener("mousedown", (event) => event.preventDefault());
    timeButton.addEventListener("click", (event) => {
      event.stopPropagation();
      // 連點兩下的第二下：第一下已經把清單捲過去，滑鼠下面換成別句了
      if (event.detail > 1) return;
      this._cancelItemJump?.();
      this.jumpToTime(sub.start, index);
      // 用鍵盤選好一句了：清單接著跟著影片走
      this._keyboardInside = false;
    });

    const textContainer = document.createElement("div");
    textContainer.style.cssText = `flex-grow: 1;`;

    // 字幕原文
    const textSpan = document.createElement("div");
    textSpan.id = `kiss-youtube-text-${index}`;
    textSpan.className = "kiss-youtube-original";
    // 停在時間標籤上時，螢幕閱讀器接著念出是哪一句
    timeButton.setAttribute("aria-describedby", textSpan.id);
    textSpan.style.cssText = `color: var(--kt-text); font-size: 14px; line-height: 1.6; margin-bottom: 4px;`;
    if (this.enableHoverLookup) {
      textSpan.innerHTML = trustedTypesHelper.createHTML(
        wrapWordsWithSpans(sub.text || "")
      );
    } else {
      textSpan.textContent = sub.text || "";
    }

    // 字幕譯文：台灣使用者最需要讀的是這一行，所以跟原文一樣大、用主文字色，不再斜體
    // （中文沒有斜體字形，瀏覽器只會硬把字壓斜）。翻譯回來前先隱藏。
    const translationEl = document.createElement("div");
    translationEl.className = "kiss-youtube-translation";
    // cssText 會整個覆寫行內樣式，所以必須先設 cssText 再設 display，否則隱藏會失效
    translationEl.style.cssText = `color: var(--kt-text); font-size: 14px; line-height: 1.6; font-style: normal; min-height: 18px;`;
    this._renderTranslationState(translationEl, sub);

    // 滑鼠移到、鍵盤停到的那一句變亮
    const brighten = () => {
      li.style.opacity = 1;
    };
    const dim = () => {
      if (!li.classList.contains("active-subtitle")) li.style.opacity = 0.6;
    };
    li.addEventListener("mouseenter", brighten);
    li.addEventListener("focusin", brighten);
    li.addEventListener("mouseleave", dim);
    li.addEventListener("focusout", dim);

    textContainer.appendChild(textSpan);
    textContainer.appendChild(translationEl);
    li.appendChild(timeButton);
    li.appendChild(textContainer);
    li._timeButton = timeButton;
    // 缓存译文节点引用，增量更新当前可见行时避免每次 querySelector。
    li._translationEl = translationEl;
    // 整列當成一塊：查了字再往下看這一句的譯文，說明還開著
    this._wordTooltipController?.attachSpanListeners(li, () => sub.start);

    return li;
  }

  // ----------------------------------------------------
  // 點句子跳過去、鍵盤操作
  // ----------------------------------------------------

  /** 現在有沒有選取的文字；給了 root 就只看選在它裡面的。 */
  _hasSelectedText(root = null) {
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed) return false;
    return !root || root.contains(selection.anchorNode);
  }

  _handleItemMouseDown(event) {
    this._cancelItemJump?.();
    this._itemPress = {
      x: event.clientX,
      y: event.clientY,
      // 瀏覽器在按下去的那一刻就清掉選取，等到 click 已經看不出來了：這一下只是取消選取
      hadSelection: this._hasSelectedText(this.subtitleListUl),
    };
  }

  /**
   * 點了一句：跳到那一句。在選字（拖曳、連點兩下、清單裡已經有選取的文字）就不跳。
   */
  _handleItemClick(event, li) {
    const press = this._itemPress;
    this._itemPress = null;
    const moved = press
      ? Math.hypot(event.clientX - press.x, event.clientY - press.y)
      : 0;
    if (
      event.detail > 1 ||
      moved > ITEM_CLICK_TOLERANCE_PX ||
      press?.hadSelection ||
      this._hasSelectedText()
    )
      return;

    // 點的是單字時：跳過去，不查字
    this._wordTooltipController?.clearHoverState();
    // 等的這段時間先換底色，看得出來按到了
    li.style.backgroundColor = "var(--kt-active-bg)";
    const timer = setTimeout(() => {
      this._cancelItemJump();
      this.jumpToTime(li._subtitle.start, Number(li.dataset.index));
    }, ITEM_JUMP_DELAY_MS);
    this._cancelItemJump = () => {
      clearTimeout(timer);
      li.style.backgroundColor = "";
      this._cancelItemJump = null;
    };
  }

  /** 這個元素是哪一句的時間標籤；不是時間標籤就回傳 -1。 */
  _indexOfTimeButton(element) {
    if (!element?.classList?.contains("kiss-youtube-time")) return -1;
    if (!this.subtitleListUl?.contains(element)) return -1;
    return Number(element.parentElement.dataset.index);
  }

  /** 把鍵盤焦點移到某一句的時間標籤；還沒畫出來的先捲過去。 */
  _focusTimeButton(index) {
    if (!this.bilingualSubtitles[index]) return;
    if (!this._cachedSubtitleItems[index]) {
      this.subtitleScrollContainer.scrollTop = this._virtualOffsets[index];
      this._renderVirtualSubtitles();
    }
    // 不在可見範圍時，瀏覽器會自己把它捲進來
    this._cachedSubtitleItems[index]?._timeButton.focus();
    this._syncTabStop();
  }

  /**
   * 整張清單只留一個 Tab 停留點：鍵盤正停著的那一句，沒有就是正在播的那一句，
   * 再沒有就是可見範圍的第一句。幾百句都放進 Tab 順序的話，走不到清單下面的推薦影片。
   */
  _syncTabStop() {
    // 清單還沒建立過（一開始就收起來）時也會標示目前那一句
    if (!this.subtitleScrollContainer) return;
    const items = this._cachedSubtitleItems;
    const stop = [
      this._indexOfTimeButton(document.activeElement),
      this._lastActiveIndex,
      this._findIndexByOffset(this.subtitleScrollContainer.scrollTop),
    ].find((index) => items[index]);
    items.forEach((li, index) => {
      li._timeButton.tabIndex = index === stop ? 0 : -1;
    });
  }

  /**
   * 依這一句的狀態更新譯文那一行：有譯文就顯示；翻譯失敗時顯示淡色的說明
   * （說明只畫在畫面上，不寫進 sub.translation）；還沒翻好就先隱藏。
   *
   * @param {HTMLElement} translationEl 譯文那一行的節點
   * @param {object} sub 字幕條目
   */
  _renderTranslationState(translationEl, sub) {
    const failed = !sub.translation && sub._translateFailed === true;
    const text =
      sub.translation ||
      (failed ? this._t("subtitle_translate_failed", "") : "");
    // 一樣就不動：重畫時留著的列也會走到這裡，換掉文字節點會讓選到一半的譯文不見
    if (translationEl.textContent !== text) translationEl.textContent = text;
    translationEl.style.display = text ? "block" : "none";
    translationEl.style.opacity = failed ? "0.6" : "";
  }

  /**
   * 差异增量更新字幕列表：
   * 针对流式加载或 AI 后续批次翻译返回的数据块进行增量更新。
   * 虚拟列表不再直接追加 DOM；这里重置高度/偏移缓存并强制重绘当前窗口，
   * 让新增字幕和翻译后的高度变化统一通过虚拟渲染流程处理，避开低效的全量 DOM 清理重建。
   */
  updateBilingualSubtitles() {
    if (!this.subtitleListEl) return;

    this._resetVirtualMetrics({ preserveHeights: true });
    this._relayout();
    // 句子增減之後索引會變，暫停中也要重新標示。清單還對準著的話跟著移過去，使用者捲走了就不動
    this._followVideo({ force: true, scroll: this._centeredIndex !== -1 });
  }

  /**
   * 增量局部定向更新某一行字幕的译文内容：
   * 利用二分检索算法 (O(log N)) 在有序的字幕缓存数组中快速定位匹配目标时间轴的 DOM 节点，
   * 随后定向修改译文 textContent 并显示。由于无需重画周边节点，性能极佳。
   *
   * @param {object} subtitleUpdate - 含有 { start, translation, failed } 的更新分片数据；
   *   failed 為 true 表示這一句翻譯失敗（translation 是空的）
   */
  updateSingleSubtitle(subtitleUpdate) {
    if (!this.subtitleListEl) return;

    const { start, translation, failed = false } = subtitleUpdate;
    // 对有序的双语字幕数组进行二分精确匹配
    const targetIndex = this._findSubtitleIndexByStart(start);

    if (targetIndex === -1) return;

    // 修改本地缓存数据
    const sub = this.bilingualSubtitles[targetIndex];
    sub.translation = translation;
    sub._translateFailed = failed === true;

    // 获取缓存的 li 节点引用进行局部修改，只更新当前可见行；不可见字幕稍后会根据数据源重新渲染。
    const item = this._cachedSubtitleItems[targetIndex];
    if (item) {
      const translationEl =
        item._translationEl || item.querySelector(".kiss-youtube-translation");
      if (translationEl) {
        this._renderTranslationState(translationEl, sub);
        // 译文展示状态会改变行高，调度一次强制渲染以便重新测量可见行。
        this._scheduleVirtualRender(true);
      }
    }
  }

  /**
   * 根据字幕开始时间定位字幕索引。
   * 翻译更新事件只携带 start 时间；字幕数组按 start 升序排列，因此这里用二分查找避免线性扫描。
   * @param {number} start 字幕开始时间（毫秒）
   * @returns {number} 匹配的字幕索引，未找到返回 -1
   */
  _findSubtitleIndexByStart(start) {
    let left = 0;
    let right = this.bilingualSubtitles.length - 1;

    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const sub = this.bilingualSubtitles[mid];
      if (sub.start === start) return mid;
      if (sub.start > start) right = mid - 1;
      else left = mid + 1;
    }

    return -1;
  }

  // ==================================================================================
  // 生词本渲染与多格式导出逻辑
  // ==================================================================================

  /**
   * 渲染并构建生词本操作工具栏及生词列表容器
   */
  _renderVocabulary() {
    if (!this.vocabularyListEl) return;

    this.vocabularyListEl.replaceChildren();
    // 导出文件操作按钮区 (导出 JSON, CSV, MD 等)
    const exportContainer = this._createExportContainer();
    // 单词卡片滚动列表容器
    const vocabListContainer = this._createVocabListContainer();

    this.vocabularyListEl.appendChild(exportContainer);
    this.vocabularyListEl.appendChild(vocabListContainer);
  }

  /**
   * 绘制生词导出工具栏
   */
  _createExportContainer() {
    const exportContainer = document.createElement("div");
    exportContainer.style.cssText = `padding: 10px 16px; border-bottom: 1px solid var(--kt-divider); display: flex; justify-content: center; flex-shrink: 0; gap: 8px;`;

    // 如果生词本不为空，显示格式导出按钮
    if (this.vocabulary.length > 0) {
      const exportLabel = this._t("export", "匯出");
      const createBtn = (text, handler) => {
        const btn = document.createElement("button");
        btn.textContent = text;
        // 與下載按鈕共用主題變數，深色模式不會變成亮青底配白字
        btn.style.cssText = `padding: 6px 12px; background: var(--kt-btn-bg); color: var(--kt-btn-color); border: var(--kt-btn-border); border-radius: 4px; cursor: pointer; font-size: 12px;`;
        if (handler) btn.addEventListener("click", handler.bind(this));
        return btn;
      };

      exportContainer.appendChild(
        createBtn(`${exportLabel} JSON`, this.exportVocabularyAsJson)
      );
      exportContainer.appendChild(
        createBtn(`${exportLabel} CSV`, this.exportVocabularyAsCsv)
      );
      exportContainer.appendChild(
        createBtn(`${exportLabel} TXT`, this.exportVocabularyAsTxt)
      );
      exportContainer.appendChild(
        createBtn(`${exportLabel} MD`, this.exportVocabularyAsMd)
      );
    } else {
      // 提示暂无生词
      const emptyTip = document.createElement("span");
      emptyTip.textContent = this._t(
        "subtitle_vocab_empty",
        "還沒有生詞，可以從字幕加入"
      );
      emptyTip.style.color = "var(--kt-subtext)";
      emptyTip.style.fontSize = "12px";
      exportContainer.appendChild(emptyTip);
    }
    return exportContainer;
  }

  /**
   * 创建生词列表独立滚动容器
   */
  _createVocabListContainer() {
    const container = document.createElement("div");
    container.style.cssText = `overflow-y: auto; overflow-x: hidden; flex: 1; padding: 0 16px; min-height: 0;`;

    const list = document.createElement("div");
    list.style.cssText = `display: flex; flex-direction: column; gap: 16px; padding: 16px 0; width: 100%;`;

    this.vocabulary.forEach((item) => {
      const itemEl = this._createVocabItemElement(item);
      list.appendChild(itemEl);
    });

    container.appendChild(list);
    return container;
  }

  /**
   * 创建单个生词条目的卡片面板
   */
  _createVocabItemElement(item) {
    const vocabItem = document.createElement("div");
    vocabItem.style.cssText = `border-bottom: 1px solid var(--kt-divider); word-wrap: break-word; word-break: break-word;`;

    // 1. 单词与音标以及回放快捷跳转行
    const wordLine = document.createElement("div");
    wordLine.style.cssText = `display: flex; align-items: center; gap: 10px; margin-bottom: 8px; flex-wrap: wrap;`;

    const wordEl = document.createElement("div");
    wordEl.textContent = item.word;
    wordEl.style.cssText = `color: var(--kt-text); font-weight: bold; font-size: 16px;`;
    wordLine.appendChild(wordEl);

    if (item.phonetic) {
      const phEl = document.createElement("div");
      const cleanPhonetic = item.phonetic;
      phEl.textContent = `[${cleanPhonetic}]`;
      phEl.style.cssText = `color: var(--kt-subtext); font-style: italic; font-size: 14px;`;
      wordLine.appendChild(phEl);
    }

    if (item.timestamp) {
      // 记录了添加该生词时对应的视频时间戳，支持点击跳转至该处重听，方便磨耳朵记词
      const tsBtn = document.createElement("button");
      tsBtn.textContent = `${this.millisToMinutesAndSeconds(item.timestamp)}`;
      tsBtn.style.cssText = `color: var(--kt-primary); background: none; border: none; padding: 0 4px; font-size: 14px; cursor: pointer;`;
      tsBtn.addEventListener("click", () => this.jumpToTime(item.timestamp));
      wordLine.appendChild(tsBtn);
    }
    vocabItem.appendChild(wordLine);

    // 2. 词典中文释义
    if (item.definition) {
      const defEl = document.createElement("div");
      defEl.textContent = item.definition;
      defEl.style.cssText = `color: var(--kt-text); margin: 8px 0; font-size: 14px; line-height: 1.4;`;
      vocabItem.appendChild(defEl);
    }

    // 3. 例句展示
    if (item.examples && item.examples.length > 0) {
      const exContainer = document.createElement("div");
      exContainer.style.cssText = `color: var(--kt-subtext); font-size: 13px; line-height: 1.4;`;
      item.examples.forEach((ex) => {
        const exItem = document.createElement("div");
        exItem.style.marginBottom = "8px";
        const eng = document.createElement("div");
        eng.textContent = ex.eng;
        exItem.appendChild(eng);
        if (ex.chs) {
          const chs = document.createElement("div");
          chs.textContent = ex.chs;
          chs.style.cssText = `color: var(--kt-subtext);`; // 中文沒有斜體字形，不用斜體
          exItem.appendChild(chs);
        }
        exContainer.appendChild(exItem);
      });
      vocabItem.appendChild(exContainer);
    }

    return vocabItem;
  }

  // ----------------------------------------------------
  // 生词本数据导出实现
  // ----------------------------------------------------

  // 导出为结构化 JSON 格式
  exportVocabularyAsJson() {
    if (this.vocabulary.length === 0) return;
    const videoId = this._getYouTubeVideoId();

    const processedVocabulary = this.vocabulary.map((item) => {
      const newItem = { ...item };
      // 导出前对音标进行格式标准化（统一包裹方括号）
      if (item.phonetic) {
        const cleanPhonetic = item.phonetic;
        newItem.phonetic = cleanPhonetic ? `[${cleanPhonetic}]` : "";
      }
      return newItem;
    });

    const exportData = {
      videoInfo: {
        title: this._getYouTubeVideoTitle(),
        url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : "",
        exportTime: new Date().toISOString(),
      },
      vocabulary: processedVocabulary,
    };

    this._downloadFile(
      JSON.stringify(exportData, null, 2),
      "application/json",
      "json"
    );
  }

  // 导出为 CSV 表格数据格式
  exportVocabularyAsCsv() {
    if (this.vocabulary.length === 0) return;
    const videoId = this._getYouTubeVideoId();
    const header =
      "Word,Phonetic,Definition,Example1,Translation1,Example2,Translation2,Video Link";

    const rows = this.vocabulary.map((item) => {
      const escapeCSVField = (field) => {
        if (!field) return '""';
        // 对双引号进行转义，确保 CSV 规范解析
        return `"${field.toString().replace(/"/g, '""')}"`;
      };

      const cleanPhonetic = item.phonetic;
      const phonetic = cleanPhonetic ? `[${cleanPhonetic}]` : "";
      const ex1 = item.examples?.[0];
      const ex2 = item.examples?.[1];

      let videoLink = "";
      if (item.timestamp && videoId) {
        // 拼接带秒数参数 (t=xx) 的 YouTube 回放进度链接
        videoLink = `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(item.timestamp / 1000)}s`;
      }

      return [
        item.word,
        phonetic,
        item.definition,
        ex1?.eng || "",
        ex1?.chs || "",
        ex2?.eng || "",
        ex2?.chs || "",
        videoLink,
      ]
        .map(escapeCSVField)
        .join(",");
    });

    // 关键修正：在 CSV 文本头部硬性追加 UTF-8 BOM 字符 "\uFEFF"，
    // 使得导出的中文 CSV 文件在 Windows 版 Microsoft Excel 双击直接打开时能够被正确识别编码，彻底告别乱码。
    const csvContent = [
      `"${this._getYouTubeVideoTitle()}",,,,,,,`,
      `"${videoId ? `https://www.youtube.com/watch?v=${videoId}` : exportLabels(this.i18n).title.replace(/"/g, '""')}",,,,,,,`,
      `,,,,,,,,`,
      header,
      ...rows,
    ].join("\n");

    this._downloadFile("\uFEFF" + csvContent, "text/csv;charset=utf-8;", "csv");
  }

  // 导出为 Plain Text 纯文本排版格式
  exportVocabularyAsTxt() {
    if (this.vocabulary.length === 0) return;
    const videoId = this._getYouTubeVideoId();
    const lines = [];
    // 標題與欄位名稱跟著介面語言（原本固定簡體中文）
    const uiLang = this.uiLang;
    const labels = exportLabels(this.i18n);
    const line = (label, value) => exportLine(label, value, uiLang);

    lines.push(labels.title);
    lines.push(line(labels.videoTitle, this._getYouTubeVideoTitle()));
    if (videoId)
      lines.push(
        line(labels.videoLink, `https://www.youtube.com/watch?v=${videoId}`)
      );
    lines.push(line(labels.time, formatExportTime(uiLang)));
    lines.push("");

    this.vocabulary.forEach((item, index) => {
      lines.push(`${index + 1}. ${item.word}`);
      const cleanPhonetic = item.phonetic;
      if (cleanPhonetic)
        lines.push(`   ${line(labels.phonetic, `[${cleanPhonetic}]`)}`);
      if (item.definition)
        lines.push(`   ${line(labels.definition, item.definition)}`);

      if (item.examples && item.examples.length > 0) {
        lines.push(`   ${labels.examples}${exportColon(uiLang)}`);
        item.examples.slice(0, 2).forEach((ex, i) => {
          lines.push(`   ${i + 1}. ${ex.eng}`);
          if (ex.chs) lines.push(`      ${ex.chs}`);
        });
      }
      if (item.timestamp && videoId) {
        lines.push(
          `   ${line(labels.videoLink, `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(item.timestamp / 1000)}s`)}`
        );
      }
      lines.push("");
    });

    this._downloadFile(lines.join("\n"), "text/plain;charset=utf-8;", "txt");
  }

  // 导出为美观的 Markdown 格式文档
  exportVocabularyAsMd() {
    if (this.vocabulary.length === 0) return;
    const videoId = this._getYouTubeVideoId();
    const videoLink = videoId
      ? `https://www.youtube.com/watch?v=${videoId}`
      : "";

    const uiLang = this.uiLang;
    const labels = exportLabels(this.i18n);
    const colon = exportColon(uiLang);
    const lines = [];
    lines.push(`# ${labels.title}`);
    lines.push(
      `**${labels.videoTitle}${colon}** ${this._getYouTubeVideoTitle()}`
    );
    if (videoLink)
      lines.push(
        `**${labels.videoLink}${colon}** [${videoLink}](${videoLink})`
      );
    lines.push(`**${labels.time}${colon}** ${formatExportTime(uiLang)}`);
    lines.push("");

    this.vocabulary.forEach((item, index) => {
      lines.push(`${index + 1}. **${item.word}**`);
      const cleanPhonetic = item.phonetic;
      if (cleanPhonetic)
        lines.push(`   *${labels.phonetic}${colon}* [${cleanPhonetic}]`);
      if (item.definition)
        lines.push(`   *${labels.definition}${colon}* ${item.definition}`);

      if (item.examples && item.examples.length > 0) {
        lines.push(`   *${labels.examples}${colon}*`);
        item.examples.slice(0, 2).forEach((ex, i) => {
          lines.push(`   ${i + 1}. ${ex.eng}`);
          if (ex.chs) lines.push(`      ${ex.chs}`);
        });
      }
      if (item.timestamp && videoId) {
        const link = `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(item.timestamp / 1000)}s`;
        lines.push(
          `   *${labels.videoLink}${colon}* [${labels.jumpToTime}](${link})`
        );
      }
      lines.push("");
    });

    this._downloadFile(lines.join("\n"), "text/markdown;charset=utf-8;", "md");
  }

  // ==================================================================================
  // 字幕同步滚动核心算法
  // ==================================================================================

  /**
   * 绑定各种控制自动滚屏的交互监听器
   */
  setupEventListeners() {
    if (!this.container || !this.videoEl) return;
    if (this._eventListenersAttached) return;

    // 鼠标悬浮于侧边字幕面板时停止自动随视频播放滚动（只换标示），方便用户进行鼠标选词或手动滑动浏览，鼠标移出时恢复自动滚动，提升用户体验。
    // 清單自己跑到沒有動的滑鼠底下不算：從右邊點一部推薦影片，新影片的清單就出現在滑鼠停著的地方。
    // 聽 mouse 事件，不聽 pointer 事件：手指點一下之後算停在清單上，和以前一樣
    this._containerHover = watchRealHover(this.container, {
      onEnter: this.handleContainerMouseEnter,
      onLeave: this.handleContainerMouseLeave,
      type: "mouse",
    });
    this.container.addEventListener("wheel", this.handleContainerWheel, {
      passive: true,
    });

    // 视频事件联动：视频结束或暂停时停止定时器，视频开始播放时开启同步定时器
    this.videoEl.addEventListener("ended", this.handleVideoEnded);
    this.videoEl.addEventListener("pause", this.handleVideoPause);
    this.videoEl.addEventListener("play", this.handleVideoPlay);
    this.videoEl.addEventListener("seeking", this.handleVideoSeek);
    this.videoEl.addEventListener("seeked", this.handleVideoSeek);
    this._eventListenersAttached = true;
  }

  /**
   * 解绑当前实例挂载的所有 DOM / video 事件。
   * 与 setupEventListeners 中的具名 handler 一一对应，确保切换视频或销毁侧栏时不会重复监听。
   */
  _removeEventListeners() {
    if (this.subtitleScrollContainer) {
      this.subtitleScrollContainer.removeEventListener(
        "scroll",
        this.handleSubtitleScroll
      );
    }

    this._containerHover?.stop();
    this._containerHover = null;
    this.container?.removeEventListener("wheel", this.handleContainerWheel);

    if (this.videoEl) {
      this.videoEl.removeEventListener("ended", this.handleVideoEnded);
      this.videoEl.removeEventListener("pause", this.handleVideoPause);
      this.videoEl.removeEventListener("play", this.handleVideoPlay);
      this.videoEl.removeEventListener("seeking", this.handleVideoSeek);
      this.videoEl.removeEventListener("seeked", this.handleVideoSeek);
    }

    this._eventListenersAttached = false;
  }

  /**
   * 启动以 200ms 为精度的自动同步滚动定时轮询。
   */
  turnOnAutoSub() {
    this.turnOffAutoSub();
    // 清單收起來時不用輪詢播放位置（影片開始播放、滑鼠移出面板都會呼叫到這裡）
    if (this._hidden || this._destroyed) return;
    if (this.videoEl.paused) return; // 暂停状态无需轮询

    this.loopAutoScroll = setInterval(() => this._followVideo(), 200);
  }

  /**
   * 標示影片現在播到的那一句，並把它捲到清單中間（使用者正在看清單時只換標示）。
   *
   * @param {object} [options]
   * @param {boolean} [options.force=false] 同一句也再做一次（跳到別的時間時，清單可能已經被捲走）
   * @param {boolean} [options.scroll=true] 要不要捲動
   */
  _followVideo({ force = false, scroll = true } = {}) {
    if (this._hidden || this._destroyed || !this.videoEl) return;
    if (this.bilingualSubtitles.length === 0) return;
    // 插播廣告時影片的時間是廣告的；剛換來源、還沒載入時是 0，廣告的標記可能晚一點才加上
    if (this._isAdShowing() || this.videoEl.readyState === 0) return;

    // 利用 O(log N) 二分法算出当前播放时间处于哪一条字幕行。
    // 多加 1 毫秒：跳到一句的開頭時，秒換算成毫秒可能少一點點，會算成上一句
    const index = this._binarySearchSubtitle(
      this.videoEl.currentTime * 1000 + 1
    );
    // 缓存对比：若当前行索引并未发生变动，直接返回，避免无谓的 DOM 改写与滚动行为
    if (!force && index === this._lastActiveIndex) return;

    const browsing = this._isBrowsing();
    this._setActiveSubtitle(index, scroll && !browsing);
    if (browsing && index !== this._centeredIndex) this._centerSkipped = true;
  }

  /** 使用者正在看清單：滑鼠停在上面、在清單單字的說明裡，或正在用上下鍵換句。 */
  _isBrowsing() {
    // 切到生詞本時看不到字幕，不算；切回來要直接在正在播的那一句
    if (this.activeTab !== "subtitles") return false;
    return (
      this._pointerInside ||
      this._keyboardInside ||
      this._wordTooltipController?.isOpen === true
    );
  }

  /** 使用者看完清單了：看的時候換過句的話，捲到現在這一句。 */
  _resumeFollowing() {
    if (this._hidden || this._destroyed) return;
    if (this._centerSkipped && !this._isBrowsing())
      this._scrollIndexIntoView(Math.max(0, this._lastActiveIndex));
  }

  _isAdShowing() {
    return Boolean(this._getPlayerElement()?.classList?.contains("ad-showing"));
  }

  /**
   * 更新当前高亮字幕索引，并按需将目标行滚动到可见区域中间。
   * 虚拟列表中目标 DOM 可能尚未渲染，因此滚动使用偏移缓存而不是直接依赖 DOM 节点。
   * @param {number} index 需要高亮的字幕索引
   * @param {boolean} shouldScroll 是否同步滚动到目标行
   */
  _setActiveSubtitle(index, shouldScroll = false) {
    const previousIndex = this._lastActiveIndex;
    this._lastActiveIndex = index;

    this._updateSubtitleItemActive(previousIndex, false);
    this._updateSubtitleItemActive(index, true);
    this._syncTabStop();

    // 還沒到第一句（-1）就回到最上面
    if (shouldScroll) this._scrollIndexIntoView(Math.max(0, index));
  }

  /**
   * 更新某个可见字幕 DOM 的高亮状态。
   * 离屏行没有对应 DOM，稍后进入虚拟窗口时会在 _renderVirtualSubtitles 中根据 _lastActiveIndex 恢复状态。
   * @param {number} index 字幕索引
   * @param {boolean} isActive 是否设置为高亮状态
   */
  _updateSubtitleItemActive(index, isActive) {
    if (index === -1) return;

    const item = this._cachedSubtitleItems[index];
    if (!item) return;

    item.style.opacity = isActive ? 1 : 0.6;
    item.classList.toggle("active-subtitle", isActive);
  }

  /**
   * 消费隐藏字幕 Tab 期间记录的待滚动目标。
   * @returns {boolean} 是否成功处理了待滚动目标；返回 false 时调用方可执行普通虚拟窗口刷新。
   */
  _scrollPendingSubtitleTabIndex() {
    const index = this._pendingSubtitleTabScrollIndex;
    if (index === -1 || !this._isSubtitleTabVisible()) return false;

    // 只有确认字幕 Tab 已经恢复布局后才消费 pending，避免刚切换时布局尚未完成导致目标索引丢失。
    this._pendingSubtitleTabScrollIndex = -1;
    this._scrollIndexIntoView(index);
    return true;
  }

  /**
   * 根据虚拟偏移缓存把指定字幕行滚动到容器中间。
   * 還沒畫過的列只有估計的高度，量到真正的高度後會再置中（見 _measureVisibleSubtitleItems）。
   * @param {number} index 目标字幕索引
   */
  _scrollIndexIntoView(index) {
    const container = this.subtitleScrollContainer;
    if (!container || index < 0 || index >= this.bilingualSubtitles.length) {
      return;
    }

    if (!this._isSubtitleTabVisible()) {
      // 外部消息或生词本时间戳可能在字幕 Tab 隐藏时触发跳转；
      // 此时保存目标行，等列表可见后再用真实容器高度计算居中位置。
      this._pendingSubtitleTabScrollIndex = index;
      return;
    }

    this._pendingSubtitleTabScrollIndex = -1;
    if (index === Math.max(0, this._lastActiveIndex))
      this._centerSkipped = false;

    const itemTop = this._virtualTopPadding + this._virtualOffsets[index];
    const itemHeight = this._virtualHeights[index] || this._estimatedItemHeight;
    const targetTop = itemTop - container.clientHeight / 2 + itemHeight / 2;

    container.scrollTop = Math.max(0, targetTop);
    this._centeredIndex = index;
    // 讀回來：超出範圍時瀏覽器會改成捲到底，小數也可能被修掉
    this._centeredScrollTop = container.scrollTop;
    this._scheduleVirtualRender(true);
  }

  /**
   * 二分查找：在有序的双语字幕数组中，以 O(log N) 复杂度快速搜寻时间点 timeMs 对应的字幕块
   */
  _binarySearchSubtitle(timeMs) {
    let left = 0;
    let right = this.bilingualSubtitles.length - 1;
    let bestMatch = -1;

    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const sub = this.bilingualSubtitles[mid];

      const isLastSubtitle = mid === this.bilingualSubtitles.length - 1;
      if (timeMs >= sub.start && (timeMs < sub.end || isLastSubtitle)) {
        return mid; // 精确匹配该时间范围
      } else if (timeMs < sub.start) {
        right = mid - 1;
      } else {
        left = mid + 1;
        bestMatch = mid; // 若没有精确包含在此区间内，将最接近的前一个字幕索引存入 bestMatch 作为缺省候选项
      }
    }
    return bestMatch;
  }

  // 关闭同步滚动定时器
  turnOffAutoSub() {
    if (this.loopAutoScroll) {
      clearInterval(this.loopAutoScroll);
      this.loopAutoScroll = null;
    }
  }

  // ==================================================================================
  // Helpers: 工具函数
  // ==================================================================================

  /**
   * 将字符串文本转换成 Blob 文件并唤起浏览器下载弹窗
   */
  _downloadFile(content, mimeType, extension) {
    const blob = new Blob([content], { type: mimeType });
    downloadBlobFile(
      blob,
      `kiss-vocabulary-${new Date().toISOString().slice(0, 10)}.${extension}`
    );
  }

  /**
   * 把时间戳（毫秒）换成时间标签：一小时内是 m:ss，满一小时是 h:mm:ss。
   * 秒數一律無條件捨去，跟 YouTube 進度列的顯示方式一致；
   * 以前用四捨五入，59.6 秒會變成「0:60」，超過一小時的影片也只會顯示「75:30」。
   */
  millisToMinutesAndSeconds(millis) {
    if (!Number.isFinite(millis)) return "0:00";
    const totalSeconds = Math.max(0, Math.floor(millis / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = String(totalSeconds % 60).padStart(2, "0");
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
      : `${minutes}:${seconds}`;
  }

  // 截取当前 YouTube 的 URL 获取当前播放视频的 ID
  _getYouTubeVideoId() {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      return urlParams.get("v");
    } catch (e) {
      return null;
    }
  }

  // 获取视频标题 DOM 中的文本内容
  _getYouTubeVideoTitle() {
    try {
      const titleElement = document.querySelector("h1 yt-formatted-string");
      return titleElement ? titleElement.textContent : "YouTube Video";
    } catch (e) {
      return "YouTube Video";
    }
  }
}
