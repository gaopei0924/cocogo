import {
  DEFAULT_INPUT_RULE,
  DEFAULT_INPUT_SHORTCUT,
  OPT_LANGS_LIST,
  OPT_INPUT_DOT_DISABLE,
  OPT_INPUT_DOT_MOBILE,
  OPT_TRANS_GOOGLE_2,
  BRAND_COLOR,
  SURFACE_DARK,
  newI18n,
} from "../config";
import { apiDisplayName, needsKeyFallback } from "../apis/keyFallback";
import { fromGoogle2Text, toGoogle2Text } from "./google2Text";
import { resolveApiPromptSettings } from "../config/prompt";
import { isMobile } from "./mobile";
import { genEventName, removeEndchar, matchInputStr, sleep } from "./utils";
import { stepShortcutRegister } from "./shortcut";
import { isTrustedEvent } from "./trustedEvent";
import { apiTranslate } from "../apis";
import { createLoadingSVG } from "./svg";
import { logger } from "./log";
import { formatServiceErrorLog, formatServiceErrorText } from "./pageErrorText";

// ==========================================
// 核心工具函数：DOM 查找与状态判断
// ==========================================

/**
 * 递归查找 Shadow DOM 深处的当前焦点元素
 * 解决 Gemini、Discord 等使用 Custom Elements 的网站无法识别焦点的问题
 */
function getDeepActiveElement() {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  return element;
}

// 可以翻譯的 <input> 類型。沒寫 type 或寫了不認得的值時，瀏覽器的 node.type 會回報 "text"
const TEXT_INPUT_TYPES = Object.freeze([
  "text",
  "search",
  "email",
  "url",
  "tel",
]);

/**
 * 判断是否为可编辑区域
 * 兼容 input, textarea, 以及 contenteditable="true" 的 div/span
 */
function isEditableTarget(node) {
  if (!node) return false;

  // 唯讀或停用的欄位不能寫回譯文，也不該送出去
  if (node.disabled || node.readOnly) return false;

  // 1. 标准输入框
  const nodeName = node.nodeName?.toUpperCase();
  // 🔒 只認上面這幾種文字欄位：密碼欄位絕對不能送去翻譯服務（會用使用者的金鑰把密碼送出，
  //    還會用「譯文」蓋掉密碼，讓登入失敗）；勾選框、數字、日期等欄位也不是要翻譯的文字
  if (nodeName === "INPUT") {
    return TEXT_INPUT_TYPES.includes(node.type);
  }
  // 多行輸入框照舊可以翻譯（劃詞翻譯框裡的 Alt+I 也靠這條）
  if (nodeName === "TEXTAREA") {
    return true;
  }

  // 2. 检查 contenteditable 属性 (HTML 属性或 DOM 属性)
  if (
    node.isContentEditable ||
    node.getAttribute("contenteditable") === "true"
  ) {
    return true;
  }
  return false;
}

/**
 * 获取节点文本
 */
function getNodeText(node) {
  const nodeName = node.nodeName?.toUpperCase();
  if (nodeName === "INPUT" || nodeName === "TEXTAREA") {
    return node.value || "";
  }
  // 对于 contenteditable，优先取 innerText (也就是视觉可见的文本)
  return node.innerText || node.textContent || "";
}

/**
 * 针对 React 等框架的特殊赋值
 * React 重写了 input 的 value setter，直接 .value = xx 经常无效
 * 需要调用原生原型链上的 setter
 */
function setNativeValue(element, value) {
  const valueSetter = Object.getOwnPropertyDescriptor(element, "value")?.set;
  const prototype = Object.getPrototypeOf(element);
  const prototypeValueSetter = Object.getOwnPropertyDescriptor(
    prototype,
    "value"
  )?.set;

  if (prototypeValueSetter && valueSetter !== prototypeValueSetter) {
    prototypeValueSetter.call(element, value);
  } else {
    element.value = value;
  }

  element.dispatchEvent(new Event("input", { bubbles: true }));
}

