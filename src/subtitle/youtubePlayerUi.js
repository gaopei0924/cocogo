import { APP_NAME } from "../config";
import { SUBTITLE_WINDOW_BG } from "../config/setting.js";
import DomManager from "../libs/domManager.js";
import { createLogoSVG } from "../libs/svg.js";
import { Menus } from "./Menus.js";
import { readYtCcState } from "./captionStatus.js";

/**
 * YouTube 播放器 UI 层。
 * 只负责按钮、菜单、通知气泡和原生字幕窗口的 DOM 操作，不处理字幕数据和翻译流程。
 */

export const VIDEO_SELECTOR = "#container video";
export const CONTROLS_SELECTOR = ".ytp-right-controls";
export const YT_CAPTION_SELECTOR = "#ytp-caption-window-container";
export const YT_AD_SELECTOR = ".video-ads";
export const YT_SUBTITLE_BUTTON_SELECTOR = "button.ytp-subtitles-button";

// 通知淡出的時間（毫秒）：淡出完才把字清掉
const NOTIFICATION_FADE_MS = 300;
// CC 按鈕的樣子變了之後等這麼久（毫秒）再重寫選單：播完廣告時，廣告的標記先拿掉、
// 圖示晚約 90 毫秒才恢復，馬上重寫會閃一下「這部影片沒有字幕」
const CC_STATE_SETTLE_MS = 300;

/**
 * 异步等待目标 DOM 元素挂载并执行回调。
 *
 * @param {string} selector CSS 选择器。
 * @param {function(HTMLElement): void} callback 找到元素后的回调函数。
 * @returns {void}
 */