// ==========================================
// 核心逻辑：智能替换文本
// ==========================================
/**
 * 智能替换文本函数
 * 核心逻辑：利用各种兼容策略，将新翻译的文本回填写入页面中的目标输入框（支持普通 input、textarea 以及各类富文本编辑器）
 *
 * // REVIEW: 合成 Paste 事件与硬编码延时竞态风险。
 * // 1. 针对富文本编辑器，代码试图通过自定义派发合成的 ClipboardEvent("paste") 事件来绕过浏览器的安全机制。
 * //    如果目标富文本库内部直接读取了浏览器的原生 Clipboard 硬件数据而非从 Event 的 clipboardData 中提取，此合成事件将被抛弃。
 * // 2. 采用了硬编码的延时等待机制（如 `sleep(100)`, `sleep(20)` 等）来等待框架重新渲染。
 * //    在用户设备性能不佳、CPU 占用过高或标签页置于后台时，React 渲染延时可能远大于此，
 * //    导致 `checkSuccess()` 提前校验失败并误触发降级替换策略，造成文本被重复插入或覆盖失败。
 * @param {HTMLElement} node - 输入目标 DOM 节点
 * @param {string} newText - 翻译回填文本
 * @returns {Promise<boolean>} 是否成功替换
 */
async function smartReplaceText(node, newText) {
  node.focus();
  await sleep(10);

  // 判断是否为富文本编辑器 (X.com, Discord, Slack 等通常是 contenteditable 的 div/span)
  const isRichEditor =
    node.isContentEditable || node.getAttribute("contenteditable") === "true";

  // ------------------------------------------------
  // 步骤 1: 全选内容
  // ------------------------------------------------
  const performSelectAll = () => {
    if (typeof node.select === "function") {
      node.select();
      return;
    }
    try {
      document.execCommand("selectAll", false, null);
    } catch (e) {
      const selection = window.getSelection();
      selection.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.addRange(range);
    }
  };
  performSelectAll();
  await sleep(50);

  // ------------------------------------------------
  // 步骤 2: 针对富文本编辑器的优先策略 (Clipboard Paste)
  // ------------------------------------------------
  if (isRichEditor) {
    // 貼上前的內容：貼上有改到內容、卻沒通過下面的檢查時，要先重新全選再換下一招
    const textBeforePaste = getNodeText(node);
    try {
      logger.debug("Rich Editor detected: Priority Strategy (Clipboard Paste)");
      const dt = new DataTransfer();
      dt.setData("text/plain", newText);
      const pasteEvt = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
      });
      node.dispatchEvent(pasteEvt);

      // 给 React 一点时间去处理 Paste 事件
      await sleep(100);

      if (checkSuccess(node, newText)) return true;
    } catch (e) {
      logger.debug("Strategy Paste failed", e);
    }

    // 編輯器收下了貼上、只是把譯文排成別的樣子（例如分段、自動編號）而沒通過檢查時，
    // 游標已經停在新內容後面，直接 insertText 會在後面再接一份譯文。先重新全選，下一招才是取代。
    // 內容完全沒變（編輯器不理會合成的貼上）時照舊，選取還在原處；焦點已經不在這個欄位時也不動
    if (
      getNodeText(node) !== textBeforePaste &&
      getDeepActiveElement() === node
    ) {
      performSelectAll();
      await sleep(50);
    }
  }

  // ------------------------------------------------
  // 步骤 3: 原有的 execCommand 策略 (降级 / 普通输入框)
  // ------------------------------------------------
  try {
    const success = document.execCommand("insertText", false, newText);
    if (success) {
      await sleep(20);
      if (checkSuccess(node, newText)) return true;
    }
  } catch (e) {
    logger.debug("Strategy 1 (insertText) failed", e);
  }

  // === 策略 2: 标准 Input 处理 (React/Vue 兼容) ===
  // XHTML（XML）文件裡 nodeName 是小寫，比對前先轉成大寫（與 isEditableTarget、getNodeText 一致）
  const nodeName = node.nodeName?.toUpperCase();
  if (nodeName === "INPUT" || nodeName === "TEXTAREA") {
    try {
      setNativeValue(node, newText);
      return true;
    } catch (e) {
      logger.debug("Strategy 2 (Input Value) failed", e);
    }
  }

  return false;
}

// 把連續的空白（含換行）壓成一個空格
const collapseWhitespace = (text) => text.replace(/\s+/g, " ").trim();

// 辅助验证函数
// 空白壓平後再比：編輯器把每一行排成一段時，innerText 段落之間會多出空行，
// 內容其實就是譯文，卻會被當成沒寫進去，接著又被下一招再插一份
function checkSuccess(node, targetText) {
  const currentText = collapseWhitespace(getNodeText(node));
  return currentText.includes(collapseWhitespace(targetText));
}

// ==========================================
// UI 辅助函数
// ==========================================

function addLoading(node, loadingId) {
  const rect = node.getBoundingClientRect();
  // 如果元素不可见或太小，简单容错
  if (rect.width === 0 || rect.height === 0) {
    // pass
  }

  const div = document.createElement("div");
  div.id = loadingId;
  div.appendChild(createLoadingSVG());

  div.style.cssText = `
        position: fixed;
        left: ${rect.left}px;
        top: ${rect.top}px;
        min-width: 20px;
        width: ${rect.width || 100}px;
        height: ${rect.height || 30}px;
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 2147483647;
        pointer-events: none;
        background: transparent;
    `;
  document.body.appendChild(div);
}

function removeLoading(loadingId) {
  const div = document.getElementById(loadingId);
  if (div) div.remove();
}

// 輸入框旁的提示（例如選用的服務還沒填金鑰）：同時只顯示一則，幾秒後自動消失
const INPUT_NOTICE_ID = "kiss-input-notice";
const INPUT_NOTICE_DURATION = 6000; // 毫秒
const INPUT_ERROR_NOTICE_DURATION = 10000; // 翻譯失敗的說明比較長，多留幾秒（毫秒）
const INPUT_NOTICE_GAP = 6; // 與輸入框的距離 (px)
const INPUT_NOTICE_MARGIN = 8; // 與視窗邊緣至少保留的距離 (px)

function removeInputNotice() {
  document.getElementById(INPUT_NOTICE_ID)?.remove();
}

// 把數值限制在 [min, max]；max 比 min 小（提示比視窗還大）時取 min，至少開頭看得到
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

/**
 * 提示偏好的上緣位置：優先放輸入框下方，放不下改放上方；
 * 上下都放不下（例如捲動到一半、比視窗還高的編輯器）時，放進輸入框看得到的範圍底部。
 *
 * @param {DOMRect} rect 輸入框的位置
 * @param {number} height 提示的高度
 * @returns {number}
 */
function preferredNoticeTop(rect, height) {
  const maxTop = window.innerHeight - height - INPUT_NOTICE_MARGIN;
  const below = rect.bottom + INPUT_NOTICE_GAP;
  if (below <= maxTop) {
    return below;
  }
  const above = rect.top - INPUT_NOTICE_GAP - height;
  if (above >= INPUT_NOTICE_MARGIN) {
    return above;
  }
  return (
    Math.min(rect.bottom, window.innerHeight) - height - INPUT_NOTICE_MARGIN
  );
}

/**
 * 算出提示左上角的位置，一律夾在視窗內，不會整個跑到畫面外或被右緣截掉。
 *
 * @param {DOMRect} rect 輸入框的位置
 * @param {{width: number, height: number}} size 提示的實際大小
 * @returns {{top: number, left: number}}
 */
function placeInputNotice(rect, { width, height }) {
  return {
    top: clamp(
      preferredNoticeTop(rect, height),
      INPUT_NOTICE_MARGIN,
      window.innerHeight - height - INPUT_NOTICE_MARGIN
    ),
    left: clamp(
      rect.left,
      INPUT_NOTICE_MARGIN,
      window.innerWidth - width - INPUT_NOTICE_MARGIN
    ),
  };
}

/**
 * 在輸入框旁顯示一則提示，位置見 placeInputNotice。
 * 用 textContent 放文字，服務名稱等內容不會被當成 HTML；不攔截滑鼠，不妨礙使用者繼續打字。
 *
 * @param {HTMLElement} node 輸入框
 * @param {string} message 提示文字
 */