export function waitForElement(selector, callback) {
  const element = document.querySelector(selector);
  if (element) {
    callback(element);
    return;
  }

  const observer = new MutationObserver((mutations, obs) => {
    const targetNode = document.querySelector(selector);
    if (targetNode) {
      obs.disconnect();
      callback(targetNode);
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });
}

/**
 * 管理 YouTube 播放器上的 Kiss Translator 按钮、菜单和通知。
 */
export class YouTubePlayerUi {
  #getSetting;
  #getMenuProps;
  #getVideoEl;
  #i18n;
  #toggleButton = null;
  #isMenuShow = false;
  #menuManager = null;
  #notificationEl = null;
  #notificationTimeout = null;
  #notificationClearTimeout = null;
  // 錯誤說明要顯示到這個時間點；在那之前，一般的進度通知不能把它蓋掉
  #errorNotificationUntil = 0;
  // 選單開著時留意 YouTube 的 CC 按鈕與廣告狀態（見 #watchCcState）
  #ccStateObserver = null;
  #ccStateTimer = null;

  /**
   * 创建播放器 UI 管理器。
   *
   * @param {object} param0 参数对象。
   * @param {Function} param0.getSetting 获取当前字幕设置的函数。
   * @param {Function} param0.getMenuProps 获取菜单 React props 的函数。
   * @param {Function} param0.getVideoEl 获取当前 video DOM 的函数。
   * @param {Function} [param0.i18n] 介面文字函式，用在按鈕給螢幕閱讀器唸的名稱。
   */
  constructor({ getSetting, getMenuProps, getVideoEl, i18n }) {
    this.#getSetting = getSetting;
    this.#getMenuProps = getMenuProps;
    this.#getVideoEl = getVideoEl;
    this.#i18n = i18n;
  }

  // 選單開著時，按在選單和按鈕以外的地方就收起來。
  // 按鈕自己不算外面：它的 click 會負責關，這裡再關一次會變成「關了又馬上打開」
  #onDocumentPointerDown = (event) => {
    const controls = this.#toggleButton?.closest(".kiss-subtitle-controls");
    if (controls) {
      const path = event.composedPath?.() || [];
      if (path.includes(controls) || controls.contains(event.target)) return;
    }
    this.#closeMenu();
  };

  // 選單開著時按 Esc 收起來。不攔下這個按鍵：YouTube 自己對 Esc 的處理照常進行
  #onDocumentKeyDown = (event) => {
    if (event.key === "Escape") this.#closeMenu();
  };

  /**
   * 打開字幕選單，並開始留意「按 Esc」與「按在選單外面」。
   *
   * @returns {void}
   */
  #openMenu() {
    if (this.#isMenuShow || !this.#menuManager) return;
    this.#isMenuShow = true;
    this.#toggleButton?.replaceChildren(createLogoSVG({ isSelected: true }));
    this.#toggleButton?.setAttribute("aria-expanded", "true");
    this.#menuManager.show();
    this.updateMenuProps();
    this.#watchCcState();
    // 用 capture：YouTube 播放器會攔下一部分事件，冒泡階段不一定收得到
    document.addEventListener("pointerdown", this.#onDocumentPointerDown, true);
    document.addEventListener("keydown", this.#onDocumentKeyDown, true);
  }

  /**
   * 收起字幕選單，並拿掉只在選單開著時才需要的監聽（選單關著時不能影響 Esc 等按鍵）。
   *
   * @returns {void}
   */
  #closeMenu() {
    this.#removeMenuDismissListeners();
    this.#unwatchCcState();
    if (!this.#isMenuShow) return;
    this.#isMenuShow = false;
    this.#toggleButton?.replaceChildren(createLogoSVG());
    this.#toggleButton?.setAttribute("aria-expanded", "false");
    this.#menuManager?.hide();
  }

  #removeMenuDismissListeners() {
    document.removeEventListener(
      "pointerdown",
      this.#onDocumentPointerDown,
      true
    );
    document.removeEventListener("keydown", this.#onDocumentKeyDown, true);
  }

  /**
   * 選單開著時留意 YouTube 的 CC 按鈕：選單最下面那一行（CC 沒開、沒有字幕…）看的就是它，
   * 而它會自己變——播完廣告、換影片、字幕軌清單晚一點才載入。狀態真的不一樣了才重寫選單。
   *
   * @returns {void}
   */
  #watchCcState() {
    const player = this.#toggleButton?.closest(".html5-video-player");
    const ccButton = player?.querySelector(YT_SUBTITLE_BUTTON_SELECTOR);
    if (!ccButton) return;

    let state = readYtCcState(ccButton);
    this.#ccStateObserver = new MutationObserver(() => {
      clearTimeout(this.#ccStateTimer);
      this.#ccStateTimer = setTimeout(() => {
        const newState = readYtCcState(ccButton);
        if (newState === state) return;
        state = newState;
        this.updateMenuProps();
      }, CC_STATE_SETTLE_MS);
    });
    // 廣告的標記（ad-showing）在播放器的 class 上；「沒有字幕」畫在按鈕裡的圖示上
    this.#ccStateObserver.observe(player, {
      attributes: true,
      attributeFilter: ["class"],
    });
    this.#ccStateObserver.observe(ccButton, {
      attributes: true,
      childList: true,
      subtree: true,
    });
  }

  #unwatchCcState() {
    clearTimeout(this.#ccStateTimer);
    this.#ccStateObserver?.disconnect();
    this.#ccStateObserver = null;
  }

  /**
   * 更新菜单组件的 props。
   *
   * @returns {void}
   */
  updateMenuProps() {
    if (this.#menuManager && this.#isMenuShow) {
      this.#menuManager.updateProps(this.#getMenuProps());
    }
  }

  /**
   * 向 YouTube 右侧控制栏注入 Kiss Translator 字幕菜单按钮。
   *
   * @param {HTMLElement|null} ytControls YouTube 原生右侧控制栏容器。
   * @returns {void}
   */
  injectToggleButton(ytControls) {
    if (
      this.#getSetting().hideSubtitleButton === true ||
      !ytControls ||
      ytControls.querySelector(".kiss-subtitle-button")
    ) {
      return;
    }

    const kissControls = document.createElement("div");
    kissControls.className = "notranslate kiss-subtitle-controls";
    Object.assign(kissControls.style, {
      height: "100%",
      position: "relative",
    });

    const toggleButton = document.createElement("button");
    toggleButton.className = "ytp-button kiss-subtitle-button";
    toggleButton.title = APP_NAME;
    // 給螢幕閱讀器：這顆按鈕是做什麼的、選單現在開著還是關著
    const menuLabel = this.#i18n?.("subtitle_menu_button");
    toggleButton.setAttribute(
      "aria-label",
      menuLabel ? `${APP_NAME} ${menuLabel}` : APP_NAME
    );
    toggleButton.setAttribute("aria-expanded", "false");

    toggleButton.appendChild(createLogoSVG());
    kissControls.appendChild(toggleButton);

    // 使用 DomManager 挂载 React 菜单，避免直接把菜单结构散落到 provider 编排层。
    this.#menuManager = new DomManager({
      id: "kiss-subtitle-menus",
      className: "notranslate",
      reactComponent: Menus,
      rootElement: kissControls,
      props: this.#getMenuProps(),
    });

    toggleButton.onclick = () => {
      if (!this.#isMenuShow) {
        this.#openMenu();
      } else {
        this.#closeMenu();
      }
    };
    this.#toggleButton = toggleButton;

    ytControls?.prepend(kissControls);

    // 通知的 role=status 區塊先空著放進播放器：螢幕閱讀器常常不唸剛插進頁面就有字的區塊，
    // 等第一則通知來才建立的話，「AI 處理中」「載入失敗」這類第一則通知就聽不到
    if (!this.#notificationEl) this.createNotificationElement();
  }

  /**
   * 移除已注入的字幕菜单按钮并销毁对应菜单挂载实例。
   *
   * @returns {void}
   */
  removeToggleButton() {
    this.#isMenuShow = false;
    this.#removeMenuDismissListeners();
    this.#unwatchCcState();
    this.#menuManager?.destroy();
    this.#menuManager = null;
    const kissControls =
      this.#toggleButton?.closest(".kiss-subtitle-controls") ||
      document.querySelector(".kiss-subtitle-controls");
    kissControls?.remove();
    this.#toggleButton = null;
  }

  /**
   * 将 YouTube 原生字幕窗口移出屏幕，避免与双语字幕重叠。
   *
   * @returns {void}
   */
  hideYtCaption() {
    const ytCaption = document.querySelector(YT_CAPTION_SELECTOR);
    ytCaption && (ytCaption.style.top = "-10000px");
  }

  /**
   * 恢复 YouTube 原生字幕窗口的位置。
   *
   * @returns {void}
   */
  showYtCaption() {
    const ytCaption = document.querySelector(YT_CAPTION_SELECTOR);
    ytCaption && (ytCaption.style.top = "0");
  }

  /**
   * 创建并插入播放器上方通知气泡。
   *
   * @returns {void}
   */
  createNotificationElement() {
    const notificationEl = document.createElement("div");
    notificationEl.className = "kiss-notification";
    // 讓螢幕閱讀器也會唸出通知（載入成功、失敗的原因）
    notificationEl.setAttribute("role", "status");
    Object.assign(notificationEl.style, {
      position: "absolute",
      top: "16px",
      left: "50%",
      transform: "translateX(-50%)",
      // 跟字幕框同一個底色：畫面全白時白字也讀得清楚
      background: SUBTITLE_WINDOW_BG,
      color: "#fff",
      padding: "8px 12px",
      borderRadius: "8px",
      zIndex: "2147483647",
      opacity: "0",
      transition: `opacity ${NOTIFICATION_FADE_MS}ms ease-in-out`,
      pointerEvents: "none",
      fontSize: "16px",
      lineHeight: "1.4",
      width: "auto",
      maxWidth: "min(360px, calc(100% - 32px))",
      // 錯誤說明是「標題＋原因」兩行，用換行字元分開
      whiteSpace: "pre-line",
      textAlign: "left",
      boxSizing: "border-box",
      boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
    });

    const videoEl = this.#getVideoEl();
    const videoContainer = videoEl?.parentElement?.parentElement;
    if (videoContainer) {
      videoContainer.appendChild(notificationEl);
      this.#notificationEl = notificationEl;
    }
  }

  /**
   * 隐藏当前通知气泡。
   *
   * @returns {void}
   */
  hideNotification() {
    clearTimeout(this.#notificationTimeout);
    this.#errorNotificationUntil = 0;
    if (this.#notificationEl) {
      this.#notificationEl.style.opacity = "0";
      // 淡出後把字清掉：只調透明度的話，螢幕閱讀器之後還讀得到早就過時的「載入失敗」
      const notificationEl = this.#notificationEl;
      clearTimeout(this.#notificationClearTimeout);
      this.#notificationClearTimeout = setTimeout(() => {
        notificationEl.textContent = "";
      }, NOTIFICATION_FADE_MS);
    }
  }

  /**
   * 展现通知气泡，支持传入自定义停留展示时长。
   *
   * @param {string} message 通知文案。
   * @param {number} [duration=2000] 停留展示时长，单位毫秒。
   * @param {object} [options]
   * @param {boolean} [options.isError=false] 錯誤說明：使用者關掉「字幕載入通知」時也照樣顯示
   *   （不然字幕翻不出來卻沒有任何說明），顯示期間不會被一般通知蓋掉。
   * @returns {void}
   */
  showNotification(message, duration = 2000, { isError = false } = {}) {
    if (!isError) {
      // 錯誤說明還在畫面上：「載入成功」這類進度通知先不顯示，免得原因一閃就不見
      if (Date.now() < this.#errorNotificationUntil) return;

      if (this.#getSetting().showLoadNotification === false) {
        this.hideNotification();
        return;
      }
    }

    if (!this.#notificationEl) this.createNotificationElement();
    if (!this.#notificationEl) return;

    this.#errorNotificationUntil = isError ? Date.now() + duration : 0;
    clearTimeout(this.#notificationClearTimeout);
    this.#notificationEl.textContent = message;
    this.#notificationEl.style.opacity = "1";
    clearTimeout(this.#notificationTimeout);
    this.#notificationTimeout = setTimeout(() => {
      this.hideNotification();
    }, duration);
  }
}