function showInputNotice(node, message) {
  removeInputNotice();
  const div = document.createElement("div");
  div.id = INPUT_NOTICE_ID;
  div.setAttribute("role", "status");
  div.textContent = message;
  // 先放在左上角量出實際大小再移到輸入框旁；在同一段程式內完成，畫面不會先閃一下
  div.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        max-width: min(360px, calc(100vw - ${INPUT_NOTICE_MARGIN * 2}px));
        padding: 8px 10px;
        border-radius: 6px;
        border-left: 3px solid ${BRAND_COLOR};
        background: ${SURFACE_DARK};
        color: #fff;
        font-size: 13px;
        line-height: 1.5;
        white-space: pre-line;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
        z-index: 2147483647;
        pointer-events: none;
    `;
  document.body.appendChild(div);

  const { width, height } = div.getBoundingClientRect();
  const { top, left } = placeInputNotice(node.getBoundingClientRect(), {
    width,
    height,
  });
  div.style.top = `${top}px`;
  div.style.left = `${left}px`;
}

/**
 * 選用的服務還沒填金鑰時的提示文字。用函式替換，服務名稱裡的 $& 之類字元不會被當成替換語法。
 *
 * @param {string} uiLang 介面語言
 * @param {Object} apiSetting 選用的翻譯服務設定
 * @returns {string}
 */
const formatMissingKeyNotice = (uiLang, apiSetting) =>
  newI18n(uiLang)("input_trans_missing_key").replace("{name}", () =>
    apiDisplayName(apiSetting)
  );

// ==========================================
// 主类：InputTranslator
// ==========================================

// 輸入框旁翻譯按鈕上的字：中文、日文各用自己的字（原本固定簡體「译」），
// 其他介面語言用「文A」（常見的翻譯圖示寫法）
const FLOAT_BTN_GLYPHS = { zh: "译", zh_TW: "譯", ja: "訳" };
export const floatButtonGlyph = (uiLang) =>
  FLOAT_BTN_GLYPHS[uiLang || "zh_TW"] || "文A";

export class InputTranslator {
  #config;
  #unregisterShortcut = null;
  #isEnabled = false;
  #triggerShortcut;

  // 状态管理
  #activeInput = null; // 当前获得焦点的输入框
  #floatBtn = null; // 悬浮按钮 DOM
  #resizeObserver = null; // 监听输入框尺寸变化
  #blurTimer = null; // 存储失焦隐藏的定时器 ID
  #noticeTimer = null; // 輸入框提示自動消失的計時器

  // 绑定的事件处理函数
  #boundFocusIn;
  #boundFocusOut;
  #boundUpdatePos;

  constructor({
    inputRule = DEFAULT_INPUT_RULE,
    transApis = [],
    prompts = [],
    subtitleSetting = {},
    uiLang,
  } = {}) {
    this.#config = {
      inputRule,
      prompts,
      subtitleSetting,
      transApis,
      uiLang, // 提示文字的語言；缺少時由 newI18n 落到繁體中文
    };

    const { triggerShortcut: initialTriggerShortcut } = this.#config.inputRule;
    this.#triggerShortcut =
      initialTriggerShortcut && initialTriggerShortcut.length > 0
        ? initialTriggerShortcut
        : DEFAULT_INPUT_SHORTCUT;

    this.#boundFocusIn = this.handleFocusIn.bind(this);
    this.#boundFocusOut = this.handleFocusOut.bind(this);
    this.#boundUpdatePos = this.updateBtnPosition.bind(this);

    if (this.#config.inputRule.transOpen) {
      this.enable();
    }
  }

  enable() {
    if (this.#isEnabled) return; // 避免重复开启

    // 1. 注册快捷键
    const { triggerCount, triggerTime } = this.#config.inputRule;
    this.#unregisterShortcut = stepShortcutRegister(
      this.#triggerShortcut,
      this.handleTranslate.bind(this),
      triggerCount,
      triggerTime
    );

    // 2. 注册 DOM 监听
    document.addEventListener("focusin", this.#boundFocusIn);
    document.addEventListener("focusout", this.#boundFocusOut);
    window.addEventListener("scroll", this.#boundUpdatePos, true);
    window.addEventListener("resize", this.#boundUpdatePos);

    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", this.#boundUpdatePos);
      window.visualViewport.addEventListener("scroll", this.#boundUpdatePos);
    }

    this.#isEnabled = true;

    // [修复问题2-B]：开启时，如果当前焦点已经在输入框内，立即触发逻辑
    const currentFocus = getDeepActiveElement();
    if (isEditableTarget(currentFocus)) {
      this.handleFocusIn();
    }

    logger.info("Input Translator enabled.");
  }

  disable() {
    if (!this.#isEnabled) return;

    // 1. 移除快捷键
    if (this.#unregisterShortcut) {
      this.#unregisterShortcut();
      this.#unregisterShortcut = null;
    }

    // 2. 移除 DOM 监听
    document.removeEventListener("focusin", this.#boundFocusIn);
    document.removeEventListener("focusout", this.#boundFocusOut);
    window.removeEventListener("scroll", this.#boundUpdatePos, true);
    window.removeEventListener("resize", this.#boundUpdatePos);

    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", this.#boundUpdatePos);
      window.visualViewport.removeEventListener("scroll", this.#boundUpdatePos);
    }

    // 3. 清理 UI 和 观察器
    // [修复问题2-A]：彻底销毁 DOM，防止僵尸状态
    this.removeFloatButton();
    this.#hideNotice();

    if (this.#resizeObserver) {
      this.#resizeObserver.disconnect();
      this.#resizeObserver = null;
    }
    this.#activeInput = null;

    this.#isEnabled = false;
    logger.info("Input Translator disabled.");
  }

  toggle() {
    this.#isEnabled ? this.disable() : this.enable();
  }

  // ============================
  // UI 交互事件处理
  // ============================

  handleFocusIn() {
    // [修复问题2-C]：如果刚刚触发了 blur 延时还没执行，立刻清除它，防止按钮闪现后消失
    if (this.#blurTimer) {
      clearTimeout(this.#blurTimer);
      this.#blurTimer = null;
    }

    const target = getDeepActiveElement();
    if (isEditableTarget(target)) {
      this.#activeInput = target;

      if (this.#resizeObserver) this.#resizeObserver.disconnect();
      this.#resizeObserver = new ResizeObserver(() => this.updateBtnPosition());
      this.#resizeObserver.observe(target);

      this.showFloatButton(target);
    } else if (!this.#floatBtn?.contains(target)) {
      // 焦點移到按鈕、連結、密碼欄位等不能翻譯的地方：上面已取消失焦的延時隱藏，
      // 這裡要自己收起按鈕，否則按鈕會留在畫面上，點下去還會跳回上一個輸入框翻譯
      this.hideFloatButton();
      this.#activeInput = null;
      if (this.#resizeObserver) {
        this.#resizeObserver.disconnect();
        this.#resizeObserver = null;
      }
    }
  }

  handleFocusOut() {
    // 延时处理，因为点击按钮时会短暂触发 blur
    this.#blurTimer = setTimeout(() => {
      const newFocus = getDeepActiveElement();
      // 如果焦点转移到了我们的按钮上，或者还在原输入框（某些特殊情况），则不隐藏
      if (
        newFocus !== this.#activeInput &&
        !this.#floatBtn?.contains(newFocus)
      ) {
        this.hideFloatButton();
        this.#activeInput = null;
        if (this.#resizeObserver) {
          this.#resizeObserver.disconnect();
          this.#resizeObserver = null;
        }
      }
    }, 150);
  }

  // [修复问题1]：使用参数 inputNode 确保逻辑闭环
  showFloatButton(inputNode) {
    if (!this.#isEnabled) return;

    const showDot = this.#config.inputRule.showDot || OPT_INPUT_DOT_MOBILE;
    if (showDot === OPT_INPUT_DOT_DISABLE) return;
    if (showDot === OPT_INPUT_DOT_MOBILE) {
      const isTouch = isMobile || navigator.maxTouchPoints > 0;
      if (!isTouch) return;
    }

    // 确保 activeInput 与传入的节点一致
    this.#activeInput = inputNode;

    // 创建按钮 DOM (如果不存在)
    if (!this.#floatBtn) {
      this.createFloatButtonDOM();
    }

    this.#floatBtn.style.display = "flex";
    this.updateBtnPosition();
  }

  // 将创建逻辑抽离，保持代码整洁
  createFloatButtonDOM() {
    this.#floatBtn = document.createElement("div");
    // ... 样式代码保持不变 ...
    const isTouch = isMobile || navigator.maxTouchPoints > 0;
    const size = isTouch ? "36px" : "30px";

    this.#floatBtn.style.cssText = `
        position: fixed;
        width: ${size}; height: ${size};
        background: #0891B2;
        border-radius: 50%;
        z-index: 2147483647;
        cursor: pointer;
        display: flex; align-items: center; justify-content: center;
        box-shadow: 0 2px 5px rgba(0,0,0,0.2);
        transition: opacity 0.2s;
        font-size: 13px; color: white;
        user-select: none; -webkit-user-select: none;
      `;
    const { uiLang } = this.#config;
    this.#floatBtn.textContent = floatButtonGlyph(uiLang);
    // 原本是沒有名稱的 div：螢幕閱讀器念不出用途，滑鼠停上去也沒有說明
    const label = newI18n(uiLang)("translate");
    this.#floatBtn.setAttribute("role", "button");
    this.#floatBtn.setAttribute("aria-label", label);
    this.#floatBtn.title = label;

    const preventFocusLoss = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    // 这里的监听器随 DOM 销毁而销毁，无需手动 removeEventListener
    this.#floatBtn.addEventListener("mousedown", preventFocusLoss);
    this.#floatBtn.addEventListener("touchstart", preventFocusLoss, {
      passive: false,
    });

    // 🔒 按鈕掛在網頁 DOM，網頁先 focus 自己的輸入框、再對按鈕 click() 就能拿使用者的金鑰
    //    翻譯它指定的文字並讀回譯文，所以只認真實的點擊與觸控。
    //    殘留風險：網頁能改按鈕樣式（變透明、放大、跟著游標），讓使用者下一次真實的點擊落在按鈕上，
    //    跟劃詞按鈕同一類 UI 偽裝，isTrusted 分辨不出來，說明見 views/Selection/TranBtn.js
    const handleTrigger = (e) => {
      if (!isTrustedEvent(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.#activeInput) this.#activeInput.focus();
      this.handleTranslate({ isBtnTrigger: true });
    };

    this.#floatBtn.addEventListener("click", handleTrigger);
    this.#floatBtn.addEventListener("touchend", handleTrigger);

    document.body.appendChild(this.#floatBtn);
  }

  // 仅仅隐藏（失焦时用）
  hideFloatButton() {
    if (this.#floatBtn) {
      this.#floatBtn.style.display = "none";
    }
  }

  // 彻底移除（禁用时用）
  removeFloatButton() {
    if (this.#floatBtn) {
      this.#floatBtn.remove(); // 从 DOM 删除
      this.#floatBtn = null; // 清空引用
    }
  }

  updateBtnPosition() {
    // 增加对 activeInput 是否还在文档中的检查
    if (
      !this.#activeInput ||
      !this.#activeInput.isConnected || // 检查元素是否已被移除
      !this.#floatBtn ||
      this.#floatBtn.style.display === "none"
    ) {
      // 如果输入框都不在了，直接隐藏按钮
      if (this.#floatBtn) this.hideFloatButton();
      return;
    }

    const rect = this.#activeInput.getBoundingClientRect();
    // ... 位置计算逻辑保持不变 ...
    const isTouch = isMobile || navigator.maxTouchPoints > 0;
    const btnSize = isTouch ? 36 : 30;
    const padding = 5;
    let top = rect.bottom - btnSize - padding;
    let left = rect.right - btnSize - padding;

    // 矮的輸入框（單行）：按鈕優先放在上方；上方放不下（例如輸入框貼著視窗上緣）改放下方，
    // 免得被夾回 top:0 蓋住輸入框；兩邊都放不下時放在空間較大的一邊
    if (rect.height < 60) {
      const gap = 2;
      const above = rect.top - btnSize - gap;
      const below = rect.bottom + gap;
      if (above >= 0) {
        top = above;
      } else if (below + btnSize <= window.innerHeight) {
        top = below;
      } else {
        top = rect.top >= window.innerHeight - rect.bottom ? above : below;
      }
    }
    // 确保按钮不超出屏幕范围
    left = Math.max(0, Math.min(left, window.innerWidth - btnSize - 2));
    top = Math.max(0, Math.min(top, window.innerHeight - btnSize - 2));

    this.#floatBtn.style.top = `${top}px`;
    this.#floatBtn.style.left = `${left}px`;
  }

  // ============================
  // 核心业务：翻译处理
  // ============================

  /**
   * 执行翻译逻辑
   * @param {Object} options
   * @param {boolean} options.isBtnTrigger 是否由悬浮按钮触发
   */
  async handleTranslate({ isBtnTrigger = false } = {}) {
    logger.debug("handle input translate");

    // 1. 获取真正的焦点元素
    const node = getDeepActiveElement();

    // 2. 检查节点是否支持
    if (!node || !isEditableTarget(node)) {
      logger.debug("Active node is not editable");
      return;
    }

    const { apiSlug, transSign, triggerCount } = this.#config.inputRule;
    let { fromLang, toLang } = this.#config.inputRule;

    // 3. 获取文本（rawText 留著，譯文回來時用來確認使用者沒有再改過）
    const rawText = getNodeText(node);
    let initText = rawText;

    // 4. 处理触发字符逻辑
    // 修改：仅当非按钮触发（即键盘快捷键触发）时，才移除末尾的触发符
    if (
      !isBtnTrigger &&
      this.#triggerShortcut.length === 1 &&
      this.#triggerShortcut[0].length === 1
    ) {
      initText = removeEndchar(
        initText,
        this.#triggerShortcut[0],
        triggerCount
      );
    }

    if (!initText.trim()) return;

    // 5. 解析语言指令 (例如 "en:你好")
    let text = initText;
    if (transSign) {
      const res = matchInputStr(text, transSign);
      if (res) {
        let lang = res[1];
        // 简写映射
        const langMap = {
          zh: "zh-CN",
          cn: "zh-CN",
          tw: "zh-TW",
          hk: "zh-TW",
          jp: "ja",
          kr: "ko",
        };
        if (langMap[lang.toLowerCase()]) lang = langMap[lang.toLowerCase()];

        if (lang && OPT_LANGS_LIST.includes(lang)) {
          toLang = lang;
        }
        text = res[2];
      }
    }

    const apiSetting = this.#resolveApiSetting(node, apiSlug);
    if (!apiSetting) return;

    const loadingId = "kiss-loading-" + genEventName();

    try {
      addLoading(node, loadingId);
      this.hideFloatButton(); // 翻译期间隐藏按钮
      this.#hideNotice();

      // 调用翻译 API；Google2 是 HTML 接口，輸入框要的是純文字
      const isGoogle2 = apiSetting.apiType === OPT_TRANS_GOOGLE_2;
      const { trText, isSame } = await apiTranslate({
        text: isGoogle2 ? toGoogle2Text(text) : text,
        fromLang,
        toLang,
        apiSetting,
        // 不論基本設定怎麼選，輸入框翻譯一律不改送其他服務
        fallbackOnMissingKey: false,
      });

      const newText =
        (isGoogle2 ? fromGoogle2Text(trText || "") : trText)?.trim() || "";
      if (isSame) {
        // 原本什麼都沒發生，使用者會以為沒按到快速鍵
        this.#noticeIfStillWaiting(
          node,
          newI18n(this.#config.uiLang)("input_trans_same_lang"),
          { rawText }
        );
        return;
      }
      if (!newText) return;

      // AI 翻譯可能要好幾秒。寫回譯文會先 focus() 原輸入框再整段取代，所以等待期間：
      // 使用者已經換到別的欄位，就不要把游標搶回來；還在原欄位但又打了字，就不要蓋掉新打的內容。
      // 這兩種情況都直接放棄這次譯文
      if (getDeepActiveElement() !== node) {
        logger.info(
          "Input translation skipped: focus moved to another element."
        );
        return;
      }
      if (getNodeText(node) !== rawText) {
        logger.info(
          "Input translation skipped: the text changed while waiting."
        );
        return;
      }

      // 6. 执行替换 (使用新的智能替换函数)
      const success = await smartReplaceText(node, newText);
      if (!success) {
        logger.warn("Text replacement failed after all strategies.");
        // 只在欄位還是原文、也就是什麼都沒寫進去時說明。編輯器收下譯文卻改了樣子
        // （彎引號、自動連結、表情符號代碼）時檢查也會失敗，但譯文其實就在框裡，說寫不進去反而誤導
        this.#noticeIfStillWaiting(
          node,
          newI18n(this.#config.uiLang)("input_trans_write_failed"),
          { rawText }
        );
      }
    } catch (err) {
      // 使用者取消（關掉分頁、換頁）不必說明
      if (err?.name === "AbortError") return;
      logger.error(
        "Translate input error:",
        formatServiceErrorLog(err, { apiSetting })
      );
      // 🔒 提示放在網頁 DOM 裡：只放狀態碼、一句白話說明與服務商的簡短訊息，網址與金鑰都拿掉
      //    （與劃詞翻譯框、網頁上的重試圖示同一套處理，見 libs/pageErrorText.js）
      this.#noticeIfStillWaiting(
        node,
        formatServiceErrorText(err || new Error(), {
          uiLang: this.#config.uiLang,
          apiSetting,
        }),
        { rawText, duration: INPUT_ERROR_NOTICE_DURATION }
      );
    } finally {
      removeLoading(loadingId);
      // 恢复显示按钮
      if (this.#activeInput === node) {
        this.showFloatButton(node);
      }
    }
  }

  /**
   * 找出輸入框翻譯選用的服務。輸入框裡可能是私人訊息：服務已被刪除或還沒填金鑰時，
   * 不改用 Google 翻譯，也不把文字送出去換一個錯誤，直接在輸入框旁說明並回傳 null。
   *
   * @param {HTMLElement} node 輸入框
   * @param {string} apiSlug 選用的服務
   * @returns {Object|null} 套用提示詞後的服務設定
   */
  #resolveApiSetting(node, apiSlug) {
    const { uiLang, transApis, prompts, subtitleSetting } = this.#config;
    const rawApiSetting = transApis.find((api) => api.apiSlug === apiSlug);
    if (!rawApiSetting) {
      this.#showNotice(node, newI18n(uiLang)("input_trans_missing_service"));
      return null;
    }

    const apiSetting = resolveApiPromptSettings(
      rawApiSetting,
      prompts,
      subtitleSetting
    );
    if (needsKeyFallback(apiSetting)) {
      this.#showNotice(node, formatMissingKeyNotice(uiLang, apiSetting));
      return null;
    }
    return apiSetting;
  }

  // 顯示輸入框旁的提示，幾秒後自動消失；新的提示會取代舊的
  #showNotice(node, message, duration = INPUT_NOTICE_DURATION) {
    this.#hideNotice();
    showInputNotice(node, message);
    this.#noticeTimer = setTimeout(() => {
      this.#noticeTimer = null;
      removeInputNotice();
    }, duration);
  }

  // 翻譯沒寫回時的說明：使用者還在這個欄位、也沒有接著打字才顯示；
  // 已經換到別處、又打了字（或欄位被移除）就不打擾。沒給 rawText 時不比對內容
  #noticeIfStillWaiting(node, message, { rawText, duration } = {}) {
    if (!node.isConnected || getDeepActiveElement() !== node) return;
    if (rawText !== undefined && getNodeText(node) !== rawText) return;
    this.#showNotice(node, message, duration);
  }

  #hideNotice() {
    if (this.#noticeTimer) {
      clearTimeout(this.#noticeTimer);
      this.#noticeTimer = null;
    }
    removeInputNotice();
  }

  updateConfig({ inputRule, transApis, prompts, subtitleSetting, uiLang }) {
    const wasEnabled = this.#isEnabled;
    if (wasEnabled) this.disable();

    if (inputRule) this.#config.inputRule = inputRule;
    if (uiLang) this.#config.uiLang = uiLang;
    if (prompts) this.#config.prompts = prompts;
    if (subtitleSetting) {
      this.#config.subtitleSetting = subtitleSetting;
    }
    if (transApis) {
      this.#config.transApis = transApis;
    }

    const { triggerShortcut } = this.#config.inputRule;
    this.#triggerShortcut =
      triggerShortcut && triggerShortcut.length > 0
        ? triggerShortcut
        : DEFAULT_INPUT_SHORTCUT;

    if (wasEnabled) this.enable();
  }

  /**
   * 設定頁改了翻譯服務（金鑰、模型）或提示詞：之後按快速鍵翻譯輸入框就用新的設定
   * （見 TranslatorManager 的設定監看）。和 updateConfig 不同，不重新註冊快速鍵、不收起按鈕，
   * 也不碰開關；輸入框翻譯仍然一律不改用 Google。
   * @param {{transApis?: Array<Object>, prompts?: Array<Object>, subtitleSetting?: Object}} apiSetting
   */
  updateApiSetting({ transApis, prompts, subtitleSetting } = {}) {
    if (Array.isArray(transApis)) this.#config.transApis = transApis;
    if (Array.isArray(prompts)) this.#config.prompts = prompts;
    if (subtitleSetting) this.#config.subtitleSetting = subtitleSetting;
  }
}
