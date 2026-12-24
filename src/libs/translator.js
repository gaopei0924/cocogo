import {
  DOM_PREFIX,
  TRANSLATION_TAG,
  APP_CONSTS,
  OPT_STYLE_FUZZY,
  GLOBLA_RULE,
  DEFAULT_SETTING,
  // DEFAULT_MOUSEHOVER_KEY,
  OPT_STYLE_NONE,
  DEFAULT_API_SETTING,
  DEFAULT_MOUSE_HOVER_BUBBLE_STYLE,
  OPT_HIGHLIGHT_WORDS_BEFORETRANS,
  OPT_HIGHLIGHT_WORDS_AFTERTRANS,
  OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
  OPT_SPLIT_PARAGRAPH_PUNCTUATION,
  OPT_SPLIT_PARAGRAPH_DISABLE,
  OPT_SPLIT_PARAGRAPH_TEXTLENGTH,
  API_SPE_TYPES,
  MSG_INJECT_CSS,
  MSG_UPDATE_ICON,
  newI18n,
  BRAND_COLOR_STRONG,
  SURFACE_DARK,
} from "../config";
import { resolveApiPromptSettings } from "../config/prompt";
import { pickRuntimeRulePatch } from "./ruleSecurity";

import { clearFetchPool } from "./pool";
import {
  debounce,
  debounceLeading,
  scheduleIdle,
  genEventName,
  parseAITerms,
} from "./utils";
import { escapeAttribute, escapeHTML } from "./html";
import { cleanServiceHtml, hasVisibleText, RESTORE_ATTR } from "./serviceHtml";
import { createMissingTranslationError } from "./httpError";
import { apiTranslate } from "../apis";
import { getKeyFallbackInfo } from "../apis/keyFallback";
import { TEXT_FORMAT_HTML, TEXT_FORMAT_TEXT } from "../apis/textFormat";
import { isKeyFallbackActive } from "../config/setting";
import { createMissingServiceError } from "./missingService";
import { pickLiveSettingPatch } from "./liveSetting";
import { kissLog } from "./log";
import { clearAllBatchQueue } from "./batchQueue";
import { genTextClass } from "./style";
import { createLoadingSVG, createRetrySVG } from "./svg";
import { shortcutRegister } from "./shortcut";
import { isTrustedEvent } from "./trustedEvent";
import { tryDetectLang } from "./detect";
import { trustedTypesHelper } from "./trustedTypes";
import { setElementHtml } from "./xmlDocument";
import { createHostRelayout } from "./hostRelayout";
import { createReaderPlace, STAND_IN_CLASS } from "./readerPlace";
import {
  createPassingCheck,
  getReaderPageBounds,
  getReaderVisibleArea,
  isReaderSite,
  watchPageShown,
} from "./readerPage";
import { findContinued, pickReadAhead } from "./readAhead";
import { injectJs, INJECTOR } from "../injectors";
import { injectInternalCss } from "./injector";
import { isExt } from "./client";
import { sendBgMsg } from "./msg";
import { getDocInfo } from "./docInfo";
import { DEFAULT_UI_LANG, toDocumentLang } from "./uiLanguage";
import {
  collectConfiguredKeys,
  formatErrorLogText,
  formatPageErrorReason,
  formatPageErrorText,
  isTransientTranslateError,
} from "./pageErrorText";
import {
  FAILED_REASON_CLASS,
  getReasonRoom,
  insertFailedReason,
  isSpotCovered,
  keepPointerEventsInside,
} from "./failedReason";
import { canRetryServiceError, needsApiSetting } from "./serviceRetry";
import { openOptions } from "./openOptions";
import { OPTIONS_API_PATH } from "./optionsLink";
import {
  isContextInvalidatedError,
  isExtContextLost,
  reportContextLost,
} from "./extContext";

/**
 * @class Translator
 * @description 翻译核心逻辑封装
 */
export class Translator {
  // 块级判定缓存，避免对同一节点高频调用 window.getComputedStyle(el) 造成浏览器回流（Reflow）
  static displayCache = new WeakMap();

  // HTML 元素标签分类
  static TAGS = {
    // 强制换行标签
    BREAK_LINE: new Set(["BR", "WBR"]),
    // 块级标签
    BLOCK: new Set([
      "ADDRESS",
      "ARTICLE",
      "ASIDE",
      "BLOCKQUOTE",
      "CANVAS",
      "DD",
      "DIV",
      "DL",
      "DT",
      "FIELDSET",
      "FIGCAPTION",
      "FIGURE",
      "FOOTER",
      "FORM",
      "H1",
      "H2",
      "H3",
      "H4",
      "H5",
      "H6",
      "HEADER",
      "HR",
      "LI",
      "MAIN",
      "NAV",
      "NOSCRIPT",
      "OL",
      "P",
      "PRE",
      "SECTION",
      "TABLE",
      "TFOOT",
      "UL",
      "VIDEO",
    ]),
    // 行级标签
    INLINE: new Set([
      // "A",
      "ABBR",
      "ACRONYM",
      "B",
      "BDO",
      "BIG",
      "BR",
      "BUTTON",
      "CITE",
      "CODE",
      "DFN",
      "DEL",
      "FONT",
      "EM",
      "I",
      "IMG",
      "INPUT",
      "INS",
      "KBD",
      "LABEL",
      "MAP",
      "MARK",
      "OBJECT",
      "OUTPUT",
      "Q",
      "RUBY",
      "SAMP",
      "SCRIPT",
      "SELECT",
      "SMALL",
      // "SPAN",
      "STRONG",
      "SUB",
      "SUP",
      "TEXTAREA",
      "TIME",
      "TT",
      "U",
      "VAR",
    ]),
    // 需要被作为占位符替换以保持原文格式不被机器翻译破坏的复杂标签
    REPLACE: new Set([
      "ABBR",
      "CODE",
      "DFN",
      "IMG",
      "KBD",
      "OUTPUT",
      "RP",
      "RT",
      "SAMP",
      "SUB",
      "SUP",
      "SVG",
      "TIME",
      "VAR",
    ]),
    // 需要被包装翻译的行内样式或逻辑标签
    WARP: new Set([
      "A",
      "B",
      "BDO",
      "BDI",
      "BIG",
      "CITE",
      "DEL",
      "EM",
      "FONT",
      "I",
      "INS",
      "MARK",
      "Q",
      "RUBY",
      "S",
      "SMALL",
      "SPAN",
      "STRONG",
      "U",
    ]),
  };

  // 译文相关 CSS 类名配置（使用 config/brand.js 的契约层前缀，不由品牌名衍生）
  static KISS_CLASS = {
    warpper: `${DOM_PREFIX}-wrapper`,
    inner: `${DOM_PREFIX}-inner`,
    term: `${DOM_PREFIX}-term`,
    br: `${DOM_PREFIX}-br`,
    space: `${DOM_PREFIX}-space`,
    highlight: `${DOM_PREFIX}-highlight`,
    retry: `${DOM_PREFIX}-retry`,
    backup: `${DOM_PREFIX}-backup`,
    hoverBubble: `${DOM_PREFIX}-hover-bubble`,
    reason: FAILED_REASON_CLASS,
  };

  // 内置过滤与跳过翻译的正则表达式规则（URL、邮箱、路径、数字、日期、模板等）
  static BUILTIN_SKIP_PATTERNS = [
    // 1. URL (覆盖 http, https, ftp, file 协议)
    /^(?:(?:https?|ftp|file):\/\/|www\.)[^\s/$.?#].[^\s]*$/i,

    // 2. 邮箱地址
    /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/,

    // 3. 文件路径 (为 Unix 和 Windows 做了简化)
    // 開頭的分隔符號後面不能直接接空白；帶空白的只有兩種還算路徑：後面還有分隔符號
    // （/My Documents/My Folder）、或以副檔名結尾（/my file.txt）。
    // 「/ Home page」「/s for sarcasm」這種以斜線開頭的句子才不會被當成路徑整句跳過。
    // 也不再有兩段相鄰、可以互相讓字元的重複（舊寫法遇到以斜線開頭的長文字是平方時間）
    /^(?:[a-zA-Z]:\\|\/|\\)(?! )(?:[\w\-.]*|(?:[\w\-. ]+[/\\])+[\w\-. ]*|[\w\-. ]*\.\w+)$/,

    // 4. UUID (通用唯一标识符)
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,

    // 5. 纯数字字符串 (整数, 浮点数, 包含常见分隔符)
    // 同时也处理单位 (如 px, %, em, rem 等) 和货币符号。
    /^[$\u00A2-\u00A5\u20A0-\u20CF]?\s?-?\d{1,3}(?:[.,]\d{3})*(?:[.,]\d+)?\s?(?:px|%|em|rem|pt|vw|vh|deg|s|ms)?$/,

    // 6. 版本号 (例如 v1.2.3, 10.0.1)
    /^v?\d+(\.\d+){1,3}$/,

    // 7. ISO 8601 日期/时间格式
    /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/,

    // 8. 模板占位符 (例如 {{var}}, ${var}, __VAR__)
    /^({{[^}]+}}|\${[^}]+}|__\w+__|%\w+)$/,

    // 9. CSS 选择器 (简单的 class/ID) 和十六进制颜色值
    /^(?:\.|#)[\w-]+$|^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/,

    // 10. 用户名 (例如 @username, @user.name, @user-name)
    /^@[\w.-]+$/,

    // 11. HTML 实体
    /^&\w+;$/,

    // 12. 中括号包裹的序号 (例如 [1], [99])
    /^\[\d+\]$/,

    // 13. 简单时间格式 (例如 12:30, 9:45:30)
    /^\d{1,2}:\d{2}(:\d{2})?$/,

    // 14. 包含常见扩展名的文件名 (例如: document.pdf, image.jpeg)
    // 日文、中文、韓文的句子中間沒有空白，句尾剛好是「3.12」「config.json」「example.com」時
    // 整句都符合「沒有空白、以 .xxx 結尾」。所以主檔名有漢字、假名或韓文時多看兩件事才算檔名：
    // 主檔名沒有英文字母（「設定ファイルはconfig.json」是句子），副檔名以英文字母開頭
    // （「…は3.12」「合計は12.5kg」是數字加單位的句子）。
    // 「報告書.pdf」「写真01.jpg」仍然跳過；主檔名沒有這些文字的（index.html、Python3.12）和以前一樣
    /^(?:[^\s\\/:\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\uff66-\uff9f]+\.[a-zA-Z0-9]{2,5}|[^\s\\/:a-zA-Z]+\.(?=[a-zA-Z0-9]{2,5}$)[a-zA-Z][a-zA-Z0-9]*)$/,
  ];

  static DEFAULT_OPTIONS = DEFAULT_SETTING; // 默认配置选项
  static DEFAULT_RULE = GLOBLA_RULE; // 默认匹配规则

  // 判断是否为普通的 DOM 元素节点
  static isElement(el) {
    return el instanceof Element;
  }

  // 判断是否为 DOM 元素节点或文档片段
  static isElementOrFragment(el) {
    return el instanceof Element || el instanceof DocumentFragment;
  }

  /**
   * 判断目标元素是否为块级（Block）节点
   * // REVIEW: 缓存失效风险。使用 WeakMap 缓存了元素的 block 判定结果，如果在页面运行期间，
   * // 某个元素的 display 样式被动态修改（如从 none 变更为 block，或者从 inline 变更为 block），
   * // displayCache 中缓存的旧状态不会被失效或刷新，这可能导致后续的扫描和翻译无法准确处理该节点。
   * @param {Node} el - 待检测的 DOM 节点
   * @returns {boolean}
   */
  static isBlockNode(el) {
    if (!Translator.isElementOrFragment(el)) return false;

    // 若有显式的 inline 属性设置，直接判定非块级
    if (el.attributes?.display?.value?.includes("inline")) return false;
    // 若有显式的 block 属性设置，直接判定为块级
    if (el.attributes?.display?.value?.includes("block")) return true;

    // 若标签在内联标签集合中，直接判定非块级
    if (Translator.TAGS.INLINE.has(el.nodeName?.toUpperCase())) return false;
    // 若标签在块级标签集合中，直接判定为块级
    if (Translator.TAGS.BLOCK.has(el.nodeName?.toUpperCase())) return true;

    // 优先读取 WeakMap 缓存
    if (Translator.displayCache.has(el)) {
      return Translator.displayCache.get(el);
    }

    // 降级回滚：调用 getComputedStyle 进行高开销的布局样式计算
    const isBlock = !window.getComputedStyle(el).display.startsWith("inline");
    Translator.displayCache.set(el, isBlock);
    return isBlock;
  }

  // 判断是否包含块级子元素
  static hasBlockNode(el) {
    if (!Translator.isElementOrFragment(el)) return false;
    for (const child of el.childNodes) {
      if (Translator.isBlockNode(child)) {
        return true;
      }
    }
    return false;
  }

  // 畫面上什麼都沒有的行內包裝：TAGS.WARP 裡的 a、span 這類標籤，裡面一個字都沒有（連空白都沒有），
  // 子元素也都是這種元素（註解不算內容）。例如電子書標題裡當跳轉目標的空錨點 <a aria-hidden="true"></a>。
  // 只看標籤與子節點，不看樣式。不算的：q（瀏覽器會在前後補上引號）、掛著 Shadow DOM 的元素（內容在影子樹裡）；
  // 圖片、svg、按鈕、表單控制項這類本身就看得到的元素不在 TAGS.WARP 裡。
  // 裡面只有空白的也不算：畫面上是一個空格，忽略的內容不送，前後的文字接起來會黏成一個字
  static isEmptyInlineWrapper(el) {
    if (!Translator.isElement(el) || el.shadowRoot) return false;
    // XML 文件（XHTML 的電子書章節）的標籤名稱是小寫
    const tag = (el.localName || el.nodeName)?.toUpperCase();
    if (tag === "Q" || !Translator.TAGS.WARP.has(tag)) return false;
    if (el.textContent !== "") return false;
    return Array.from(el.children).every((child) =>
      Translator.isEmptyInlineWrapper(child)
    );
  }

  // 判断是否直接包含非空文本节点
  static hasTextNode(el) {
    if (!Translator.isElementOrFragment(el)) return false;
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && /\S/.test(child.nodeValue)) {
        return true;
      }
    }
    return false;
  }

  // 連續空白併成一個、去掉頭尾：用來比較兩段文字是不是只差在空白
  static collapseSpaces(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  // 特殊字符转义
  static escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // 内置忽略元素
  static KISS_IGNORE_SELECTOR = `.${Translator.KISS_CLASS.warpper}, .${STAND_IN_CLASS}, .${Translator.KISS_CLASS.hoverBubble}, .kiss-caption-container, .kiss-subtitle-controls, #kiss-youtube-subtitle-list-container,
  #${APP_CONSTS.fabID}, .${APP_CONSTS.fabID}_warpper,
  #${APP_CONSTS.boxID}, .${APP_CONSTS.boxID}_warpper,
  #${APP_CONSTS.popupID}, .${APP_CONSTS.popupID}_warpper`;

  static BUILTIN_IGNORE_SELECTOR = `address, area, audio, br, canvas,
  data, datalist, embed, head, iframe, input, noscript, map,
  object, option, param, picture, progress,
  select, script, style, svg, track, textarea, template,
  video, wbr, .notranslate, [contenteditable='true'], [translate='no']`;

  // 數學公式（KaTeX、MathJax 3 的 mjx-container、MathJax 2）：跟規則的 keepSelector 一樣整個換成一個占位符、
  // 原樣放回譯文，不再一個字一個 span 拆開送出去；只有公式的區塊整塊不送（見 #isVerbatim）。
  // 寫在程式裡、不改預設的 keepSelector：預設值安裝時就存進使用者的全域規則，改了也碰不到已經安裝的人。
  // 「掃描全部節點」與純文字模式不套用（同 #ignoreSelector，見 #builtinKeepOn）
  static BUILTIN_KEEP_SELECTOR = `.katex, mjx-container, .MathJax, .MathJax_CHTML, .mjx-chtml`;

  // 照原樣保留的行內元素：程式碼、按鍵、程式輸出、變數、MathML 公式。整個區塊只有其中一個時不送去翻譯
  // （<li><code>npm install</code></li>：指令被翻成中文，或同樣的內容在下面再出現一次）。
  // 只看這幾個固定的標籤，不看規則的 keepSelector：只有一個 <cite>（書名）或連結的段落照舊要翻
  static VERBATIM_TAGS = new Set(["CODE", "KBD", "SAMP", "VAR", "MATH"]);

  // 🔒 非內容元素：不論 keepSelector 怎麼設定，都不能送進翻譯請求或譯文副本
  static NON_CONTENT_SELECTOR = `script, style, noscript, template, textarea,
  iframe, input, select, option, [contenteditable='true']`;

  // 只當標記用、不帶格式的行內包裝：送翻譯時當成透明的，內容照常送出，但不換成占位標籤。
  // span.koboSpan 是 Kobo 書籍每一句外面的定位標記（id 像 kobo.12.3，閱讀器用它記閱讀位置）：
  // 一段有幾句就有幾個，全換成占位標籤的話請求變長、模型得照原文的句子邊界回傳，
  // 譯文副本裡還會多出一批 id 重複的 span
  static MARKER_SELECTOR = `span.koboSpan`;

  // 注音（振假名）的標籤：rt 是讀音，rp 是不支援 ruby 的瀏覽器才顯示的括號，rtc 是讀音的容器。
  // 送翻譯時整個略過：否則讀音跟著原文送出去，中文譯文上面還頂著日文假名
  static RUBY_ANNOTATION_TAGS = new Set(["RT", "RP", "RTC"]);
  static RUBY_ANNOTATION_SELECTOR = `rt, rp, rtc`;

  // 譯文和原文一模一樣時，幾個字以內就不重複顯示（見 #isUnchangedShortText）
  static UNCHANGED_TEXT_MAX_LENGTH = 60;

  // 看得見、可操作的非內容元素（表單控制項與可編輯區）：一律當分段點，留在原處
  static FORM_CONTROL_SELECTOR = `input, select, textarea, [contenteditable='true']`;

  // 只影響譯文怎麼顯示的規則欄位：改了不必重新送出請求（見 updateRule）。
  // transOrder 目前不在執行期更新的白名單裡（見 libs/ruleSecurity.js），走不到 updateRule；
  // 列在這裡是因為它一樣只影響顯示，白名單日後放行時不必重翻
  static DISPLAY_ONLY_RULE_KEYS = new Set([
    "transOnly",
    "textStyle",
    "transOrder",
  ]);

  #setting; // 设置选项
  #rule; // 规则
  #isInitialized = false; // 初始化状态
  // 這一頁目前是照哪一種方式觀察段落的：開著「立即翻譯全部段落」（transAllnow）時段落直接翻、
  // 不經過可見性觀察，#viewNodes 是空的。#init 時記下，到下一次重新掃描前都照它判斷。
  // 設定頁可以即時換掉這個選項（見 updateSetting）：直接讀 #transAllnow 的話，已經直接翻好的段落
  // 會被當成有在觀察，關掉再打開翻譯、換服務、「重新翻譯畫面上的段落」都找不到段落
  #scanAllnow = false;
  #isJsInjected = false; // 注入用户JS
  #isShadowRootJsInjected = false; //
  #mouseHoverEnabled = false; // 鼠标悬停翻译
  #enabled = false; // 全局默认状态
  #runId = 0; // 用于中止过期的异步请求
  // 擴充功能的執行環境失效後凍結（見 freeze）：不再送請求、不再動頁面，已經翻好的譯文留著
  #frozen = false;
  // 啟動之後經由 updateRule 實際改過的規則欄位（Popup 換翻譯服務、語言、樣式等）。
  // 頂層 frame 用它告訴之後才建立的子 frame「讀者在這個分頁改過什麼」（見 libs/frameState.js）
  #runtimeOverrides = {};

  #transOnlyRevertTimer = null;
  #transOnlyRevertTarget = null;
  // 滑鼠移進了這一段的譯文、等滑鼠真的移動才開始計時（見 #enableTransOnlyRevert）
  #transOnlyRevertPending = null;
  #transOnlyRevertEnabled = false;
  #boundTransOnlyMouseOver = null;
  #boundTransOnlyMouseOut = null;
  #boundTransOnlyMouseMove = null;
  #termValues = []; // 按顺序存储术语的替换值
  #combinedTermsRegex; // 专业术语正则表达式
  #combinedSkipsRegex; // 跳过文本正则表达式

  #placeholderCache = null; // 缓存正则对象
  #translationTagName = TRANSLATION_TAG; // 翻译容器的标签名（必须含连字号，见 config/brand.js）
  #eventName = ""; // 通信事件名称
  #docInfo = {}; // 网页信息
  #glossary = {}; // AI词典
  #blockSelectorInvalid = false; // 自定义块级选择器是否已确认无效
  #textClass = {}; // 译文样式class
  #styleBeforeFuzzy = null; // 快捷鍵切到模糊前的樣式，再按一次時切回它
  #textSheet = null; // CSSStyleSheet 实例（Firefox 内容脚本中不可用时为 null）
  #textStylesRaw = ""; // 原始 CSS 文本（Firefox adoptedStyleSheets 回退备用）
  #useSheetFallback = false; // Firefox 跨作用域限制标记：adoptedStyleSheets 不可用时直接走内联 <style>
  #apisMap = new Map(); // 用于接口快速查找
  #favWords = []; // 收藏词汇

  #observedNodes = new WeakSet(); // 存储所有被识别出的、可翻译的 DOM 节点单元
  #translationNodes = new WeakMap(); // 存储所有插入到页面的译文节点
  #viewNodes = new Set(); // 当前在可视范围内的单元
  #processedNodes = new WeakMap(); // 已处理（已执行翻译DOM操作）的单元
  // 使用者按懸停快捷鍵指定要翻的段落（force）：「重新翻譯畫面上的段落」整段重翻時要照樣帶著，
  // 否則語言偵測又把它判成譯文語言、跳過，按了按鈕譯文反而不見（見 retranslateVisible）
  #forcedHosts = new WeakSet();
  // 閱讀器裡從前面的頁延續到眼前這一頁的段落：譯文要自成一塊（見 #separate）
  #continuedHosts = new WeakSet();
  #ownBlocks = new WeakSet(); // 自成一塊的譯文容器
  #rootNodes = new Set(); // 已监控的根节点
  #skipMoNodes = new WeakSet(); // 忽略变化的节点
  #plainTextPreprocessingNodes = new WeakSet(); // 正在流式预处理的纯文本 pre

  #removeKeydownHandler; // 快捷键清理函数
  #removeKeydownHandler2; // 备用快捷键清理函数
  #hoveredNode = null; // 存储当前悬停的可翻译节点
  #hoverPointer = { x: 0, y: 0 }; // 最近一次鼠标位置，用于定位气泡
  #hoverBubbleNode = null; // 鼠标悬停气泡容器
  #hoverBubbleTarget = null; // 当前气泡绑定的原文节点
  #hoverBubbleRunId = 0; // 用于丢弃过期的气泡翻译请求
  #boundMouseMoveHandler; // 鼠标事件
  #boundKeyDownHandler; // 键盘事件
  #windowMessageHandler = null;

  #debouncedFindShadowRoot = null;

  #io; // IntersectionObserver
  #mo; // MutationObserver
  #dmm; // DebounceMouseMover
  // Kobo 等閱讀器的章節 iframe：譯文讓頁數對不上時請閱讀器重排（見 libs/hostRelayout.js），其他頁面是 null
  #hostRelayout = null;
  #stopPageWatch = null; // 閱讀器的章節：不再看翻到了哪一頁（見 #syncPage）

  // 翻譯失敗、只剩重試圖示的各組（譯文容器 → 重送這一組要用的資料）。
  // 失敗的容器刻意不放進 #translationNodes（那裡只放完成的譯文，見 #hasPendingTranslation），
  // 所以另外記一份：按任何一個重試圖示就把這個 frame 失敗的組一起重送，連線恢復時也靠它找到要補翻的組。
  // 容器被移除或重送、關閉翻譯、重新掃描時都要拿掉（#forgetFailedGroup、#forgetAllFailedGroups）
  #failedGroups = new Map();
  // 看各個重試圖示有沒有進到畫面上（不加 rootMargin，要的是真的看得到），見 #createFailedObserver
  #failedIo = this.#createFailedObserver();
  #closeErrorPanel = null; // 關掉現在開著的錯誤浮層（同一時間只開一個）
  // 寫在畫面上第一個失敗段落旁邊的一句原因 { wrapper, node, room, inView, cut }；沒有時是 null（見 #updateFailedReason）
  #failedReason = null;
  #recoveryWatching = false; // 有失敗的組時才聽「網路恢復」與「回到分頁」
  #recoveryTimer = null; // 收到上面的事件後，稍等一下才補翻的計時器
  #boundRecoveryHandler = (event) => this.#handleRecoveryEvent(event);
  // 網路恢復或回到分頁後等多久才自動補翻（毫秒）：剛連上、剛喚醒時連線常常還沒好
  static AUTO_RETRY_DELAY = 1000;

  #rescanQueue = new Set(); // “脏容器”队列
  // 佇列裡明確指定範圍的節點（Turbo frame，見 rescanSubtree）：用它本身當容器，不往上找區塊
  #rescanExactTargets = new Set();
  #isQueueProcessing = false; // 队列处理状态标志

  // 進行中的視口錨點保護（見 #withViewportAnchor），巢狀呼叫共用這一份
  #viewportAnchorScope = null;

  // 這個點上屬於網頁的元素：跳過 Cocogo 自己的面板、懸浮球、翻譯框，拿底下的那一個；沒有就是 null。
  // 窄視窗裡面板會蓋住畫面正中央，它的 host 又排在網頁最底下，整頁多了多少譯文它就往下移多少：
  // 拿它當基準的話，按「翻譯」「隱藏原文」時頁面會自己跳走，正在讀的那幾段就不見了
  #pageElementFromPoint(x, y) {
    const isOwn = (el) => Object.values(APP_CONSTS).includes(el?.id);
    const element = document.elementFromPoint(x, y);
    if (!isOwn(element)) return element;
    return document.elementsFromPoint?.(x, y).find((el) => !isOwn(el)) ?? null;
  }

  // 获取当前视口中的稳定锚点，用于 DOM 高度/结构发生改变（如插入译文）后保持滚动条位置，防止页面视觉闪烁或滚动位置发生偏移
  #captureViewportAnchor() {
    // 閱讀器的章節 iframe 不能捲動（scrolling="no"），還原時也補償不了，不必花力氣量版面；
    // 讀到哪裡由版面監看記著
    if (this.#hostRelayout) {
      this.#hostRelayout.beforeChange();
      return null;
    }
    if (!document.elementFromPoint || !window.scrollBy) return null;
    // 還停在網頁最上面（剛打開就翻譯）：讀者看的是標題和開頭幾段。照畫面中間的段落捲回去的話，
    // 前面的譯文有多高就會往下捲多少，標題反而被推出畫面。瀏覽器自己的捲動錨定在最上面時也不補償
    const scroller = document.scrollingElement || document.documentElement;
    if (scroller && scroller.scrollTop < 1) return null;

    // 测试视口中部的三个不同纵坐标点（50%, 33%, 66%），确保抓取到一个有效的可视 DOM 节点
    const points = [0.5, 0.33, 0.66];
    for (const ratio of points) {
      const x = Math.max(0, Math.floor(window.innerWidth / 2));
      const y = Math.max(
        0,
        Math.min(window.innerHeight - 1, Math.floor(window.innerHeight * ratio))
      );
      const element = this.#pageElementFromPoint(x, y);
      const anchor = this.#normalizeViewportAnchor(element);
      if (!anchor?.isConnected) continue;

      const rect = anchor.getBoundingClientRect();
      if (rect.width || rect.height) {
        const candidate = { element: anchor, top: rect.top };
        // 點到段落之間的空白、或內文不在畫面正中間時，拿到的是包著段落的外層容器（body、文章外框）：
        // 它的開頭在畫面上方，裡面的段落怎麼變它都不動，等於沒有量。
        // 整頁一起切換顯示方式時上面的內容會差很多，改用畫面上離中間最近的段落
        if (!this.#containsViewNode(anchor)) return candidate;
        return this.#captureViewNodeAnchor() || candidate;
      }
    }

    return null;
  }

  // 元素裡面是不是包著畫面上的段落（包著的話它是外層容器，不是內文）
  #containsViewNode(element) {
    for (const node of this.#viewNodes) {
      if (node !== element && element.contains(node)) return true;
    }
    return false;
  }

  // 畫面上的段落裡，離畫面中間最近的那一個
  #captureViewNodeAnchor() {
    const center = window.innerHeight / 2;
    let best = null;
    let bestDistance = Infinity;
    this.#viewNodes.forEach((node) => {
      if (!node.isConnected || !node.getBoundingClientRect) return;
      const rect = node.getBoundingClientRect();
      if (!(rect.width || rect.height)) return;
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;
      const distance =
        Math.max(rect.top - center, 0) + Math.max(center - rect.bottom, 0);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { element: node, top: rect.top };
      }
    });
    return best;
  }

  // 规范化视口锚点，如果是译文容器节点，则向上归纳为对应的原文节点，以保证高度恢复的稳定性
  #normalizeViewportAnchor(element) {
    if (!element) return null;

    const wrapper = element.closest?.(`.${Translator.KISS_CLASS.warpper}`);
    if (!wrapper) return element;

    const { nodes } = this.#translationNodes.get(wrapper) || {};
    const originalNode = nodes?.find((node) => node.isConnected);
    if (originalNode?.nodeType === Node.ELEMENT_NODE) return originalNode;
    if (originalNode?.parentElement?.isConnected)
      return originalNode.parentElement;

    return wrapper.previousElementSibling || wrapper.parentElement;
  }

  // 恢复滚动视口的锚点位置，通过计算锚点元素的位移差进行补偿滚动
  #restoreViewportAnchor(anchor) {
    if (!anchor?.element?.isConnected) return;

    const scrollingElement =
      document.scrollingElement || document.documentElement;
    if (!scrollingElement) return;

    const overflowY = window.getComputedStyle(scrollingElement).overflowY;
    const canScrollDocument =
      scrollingElement.scrollHeight > scrollingElement.clientHeight &&
      overflowY !== "hidden" &&
      overflowY !== "clip";
    if (!canScrollDocument) return;

    const currentTop = anchor.element.getBoundingClientRect().top;
    const offset = currentTop - anchor.top;
    // 如果位移差超过 0.5 像素，则滚动以补偿该差值。
    // 一定要馬上到位：網頁設了 scroll-behavior: smooth 時，scrollBy(0, y) 會播動畫，
    // 讀者正在捲的那一下（空白鍵、滾輪）會被它打斷，幾乎捲不動
    if (Math.abs(offset) > 0.5) {
      window.scrollBy({ top: offset, behavior: "instant" });
    }
  }

  // 包装执行 DOM 修改的回调函数，并在前后自动完成视口滚动稳定保护。
  // 寫入或移除譯文都經過這裡，所以也在這裡通知章節 iframe 的版面監看（見 libs/hostRelayout.js）；
  // temporary 是懸停時暫時顯示原文這類馬上會還原的變動，不請閱讀器重排。
  // 可以巢狀呼叫：外層已在保護時只執行變動，由最外層量一次、還原一次、通知一次，
  // 一次改很多段（清掉整頁譯文、切換僅顯示譯文）就不會每段都強迫瀏覽器重新排版。
  // batch 給這類整批工作的外層用：等到裡面第一個變動之前才量，整批沒有變動就完全不量
  #withViewportAnchor(callback, { temporary = false, batch = false } = {}) {
    const outer = this.#viewportAnchorScope;
    if (outer) {
      if (!batch) {
        if (!outer.captured) {
          outer.captured = true;
          outer.anchor = this.#captureViewportAnchor();
        }
        // 外層是暫時的變動也一樣：裡面有真正的變動，結束時就要請閱讀器重排
        if (!temporary) outer.relayout = true;
      }
      return callback();
    }

    const scope = {
      captured: !batch,
      // 懸停時暫時顯示原文不量、不補償：使用者看的是滑鼠底下那一段，它的開頭本來就不會動。
      // 照畫面中間的段落把頁面捲回去的話，滑鼠底下的段落反而被捲走，原文一出現就又收起來
      anchor: batch || temporary ? null : this.#captureViewportAnchor(),
      relayout: !batch && !temporary,
    };
    this.#viewportAnchorScope = scope;
    try {
      return callback();
    } finally {
      this.#viewportAnchorScope = null;
      this.#restoreViewportAnchor(scope.anchor);
      if (scope.relayout) {
        this.#hostRelayout?.schedule();
      }
    }
  }

  // 忽略元素
  get #ignoreSelector() {
    if (this.#rule.scanAll === "true" || this.#rule.isPlainText) {
      return Translator.KISS_IGNORE_SELECTOR;
    }

    const selectors = [Translator.KISS_IGNORE_SELECTOR];
    if (this.#rule.autoScan !== "false") {
      selectors.push(Translator.BUILTIN_IGNORE_SELECTOR);
    }

    const userSelector = this.#rule.ignoreSelector?.trim();
    if (userSelector) {
      selectors.push(userSelector);
    }

    return selectors.join(", ");
  }

  #isIgnoredElement(node) {
    return (
      node?.nodeType === Node.ELEMENT_NODE &&
      node.matches?.(this.#ignoreSelector)
    );
  }

  // 內建的公式清單與原樣保留的標籤要不要套用：「掃描全部節點」與純文字模式是使用者要全部都翻（同 #ignoreSelector）
  get #builtinKeepOn() {
    return !(this.#rule.scanAll === "true" || this.#rule.isPlainText);
  }

  // 整個換成一個占位符、原樣放回譯文的行內元素：規則的 keepSelector，加上內建的公式清單。
  // #shouldBreak 與序列化共用，兩邊的判斷才會一致；label 是選擇器寫錯時記錄用的說明
  #matchesKeep(node, label) {
    if (
      this.#builtinKeepOn &&
      node.matches?.(Translator.BUILTIN_KEEP_SELECTOR)
    ) {
      return true;
    }
    try {
      return node.matches(this.#rule.keepSelector);
    } catch (err) {
      kissLog(label, this.#rule.keepSelector, err);
      return false;
    }
  }

  #matchesBlockSelector(node) {
    const selector = this.#rule.blockSelector?.trim();
    if (
      !selector ||
      this.#blockSelectorInvalid ||
      !Translator.isElement(node)
    ) {
      return false;
    }

    try {
      return node.matches(selector);
    } catch (err) {
      this.#blockSelectorInvalid = true;
      kissLog("invalid blockSelector", err);
      return false;
    }
  }

  // 規則的 selectStyle／parentStyle／grandStyle 改過的行內樣式（段落、上一層、上兩層，預設會解開「最多顯示幾行」、
  // 固定高度這類限制，免得譯文被截掉）：元素 → Map(屬性 → 改之前網頁自己的值與優先順序，以及寫上去之後讀回來的值)。
  // 關閉翻譯、停止時照這份放回去（見 #restoreAppendedStyles）。重新掃描時不放回、也不跟著 #resetOptions 清掉：
  // 譯文馬上又會放上去，放回去的話限制會一收一放；凍結的翻譯器譯文留著，版面也留著。
  // WeakMap 不會抓著網頁已經丟掉的元素；它不能列舉，另外用 WeakRef 記一份走得完的清單
  #appendedStyles = new WeakMap();
  #appendedStyleRefs = new Set();

  #appendCssText(node, cssText, label) {
    if (typeof cssText !== "string" || !cssText.trim()) return;

    try {
      const style = node?.style;
      if (
        !style ||
        typeof style !== "object" ||
        typeof style.cssText !== "string"
      ) {
        return;
      }

      const before = Translator.readInlineStyle(style);
      style.cssText = `${style.cssText || ""}${cssText}`;
      if (before) {
        this.#rememberAppendedStyle(node, before);
      }
    } catch (err) {
      kissLog("append rule style error", label, err);
    }
  }

  // 行內樣式目前的每個屬性（屬性 → { value, priority }）。簡寫屬性會展開成個別屬性，
  // 記錄與放回都照個別屬性，使用者自訂樣式寫了簡寫也一樣。不是 CSSStyleDeclaration 時回傳 null（只附加、不記錄）
  static readInlineStyle(style) {
    if (
      typeof style?.getPropertyValue !== "function" ||
      typeof style.getPropertyPriority !== "function" ||
      typeof style.length !== "number"
    ) {
      return null;
    }
    const props = new Map();
    for (let i = 0; i < style.length; i += 1) {
      const name = style[i];
      props.set(name, {
        value: style.getPropertyValue(name),
        priority: style.getPropertyPriority(name),
      });
    }
    return props;
  }

  // 比較附加前後的行內樣式，記下這次改到的屬性改之前的值。同一個元素可能是好幾段的段落、上一層或上兩層，
  // 每翻好一段就再附加一次：只有第一次、或網頁在我們上一次寫入之後自己改過時，才更新「改之前的值」。
  // 跟寫上去之後讀回來的值比（瀏覽器會正規化寫法），不跟規則字串比
  #rememberAppendedStyle(node, before) {
    const after = Translator.readInlineStyle(node.style);
    if (!after) return;
    const none = { value: "", priority: "" };
    let record = this.#appendedStyles.get(node);
    new Set([...before.keys(), ...after.keys()]).forEach((name) => {
      const old = before.get(name) || none;
      const now = after.get(name) || none;
      if (old.value === now.value && old.priority === now.priority) return;
      if (!record) {
        record = new Map();
        this.#appendedStyles.set(node, record);
        this.#trackStyledNode(node);
      }
      const saved = record.get(name);
      const pageChanged =
        !saved ||
        saved.written !== old.value ||
        saved.writtenPriority !== old.priority;
      record.set(name, {
        value: pageChanged ? old.value : saved.value,
        priority: pageChanged ? old.priority : saved.priority,
        written: now.value,
        writtenPriority: now.priority,
      });
    });
  }

  // 只用 WeakRef 記著改過樣式的元素；網頁丟掉的元素被回收之後，清單裡留下的空殼每多 500 筆清一次
  #trackStyledNode(node) {
    const WeakRefImpl = globalThis.WeakRef;
    const ref =
      typeof WeakRefImpl === "function"
        ? new WeakRefImpl(node)
        : { deref: () => node };
    this.#appendedStyleRefs.add(ref);
    if (this.#appendedStyleRefs.size % 500 === 0) {
      this.#appendedStyleRefs.forEach((item) => {
        if (!item.deref()) this.#appendedStyleRefs.delete(item);
      });
    }
  }

  // 關閉翻譯、停止時把規則附加的行內樣式放回網頁原本的樣子：原本有的值與優先順序照原樣放回，原本沒有的拿掉。
  // 網頁在我們寫入之後自己改過的屬性不動（那是網頁現在要的樣子）。
  // 有東西要放回時才包進錨點保護：放回「最多兩行」會改變段落高度，要補償捲動位置、請閱讀器重排
  #restoreAppendedStyles() {
    if (!this.#appendedStyleRefs.size) return;
    const changes = [];
    this.#appendedStyleRefs.forEach((ref) => {
      const node = ref.deref();
      const record = node && this.#appendedStyles.get(node);
      if (!record) return;
      this.#appendedStyles.delete(node);
      try {
        const style = node.style;
        record.forEach((saved, name) => {
          if (
            style.getPropertyValue(name) === saved.written &&
            style.getPropertyPriority(name) === saved.writtenPriority
          ) {
            changes.push([style, name, saved]);
          }
        });
      } catch (err) {
        kissLog("read rule style error", err);
      }
    });
    this.#appendedStyleRefs.clear();
    if (!changes.length) return;

    this.#withViewportAnchor(() =>
      changes.forEach(([style, name, saved]) => {
        try {
          if (saved.value) {
            style.setProperty(name, saved.value, saved.priority);
          } else {
            style.removeProperty(name);
          }
        } catch (err) {
          kissLog("restore rule style error", name, err);
        }
      })
    );
  }

  #isBlockNode(node) {
    if (this.#matchesBlockSelector(node)) return true;
    return Translator.isBlockNode(node);
  }

  #hasBlockNode(node) {
    if (!Translator.isElementOrFragment(node)) return false;
    for (const child of node.childNodes) {
      if (this.#isBlockNode(child)) {
        return true;
      }
    }
    return false;
  }

  #getPlainTextChunkLimit() {
    const maxLength = Number(this.#setting.maxLength);
    // 单个纯文本块必须小于 maxLength，避免后续 #isInvalidText 直接过滤。
    const hardLimit = Number.isFinite(maxLength)
      ? Math.max(1, maxLength - 1)
      : 3000;

    // 控制默认块大小，避免纯文本页面一次请求过长文本。
    return Math.min(3000, hardLimit);
  }

  #findPlainTextBreakIndex(text, limit) {
    const slice = text.slice(0, limit + 1);
    let breakIndex = -1;
    // 优先在句尾或换行处切分，减少把一句话截断的概率。
    const naturalBreakRegex = /(?:[。！？]+|[.?!]+(?=\s+|$)|\n+)/g;
    let match;

    while ((match = naturalBreakRegex.exec(slice)) !== null) {
      const candidate = match.index + match[0].length;
      if (candidate > 0 && candidate <= limit) {
        breakIndex = candidate;
      }
    }

    if (breakIndex > Math.floor(limit * 0.4)) {
      return breakIndex;
    }

    for (let i = limit; i > Math.floor(limit * 0.4); i--) {
      if (/\s/.test(text[i - 1])) {
        return i;
      }
    }

    return limit;
  }

  #readPlainTextNewline(source, offset) {
    let count = 0;
    let nextOffset = offset;

    while (nextOffset < source.length) {
      const char = source[nextOffset];
      if (char === "\r") {
        count++;
        nextOffset += source[nextOffset + 1] === "\n" ? 2 : 1;
      } else if (char === "\n") {
        count++;
        nextOffset++;
      } else {
        break;
      }
    }

    return count ? { count, nextOffset } : null;
  }

  #findPlainTextLineEnd(source, offset) {
    let cursor = offset;

    while (cursor < source.length) {
      const char = source[cursor];
      if (char === "\r" || char === "\n") break;
      cursor++;
    }

    return cursor;
  }

  #readNextPlainTextChunk(source, offset, limit) {
    if (offset >= source.length) return null;

    const newline = this.#readPlainTextNewline(source, offset);
    if (newline) {
      return {
        type: "break",
        count: Math.max(0, newline.count - 1),
        nextOffset: newline.nextOffset,
      };
    }

    const lineEnd = this.#findPlainTextLineEnd(source, offset);
    const lineLength = lineEnd - offset;

    if (lineLength <= limit) {
      return {
        type: "text",
        value: source.slice(offset, lineEnd),
        nextOffset: lineEnd,
      };
    }

    // 超长单行继续按自然边界或硬上限拆分，保证每个 span 可单独翻译。
    const splitIndex = this.#findPlainTextBreakIndex(
      source.slice(offset, lineEnd),
      limit
    );

    return {
      type: "text",
      value: source.slice(offset, offset + splitIndex),
      nextOffset: offset + splitIndex,
    };
  }

  #createPlainTextChunkNode(chunk) {
    if (chunk.type !== "text" || !chunk.value) return null;

    const span = document.createElement("span");
    span.style.cssText = "display: block; white-space: pre-wrap;";
    span.textContent = chunk.value;

    return span;
  }

  #appendPlainTextPreBatch(pre, state, isInitialBatch = false) {
    if (
      state.runId !== this.#runId ||
      !pre.isConnected ||
      !this.#rule.isPlainText
    ) {
      this.#plainTextPreprocessingNodes.delete(pre);
      return;
    }

    const limit = this.#getPlainTextChunkLimit();
    const maxNodes = isInitialBatch ? 20 : 100;
    const maxDuration = isInitialBatch ? Infinity : 10;
    const startedAt = performance.now?.() || Date.now();
    const fragment = document.createDocumentFragment();
    const textNodes = [];
    let nodeCount = 0;

    while (
      (state.offset < state.source.length || state.pendingBreaks > 0) &&
      nodeCount < maxNodes
    ) {
      if (state.pendingBreaks > 0) {
        fragment.appendChild(document.createElement("br"));
        state.pendingBreaks--;
        nodeCount++;
        continue;
      }

      const chunk = this.#readNextPlainTextChunk(
        state.source,
        state.offset,
        limit
      );
      if (!chunk) break;

      state.offset = chunk.nextOffset;

      if (chunk.type === "break") {
        // 一个换行只结束当前 span；连续换行额外生成 br 来保留空白行。
        state.pendingBreaks += chunk.count;
      } else {
        const node = this.#createPlainTextChunkNode(chunk);
        if (node) {
          fragment.appendChild(node);
          textNodes.push(node);
          nodeCount++;
        }
      }

      if (
        !isInitialBatch &&
        nodeCount > 0 &&
        (performance.now?.() || Date.now()) - startedAt >= maxDuration
      ) {
        break;
      }
    }

    if (fragment.childNodes.length) {
      pre.appendChild(fragment);
      textNodes.forEach((node) => this.#startObserveNode(node));
    }

    if (state.offset < state.source.length || state.pendingBreaks > 0) {
      scheduleIdle(() => this.#appendPlainTextPreBatch(pre, state), 100);
    } else {
      this.#plainTextPreprocessingNodes.delete(pre);
    }
  }

  #initPlainTextPre(pre) {
    if (pre.dataset.kissPreprocessed === "true") {
      return;
    }

    // 使用 textContent 读取纯文本，避免把 <tag> 这类内容重新解析成 HTML。
    const state = {
      source: pre.textContent || "",
      offset: 0,
      runId: this.#runId,
      pendingBreaks: 0,
    };

    pre.dataset.kissPreprocessed = "true";
    this.#plainTextPreprocessingNodes.add(pre);
    pre.replaceChildren();
    this.#appendPlainTextPreBatch(pre, state, true);
  }

  // 接口参数
  // todo: 不用频繁查找计算
  get #apiSetting() {
    // return (
    //   this.#setting.transApis.find(
    //     (api) => api.apiSlug === this.#rule.apiSlug
    //   ) || DEFAULT_API_SETTING
    // );
    return this.#apisMap.get(this.#rule.apiSlug) || DEFAULT_API_SETTING;
  }

  get #transAllnow() {
    const apiValue = this.#apisMap.get(this.#rule.apiSlug)?.transAllnow;
    if (apiValue !== undefined) {
      return apiValue === true || apiValue === "true";
    }

    return (
      this.#setting.transAllnow === true || this.#setting.transAllnow === "true"
    );
  }

  get #rootMargin() {
    const apiValue = this.#apisMap.get(this.#rule.apiSlug)?.rootMargin;
    const legacyValue = this.#setting.rootMargin;
    const value =
      apiValue !== undefined && apiValue !== ""
        ? apiValue
        : legacyValue !== undefined && legacyValue !== ""
          ? legacyValue
          : 500;
    const rootMargin = Number(value);

    return Number.isFinite(rootMargin) ? rootMargin : 500;
  }

  // 占位符配置（包含正则）
  get #placeholderConfig() {
    if (this.#placeholderCache) {
      return this.#placeholderCache;
    }

    const [startDelimiter, endDelimiter] =
      this.#apiSetting.placeholder.split(" ");

    // 确保 placetag 始终是字符串（兼容旧配置可能是数组）
    let tagName = this.#apiSetting.placetag;
    if (Array.isArray(tagName)) {
      tagName = tagName[0] || "i";
    }
    if (typeof tagName !== "string") {
      tagName = "i"; // 默认值
    }

    const format = this.#apiSetting.placetagFormat || "compact"; // 占位符格式
    const safeTag = "span";

    // 1. 缓存常用还原正则
    let openRegex, closeRegex;
    if (format === "attribute") {
      openRegex = new RegExp(`<${tagName}\\s+i=(\\d+)>`, "gi");
      closeRegex = new RegExp(`<\\/${tagName}>`, "gi");
    } else {
      openRegex = new RegExp(`<${tagName}(\\d+)>`, "gi");
      closeRegex = new RegExp(`<\\/${tagName}(\\d+)>`, "gi");
    }

    // 2. 创建普通占位符正则（标签占位符在restoreFromTranslation中单独处理）
    // 只匹配普通占位符 {{1}}, {{2}} 等
    const escapedStart = Translator.escapeRegex(startDelimiter);
    const escapedEnd = Translator.escapeRegex(endDelimiter);
    const placeholderPattern = `${escapedStart}\\d+${escapedEnd}`;
    const placeholderRegex = new RegExp(placeholderPattern, "g");

    const result = {
      startDelimiter,
      endDelimiter,
      tagName,
      format,
      safeTag,
      openRegex,
      closeRegex,
      placeholderRegex,
    };

    this.#placeholderCache = result;
    return result;
  }

  constructor({ rule = {}, setting = {}, favWords = [], runtimeOverrides }) {
    this.#setting = { ...Translator.DEFAULT_OPTIONS, ...setting };
    this.#rule = { ...Translator.DEFAULT_RULE, ...rule, isPlainText: false };
    // SPA 換頁重建翻譯器時，管理器把上一個實例的紀錄交接過來（規則本身已經含這些值）
    this.#runtimeOverrides = pickRuntimeRulePatch(runtimeOverrides);
    this.#favWords = favWords;
    this.#apisMap = new Map(
      this.#setting.transApis.map((api) => [api.apiSlug, api])
    );

    this.#eventName = genEventName();
    this.#combinedSkipsRegex = new RegExp(
      Translator.BUILTIN_SKIP_PATTERNS.map((r) => `(${r.source})`).join("|")
    );

    this.#parseTerms(this.#rule.terms);
    // this.#parseAITerms(this.#rule.aiTerms);
    this.#glossary = parseAITerms(this.#rule.aiTerms);
    this.#createTextStyles();

    this.#boundMouseMoveHandler = this.#handleMouseMove.bind(this);
    this.#boundKeyDownHandler = this.#handleKeyDown.bind(this);

    const relayout = createHostRelayout({
      // 還在載入中的譯文（aria-busy）先不量，等這一頁的譯文都回來再請閱讀器重排
      busySelector: `${this.#translationTagName} [aria-busy="true"]`,
      createPlace: () =>
        createReaderPlace({
          wrapperSelector: `.${Translator.KISS_CLASS.warpper}`,
        }),
    });
    this.#hostRelayout = relayout;
    if (relayout) {
      this.#stopPageWatch = watchPageShown(
        () => {
          // 先照閱讀器的規則記下讀到哪裡，再動這一頁的內容
          relayout.pageStopped(true);
          this.#syncPage();
        },
        window,
        {
          onMove: relayout.pageMoving,
          onAway: () => relayout.pageStopped(false),
        }
      );
    }
    this.#io = this.#createIntersectionObserver();
    this.#mo = this.#createMutationObserver();
    this.#dmm = this.#createDebounceMouseMover();

    this.#windowMessageHandler = this.#handleWindowMessage.bind(this);
    this.#debouncedFindShadowRoot = debounce(
      this.#findAndObserveShadowRoot.bind(this),
      300
    );

    // 鼠标悬停翻译
    if (this.#setting.mouseHoverSetting.useMouseHover) {
      this.#enableMouseHover();
    }

    // 仅显示译文模式下悬浮恢复原文
    if (
      this.#rule.transOnly === "true" &&
      this.#rule.transOnlyRevert === "true"
    ) {
      this.#enableTransOnlyRevert();
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => this.#run());
    } else {
      this.#run();
    }
  }

  // 启动
  #run() {
    if (this.#rule.transOpen === "true") {
      this.enable();
    } else if (this.#setting.preInit) {
      this.#init();
    }
  }

  // 初始化
  #init() {
    // 凍結之後不能再掛回觀察者（懸停翻譯排好的防抖可能晚一步才執行到這裡）
    if (this.#frozen) return;
    this.#isInitialized = true;
    this.#scanAllnow = this.#transAllnow;

    // 注入JS/CSS
    this.#initInjector();

    // 纯文本预处理
    if (this.#rule.isPlainText) {
      document.querySelectorAll("pre").forEach((pre) => {
        this.#initPlainTextPre(pre);
      });
    }

    // 查找根节点并扫描
    document
      .querySelectorAll(this.#rule.rootsSelector || "body")
      .forEach((root) => {
        this.#startObserveRoot(root);
      });

    if (this.#rule.scanAll === "true" || this.#rule.hasShadowroot === "true") {
      this.#attachShadowRootListener();
      this.#findAndObserveShadowRoot();
    }
  }

  #handleWindowMessage(event) {
    if (event.data?.type === "KISS_SHADOW_ROOT_CREATED") {
      this.#debouncedFindShadowRoot();
    }
  }

  #attachShadowRootListener() {
    if (!this.#isShadowRootJsInjected) {
      const id = "kiss-translator-inject-shadowroot-js";
      injectJs(INJECTOR.shadowroot, id);

      this.#isShadowRootJsInjected = true;
    }

    window.addEventListener("message", this.#windowMessageHandler);
  }

  #removeShadowRootListener() {
    window.removeEventListener("message", this.#windowMessageHandler);
  }

  // 查找现有的所有shadowroot
  #findAndObserveShadowRoot() {
    try {
      this.#findAllShadowRoots().forEach((shadowRoot) => {
        this.#startObserveShadowRoot(shadowRoot);
      });
    } catch (err) {
      kissLog("findAllShadowRoots", err);
    }
  }

  // 创建样式
  #createTextStyles() {
    const [textClass, textStyles] = genTextClass(this.#setting.customStyles);
    this.#textClass = textClass;
    this.#textStylesRaw = textStyles;

    try {
      const textSheet = new CSSStyleSheet();
      textSheet.replaceSync(textStyles);
      this.#textSheet = textSheet;
    } catch (err) {
      kissLog("createTextStyles: CSSStyleSheet not available", err);
      // CSSStyleSheet 在当前环境不可用（Firefox 内容脚本等），改用内联 <style>
      this.#useSheetFallback = true;
    }
  }

  // 注入样式（优先 adoptedStyleSheets，失败时回退到 <style>）
  #injectSheet(shadowRoot) {
    if (this.#useSheetFallback || !this.#textSheet) {
      this.#injectSheetFallback(shadowRoot);
      return;
    }

    try {
      if (!shadowRoot.adoptedStyleSheets.includes(this.#textSheet)) {
        shadowRoot.adoptedStyleSheets = [
          ...shadowRoot.adoptedStyleSheets,
          this.#textSheet,
        ];
      }
    } catch {
      // Firefox 跨作用域限制：内容脚本的 CSSStyleSheet 无法赋值给页面 ShadowRoot
      this.#useSheetFallback = true;
      this.#injectSheetFallback(shadowRoot);
    }
  }

  // 回退方案：通过内联 <style> 元素注入样式（兼容 Firefox）
  #injectSheetFallback(shadowRoot) {
    const fallbackStyleId = `${DOM_PREFIX}-fallback-style`;
    if (shadowRoot.getElementById(fallbackStyleId)) return;

    const style = document.createElement("style");
    style.id = fallbackStyleId;
    style.textContent = this.#textStylesRaw || "";
    shadowRoot.append(style);
  }

  // 解析专业术语字符串
  #parseTerms(termsString) {
    this.#termValues = [];
    this.#combinedTermsRegex = null;

    if (!termsString || typeof termsString !== "string") return;

    const termPatterns = [];
    const lines = termsString.split(/\n|;/); // 按换行或分号分割

    for (const line of lines) {
      const trimmedLine = line.trim();
      if (!trimmedLine) continue;

      let lastCommaIndex = trimmedLine.lastIndexOf(",");
      if (lastCommaIndex === -1) {
        lastCommaIndex = trimmedLine.length;
      }
      const key = trimmedLine.substring(0, lastCommaIndex).trim();
      const value = trimmedLine.substring(lastCommaIndex + 1).trim();

      if (key) {
        try {
          new RegExp(key);
          termPatterns.push(`(${key})`);
          this.#termValues.push(value);
        } catch (err) {
          kissLog(`Invalid RegExp for term: "${key}"`, err);
        }
      }
    }

    if (termPatterns.length > 0) {
      this.#combinedTermsRegex = new RegExp(termPatterns.join("|"), "g");
    }
  }

  // #parseAITerms(termsString) {
  //   if (!termsString || typeof termsString !== "string") return;

  //   try {
  //     this.#glossary = Object.fromEntries(
  //       termsString
  //         .split(/\n|;/)
  //         .map((line) => {
  //           const [k = "", v = ""] = line.split(",").map((s) => s.trim());
  //           return [k, v];
  //         })
  //         .filter(([k]) => k)
  //     );
  //   } catch (err) {
  //     kissLog("parse aiterms", err);
  //   }
  // }

  // // todo: 利用AI总结
  // #getDocDescription() {
  //   try {
  //     const meta = document.querySelector('meta[name="description"]');
  //     const description = meta?.getAttribute("content") || "";
  //     return truncateWords(description);
  //   } catch (err) {
  //     kissLog("get description", err);
  //   }
  //   return "";
  // }

  // 监控翻译单元的可见性
  #createIntersectionObserver() {
    const { transInterval } = this.#setting;
    const rootMargin = this.#rootMargin;

    // 第一批進入畫面的段落馬上處理（同一輪回呼的段落一起），
    // 接著連續捲進來的段落再照 transInterval 合併
    const pending = new Set();
    const isPassing = createPassingCheck();
    const flush = debounceLeading(() => {
      // 在閱讀器裡跳到同一章的別的地方：正在滑過中間的好幾頁，等停好再看眼前是哪些段落。
      // 現在就處理的話，沒有人看的也送了，載入中的符號還會先把要去的那一頁往後推
      if (this.#hostRelayout && isPassing()) {
        flush();
        return;
      }
      const nodes = this.#takeOnScreen(pending);
      // 同一批段落的變動（切換僅顯示譯文、調整譯文位置、放上載入中的容器）只量一次版面
      this.#withViewportAnchor(
        () => {
          this.#syncNodes(nodes);
          // 一段都沒挑到時也要呼叫：跨頁的長段落一直在畫面上，它後面的段落還是要先翻好
          this.#translateAhead();
        },
        { batch: true }
      );
    }, transInterval);

    return new IntersectionObserver(
      (entries) => {
        let hasLeft = false;
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            this.#viewNodes.add(entry.target);
            pending.add(entry.target);
            flush();
          } else {
            this.#viewNodes.delete(entry.target);
            hasLeft = true;
          }
        });
        // 閱讀器裡翻到（或直接打開）整頁都是同一段中間的那一頁時，沒有段落進來，
        // 觀察者只會說剛才那些不在畫面上了；這時也要看一次眼前是哪一段（見 #findContinuedNode）
        if (hasLeft && this.#hostRelayout && this.#enabled) flush();
      },
      { threshold: 0.01, rootMargin: `${rootMargin}px 0px ${rootMargin}px 0px` }
    );
  }

  // 觀察者回報過的段落（pending）裡，挑出現在要處理的，照先後排好；挑走的從 pending 拿掉。
  // 快速捲到底、在閱讀器裡連翻好幾頁時，經過的段落都會被回報，輪到處理時大多早就離開觀察範圍了。
  // 沒有人在看的不處理：送了一樣要付費，還要排在讀者停下來的地方前面。
  // 略過的段落沒有留下「處理過」的記號，捲回來時觀察者會再回報，那時才翻
  #takeOnScreen(pending) {
    const nodes = [...pending].filter((node) => this.#viewNodes.has(node));
    pending.clear();

    if (this.#hostRelayout) {
      // 閱讀器的章節 iframe 維持文件順序：只有目前這一頁會被回報，後面的由 #translateAhead 接手。
      // 從前面的頁延續到這一頁的那一段不會被回報，要另外找
      const continued = this.#takeContinued();
      return continued ? [continued, ...nodes] : nodes;
    }

    // 沒開翻譯時先後沒有差別，不必為了排順序量版面（大多數網頁都沒開）
    if (!this.#enabled) return nodes;
    // 一般網頁的 rootMargin 會把畫面上下一大段也算進來，照文件順序處理時，
    // 畫面上方看不到的段落會排在前面、先佔滿第一批請求。改成先處理畫面上的，
    // 再處理下方（接下來會讀到）的，最後才是上方的；範圍裡的段落都會送，只是先後不同。
    // 每一區裡面維持原本的文件順序，不照遠近上下交錯：同一批請求是一起交給 AI 的，
    // 連續的段落才有前後文可以參考
    const bands = new Map(
      nodes.map((node) => [node, this.#viewportBand(node)])
    );
    return nodes.sort((a, b) => bands.get(a) - bands.get(b));
  }

  // 閱讀器裡從前面的頁延續到這一頁的段落：觀察者說它不在畫面上，讀者卻看得到（見 libs/readAhead.js）。
  // 可能只佔最上面幾行，也可能整頁都是它。譯文放進來之後版面會動，所以要用的時候才找，不記下來
  #findContinuedNode() {
    if (!this.#hostRelayout) return null;
    return findContinued({
      first: this.#firstViewNode(),
      area: getReaderVisibleArea(),
      root: document,
      isUnit: (el) => this.#observedNodes.has(el),
      skip: (el) => el.localName === this.#translationTagName,
      pageAt: (x) => getReaderPageBounds(x),
    });
  }

  // 延續過來的那一段。要翻譯的先記下來，它的譯文自成一塊（見 #separate）
  #takeContinued() {
    const node = this.#findContinuedNode();
    if (node && !this.#isUpToDate(node)) this.#continuedHosts.add(node);
    return node;
  }

  // 把這幾段改成和現在的規則一樣。先一次看好哪幾段的開頭在前面的頁：邊改邊看的話，
  // 每改一段瀏覽器就要重新排版一次
  #syncNodes(nodes) {
    const area = this.#hostRelayout && getReaderVisibleArea();
    const isContinuing = nodes.map((node) => this.#startsBefore(node, area));
    nodes.forEach((node, i) =>
      this.#performSyncNode(node, { isContinuing: isContinuing[i] })
    );
  }

  // 翻過了，服務和語言也和現在一樣：不用重翻，最多只差顯示方式
  #isUpToDate(node) {
    const appliedRule = this.#processedNodes.get(node);
    return Boolean(appliedRule && !this.#needsRetranslate(appliedRule));
  }

  // 開頭在眼前這一頁（area）的前面
  #startsBefore(node, area) {
    const start = area && node.getClientRects()[0];
    return Boolean(start && start.right <= area.left);
  }

  // 眼前這一頁（area）看得到這一段的原文
  #showsOriginal(node, area) {
    return Array.from(this.#findTranslationWrappers(node)).some((wrapper) => {
      const { nodes, isHide } = this.#translationNodes.get(wrapper) || {};
      if (!nodes?.length || isHide) return false;
      const range = document.createRange();
      range.setStartBefore(nodes[0]);
      range.setEndAfter(nodes[nodes.length - 1]);
      return Array.from(range.getClientRects()).some(
        ({ left, right }) => right > area.left && left < area.right
      );
    });
  }

  // 翻到的那一頁可能沒有任何段落是從那裡開始的（整頁都是同一段的中間，或只剩一段的結尾）。
  // 剛離開的那一頁也沒有的話（在另一章、整頁都是插圖），#io 什麼都不會說；雙頁並排、翻頁的動畫
  // 還在跑時也可能沒找到。所以每次翻頁停好都再看一次眼前的這一段（見 watchPageShown）。
  // 翻好的也再看一次顯示方式：往回翻、還在滑的時候就回報的段落，那時開頭還在前面的頁，先沒有改
  // （見 #syncDisplayOnly），之後一直看得到，不會再回報。
  // 其他還沒翻的照 #io 回報的處理；翻過的（包含失敗的）不會因為這樣重送
  #syncPage() {
    if (!this.#enabled) return;
    const continued = this.#takeContinued();
    const nodes = [...this.#viewNodes].filter(
      (node) => node.isConnected && this.#isUpToDate(node)
    );
    if (continued) nodes.unshift(continued);
    this.#withViewportAnchor(() => this.#syncNodes(nodes), { batch: true });
  }

  // 段落在真正的畫面的哪一區：就在畫面上是 0，在下方（rootMargin 多看的那一段）是 1，在上方是 2，
  // 數字小的先處理。輪到處理時才量，不用觀察者回報時帶的位置：往下捲時段落都是從畫面下方進到範圍裡的，
  // 停下來時回報的位置已經過期，早就捲到上面去的段落會排在眼前的段落前面。
  // 這時還沒有開始改頁面，量幾段都只排一次版；量不到（全部是 0）時當成在畫面上，順序就是文件順序
  #viewportBand(node) {
    const { top, bottom } = node.getBoundingClientRect();
    const height = window.innerHeight;
    if (!(height > 0)) return 0;
    if (top > height) return 1;
    if (bottom < 0) return 2;
    return 0;
  }

  // 段落現在是不是真的在畫面上（「先翻畫面上的段落」與「重新翻譯畫面上的段落」共用）。
  // 閱讀器的章節 iframe：#viewNodes 就是目前這一頁（外殼把其他頁裁掉了，rootMargin 只往上下多看，
  // 章節是往右一欄一欄排）；一般網頁的 #viewNodes 還含 rootMargin 多看的上下一大段，要對照真正的視窗
  // 同源的子 iframe：#viewNodes 是對照頂層視窗加 rootMargin 觀察的，iframe 本身可能整個在畫面外、
  // 只是還在 rootMargin 範圍內，所以要一層一層換算到外層的視窗，每一層都看得到才算。
  // 跨來源的外層讀不到 frameElement，停在那一層（瀏覽器本來就不對跨來源的 iframe 套 rootMargin）
  #isOnScreen(node) {
    if (!node?.isConnected) return false;
    if (this.#hostRelayout) return this.#viewNodes.has(node);
    const rect = node.getBoundingClientRect?.();
    if (!rect || !(rect.width || rect.height)) return false;
    let { top, bottom, left, right } = rect;
    let win = window;
    for (let depth = 0; depth < 10; depth += 1) {
      const height = win.innerHeight;
      const width = win.innerWidth;
      if (!(bottom > 0 && top < height && right > 0 && left < width)) {
        return false;
      }
      let frame = null;
      try {
        frame = win.frameElement;
      } catch {
        frame = null;
      }
      const parentWin = frame?.ownerDocument?.defaultView;
      if (!frame || !parentWin || parentWin === win) return true;
      // 裁到這一層看得到的部分，再換成外層視窗的座標（iframe 的位置加上邊框）
      const frameRect = frame.getBoundingClientRect();
      const offsetTop = frameRect.top + (frame.clientTop || 0);
      const offsetLeft = frameRect.left + (frame.clientLeft || 0);
      top = Math.max(top, 0) + offsetTop;
      bottom = Math.min(bottom, height) + offsetTop;
      left = Math.max(left, 0) + offsetLeft;
      right = Math.min(right, width) + offsetLeft;
      win = parentWin;
    }
    return true;
  }

  // 這個 frame 量得到自己在頂層視窗裡的位置嗎：頂層本身，或一路往外的 frameElement 都讀得到（同源）。
  // 跨來源的子 iframe 讀不到外層（frameElement 是 null），#isOnScreen 只能對照 iframe 自己的視窗
  #canReachTopViewport() {
    let win = window;
    for (let depth = 0; depth < 10; depth += 1) {
      let frame = null;
      try {
        frame = win.frameElement;
      } catch {
        frame = null;
      }
      if (!frame) {
        let parent = null;
        try {
          parent = win.parent;
        } catch {
          parent = null;
        }
        // 沒有外層（頂層）才算量得到；外層存在卻讀不到 frameElement 就是跨來源
        return !parent || parent === win;
      }
      const parentWin = frame.ownerDocument?.defaultView;
      if (!parentWin || parentWin === win) return false;
      win = parentWin;
    }
    return false;
  }

  // 給批次佇列的急件判斷：組下一批時，這一組的段落還在畫面上就先放（見 libs/batchQueue.js）。
  // 快速連翻好幾頁（或在長網頁一路往下捲）時，讀者停下來看的這一頁不用等前面幾頁先送完。
  // 佇列每次組批都會對每一筆在等的任務問一次：先用 #viewNodes 擋掉觀察範圍外的段落（O(1)），
  // 一般網頁在範圍內的才量位置，同一次組批中間沒有改動頁面，瀏覽器只會排一次版。
  // 關掉翻譯或凍結之後一律回答不急，佇列照原本的先後
  #urgencyOf(hostNode) {
    return () =>
      this.#enabled &&
      !this.#frozen &&
      this.#viewNodes.has(hostNode) &&
      this.#isOnScreen(hostNode);
  }

  // 閱讀器的章節 iframe（Kobo）：畫面上的段落處理完，照文件順序再先翻後面差不多一個畫面的段落，
  // 翻到下一頁時譯文已經在了（為什麼不用 rootMargin、份量怎麼算，見 libs/readAhead.js）。
  // 一般網頁不做：上下捲動的頁面靠 rootMargin 就會先翻好。
  #translateAhead() {
    if (!this.#hostRelayout || !this.#enabled) return;

    const ahead = pickReadAhead({
      visible: this.#viewNodes,
      root: document,
      isUnit: (el) => this.#observedNodes.has(el),
      isDone: (el) => this.#processedNodes.has(el),
      textLength: (el) => this.#originalTextLength(el),
      skip: (el) => el.localName === this.#translationTagName,
    });
    ahead.forEach((node) => this.#processNode(node));
  }

  // 段落的原文字數：不算已經放進段落裡的譯文。
  // 「僅顯示譯文」時原文收在譯文容器的備份（template）裡，段落的 textContent 讀不到，要加回來；
  // 否則翻好的段落都算 0 個字，先翻的份量只剩下限，後面翻好的段落也不佔份量。
  // 看備份而不看 #translationNodes 的 isHide：懸停暫時顯示原文時原文回到段落裡、備份是空的，
  // 兩邊加起來才不會算兩次
  #originalTextLength(node) {
    let length = node.textContent?.length || 0;
    node.querySelectorAll?.(this.#translationTagName).forEach((el) => {
      // 譯文裡面還有一個（見 libs/readerPlace.js 的替身）：外層已經算過了
      if (el.parentElement?.closest(this.#translationTagName)) return;
      length -= el.textContent?.length || 0;
      length +=
        this.#getTranslationBackup(el)?.content?.textContent?.length || 0;
    });
    return Math.max(0, length);
  }

  // 监控页面动态变化
  #createMutationObserver() {
    return new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (
          this.#skipMoNodes.has(mutation.target) ||
          this.#plainTextPreprocessingNodes.has(mutation.target) ||
          mutation.nextSibling?.tagName?.toLowerCase() ===
            this.#translationTagName ||
          this.#isOwnRestoredOriginal(mutation)
        ) {
          continue;
        }

        if (mutation.type === "characterData") {
          if (
            // 只差在空白（例如框架把空的定位節點改成換行）不算文字變了
            Translator.collapseSpaces(mutation.oldValue) !==
              Translator.collapseSpaces(mutation.target.nodeValue) &&
            !this.#combinedSkipsRegex.test(mutation.target.nodeValue)
          ) {
            this.#queueForRescan(mutation.target.parentElement);
          }
        } else if (mutation.type === "childList") {
          let nodes = new Set();
          let hasText = false;
          mutation.addedNodes.forEach((node) => {
            if (
              this.#skipMoNodes.has(node) ||
              node.nodeName?.toLowerCase() === this.#translationTagName
            ) {
              return;
            }

            if (node.nodeType === Node.TEXT_NODE) {
              // 空的或只有空白的文字節點不算新文字：網頁用帶換行縮排的 HTML 字串加內容
              // （insertAdjacentHTML、jQuery append）、Vue／Svelte 放的定位節點都會插入這種節點。
              // 算進去的話會重掃整個容器，前面翻好的譯文全部清掉重翻；
              // 這種節點之後才被填進文字的話，由上面的 characterData 處理
              if (/\S/.test(node.nodeValue || "")) {
                hasText = true;
              }
            } else if (Translator.isElementOrFragment(node)) {
              nodes.add(node);
            }
          });
          if (hasText) {
            this.#queueForRescan(mutation.target);
          } else {
            nodes.forEach((node) => this.#queueForRescan(node));
          }
        }
      }
    });
  }

  // 「譯文在上」時切回雙語，原文是放回譯文容器的後面（見 #toggleTranslationOnly），
  // 上面「下一個節點是譯文容器」那一條認不出來，會把自己放回去的原文當成網頁新加的文字，
  // 清掉這一段的譯文再重送一次請求。這裡補上這個方向：
  // 前一個節點是譯文容器，而且加進來的全是那個容器登記的原文節點，才算自己搬的
  #isOwnRestoredOriginal(mutation) {
    const wrapper = mutation.previousSibling;
    if (
      !mutation.addedNodes?.length ||
      wrapper?.nodeName?.toLowerCase() !== this.#translationTagName
    ) {
      return false;
    }

    const nodes = this.#translationNodes.get(wrapper)?.nodes;
    return (
      !!nodes?.length &&
      Array.from(mutation.addedNodes).every((node) => nodes.includes(node))
    );
  }

  // 节流的鼠标悬停事件
  #createDebounceMouseMover() {
    return debounce((targetNode) => {
      const startNode = targetNode;
      let foundNode = null;
      while (targetNode && targetNode !== document.body) {
        if (this.#observedNodes.has(targetNode)) {
          foundNode = targetNode;
          break;
        }
        targetNode = targetNode.parentElement;
      }
      this.#hoveredNode = foundNode || startNode;

      const { mouseHoverKey = [], mouseHoverKey2 = [] } =
        this.#setting.mouseHoverSetting;
      const hasMouseHoverShortcut =
        mouseHoverKey.length > 0 || mouseHoverKey2.length > 0;
      if (!hasMouseHoverShortcut && !this.#isInitialized) {
        this.#init();
      }
      if (!hasMouseHoverShortcut && foundNode) {
        this.#toggleTargetNode(foundNode);
      } else if (
        this.#isMouseHoverBubbleMode() &&
        // 設了懸停快捷鍵時，滑鼠移到另一段也要收起氣泡：否則上一段的譯文會跟著游標跑到別段上，
        // 要再按一次快捷鍵才換。比的是找到的段落，不是滑鼠底下的元素，在同一段裡移動不會閃
        (!foundNode ||
          (this.#hoverBubbleTarget && foundNode !== this.#hoverBubbleTarget))
      ) {
        this.#hideHoverBubble();
      }
    }, 100);
  }

  // 跟踪鼠标下的可翻译节点
  // 🔒 只認真實的滑鼠移動：網頁偽造的 mousemove 能指定「懸停」的段落，沒設懸停快捷鍵時
  // 會直接翻譯，有設時也決定了偽造 Ctrl 要翻哪一段，譯文還寫在網頁 DOM 裡讓網頁讀走
  #handleMouseMove(event) {
    if (!isTrustedEvent(event)) return;
    this.#hoverPointer = { x: event.clientX, y: event.clientY };
    if (
      this.#isMouseHoverBubbleMode() &&
      this.#hoverBubbleNode &&
      !this.#hoverBubbleNode.hidden
    ) {
      this.#positionHoverBubble();
    }
    let targetNode = event.composedPath()[0];
    this.#dmm(targetNode);
  }

  // 快捷键按下时的处理器
  #handleKeyDown() {
    if (this.#frozen) return;
    if (!this.#isInitialized) {
      this.#init();
    }
    let targetNode = this.#hoveredNode;
    if (!targetNode || !this.#observedNodes.has(targetNode)) return;

    // 按快捷鍵是使用者指定要翻這一段（滑鼠移過去就翻的模式不算，見 #toggleTargetNode）
    this.#toggleTargetNode(targetNode, { explicit: true });
  }

  // 触发段落翻译
  toggleHoverNode() {
    this.#handleKeyDown();
  }

  // 切换节点翻译状态
  // explicit：使用者按了懸停快捷鍵指定這一段。這時不讓自動判斷擋住：偵測到的語言和譯文語言相同
  // （只有漢字的日文短詞常被猜成中文）或在「不翻譯的語言」裡也照翻。
  // 沒設快捷鍵、滑鼠移過去就翻的模式不這樣做，否則游標經過的每一段自己語言的文字都會被送出去
  #toggleTargetNode(targetNode, { explicit = false } = {}) {
    if (this.#frozen) return;
    if (this.#isMouseHoverBubbleMode()) {
      this.#translateHoverBubbleNode(targetNode, { force: explicit });
      return;
    }

    if (this.#processedNodes.has(targetNode)) {
      // 還有譯文在等回應時不切換：否則會移除進行中的 wrapper，晚到的結果就沒有地方放
      // （沒設懸停快捷鍵時，每次防抖後的滑鼠移動都會切換一次）
      if (this.#hasPendingTranslation(targetNode)) return;
      // 處理過卻沒有譯文：被自動判斷跳過了（或結果被丟掉）。以前這裡沒有東西可以清，
      // 「處理過」的記號也拿不掉，再按幾次快捷鍵都沒有反應
      if (explicit && !this.#findTranslationWrappers(targetNode).length) {
        this.#processedNodes.delete(targetNode);
        this.#processNode(targetNode, { force: true });
        return;
      }
      this.#cleanupDirectTranslations(targetNode);
    } else {
      this.#processNode(targetNode, { force: explicit });
    }
  }

  // 宿主是否有還在等回應的譯文：尚未登記為譯文，也沒有失敗的重試圖示
  // （失敗的 wrapper 同樣不在 #translationNodes 裡，但要讓懸停鍵還能把它關掉）
  #hasPendingTranslation(node) {
    return Array.from(this.#findTranslationWrappers(node)).some(
      (wrapper) =>
        !this.#translationNodes.has(wrapper) &&
        !wrapper.querySelector(`.${Translator.KISS_CLASS.retry}`)
    );
  }

  // 判断当前鼠标悬停翻译是否处于气泡展示模式
  #isMouseHoverBubbleMode() {
    return (
      this.#setting.mouseHoverSetting?.displayMode ===
      OPT_MOUSE_HOVER_DISPLAY_BUBBLE
    );
  }

  // 获取元素的 shadowRoot（支持 closed 模式）
  #getShadowRoot(element) {
    // Firefox 原生支持
    if (element.openOrClosedShadowRoot) {
      return element.openOrClosedShadowRoot;
    }
    // Chrome 扩展 API
    if (
      typeof globalThis !== "undefined" &&
      globalThis.chrome?.dom?.openOrClosedShadowRoot &&
      element instanceof HTMLElement
    ) {
      return globalThis.chrome.dom.openOrClosedShadowRoot(element);
    }
    // 标准 API（只能获取 open 模式）
    return element.shadowRoot;
  }

  #isKissIgnoredNode(node) {
    return (
      node?.nodeType === Node.ELEMENT_NODE &&
      (node.matches?.(Translator.KISS_IGNORE_SELECTOR) ||
        node.closest?.(Translator.KISS_IGNORE_SELECTOR))
    );
  }

  // 找页面所有 ShadowRoot
  #findAllShadowRoots(root = document.body, results = new Set()) {
    // const start = performance.now();
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (this.#isKissIgnoredNode(node)) {
          continue;
        }

        const shadowRoot = this.#getShadowRoot(node);
        if (shadowRoot) {
          results.add(shadowRoot);
          this.#findAllShadowRoots(shadowRoot, results);
        }
      }
    } catch (err) {
      kissLog("无法访问某个 shadowRoot", err);
    }
    // const end = performance.now();
    // const duration = end - start;
    // console.log(`findAllShadowRoots 耗时：${duration} 毫秒`);
    return results;
  }

  // 向上查找发生变化的块级元素
  #findChangeContainer(startNode) {
    if (
      !Translator.isElementOrFragment(startNode) ||
      startNode.closest?.(this.#ignoreSelector)
    ) {
      return null;
    }

    let current = startNode;
    while (current && current !== document.body) {
      if (this.#isBlockNode(current) || this.#observedNodes.has(current)) {
        // 确保找到的容器在我们监控的根节点内
        for (const root of this.#rootNodes) {
          if (root.contains(current)) {
            return current;
          }
        }
      }
      current = current.parentElement;
    }

    return null;
  }

  // 明確指定的範圍（Turbo frame）自己就是容器。<turbo-frame> 是自訂元素，網站沒設樣式時是 inline，
  // 照 #findChangeContainer 往上找區塊會找到外層，連 frame 外面的段落都清掉重翻
  // （外層一路到 body 都不是區塊時還會整個不掃）。
  // frame 在一個已經觀察的段落裡面時例外：那段要整段一起重掃，不能只掃裡面的一塊
  #findExactRescanContainer(target) {
    if (
      !Translator.isElement(target) ||
      target.closest?.(this.#ignoreSelector)
    ) {
      return null;
    }
    for (
      let node = target.parentElement;
      node && node !== document.body;
      node = node.parentElement
    ) {
      if (this.#observedNodes.has(node)) return this.#findChangeContainer(node);
    }
    for (const root of this.#rootNodes) {
      if (root.contains(target)) return target;
    }
    return null;
  }

  // “脏容器”队列
  #queueForRescan(target) {
    // 文字節點已經脫離文件時 parentElement 是 null
    if (!target) return;
    this.#rescanQueue.add(target);
    if (!this.#isQueueProcessing) {
      this.#isQueueProcessing = true;
      scheduleIdle(() => {
        // 重掃途中丟錯也要清空佇列、放掉旗標：否則旗標一直是 true，
        // 這個 frame 之後的網頁變動都只會堆進佇列，再也不處理
        try {
          const containers = this.#resolveRescanContainers();
          // 這一批容器一起重掃：清掉舊譯文、放上載入中的容器只量一次版面
          this.#withViewportAnchor(
            () =>
              containers.forEach((container) => {
                // 一個容器出錯不拖累同一批的其他容器
                try {
                  this.#rescanContainer(container);
                } catch (err) {
                  kissLog("rescan container", err);
                }
              }),
            { batch: true }
          );
        } catch (err) {
          kissLog("rescan queue", err);
        } finally {
          this.#rescanQueue.clear();
          this.#rescanExactTargets.clear();
          this.#isQueueProcessing = false;
        }
      }, 100);
    }
  }

  // 把佇列裡變動過的節點換成要重掃的容器，每一區只留一個：
  // 同一段裡的好幾個節點會找到同一個容器；容器在另一個容器裡面時，外層重掃就會一起處理，
  // 留著只會把同一區清掉、重掃第二次。已經脫離文件的不用掃
  #resolveRescanContainers() {
    const containers = new Set();
    this.#rescanQueue.forEach((target) => {
      try {
        if (!target.isConnected) return;
        const container = this.#rescanExactTargets.has(target)
          ? this.#findExactRescanContainer(target)
          : this.#findChangeContainer(target);
        if (container?.isConnected) containers.add(container);
      } catch (err) {
        kissLog("find rescan container", err);
      }
    });

    // parentNode 走到 ShadowRoot 就停（它的 parentNode 是 null）：Shadow DOM 裡的容器自成一區
    const isCovered = (container) => {
      for (let node = container.parentNode; node; node = node.parentNode) {
        if (containers.has(node)) return true;
      }
      return false;
    };
    return [...containers].filter((container) => {
      if (!isCovered(container)) return true;
      // 裡層不另外重掃，但「處理過」的記號要拿掉，外層重掃時才會重新處理它。
      // 有譯文的段落在清譯文時就會拿掉；沒有譯文的（原本是數字、空的、
      // 或和目標語言相同而略過）沒人拿，文字換成要翻的內容之後就一直不翻
      this.#processedNodes.delete(container);
      return false;
    });
  }

  // 处理“脏容器”（已經由 #resolveRescanContainers 找好的容器）
  #rescanContainer(container) {
    // 凍結之後不重掃：重掃會先清掉這個容器裡已經翻好的譯文，卻再也翻不回來
    if (this.#frozen) return;
    this.#processedNodes.delete(container); // 删除处理状态，允许重新翻译
    this.#cleanupAllTranslations(container);
    this.#scanNode(container);
  }

  // 重新观察
  #reIO(node) {
    this.#io.unobserve(node);
    this.#io.observe(node);
  }

  // 重新观察可视范围内全部节点
  #reIOViewNodes() {
    this.#viewNodes.forEach((n) => this.#reIO(n));
    if (this.#viewNodes.size) return;
    // 閱讀器裡整頁都是同一段的中間時，觀察者一段都沒有回報：改成重新觀察眼前這一段，
    // 觀察者會再說一次它不在畫面上，就會輪到它（見 #createIntersectionObserver）
    const continued = this.#findContinuedNode();
    if (continued) this.#reIO(continued);
  }

  // 监控shadowroot
  #startObserveShadowRoot(shadowRoot) {
    try {
      if (
        shadowRoot.host.matches(`#${APP_CONSTS.fabID}, #${APP_CONSTS.boxID}`)
      ) {
        return;
      }
      this.#startObserveRoot(shadowRoot);
      this.#injectSheet(shadowRoot);
    } catch (err) {
      kissLog("startObserveShadowRoot", err);
    }
  }

  // 监控根节点
  #startObserveRoot(root) {
    if (this.#rootNodes.has(root)) return;
    this.#rootNodes.add(root);
    this.#mo.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      characterDataOldValue: true,
    });
    this.#scanNode(root);
  }

  // 开始/重新监控节点
  #startObserveNode(node) {
    // todo: DocumentFragment 无法被 this.#io.observe
    if (!Translator.isElement(node)) return;
    if (this.#tryAdoptExistingTranslationHost(node)) {
      if (!this.#observedNodes.has(node)) {
        this.#observedNodes.add(node);
        this.#io.observe(node);
      }
      return;
    }

    if (this.#rule.highlightWords === OPT_HIGHLIGHT_WORDS_BEFORETRANS) {
      this.#highlightWordsDeeply(node);
    }

    if (!this.#observedNodes.has(node) && this.#enabled && this.#scanAllnow) {
      this.#observedNodes.add(node);
      this.#processNode(node);
      return;
    }

    // 未监控
    if (!this.#observedNodes.has(node)) {
      this.#observedNodes.add(node);
      this.#io.observe(node);
      return;
    }

    // 已監控、但譯文被清掉的段落（網頁改了段落內容、Turbo 換了 frame，見 #rescanContainer）：
    // 「立即翻譯全部段落」的段落從來不在 #viewNodes 裡，不在這裡直接重翻的話譯文就此消失
    if (!this.#processedNodes.has(node) && this.#enabled && this.#scanAllnow) {
      this.#processNode(node);
      return;
    }

    // 已监控，但未处理状态，且在可视范围
    if (!this.#processedNodes.has(node) && this.#viewNodes.has(node)) {
      this.#reIO(node);
    }
  }

  // 非自动识别文本模式下，快速查询目标节点
  // 只有一段原樣內容的段落（見 #isVerbatimBlock）不送：Kobo 這類用選擇器挑段落的規則也一樣
  #queryNode(rootNode) {
    // root 也可能是目标节点
    if (
      rootNode.matches?.(this.#rule.selector) &&
      !this.#isVerbatimBlock(rootNode)
    ) {
      this.#startObserveNode(rootNode);
    }

    rootNode.querySelectorAll(this.#rule.selector).forEach((node) => {
      if (
        !node.closest?.(this.#ignoreSelector) &&
        !this.#isVerbatimBlock(node)
      ) {
        this.#startObserveNode(node);
      }
    });
  }

  // 寻找需要被监控的文本节点
  #scanNode(rootNode) {
    if (
      !Translator.isElementOrFragment(rootNode) ||
      // rootNode.matches?.(this.#rule.keepSelector) ||
      rootNode.matches?.(this.#ignoreSelector)
    ) {
      return;
    }

    if (this.#rule.autoScan === "false") {
      this.#queryNode(rootNode);
      return;
    }

    // 照原樣保留的內容：不觀察、也不往裡面找段落
    if (this.#isVerbatim(rootNode)) return;

    const hasText = Translator.hasTextNode(rootNode);

    // 如果当前节点没有直接文本，但只有一个子节点，继续向下钻取，避免在过高层级包裹
    if (!hasText && rootNode.children.length === 1) {
      const child = rootNode.children[0];
      if (!child.classList?.contains(Translator.KISS_CLASS.warpper)) {
        this.#scanNode(child);
        return;
      }
    }

    const hasBlock = this.#hasBlockNode(rootNode);

    if (hasText || !hasBlock) {
      this.#startObserveNode(rootNode);
    }

    if (hasBlock) {
      for (const child of rootNode.children) {
        const isBlock = this.#isBlockNode(child);
        if (!hasText || isBlock) {
          this.#scanNode(child);
        }
      }
    }
  }

  // 掃描時整塊略過的原樣內容（見 #scanNode）：內建清單裡的公式，或 VERBATIM_TAGS 的元素本身。
  // 公式裡一個字一個 span，往下找的話每個 span 都會被當成一段送出去；
  // 只有一個這種元素的區塊（<li><code>npm install</code></li>）沒有直接的文字、只有一個子元素，
  // #scanNode 會往下走到這個元素，在這裡停下，整個區塊就不送。
  // 段落裡夾著的程式碼、公式不受影響：段落有自己的文字，照舊整段送出，它們換成占位符（見 #matchesKeep）。
  // 規則的 keepSelector 不算：只有一個 <cite> 或連結的段落照舊要翻。
  // XML 文件（XHTML 的電子書章節）的標籤名稱是小寫，比對前轉大寫；
  // 用 localName：加了命名空間前綴的 <m:math> 的 tagName 是 "m:math"（CSS 選擇器也是比 localName）
  #isVerbatim(node) {
    if (!Translator.isElement(node) || !this.#builtinKeepOn) return false;
    return (
      Translator.VERBATIM_TAGS.has(
        (node.localName || node.tagName)?.toUpperCase()
      ) || node.matches(Translator.BUILTIN_KEEP_SELECTOR)
    );
  }

  // 選擇器挑出的段落是不是只有一段原樣內容：跟 #scanNode 一樣，沒有直接的文字、只有一個子元素就往下走，
  // 走到 #isVerbatim 的元素就是（<p><math>…</math></p>、<li><span><kbd>Ctrl</kbd></span></li>）。
  // 自動偵測段落時 #scanNode 自己會停在這種元素上，用不到這裡
  #isVerbatimBlock(node) {
    if (!this.#builtinKeepOn) return false;
    let current = node;
    while (Translator.isElement(current)) {
      if (this.#isVerbatim(current)) return true;
      if (
        Translator.hasTextNode(current) ||
        current.children.length !== 1 ||
        current.children[0].classList?.contains(Translator.KISS_CLASS.warpper)
      ) {
        return false;
      }
      current = current.children[0];
    }
    return false;
  }

  // 段落所在位置標示的語言：從自己往上找最近的 xml:lang（XHTML 的電子書章節）或 lang，
  // 都沒有就是空字串（不知道）。只當語言偵測的旁證（見 libs/detect.js 的 refineChineseGuess）
  #declaredLang(node) {
    const read = (el) => {
      // 兩個都有時以 xml:lang 為準；屬性存在但是空的，照 HTML 的定義是「語言不明」，不再往上找
      const values = ["xml:lang", "lang"]
        .map((name) => el?.getAttribute?.(name))
        .filter((value) => typeof value === "string");
      if (!values.length) return null;
      return (values.find((value) => value.trim()) || "").trim();
    };

    let current = node;
    while (current) {
      if (current.nodeType === Node.ELEMENT_NODE) {
        const declared = read(current);
        if (declared !== null) return declared;
      }
      // Shadow DOM 裡的段落接著往宿主元素找
      current = current.parentNode || current.host || null;
    }

    // 還沒接到文件上的節點走不到根元素
    return read(node?.ownerDocument?.documentElement) || "";
  }

  // 節點的文字，但不含符合 selector 的子孫。段落裡沒有這種子孫時直接用 textContent，不多走一趟。
  // 不用 cloneNode：複製網頁的元素會讓網頁註冊的自訂元素跟著初始化
  #textWithout(node, selector) {
    let hasExcluded = false;
    try {
      hasExcluded = !!node.querySelector?.(selector);
    } catch (err) {
      kissLog("textWithout selector error", selector, err);
    }
    if (!hasExcluded) return node.textContent || "";

    let text = "";
    const collect = (parent) => {
      parent.childNodes.forEach((child) => {
        if (
          child.nodeType === Node.TEXT_NODE ||
          child.nodeType === Node.CDATA_SECTION_NODE
        ) {
          text += child.nodeValue;
        } else if (
          child.nodeType === Node.ELEMENT_NODE &&
          !child.matches(selector)
        ) {
          collect(child);
        }
      });
    };
    collect(node);
    return text;
  }

  // 拿來偵測語言的文字：不含 script、style 這類非內容元素（維基百科資訊框的儲存格裡常有行內的 <style>）。
  // 這些本來就不會送去翻譯，卻會把偵測結果、連帶送出請求時指定的原文語言帶偏
  // 失敗段落旁邊的那句原因是介面文字，也不算（懸停氣泡翻譯的段落可能還留著整頁翻譯失敗的圖示）
  #detectionText(node) {
    return this.#textWithout(
      node,
      `${Translator.NON_CONTENT_SELECTOR}, .${Translator.KISS_CLASS.reason}`
    );
  }

  // 处理一个待翻译的节点
  // force：使用者按懸停快捷鍵指定這一段（見 #toggleTargetNode），不因為語言偵測的結果跳過
  // refresh：「重新翻譯畫面上的段落」，不讀快取、重新送出（見 retranslateVisible），只跟著這一次呼叫往下傳
  async #processNode(node, { force = false, refresh = false } = {}) {
    if (
      this.#frozen ||
      this.#processedNodes.has(node) ||
      !Translator.isElementOrFragment(node)
    ) {
      return;
    }

    const processedMark = { ...this.#rule };
    this.#processedNodes.set(node, processedMark);
    if (force) {
      this.#forcedHosts.add(node);
    } else {
      this.#forcedHosts.delete(node);
    }

    // 提前检测文本
    if (this.#isInvalidText(node.textContent)) {
      return;
    }

    // 提前进行语言检测
    let deLang = "";
    const {
      fromLang = "auto",
      toLang,
      splitParagraph = OPT_SPLIT_PARAGRAPH_DISABLE,
      splitLength = 100,
    } = this.#rule;
    const { langDetector, skipLangs = [] } = this.#setting;
    if (fromLang === "auto") {
      // revert 529
      deLang = await tryDetectLang(this.#detectionText(node), langDetector, {
        hintLang: this.#declaredLang(node),
        toLang,
      });
      // 等偵測結果的期間這一段又被重新處理了（重新掃描、按懸停快捷鍵指定要翻）：
      // 記號已經換過，交給新的那一次，否則同一段會多出一份譯文
      if (this.#processedNodes.get(node) !== processedMark) {
        return;
      }
      if (
        deLang &&
        (toLang.slice(0, 2) === deLang.slice(0, 2) ||
          skipLangs.includes(deLang))
      ) {
        if (!force) {
          // 保留处理状态，不做删除
          // this.#processedNodes.delete(node);
          return;
        }
        // 使用者指定要翻：偵測結果多半就是猜錯了，不拿它當原文語言，交給翻譯服務自己判斷
        deLang = "";
      }
    }

    // 切分长段落
    if (splitParagraph !== OPT_SPLIT_PARAGRAPH_DISABLE) {
      this.#splitTextNodesBySentence(node, splitParagraph, splitLength);
    }

    let nodeGroup = [];
    const flushGroup = () => {
      const group = this.#trimSilentEdges(nodeGroup);
      nodeGroup = [];
      if (group.length) {
        this.#translateNodeGroup(group, node, deLang, { force, refresh });
      }
    };
    [...node.childNodes].forEach((child) => {
      const shouldBreak = this.#shouldBreak(child);
      const shouldGroup =
        child.nodeType === Node.ELEMENT_NODE ||
        child.nodeType === Node.TEXT_NODE;
      if (!shouldBreak && shouldGroup) {
        nodeGroup.push(child);
      } else if (shouldBreak && nodeGroup.length) {
        flushGroup();
      }
    });

    if (nodeGroup.length) {
      flushGroup();
    }
  }

  // 閱讀器（Kobo）的章節有一條「沒寫字級的元素一律 1rem」的樣式（body *:not(…) { font-size: 1rem }），
  // 書裡的文字則逐個元素寫明大小（內文約 1.17rem，標題可以到 2.33rem）。Cocogo 加進去的元素不寫的話，
  // 譯文會比原文小一截，標題差最多；譯文裡照抄書本標記的字又是原本的大小，同一段裡大小不一。
  // 所以在閱讀器的網站上明寫跟外層一樣大（1em），放在使用者自訂的行內樣式前面，他自己寫的字級照樣優先。
  // 不看 #hostRelayout：無障礙模式的章節可以捲動，沒有版面監看，但一樣是閱讀器在排字。
  // 其他網頁的譯文本來就跟著外層，不寫：行內樣式會蓋掉自訂譯文樣式（class）裡的字級
  get #fontSizeStyle() {
    return isReaderSite() ? "font-size: 1em;" : "";
  }

  // 高亮词汇
  #highlightTextNode(textNode, wordRegex) {
    if (textNode.parentNode?.nodeName.toLowerCase() === "b") {
      return;
    }

    if (!wordRegex.test(textNode.textContent)) {
      return;
    }

    wordRegex.lastIndex = 0;
    const fragments = textNode.textContent.split(wordRegex);
    const newNodes = [];

    fragments.forEach((fragment, i) => {
      if (!fragment) return;

      if (i % 2 === 1) {
        // 奇数索引是匹配到的关键词
        const bTag = document.createElement("b");
        bTag.className = Translator.KISS_CLASS.highlight;
        bTag.style.cssText = `${this.#fontSizeStyle}${this.#rule.highlightStyle || ""}`;
        bTag.textContent = fragment;
        this.#skipMoNodes.add(bTag);
        newNodes.push(bTag);
      } else {
        // 偶数索引是普通文本
        const newTextNode = document.createTextNode(fragment);
        this.#skipMoNodes.add(newTextNode);
        newNodes.push(newTextNode);
      }
    });

    if (newNodes.length > 0) {
      textNode.replaceWith(...newNodes);
    }
  }

  // 高亮词汇
  #highlightWordsDeeply(parentNode) {
    if (!parentNode || this.#favWords.length === 0) {
      return;
    }

    const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const escapedWords = this.#favWords.map(escapeRegex);
    const wordRegex = new RegExp(`\\b(${escapedWords.join("|")})\\b`, "gi");

    if (parentNode.nodeType === Node.ELEMENT_NODE) {
      const walker = document.createTreeWalker(
        parentNode,
        NodeFilter.SHOW_TEXT,
        null,
        false
      );

      const nodesToProcess = [];
      let node;
      while ((node = walker.nextNode())) {
        nodesToProcess.push(node);
      }

      nodesToProcess.forEach((textNode) => {
        this.#highlightTextNode(textNode, wordRegex);
      });
    } else if (parentNode.nodeType === Node.TEXT_NODE) {
      this.#highlightTextNode(parentNode, wordRegex);
    }
  }

  // 切分文本段落
  #splitTextNodesBySentence(parentNode, splitParagraph, splitLength) {
    const sentenceEndRegexForSplit = /[。！？]+|[.?!]+(?=\s+|$)/g;

    [...parentNode.childNodes].forEach((node) => {
      if (node.nodeType !== Node.TEXT_NODE || node.textContent.trim() === "") {
        return;
      }

      const text = node.textContent;
      const parts = [];
      let lastIndex = 0;
      let match;

      while ((match = sentenceEndRegexForSplit.exec(text)) !== null) {
        let realEndIndex = match.index + match[0].length;
        while (realEndIndex < text.length && /\s/.test(text[realEndIndex])) {
          realEndIndex++;
        }
        parts.push(text.substring(lastIndex, realEndIndex));
        lastIndex = realEndIndex;
        sentenceEndRegexForSplit.lastIndex = realEndIndex;
      }
      if (lastIndex < text.length) {
        parts.push(text.substring(lastIndex));
      }

      const validParts = parts.filter((part) => part.trim().length > 0);
      if (validParts.length <= 1) {
        return;
      }

      const newNodes = validParts.map((part) => {
        const newNode = document.createTextNode(part);
        this.#skipMoNodes.add(newNode);
        return newNode;
      });

      node.replaceWith(...newNodes);
    });

    const sentenceEndRegexForTest = /(?:[。！？?!]+|(?<!\d)\.)\s*$/;
    let textLength = 0;

    [...parentNode.childNodes].forEach((node) => {
      textLength += node.textContent.length;

      const isSentenceEnd = sentenceEndRegexForTest.test(node.textContent);
      if (
        !isSentenceEnd ||
        node.nextSibling?.nodeName?.toUpperCase() === "BR"
      ) {
        return;
      }

      if (
        splitParagraph === OPT_SPLIT_PARAGRAPH_PUNCTUATION ||
        (splitParagraph === OPT_SPLIT_PARAGRAPH_TEXTLENGTH &&
          textLength >= splitLength)
      ) {
        textLength = 0;

        const br = document.createElement("br");
        br.className = Translator.KISS_CLASS.br;
        this.#skipMoNodes.add(br);

        node.after(br);
      }
    });
  }

  // 清除高亮
  #removeHighlights(parentNode) {
    if (!parentNode) return;

    const highlightedElements = parentNode.querySelectorAll(
      `.${Translator.KISS_CLASS.highlight}`
    );

    highlightedElements.forEach((element) => {
      const textNode = document.createTextNode(element.textContent);
      element.replaceWith(textNode);
    });

    parentNode.normalize();
  }

  // 移除br
  #removeBrTags(parentNode) {
    if (!parentNode) return;

    parentNode
      .querySelectorAll(`.${Translator.KISS_CLASS.br}`)
      .forEach((br) => br.remove());

    parentNode.normalize();
  }

  // 判断是否需要换行
  #shouldBreak(node) {
    if (!Translator.isElementOrFragment(node)) return false;

    // 表單控制項與可編輯區不會送去翻譯（NON_CONTENT_SELECTOR），keepSelector 也不能改變這點。
    // 若留在組內，「僅顯示譯文」時會跟著原文收進備份範本，從頁面上消失、也不再屬於表單
    if (node.matches?.(Translator.FORM_CONTROL_SELECTOR)) return true;

    if (this.#matchesKeep(node, "keepSelector match error in shouldBreak")) {
      return false;
    }

    if (
      Translator.TAGS.BREAK_LINE.has(node.nodeName?.toUpperCase()) ||
      node.nodeName?.toLowerCase() === this.#translationTagName
    ) {
      return true;
    }

    // 忽略清單裡的元素是分段點：留在原處，前後的文字分開送。
    // 被忽略、但畫面上什麼都沒有的行內包裝例外（見 #isSilentIgnored）：它不是內容，當成分段點只會把一句話切開。
    // Kobo 規則忽略 [aria-hidden='true']，有些書的標題夾著一個空的 <a aria-hidden="true">，剛好落在字中間，
    // 開頭的「Th」就被單獨送去翻成「這」。夾在兩段內容中間的這種元素跟前後的文字同一組，
    // 序列化時照樣不送（見 #isIgnoredElement），「僅顯示譯文」時跟著原文一起收起來、換回雙語時放回原處；
    // 在一組頭尾的照舊留在組外（見 #trimSilentEdges）。往下照樣檢查是不是區塊
    if (node.matches?.(this.#ignoreSelector) && !this.#isSilentIgnored(node)) {
      return true;
    }

    if (this.#rule.autoScan === "true" && this.#isBlockNode(node)) {
      return true;
    }

    if (
      this.#rule.autoScan === "false" &&
      (node.matches(this.#rule.selector) ||
        node.querySelector(this.#rule.selector))
    ) {
      return true;
    }

    return false;
  }

  // 被忽略、但畫面上什麼都沒有的行內包裝（見 Translator.isEmptyInlineWrapper）：不當分段點（見 #shouldBreak），
  // 也不算在一組的頭尾（見 #trimSilentEdges）。擴充功能自己的介面不論內容都不算
  #isSilentIgnored(node) {
    return (
      Translator.isEmptyInlineWrapper(node) &&
      node.matches(this.#ignoreSelector) &&
      !node.matches(Translator.KISS_IGNORE_SELECTOR)
    );
  }

  // 一組頭尾的 #isSilentIgnored 元素（中間可以夾著只有空白的文字節點）留在組外，分得跟它們還是分段點的時候
  // 一模一樣：送出的文字、譯文放的位置、「僅顯示譯文」時留在頁面上的節點都不變（標題開頭當跳轉目標的空錨點照舊留在頁面上）。
  // 只有夾在兩段內容中間的才併進同一組。
  // 建立分組（#processNode）與從頁面上找回分組（#collectExistingTranslationNodes）都經過這裡，兩邊才一致
  #trimSilentEdges(nodes) {
    const isBlankText = (n) =>
      n.nodeType === Node.TEXT_NODE && !/\S/.test(n.nodeValue);
    let start = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      if (this.#isSilentIgnored(nodes[i])) {
        start = i + 1;
      } else if (!isBlankText(nodes[i])) {
        break;
      }
    }
    let end = nodes.length;
    for (let i = nodes.length - 1; i >= start; i -= 1) {
      if (this.#isSilentIgnored(nodes[i])) {
        end = i;
      } else if (!isBlankText(nodes[i])) {
        break;
      }
    }
    return start === 0 && end === nodes.length
      ? nodes
      : nodes.slice(start, end);
  }

  // 过滤文本
  // allowNoLetters：一組裡有自訂術語時，占位符帶著術語的譯文，沒有字母也照送（見 #translateNodeGroup）
  #isInvalidText(text, { allowNoLetters = false } = {}) {
    if (typeof text !== "string") {
      return true;
    }

    const trimmedText = text.trim();

    if (!trimmedText) {
      return true;
    }

    // 文本长度
    if (
      trimmedText.length < this.#setting.minLength ||
      trimmedText.length > this.#setting.maxLength
    ) {
      return true;
    }

    // 单个非字母数字字符。
    if (trimmedText.length === 1 && !trimmedText.match(/[a-zA-Z]/)) {
      return true;
    }

    // 只是一个数字
    if (!isNaN(parseFloat(trimmedText)) && isFinite(trimmedText)) {
      return true;
    }

    // 沒有任何文字（字母、漢字、假名都算文字）：分隔線「* * *」、頁碼「— 12 —」、「(1)」、「2024/05/03」。
    // 送去翻譯只會原樣回來，白花額度，還多一行一樣的東西。
    // 不放進 BUILTIN_SKIP_PATTERNS：那些規則是取 source 合併成一個不帶旗標的正規表示式，
    // \p{L} 少了 u 旗標會變成比對字面上的「p{L}」（要寫成字面量，Babel 只轉換字面量）
    if (!allowNoLetters && !/\p{L}/u.test(trimmedText)) {
      return true;
    }

    // 正则匹配
    if (this.#combinedSkipsRegex.test(trimmedText)) {
      return true;
    }

    return false;
  }

  // 所有翻譯服務設定的金鑰，錯誤文字寫進頁面或記錄前都要遮掉
  #errorSecrets() {
    return [
      ...collectConfiguredKeys(this.#apisMap.values()),
      ...this.#retiredSecrets,
    ];
  }

  // 🔒 寫進網頁 DOM 的錯誤文字（網頁腳本讀得到）：只有狀態碼、一句說明與服務商的簡短訊息，
  //    不放請求網址、原始回應、錯誤名稱與堆疊
  #formatPageError(error) {
    return formatPageErrorText(error, {
      uiLang: this.#setting.uiLang || DEFAULT_UI_LANG,
      secrets: this.#errorSecrets(),
    });
  }

  // 寫進 kissLog 的完整細節（網址去掉查詢字串、金鑰已遮掉）
  #formatErrorDetail(error) {
    return formatErrorLogText(error, { secrets: this.#errorSecrets() });
  }

  // 将文本写入剪贴板；当 Clipboard API 不可用时，回退到临时文本框复制
  async #copyText(text) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.cssText =
      "position: fixed; left: -9999px; top: 0; opacity: 0;";

    document.body.appendChild(textarea);
    try {
      textarea.focus();
      textarea.select();
      document.execCommand("copy");
    } finally {
      textarea.remove();
    }
  }

  // 创建带错误信息浮层的重试按钮，浮层内支持直接复制错误内容。
  // retryHint 是浮層裡「按一下圖示會重新翻譯」的說明；重試也沒用的錯誤（擴充功能已失效，
  // 錯誤文字已經請讀者重新整理分頁）不顯示。
  // fixFirst：金鑰不對、額度用完這類不先處理好、按幾次都一樣的錯誤，說明改成先處理再按。
  // openSettings：有給就多放一顆「打開 API 設定」，讀者按了才呼叫（見 #apiSettingOpener）。
  // exposeClose 會收到「關掉浮層」的函式：浮層掛在 body 上，圖示不是被讀者按掉而是被我們換掉時
  // （自動補翻、按別的圖示整批重試）沒有 mouseleave，要由呼叫端自己關（見 #forgetFailedGroup）
  #createRetryErrorNode(
    errorText,
    onRetry,
    { retryHint = true, fixFirst = false, openSettings, exposeClose } = {}
  ) {
    const i18n = newI18n(this.#setting.uiLang || DEFAULT_UI_LANG);
    const copyText = i18n("copy") || "Copy";
    const isDarkMode =
      this.#setting.darkMode === "dark" ||
      (this.#setting.darkMode === "auto" &&
        window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
    const panelBg = isDarkMode ? SURFACE_DARK : "#ffffff";
    const panelText = isDarkMode
      ? "rgba(255, 255, 255, 0.82)"
      : "rgba(0, 0, 0, 0.78)";
    const panelBorder = isDarkMode
      ? "rgba(8, 145, 178, 0.45)"
      : "rgba(8, 145, 178, 0.28)";
    const panelShadow = isDarkMode
      ? "0 8px 24px rgba(0, 0, 0, 0.42)"
      : "0 8px 24px rgba(0, 0, 0, 0.16)";
    const errorColor = isDarkMode ? "#ff8a80" : "#d32f2f";
    // 按鈕文字不用品牌主色 #0891B2（白底只有 3.68:1，見 config/brand.js），深色底用淺青色。
    // 主要的一顆（打開 API 設定）是實心的，和「複製」分得出輕重
    const buttonLook = {
      normal: {
        color: isDarkMode ? "#67E8F9" : BRAND_COLOR_STRONG,
        background: `rgba(8, 145, 178, ${isDarkMode ? 0.14 : 0.08})`,
        hoverBackground: `rgba(8, 145, 178, ${isDarkMode ? 0.24 : 0.16})`,
        border: "rgba(8, 145, 178, 0.35)",
        hoverBorder: "rgba(8, 145, 178, 0.55)",
      },
      primary: {
        color: "#ffffff",
        background: BRAND_COLOR_STRONG,
        hoverBackground: "#155E75",
        border: BRAND_COLOR_STRONG,
        hoverBorder: "#155E75",
      },
    };

    const container = document.createElement("span");
    container.style.cssText =
      "position: relative; display: inline-flex; align-items: center; vertical-align: middle;";

    const retryIcon = createRetrySVG();
    retryIcon.classList.add(Translator.KISS_CLASS.retry);
    retryIcon.setAttribute("role", "button");
    retryIcon.setAttribute("tabindex", "0");
    // 螢幕閱讀器原本只念得出「按鈕」。只加 aria-label，不在 SVG 裡放 <title>：
    // 它的文字會算進段落的 textContent，影響之後的語言偵測與原文字數
    retryIcon.setAttribute("aria-label", i18n("page_retry_label"));

    const panel = document.createElement("span");
    panel.className = "notranslate";
    panel.setAttribute("translate", "no");
    panel.style.cssText = [
      "position: fixed",
      "left: 0",
      "top: 0",
      "z-index: 2147483647",
      "display: none",
      "box-sizing: border-box",
      "width: max-content",
      "max-width: min(420px, calc(100vw - 16px))",
      "max-height: 240px",
      "overflow: auto",
      "padding: 10px 10px 8px 12px",
      `border: 1px solid ${panelBorder}`,
      "border-left: 3px solid #0891B2",
      "border-radius: 6px",
      `background: ${panelBg}`,
      `color: ${panelText}`,
      `box-shadow: ${panelShadow}`,
      "font-size: 12px",
      "line-height: 1.5",
      "font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      "white-space: pre-wrap",
      "overflow-wrap: anywhere",
      "user-select: text",
      "visibility: hidden",
    ].join("; ");

    const message = document.createElement("span");
    message.textContent = errorText;
    // 字級要寫明：浮層掛在網頁的 body 底下，網頁可能替 <span> 另外設字級（Kobo 閱讀器一律改成書的字級）
    message.style.cssText = `font-size: 1em; color: ${errorColor};`;

    // 「按了會怎樣」的說明，放在錯誤文字後面；內容在浮層打開時才填（見 showPanel）
    const hint = document.createElement("span");
    hint.style.cssText = "display: block; margin-top: 6px; font-size: 1em;";

    // 浮層最下面的一排按鈕；放不下時換到下一排，不會超出浮層
    const actions = document.createElement("span");
    actions.style.cssText =
      "display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; font-size: 1em;";
    const addButton = (text, look) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text;
      // 浮層在網頁的 body 底下，網頁替 <button> 設的寬高、大寫、陰影會套進來，用得到的都寫明
      button.style.cssText = [
        "display: flex",
        "align-items: center",
        "justify-content: center",
        "box-sizing: border-box",
        "width: fit-content",
        "min-width: 0",
        "height: auto",
        "min-height: 0",
        "margin: 0",
        "padding: 3px 8px",
        `border: 1px solid ${look.border}`,
        "border-radius: 4px",
        `background: ${look.background}`,
        `color: ${look.color}`,
        "font-family: inherit",
        "font-size: 12px",
        "line-height: 1.4",
        "font-weight: 500",
        "letter-spacing: normal",
        "text-transform: none",
        "box-shadow: none",
        "cursor: pointer",
        "transition: background 0.2s ease, border-color 0.2s ease",
      ].join("; ");
      button.addEventListener("mouseenter", () => {
        button.style.background = look.hoverBackground;
        button.style.borderColor = look.hoverBorder;
      });
      button.addEventListener("mouseleave", () => {
        button.style.background = look.background;
        button.style.borderColor = look.border;
      });
      actions.appendChild(button);
      return button;
    };

    if (openSettings) {
      addButton(i18n("open_api_setting"), buttonLook.primary).addEventListener(
        "click",
        (e) => {
          // 🔒 浮層在網頁的 DOM 裡：網頁反覆 click() 會一直打開設定頁，只認真實的點擊
          if (!isTrustedEvent(e)) return;
          e.preventDefault();
          // 讀者會切到新分頁：先收起來，回來時移到圖示上照舊打得開。
          // 用鍵盤按的（detail 是 0）把焦點放回圖示，才不會掉到網頁最上面
          hidePanel();
          if (e.detail === 0) focusIcon();
          openSettings();
        }
      );
    }

    const copyButton = addButton(copyText, buttonLook.normal);
    copyButton.addEventListener("click", async (e) => {
      e.preventDefault();

      try {
        await this.#copyText(errorText);
        copyButton.textContent = i18n("copied") || "OK";
        setTimeout(() => {
          copyButton.textContent = copyText;
        }, 800);
      } catch (copyErr) {
        kissLog("copy translate error: ", this.#formatErrorDetail(copyErr));
        // 複製不了也要讓讀者知道，文字可以自己選取
        copyButton.textContent = i18n("copy_failed") || copyText;
        setTimeout(() => {
          copyButton.textContent = copyText;
        }, 3000);
      }
    });

    // 按鈕上的點擊、觸控不往外傳：閱讀器會把章節裡的這些事件拿去翻頁、收起工具列
    keepPointerEventsInside(actions);

    let hideTimer = null;

    const clearHideTimer = () => {
      if (!hideTimer) return;
      clearTimeout(hideTimer);
      hideTimer = null;
    };

    // 焦點回到圖示、但不要因此又打開浮層
    let isQuietFocus = false;
    const focusIcon = () => {
      isQuietFocus = true;
      retryIcon.focus({ preventScroll: true });
      isQuietFocus = false;
    };

    // 浮层挂到 body，避免被正文节点的 stacking context 或 overflow 裁剪。
    const updatePanelPosition = () => {
      if (!container.isConnected) {
        hidePanel();
        return;
      }

      const anchorRect = container.getBoundingClientRect();
      const viewportGap = 8;
      const panelGap = 6;
      // 閱讀器的章節是整章那麼寬的 iframe，一次只露出一頁：左右邊界要用圖示所在的那一頁，
      // 否則靠近頁面右邊的圖示，浮層和裡面的按鈕會伸進看不到的下一頁
      const page = getReaderPageBounds(anchorRect.left + anchorRect.width / 2);
      if (page) {
        // 閱讀器有 html * { max-width: 欄寬 !important }，不寫 important 會被它蓋掉
        panel.style.setProperty(
          "max-width",
          `${Math.min(420, page.width - viewportGap * 2)}px`,
          "important"
        );
      }
      const pageLeft = page ? page.left : 0;
      const pageRight = page ? page.left + page.width : window.innerWidth;
      const panelRect = panel.getBoundingClientRect();
      const panelWidth = panelRect.width;
      const panelHeight = panelRect.height;
      const minLeft = pageLeft + viewportGap;
      const maxLeft = pageRight - panelWidth - viewportGap;
      const maxTop = window.innerHeight - panelHeight - viewportGap;

      let left = anchorRect.left;
      let top = anchorRect.bottom + panelGap;

      if (top > maxTop) {
        top = anchorRect.top - panelHeight - panelGap;
      }

      panel.style.left = `${Math.max(minLeft, Math.min(left, maxLeft))}px`;
      panel.style.top = `${Math.max(viewportGap, Math.min(top, maxTop))}px`;
      panel.style.visibility = "visible";
    };

    const showPanel = () => {
      clearHideTimer();
      // 同一時間只開一個：移到別的圖示時，前一個不等它自己收
      if (this.#closeErrorPanel !== hidePanel) {
        this.#closeErrorPanel?.();
        this.#closeErrorPanel = hidePanel;
      }
      // 打開時才數：還有其他段落失敗的話，說明按一個就會全部重試。
      // 數的時候也會清掉已經被網頁拿掉的段落（連同它們還開著的浮層），所以用不到數字時照樣數
      const failedCount = this.#resendableFailedGroups().length;
      if (fixFirst) {
        hint.textContent = i18n("page_retry_hint_after_fix");
      } else if (retryHint) {
        hint.textContent =
          failedCount > 1
            ? i18n("page_retry_hint_all").replace("{count}", failedCount)
            : i18n("page_retry_hint");
      }
      if (!panel.isConnected) {
        document.body.appendChild(panel);
      }
      panel.style.display = "block";
      panel.style.visibility = "hidden";
      updatePanelPosition();
      window.addEventListener("scroll", updatePanelPosition, true);
      window.addEventListener("resize", updatePanelPosition);
    };

    const hidePanel = () => {
      clearHideTimer();
      if (this.#closeErrorPanel === hidePanel) this.#closeErrorPanel = null;
      window.removeEventListener("scroll", updatePanelPosition, true);
      window.removeEventListener("resize", updatePanelPosition);
      panel.style.display = "none";
      panel.style.visibility = "hidden";
      panel.remove();
    };
    exposeClose?.(hidePanel);

    // 圖示和浮層之間有空隙：太快收掉的話，慢慢移過去要按裡面的按鈕時會按不到
    const hidePanelSoon = () => {
      clearHideTimer();
      hideTimer = setTimeout(() => {
        const activeElement = document.activeElement;
        if (
          container.matches(":hover") ||
          panel.matches(":hover") ||
          container.contains(activeElement) ||
          panel.contains(activeElement)
        ) {
          return;
        }

        hidePanel();
      }, 200);
    };

    container.addEventListener("mouseenter", showPanel);
    container.addEventListener("mouseleave", hidePanelSoon);
    container.addEventListener("focusin", () => {
      if (!isQuietFocus) showPanel();
    });
    container.addEventListener("focusout", (e) => {
      if (panel.contains(e.relatedTarget)) return;
      if (container.contains(e.relatedTarget)) return;
      hidePanelSoon();
    });
    panel.addEventListener("mouseenter", showPanel);
    panel.addEventListener("mouseleave", hidePanelSoon);
    panel.addEventListener("focusin", showPanel);
    panel.addEventListener("focusout", (e) => {
      if (container.contains(e.relatedTarget)) return;
      if (panel.contains(e.relatedTarget)) return;
      hidePanelSoon();
    });
    // 🔒 重試圖示在網頁 DOM 裡，只認真實的點擊與按鍵：網頁反覆 click() 會一直送出翻譯請求
    retryIcon.addEventListener("click", (e) => {
      if (!isTrustedEvent(e)) return;
      e.stopPropagation();
      e.preventDefault();
      hidePanel();
      onRetry();
    });
    retryIcon.addEventListener("keydown", (e) => {
      if (!isTrustedEvent(e)) return;
      if (panel.isConnected && e.key === "Tab" && !e.shiftKey) {
        // 浮層掛在 body 的最後面，照瀏覽器的順序要一路按到網頁底才到得了裡面的按鈕
        e.stopPropagation();
        e.preventDefault();
        actions.firstElementChild.focus();
        return;
      }
      if (panel.isConnected && e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        hidePanel();
        return;
      }
      if (e.key !== "Enter" && e.key !== " ") return;
      e.stopPropagation();
      e.preventDefault();
      hidePanel();
      onRetry();
    });
    actions.addEventListener("keydown", (e) => {
      if (!["Enter", " ", "Escape", "Tab"].includes(e.key)) return;
      // 按鈕自己用掉的鍵不往外傳：空白鍵在閱讀器裡是翻頁，Esc 可能是離開這本書
      e.stopPropagation();
      if (!isTrustedEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        hidePanel();
        focusIcon();
      } else if (e.key === "Tab" && e.shiftKey) {
        if (e.target !== actions.firstElementChild) return;
        e.preventDefault();
        retryIcon.focus({ preventScroll: true });
      } else if (e.key === "Tab" && e.target === actions.lastElementChild) {
        // 不擋瀏覽器原本的動作，只把起點換回圖示：接著走到圖示後面的下一個，不是網頁的最後面
        hidePanel();
        focusIcon();
      }
    });
    actions.addEventListener("keyup", (e) => e.stopPropagation());

    panel.appendChild(message);
    if (retryHint) {
      panel.appendChild(hint);
    }
    panel.appendChild(actions);
    container.appendChild(retryIcon);

    return container;
  }

  // 翻譯實際送去的服務代號：選的服務沒填金鑰、改用 Google 翻譯時是 Google 的
  get #usedApiSlug() {
    const apiSetting = this.#apiSetting;
    const fallback = getKeyFallbackInfo(
      apiSetting,
      isKeyFallbackActive(this.#setting)
    );
    return (fallback || apiSetting).apiSlug;
  }

  // 錯誤要到設定頁的「API 設定」處理（金鑰、網址、模型）時，回傳打開那一頁並選好服務的函式；
  // 其他錯誤回傳 null，不放按鈕。
  // 章節 iframe 的 sandbox 不能開新視窗也沒關係：擴充功能是請背景頁開的（見 libs/openOptions.js）；
  // 油猴腳本要有網頁版的設定頁才開得了
  #apiSettingOpener(err, apiSlug) {
    if (!needsApiSetting(err)) return null;
    if (!isExt && !process.env.REACT_APP_OPTIONSPAGE) return null;
    return () => openOptions({ path: OPTIONS_API_PATH, apiSlug });
  }

  // 翻译内联节点。
  // autoTried：這一組已經自動補翻過一次，再失敗就只能手動重試（見 #autoRetryFailedGroups）
  // force：使用者按懸停快捷鍵指定這一段（見 #processNode），結果和原文一樣也照樣顯示
  async #translateNodeGroup(
    nodes,
    hostNode,
    deLang,
    { autoTried = false, force = false, refresh = false } = {}
  ) {
    // 凍結之後不再放上載入中的容器、不再送請求（語言偵測晚一步回來的段落會走到這裡）
    if (this.#frozen) return;
    const {
      transTag,
      textStyle,
      transOnly,
      termsStyle,
      textExtStyle,
      selectStyle,
      parentStyle,
      grandStyle,
      // detectRemote,
      toLang,
      // skipLangs = [],
      highlightWords,
      transOrder = "original-first",
    } = this.#rule;
    const {
      newlineLength,
      // langDetector，
    } = this.#setting;
    const parentNode = hostNode.parentElement;
    const hideOrigin = transOnly === "true";
    // 本次請求自己的譯文容器與執行輪次。catch 只能處理自己這一組：
    // 不能動到同一段落其他組的譯文，也不能動到關閉再開啟或重新掃描後新一輪的 wrapper
    let wrapper = null;
    const currentRunId = this.#runId;
    // 這一次實際送去的服務。等回應的期間使用者可能換了服務，失敗時要說的是當時那一個
    const apiSlug = this.#usedApiSlug;
    // 串流預覽排好的下一個畫格。放在 try 外面，失敗時 catch 才能取消，
    // 否則畫格會在重試圖示畫好之後執行，把它換回暫時譯文
    let rafId = null;

    try {
      const [processedString, placeholderMap, hasTerms] =
        this.#serializeForTranslation(nodes, termsStyle);
      // 自訂術語換成的占位符帶著術語的譯文，只有術語的一組（例如只有「{1}」）照舊送出、顯示
      if (this.#isInvalidText(processedString, { allowNoLetters: hasTerms })) {
        return;
      }
      // 去掉占位標籤、占位符與實體之後沒有任何文字的一組（只有圖片、行內程式碼、數字）也不送
      if (
        !hasTerms &&
        !/\p{L}/u.test(this.#comparableText(processedString, true))
      ) {
        return;
      }

      wrapper = document.createElement(this.#translationTagName);
      wrapper.className = `${Translator.KISS_CLASS.warpper} notranslate`;

      const inner = document.createElement(transTag);
      inner.lang = toLang;
      inner.className = `${Translator.KISS_CLASS.inner} ${this.#textClass[textStyle] || ""}`;
      const fontSizeStyle = this.#fontSizeStyle;
      if (fontSizeStyle) wrapper.style.cssText = fontSizeStyle;
      const innerStyle = `${fontSizeStyle}${textExtStyle || ""}`;
      if (innerStyle.trim()) {
        inner.style.cssText = innerStyle; // 附加内联样式
      }
      inner.appendChild(createLoadingSVG());
      // 載入中的點點是 aria-hidden，改用 aria-busy 告訴螢幕閱讀器這段還在載入；
      // 串流的暫時譯文也算載入中，寫入最終譯文或顯示重試圖示時才拿掉
      inner.setAttribute("aria-busy", "true");

      // 将 <br> 作为 wrapper 的子节点，以便 toggleTranslationOnly 统一管理
      if (processedString.length > newlineLength) {
        const br = document.createElement("br");
        if (transOrder === "translation-first") {
          // 译文在上：inner → br
          wrapper.appendChild(inner);
          wrapper.appendChild(br);
        } else {
          // 原文在上：br → inner
          wrapper.appendChild(br);
          wrapper.appendChild(inner);
          if (this.#canOwnBlock(nodes, hostNode)) this.#ownBlocks.add(wrapper);
        }
      } else {
        const space = document.createElement("span");
        space.textContent = " ";
        space.className = Translator.KISS_CLASS.space;
        if (transOrder === "translation-first") {
          wrapper.appendChild(inner);
          wrapper.appendChild(space);
        } else {
          wrapper.appendChild(space);
          wrapper.appendChild(inner);
        }
      }
      this.#separate(wrapper, hideOrigin);

      this.#withViewportAnchor(() => {
        // 根据 transOrder 选项决定译文显示位置
        if (transOrder === "translation-first") {
          nodes[0].before(wrapper); // 译文在上
        } else {
          nodes[nodes.length - 1].after(wrapper); // 原文在上（默认）
        }
      });

      // 1. 确定流式渲染模式状态
      const streamRenderMode = this.#apiSetting.streamRenderMode || "disabled";
      const isStreamRender =
        streamRenderMode !== "disabled" &&
        this.#apiSetting.useStream &&
        API_SPE_TYPES.stream.has(this.#apiSetting.apiType);

      // REVIEW: 极佳的性能优化设计 (RequestAnimationFrame 缓冲刷新)！
      // 大模型流式输出（onStreamChunk）返回速率极快（每秒可达几十次）。
      // 若每次收到数据都直接操作 DOM 修改 innerText 刷新页面，极易导致浏览器主线程阻塞和严重的 Layout Thrashing (布局抖动)。
      // 此处引入了 RAF (requestAnimationFrame) 刷新缓冲区，限制每秒最多渲染 60 次（FPS 锁帧），
      // 并只在空闲时间执行 flushPendingText() 修改 textNode 节点，大幅度节约了 DOM 回流重绘的开销，用户体验丝滑。
      let pendingText = "";
      let hasFirstChunk = false;
      let placeholderTexts = null; // 串流預覽用的占位符純文字，每組只算一次
      const innerRef = inner;

      // 异步刷新临时文本缓冲区到 DOM 中
      const flushPendingText = () => {
        this.#hostRelayout?.beforeChange();
        if (!placeholderTexts) {
          placeholderTexts = this.#getPlaceholderPreviewTexts(placeholderMap);
        }
        // 暫時譯文先去掉占位標籤與 HTML 實體，仍只寫成純文字節點（不當 HTML 解析）
        const previewText = this.#formatStreamPreview(
          pendingText,
          placeholderTexts
        );
        if (!hasFirstChunk) {
          innerRef.textContent = "";
          innerRef.appendChild(document.createTextNode(previewText));
          hasFirstChunk = true;
        } else {
          const textNode = innerRef.firstChild;
          if (textNode) {
            textNode.nodeValue = previewText; // 直接修改 TextNode 的 nodeValue 避免触发表单级 Reflow
          }
        }
        rafId = null;
      };

      // 流式 Chunk 回调函数
      const onStreamChunk = isStreamRender
        ? (chunk) => {
            // 防过期控制，若本轮翻译请求已因用户点击关闭或被新请求覆盖，则立刻抛弃
            // 本組 wrapper 已被移除時同樣丟棄，不再寫進已脫離頁面的容器
            if (this.#runId !== currentRunId || !wrapper.isConnected) return;
            const { text, isComplete } = chunk;
            if (!text) return;

            if (isComplete) {
              pendingText = Array.isArray(text) ? text[0] : text;
              if (rafId) {
                cancelAnimationFrame(rafId);
                rafId = null;
              }
              flushPendingText();
            } else {
              pendingText = text;
              if (!rafId) {
                // 开启 RAF 排队渲染
                rafId = requestAnimationFrame(flushPendingText);
              }
            }
          }
        : null;

      // 2. 发起真实的翻译网络请求
      const { trText: translatedText, isSame: isSameLang } =
        await this.#translateFetch(
          processedString,
          deLang,
          onStreamChunk,
          // 序列化後是 HTML（文字已跳脫），改用 Google 2 備援時不能再跳脫一次
          TEXT_FORMAT_HTML,
          { refreshCache: refresh, isUrgent: this.#urgencyOf(hostNode) }
        );

      // 请求完成后，立刻注销多余的 RAF 定时监听器，防止内存泄漏
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }

      // 本組 wrapper 已被移除（關閉翻譯、重新掃描、懸停再觸發）：結果已過期，直接丟棄。
      // 不能再寫入譯文、登記 #translationNodes，也不能在「僅顯示譯文」模式下
      // 把原文搬進已移除的容器（整段文字會消失到重新整理為止）
      if (!wrapper.isConnected) {
        kissLog("stale translate group result");
        return;
      }

      // 已換到新一輪翻譯，但 wrapper 還在頁面上（例如關閉翻譯時懸停翻譯，回應前才開啟翻譯）：
      // 只移除自己的 wrapper，不能清掉宿主上其他組的譯文，再用新一輪重送這一組。
      // 不帶 refresh：這一次已經拿到新的譯文、寫進快取了，重送讀快取就好，不必再計費一次
      if (this.#runId !== currentRunId) {
        this.#resendOwnGroup(wrapper, nodes, hostNode, deLang, {
          autoTried,
          force,
        });
        return;
      }

      // 如果翻译文本为空，或者识别出来的源语言与目标语言一致，则移除临时的翻译 Loading 容器
      // 譯文和原文一模一樣的短句（人名、品牌、日期）也一樣：不在原文旁邊再顯示一次。
      // 有自訂術語的一組不比：占位符還原後是術語的譯文，和原文並不相同。
      // 使用者按快捷鍵指定要翻的一段例外：拿掉的話按了什麼都沒出現，像是快捷鍵壞了
      if (
        !translatedText ||
        (!force &&
          (isSameLang ||
            (!hasTerms &&
              this.#isUnchangedShortText(processedString, translatedText))))
      ) {
        this.#withViewportAnchor(() => {
          wrapper.remove();
        });
        return;
      }

      // 3. 将翻译后文本里的 {{1}}、<tag1> 等占位符还原为对应的 DOM 节点和 HTML 结构
      const htmlString = this.#restoreFromTranslation(
        translatedText,
        placeholderMap
      );
      // 沒有字（例如回覆的只是一張圖片，已經拿掉了）：和沒有收到譯文一樣，留著原文、畫重試圖示。
      // 照樣寫進去的話，「隱藏原文」時這一段會整段不見；只拿掉容器的話，讀者看不出這一段沒翻，
      // 「重新翻譯畫面上的段落」也找不到它。這份回覆已經在快取裡，重試時不能再讀它
      if (!hasVisibleText(htmlString)) {
        refresh = true;
        throw createMissingTranslationError("the reply has no visible text");
      }

      // REVIEW: 高安全标准的 Trusted Types 注入机制。
      // 在页面插入 innerHTML 很容易遭受 DOM-based XSS 跨站脚本攻击。
      // 特别是在 Chrome 扩展中强灌 innerHTML 会直接触发扩展程序的安全拦截。
      // 此处将 htmlString 传入 trustedTypesHelper.createHTML 转化为受信任的 TrustedHTML 实例，
      // 再安全地写入 inner.innerHTML，这完全符合现代高 CSP 标准站点的规范，非常专业。
      const trustedHTML = trustedTypesHelper.createHTML(htmlString);

      // 等回應的期間可能切換過「僅顯示譯文」，而切換只處理得到已經完成的譯文
      // （見 #toggleTranslationOnly）。所以這裡看目前的規則，不用送出請求當時的 hideOrigin，
      // 分隔用的 <br>／空白也對齊一次，否則這一段會停在舊的顯示方式
      const hideNow = this.#rule.transOnly === "true";

      // 寫入譯文、對齊分隔、收起原文都在同一次錨點保護裡，只量一次版面。
      // 不直接寫 inner.innerHTML：XML 文件（例如 XHTML 的電子書章節）的 innerHTML 走 XML 解析，
      // 譯文裡只要有 <br>、<img> 就會丟 SyntaxError，整段變成重試圖示（見 libs/xmlDocument.js）
      this.#withViewportAnchor(() => {
        setElementHtml(inner, trustedHTML);
        inner.removeAttribute("aria-busy");

        this.#separate(wrapper, hideNow);
        this.#translationNodes.set(wrapper, {
          nodes,
          isHide: hideNow,
        });
        if (hideNow) {
          this.#removeNodes(nodes, wrapper);
        }
      });

      // 附加样式
      this.#appendCssText(hostNode, selectStyle, "selectStyle");
      this.#appendCssText(parentNode, parentStyle, "parentStyle");
      this.#appendCssText(parentNode?.parentElement, grandStyle, "grandStyle");

      // 高亮词汇
      if (highlightWords === OPT_HIGHLIGHT_WORDS_AFTERTRANS) {
        nodes.forEach((node) => this.#highlightWordsDeeply(node));
      }

      // 規則的 transEndHook 不再執行（Sval 已移除，見 #translateFetch）
    } catch (err) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }

      // 擴充功能已重新載入或更新：這個分頁的請求一定失敗，重試也沒用。不畫重試圖示
      // （以前每一段各畫一個，每個都按不動），只拿掉自己這組載入中的容器，凍結翻譯器，
      // 由管理器在頁面上方提示重新整理（見 freeze、libs/reloadHint.js）。
      // 要排在「過期的請求」前面：那一段在 wrapper 還在頁面上時會重送，重送只會再失敗一次。
      // reportContextLost 會自己確認執行環境真的失效了；只是錯誤訊息長得像的（例如串流連線中斷，
      // 擴充功能其實還活著）回傳 false，照舊往下走、顯示重試圖示
      if (
        isContextInvalidatedError(err) &&
        reportContextLost({ inUse: true })
      ) {
        kissLog("translate group dropped: extension context lost");
        this.freeze();
        this.#removeOwnWrapper(wrapper);
        return;
      }

      // 過期的請求（關閉再開啟、重新掃描後佇列與請求池才拒絕的舊任務）或本組 wrapper 已被移除：
      // 不畫錯誤。只看執行輪次與 isConnected，不看錯誤訊息文字
      if (currentRunId !== this.#runId || (wrapper && !wrapper.isConnected)) {
        kissLog("stale translate group error: ", this.#formatErrorDetail(err));
        // wrapper 還在頁面上表示沒被清理過，新一輪也不會再翻這個宿主：同成功時一樣重送這一組。
        // 這一次沒有拿到譯文，重新翻譯的要照樣不讀快取（快取裡還是舊的譯文）
        if (wrapper?.isConnected) {
          this.#resendOwnGroup(wrapper, nodes, hostNode, deLang, {
            autoTried,
            force,
            refresh,
          });
        }
        return;
      }

      kissLog("translate group error: ", this.#formatErrorDetail(err));

      // 還沒建立 wrapper 就失敗（序列化時同步丟錯，每次重試都會重演）：沒有自己的容器可清，
      // 也不碰同段落其他組。保留宿主的「已處理」標記，否則每次捲回視窗都會把已翻好的
      // 其他組再翻一次、多出重複譯文
      if (!wrapper) {
        return;
      }

      const errorText = this.#formatPageError(err);
      const openSettings = this.#apiSettingOpener(err, apiSlug);
      // 逾時、連不上、5xx、一般的限流：之後可能自己好，可以自動補翻一次。
      // AI 服務的逾時除外：服務商可能已經在產生、照樣計費，等讀者自己按重試
      const transient = isTransientTranslateError(err, {
        apiType: this.#apiSetting.apiType,
      });

      // 失败重试按钮：只放進自己這組的 wrapper，不能蓋掉其他組已完成的譯文
      try {
        const inner = wrapper.querySelector(`.${Translator.KISS_CLASS.inner}`);
        if (inner) {
          inner.textContent = "";
          inner.removeAttribute("aria-busy");
          const failedGroup = {
            nodes,
            hostNode,
            deLang,
            autoTried,
            // 懸停快捷鍵指定翻譯的一段：重送時也要帶著，否則結果和原文一樣時又被拿掉、什麼都沒出現
            force,
            // 重新翻譯失敗的一組：重試也不讀快取，否則拿回來的是原本想換掉的舊譯文
            refresh,
            transient,
            // 寫在圖示旁邊的一句原因（見 #updateFailedReason）。會自動補翻的不寫
            reason: transient ? null : this.#failedReasonText(err),
            openSettings,
            marker: null, // 重試圖示（下面建好再填），用來看它有沒有進到畫面上
            inView: undefined, // 圖示上一次回報時在不在畫面上；還沒回報過是 undefined
            closePanel: null, // 關掉這個圖示的錯誤浮層（下面建好再填）
          };
          const retryNode = this.#createRetryErrorNode(
            errorText,
            () => {
              // 按一個圖示，這個 frame 失敗的組全部重送（見 #retryFailedGroups）。
              // 每一組都只移除自己這組再重送同一組，不取消宿主的「已處理」標記，
              // 否則重試成功後捲出再捲回來，整段會再翻一次、多出一份譯文
              this.#retryFailedGroups(wrapper, failedGroup);
            },
            {
              retryHint: !isContextInvalidatedError(err),
              fixFirst: !canRetryServiceError(err),
              openSettings,
              exposeClose: (close) => {
                failedGroup.closePanel = close;
              },
            }
          );
          inner.appendChild(retryNode);
          failedGroup.marker = retryNode;
          this.#rememberFailedGroup(wrapper, failedGroup);
        }
      } catch (retryErr) {
        kissLog("retry icon error: ", retryErr.message);
        this.#removeOwnWrapper(wrapper);
      }
    }
  }

  // 序列化後的文字拿來比較或判斷有沒有內容用的樣子：去掉包裝用的占位標籤、解開基本的 HTML 實體、
  // 空白併成一個。dropPlaceholders 連 {1} 這類占位符（圖片、行內程式碼、換行）也去掉
  #comparableText(text, dropPlaceholders = false) {
    const { openRegex, closeRegex, placeholderRegex } = this.#placeholderConfig;
    // 這幾個正規表示式帶 g 旗標，先把 lastIndex 歸零
    openRegex.lastIndex = 0;
    closeRegex.lastIndex = 0;
    placeholderRegex.lastIndex = 0;

    let result = String(text ?? "")
      .replace(openRegex, "")
      .replace(closeRegex, "");
    if (dropPlaceholders) {
      result = result.replace(placeholderRegex, " ");
    }
    const entities = {
      "&amp;": "&",
      "&lt;": "<",
      "&gt;": ">",
      "&quot;": '"',
      "&#39;": "'",
      "&nbsp;": " ",
    };
    return Translator.collapseSpaces(
      result.replace(
        /&(?:amp|lt|gt|quot|#39|nbsp);/g,
        (entity) => entities[entity]
      )
    );
  }

  // 翻譯回來的文字和送出去的一模一樣（只差在空白、占位標籤、實體的寫法），而且是短句。
  // 長的段落原封不動回來多半是模型沒有翻，照舊顯示出來，使用者才看得出這一段有問題
  #isUnchangedShortText(sourceText, translatedText) {
    const source = this.#comparableText(sourceText);
    if (!source) return false;
    const translated = this.#comparableText(
      Array.isArray(translatedText) ? translatedText[0] : translatedText
    );
    if (source !== translated) return false;
    return (
      this.#comparableText(sourceText, true).length <=
      Translator.UNCHANGED_TEXT_MAX_LENGTH
    );
  }

  // 只移除單一組的譯文容器（本次請求自己的 wrapper），不取消宿主的「已處理」標記：
  // 宿主可能已被新一輪翻譯重新標記，用 #removeTranslationElement 會讓它日後重複翻譯
  #removeOwnWrapper(wrapper) {
    // 這一組要換掉或移除了，不再算失敗的組（已經不在頁面上的也要拿掉）
    this.#forgetFailedGroup(wrapper);
    if (!wrapper?.isConnected) return;

    this.#withViewportAnchor(() => {
      // 「僅顯示譯文」模式下原文可能已收進這個 wrapper 的備份，先放回原處
      const { nodes, isHide } = this.#translationNodes.get(wrapper) || {};
      if (isHide) {
        this.#restoreOriginal(wrapper, nodes);
      }
      this.#translationNodes.delete(wrapper);
      wrapper.remove();
    });
  }

  // 換掉自己這一組再用目前這一輪重送同一組（重試、或舊一輪結束時 wrapper 還在頁面上）。
  // 宿主維持「已處理」標記，其他組的譯文不動，所以不會重複翻譯整段。
  // autoTried、force、refresh 照原本這一組的帶下去（見 #translateNodeGroup）
  #resendOwnGroup(
    wrapper,
    nodes,
    hostNode,
    deLang,
    { autoTried = false, force = false, refresh = false } = {}
  ) {
    // 凍結之後不重送：容器（多半是重試圖示）留著，換掉它也只會再失敗一次
    if (this.#frozen) return;
    this.#removeOwnWrapper(wrapper);
    this.#translateNodeGroup(nodes, hostNode, deLang, {
      autoTried,
      force,
      refresh,
    });
  }

  // 記下失敗的一組（重試圖示已經畫好），並開始留意它有沒有進到畫面上、網路有沒有恢復
  #rememberFailedGroup(wrapper, group) {
    this.#failedGroups.set(wrapper, group);
    this.#startRecoveryWatch();
    this.#failedIo.observe(group.marker);
  }

  #forgetFailedGroup(wrapper) {
    const group = this.#failedGroups.get(wrapper);
    if (!group) return;
    this.#failedGroups.delete(wrapper);
    this.#failedIo.unobserve(group.marker);
    // 圖示要被換掉了：浮層如果還開著（讀者正停在圖示上看錯誤原因）一起關掉，
    // 否則會留一塊「翻譯失敗」蓋在已經翻好的文字上；章節 iframe 不會捲動，沒有別的機會清掉
    group.closePanel?.();
    if (this.#failedReason?.wrapper === wrapper) {
      // 旁邊的那句原因跟著容器一起拿掉，換到畫面上另一個還失敗的段落。
      // 等這一輪做完再換：按重試、換服務時，其他失敗的段落馬上也會一起清掉
      this.#failedIo.unobserve(this.#failedReason.node);
      this.#failedReason = null;
      queueMicrotask(() => this.#updateFailedReason());
    }
    if (!this.#failedGroups.size) {
      this.#stopRecoveryWatch();
    }
  }

  #forgetAllFailedGroups() {
    this.#failedGroups.forEach((group) => group.closePanel?.());
    this.#failedGroups.clear();
    this.#failedIo.disconnect();
    this.#failedReason?.node.remove();
    this.#failedReason = null;
    this.#stopRecoveryWatch();
  }

  // 還在頁面上的失敗組。網頁自己換掉內容時不會經過我們的清理，
  // 已經不在頁面上的在這裡順便拿掉，紀錄才不會一直抓著那些節點
  #liveFailedGroups() {
    for (const wrapper of [...this.#failedGroups.keys()]) {
      if (!wrapper.isConnected) {
        this.#forgetFailedGroup(wrapper);
      }
    }
    return [...this.#failedGroups];
  }

  // 可以照原樣重送的失敗組：還在頁面上，而且宿主不是等著整段重翻。
  // 換了翻譯服務或語言之後，只有當時在觀察範圍內的段落會馬上重翻；其他段落（例如閱讀器先翻的
  // 下一頁）要等進到畫面上，才由 #performSyncNode 整段清掉重翻。這種段落上的失敗組如果先重送，
  // 進到畫面時又會整段再送一次（翻到那一頁時兩個觀察者同一刻回報，就是連送兩次），
  // 所以留給 #performSyncNode 處理；圖示留著，讀者按它本身還是會重送
  #resendableFailedGroups() {
    return this.#liveFailedGroups().filter(([, group]) => {
      const appliedRule = this.#processedNodes.get(group.hostNode);
      return !appliedRule || !this.#needsRetranslate(appliedRule);
    });
  }

  // 失敗的段落（重試圖示）進到畫面上時自動補翻：例如先翻的下一頁當時失敗，現在翻過去了；
  // 或失敗的段落捲出去又捲回來。看的是圖示本身而不是整個段落：跨頁的段落圖示在後面那一頁，
  // 段落的前半段早就在畫面上了。第一次回報只記下圖示當時在不在畫面上
  // （失敗時就在眼前的不馬上重送：那時服務多半還沒恢復），之後從畫面外進來才補翻
  #createFailedObserver() {
    return new IntersectionObserver(
      (entries) => {
        const entered = new Set();
        const reason = this.#failedReason;
        // 剛寫上去的那句原因一定會先回報一次，是我們自己引起的：不必再看一次要不要換位置
        const isOwnFirstReport =
          entries.length === 1 &&
          entries[0].target === reason?.node &&
          reason.inView === undefined;
        entries.forEach((entry) => {
          if (entry.target === reason?.node) {
            reason.inView = entry.isIntersecting;
            return;
          }
          const wrapper = entry.target.closest?.(
            `.${Translator.KISS_CLASS.warpper}`
          );
          const group = this.#failedGroups.get(wrapper);
          if (!group) return;
          if (entry.isIntersecting && group.inView === false) {
            entered.add(wrapper);
          }
          group.inView = entry.isIntersecting;
        });
        this.#autoRetryFailedGroups(entered);
        if (!isOwnFirstReport) this.#updateFailedReason();
      },
      // 每露出、遮住 1% 就回報一次：圖示只看有沒有進到畫面，寫好的那句原因則要在捲動途中
      // 一直看有沒有被固定在上方的選單蓋住（見 libs/failedReason.js 的 WATCH_ABOVE）
      { threshold: Array.from({ length: 100 }, (_, i) => (i + 1) / 100) }
    );
  }

  // 一句原因的完整寫法，與地方不夠時用的短句；這種失敗不寫原因時是 null
  #failedReasonText(err) {
    const options = {
      uiLang: this.#setting.uiLang || DEFAULT_UI_LANG,
      secrets: this.#errorSecrets(),
    };
    const full = formatPageErrorReason(err, options);
    if (!full) return null;
    return {
      full,
      brief: formatPageErrorReason(err, { ...options, brief: true }),
    };
  }

  // 整頁都是紅色圖示時，在畫面上第一個失敗的段落旁邊直接寫一句原因，讀者不必把滑鼠移到圖示上才知道
  // 金鑰不對還是額度用完。其他段落照舊只有圖示：同一時間整個 frame 只有一句。
  // 圖示進出畫面（捲動、翻頁、剛失敗）與失敗的組減少時呼叫，換到現在畫面上的第一個；
  // 沒有可以寫的就拿掉。位置沒變時什麼都不做
  #updateFailedReason() {
    const target = this.#frozen ? null : this.#pickReasonTarget();
    const current = this.#failedReason;
    if (
      target?.wrapper === current?.wrapper &&
      target?.room === current?.room
    ) {
      return;
    }

    const iconTop = target?.group.marker.getBoundingClientRect().top;
    this.#withViewportAnchor(() => {
      if (current) {
        this.#failedIo.unobserve(current.node);
        current.node.remove();
        this.#failedReason = null;
      }
      if (!target) return;

      const { wrapper, group, room } = target;
      const uiLang = this.#setting.uiLang || DEFAULT_UI_LANG;
      const node = insertFailedReason(group.marker, {
        ...group.reason,
        lang: toDocumentLang(uiLang),
        room,
        // 章節是分頁的，多一行字後面整個往後推、還可能多一頁：只能用圖示那一行
        oneLine: !!this.#hostRelayout,
        openText: newI18n(uiLang)("open_api_setting"),
        onOpenSettings: group.openSettings,
      });
      if (!node) {
        // 量的時候夠寬、放了卻折到下一行（旁邊有圖片繞著）：這一組不再試，換下一個
        group.reason = null;
        queueMicrotask(() => this.#updateFailedReason());
        return;
      }
      this.#skipMoNodes.add(node);
      this.#failedReason = { wrapper, node, room, inView: undefined };
      // 這一句折成兩行時，圖示先離開畫面、第二行還看得到：連它一起看，整句離開了才換下一段
      this.#failedIo.observe(node);
    });

    // 寫在畫面最上面那一段、又折成好幾行時，頁面跟著捲（讓下面的內文不動），前面幾行會被推出畫面、
    // 或推到固定的選單底下：換到下一段。記下圖示原本的高度，要比它低才會再試這一段，不會來回換
    if (this.#failedReason && isSpotCovered(target.group.marker)) {
      this.#failedReason.cut = true;
      target.group.cutTop = iconTop;
      this.#updateFailedReason();
    }
  }

  // 原因要寫在哪一組：照文件順序，畫面上第一個放得下、沒被蓋住、寫上去之後也看得到第一行的。
  // 選單、按鈕、並排的小卡片放不下一句話（見 getReasonRoom），跳過；
  // 沒有這樣的（全部都在固定於畫面上方的選單、通知底下）時才放在第一個放得下的
  #pickReasonTarget() {
    const holder = this.#failedReason;
    const visible = this.#resendableFailedGroups()
      .filter(
        ([wrapper, group]) =>
          group.reason &&
          (group.inView ||
            (wrapper === holder?.wrapper && holder.inView !== false))
      )
      .sort(([a], [b]) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
      );

    let covered = null;
    for (const [wrapper, group] of visible) {
      const room = getReasonRoom(group.marker);
      if (!room) continue;
      const target = { wrapper, group, room };
      const isHolder = wrapper === holder?.wrapper;
      // 寫在這裡時前面幾行會被推出畫面（見 #updateFailedReason）；
      // 補償捲動可能差不到 1px，高度差 2px 以內當成沒有變
      const cut = isHolder
        ? holder.cut && isSpotCovered(group.marker)
        : group.marker.getBoundingClientRect().top <=
          (group.cutTop ?? -Infinity) + 2;
      if (!cut && !isSpotCovered(group.marker, isHolder ? holder.node : null)) {
        return target;
      }
      covered = covered || target;
    }
    return covered;
  }

  // 按了重試圖示：先重送被按的那一組，再把這個 frame 其他還失敗的組一起重送
  // （斷線一下常常整頁、連同先翻好的下一頁都失敗，不必一個一個按）。
  // 每一組送出的內容和只重試那一組時一樣，照常進批次佇列，通常合成一兩個請求；翻好的組不會動到。
  // 整批包在同一次錨點保護裡：只量一次版面，章節 iframe 也只請閱讀器重排一次
  #retryFailedGroups(clicked, clickedGroup) {
    // 圖示所在的容器已經不在頁面上（關閉翻譯或重新掃描之前留下的舊圖示）：什麼都不送，
    // 否則會在新一輪的譯文旁邊再插一份
    if (!clicked?.isConnected) return;

    // 凍結之後（擴充功能已失效）重送也沒用：圖示留著，請管理器提示重新整理頁面
    if (this.#frozen) {
      reportContextLost({ inUse: true });
      return;
    }

    const others = this.#resendableFailedGroups().filter(
      ([wrapper]) => wrapper !== clicked
    );
    this.#withViewportAnchor(
      () => {
        [[clicked, clickedGroup], ...others].forEach(([wrapper, group]) =>
          this.#resendOwnGroup(
            wrapper,
            group.nodes,
            group.hostNode,
            group.deLang,
            {
              autoTried: group.autoTried,
              force: group.force,
              refresh: group.refresh,
            }
          )
        );
      },
      { batch: true }
    );
  }

  // 自動補翻失敗的組，不用讀者自己找圖示按。三個時機：失敗的段落進到畫面上（only 是那幾組的容器，
  // 見 #createFailedObserver）、網路恢復、回到這個分頁（後兩個補這個 frame 全部；
  // 按「上一頁」從往返快取回來也算回到分頁，見 resume）。
  // 只補「暫時性」的失敗（逾時、連不上、5xx、不是額度用完的限流）；金鑰錯誤、額度用完、
  // 其他 4xx、擴充功能失效這些重送也沒用的，一律等讀者自己按。
  // AI 服務的逾時也不自動補：服務商可能已經開始產生內容，重送會重複計費（見 isTransientTranslateError）。
  // 每一組只自動補一次：補翻時帶著 autoTried，再失敗就不會再自動送，不會形成重送迴圈。
  // 送出前就先從紀錄拿掉（#removeOwnWrapper），幾個時機同時發生也只會送一次
  #autoRetryFailedGroups(only = null) {
    if (!this.#failedGroups.size || (only && !only.size)) return;
    // 瀏覽器說還沒連線、分頁在背景、擴充功能已失效：現在送一定白費，先不用掉那一次機會
    if (
      navigator.onLine === false ||
      document.visibilityState === "hidden" ||
      isExtContextLost()
    ) {
      return;
    }

    const due = this.#resendableFailedGroups().filter(
      ([wrapper, group]) =>
        group.transient && !group.autoTried && (!only || only.has(wrapper))
    );
    if (!due.length) return;

    this.#withViewportAnchor(
      () => {
        due.forEach(([wrapper, { nodes, hostNode, deLang, force, refresh }]) =>
          this.#resendOwnGroup(wrapper, nodes, hostNode, deLang, {
            autoTried: true,
            force,
            refresh,
          })
        );
      },
      { batch: true }
    );
  }

  // 有失敗的組時才聽「網路恢復」與「回到分頁」；都補完或清掉之後就不聽了
  #startRecoveryWatch() {
    if (this.#recoveryWatching) return;
    this.#recoveryWatching = true;
    window.addEventListener("online", this.#boundRecoveryHandler);
    document.addEventListener("visibilitychange", this.#boundRecoveryHandler);
  }

  #stopRecoveryWatch() {
    if (this.#recoveryTimer) {
      clearTimeout(this.#recoveryTimer);
      this.#recoveryTimer = null;
    }
    if (!this.#recoveryWatching) return;
    this.#recoveryWatching = false;
    window.removeEventListener("online", this.#boundRecoveryHandler);
    document.removeEventListener(
      "visibilitychange",
      this.#boundRecoveryHandler
    );
  }

  // 🔒 只認瀏覽器自己發的事件：網頁能對 window 派送假的 online，
  //    沒有這個檢查就能在讀者沒操作時叫我們重送翻譯請求
  #handleRecoveryEvent(event) {
    if (!isTrustedEvent(event)) return;
    if (
      event.type === "visibilitychange" &&
      document.visibilityState === "hidden"
    ) {
      return;
    }

    // 連續幾個事件（喚醒時常常 online 與 visibilitychange 一起來）合併成一次
    clearTimeout(this.#recoveryTimer);
    this.#recoveryTimer = setTimeout(() => {
      this.#recoveryTimer = null;
      this.#autoRetryFailedGroups();
    }, Translator.AUTO_RETRY_DELAY);
  }

  // 获取悬停气泡的样式，如果用户未设置则使用默认样式
  #getHoverBubbleStyle() {
    const userStyle =
      this.#setting.mouseHoverSetting?.bubbleStyle ||
      DEFAULT_MOUSE_HOVER_BUBBLE_STYLE;
    const normalizedUserStyle = userStyle.trim().replace(/;+$/, "");
    return `${normalizedUserStyle};
position: fixed !important;
z-index: 2147483647 !important;
box-sizing: border-box !important;
pointer-events: none !important;
white-space: pre-wrap !important;
overflow-wrap: anywhere !important;`;
  }

  // 确保悬停气泡的 DOM 元素存在并已挂载到 body
  #ensureHoverBubble() {
    if (this.#hoverBubbleNode?.isConnected) {
      return this.#hoverBubbleNode;
    }

    const bubble = document.createElement("div");
    bubble.className = `${Translator.KISS_CLASS.hoverBubble} notranslate`;
    bubble.setAttribute("role", "tooltip");
    document.body.appendChild(bubble);
    this.#hoverBubbleNode = bubble;

    return bubble;
  }

  // 计算并更新悬停气泡的位置，使其跟随鼠标且不溢出视口
  #positionHoverBubble() {
    const bubble = this.#hoverBubbleNode;
    if (!bubble) return;

    const gap = 12;
    const viewportGap = 8;
    let left = this.#hoverPointer.x + gap;
    let top = this.#hoverPointer.y + gap;

    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;

    const rect = bubble.getBoundingClientRect();
    const maxLeft = window.innerWidth - rect.width - viewportGap;
    const maxTop = window.innerHeight - rect.height - viewportGap;

    left = Math.max(viewportGap, Math.min(left, maxLeft));
    top = Math.max(viewportGap, Math.min(top, maxTop));

    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
  }

  // 显示悬停气泡内容并更新其状态与位置
  #showHoverBubble(content, state = "ready") {
    const bubble = this.#ensureHoverBubble();
    bubble.style.cssText = this.#getHoverBubbleStyle();
    bubble.dataset.state = state;
    bubble.replaceChildren(
      content instanceof Node ? content : document.createTextNode(content)
    );
    bubble.hidden = false;
    this.#positionHoverBubble();
  }

  // 隐藏并移除悬停气泡，同时通过递增 RunId 废弃正在进行的翻译请求
  #hideHoverBubble() {
    this.#hoverBubbleRunId++;
    this.#hoverBubbleTarget = null;
    if (this.#hoverBubbleNode) {
      this.#hoverBubbleNode.remove();
      this.#hoverBubbleNode = null;
    }
  }

  // 气泡模式下翻译目标节点，处理请求竞态与错误边界
  // force：使用者按懸停快捷鍵指定這一段，不因為語言偵測的結果跳過（同 #processNode）
  async #translateHoverBubbleNode(node, { force = false } = {}) {
    if (!Translator.isElementOrFragment(node)) return;
    if (this.#hoverBubbleTarget === node && this.#hoverBubbleNode) return;

    // 注音（振假名）的讀音不送翻譯，和整頁翻譯一樣（見 #serializeForTranslation）；
    // 整頁翻譯失敗時寫在段落旁邊的那句原因也不能送出去
    const text = this.#textWithout(
      node,
      `${Translator.RUBY_ANNOTATION_SELECTOR}, .${Translator.KISS_CLASS.reason}`
    );
    if (this.#isInvalidText(text)) {
      this.#hideHoverBubble();
      return;
    }

    const currentRunId = ++this.#hoverBubbleRunId;
    this.#hoverBubbleTarget = node;
    this.#showHoverBubble(createLoadingSVG(), "loading");

    try {
      let deLang = "";
      const { fromLang = "auto", toLang } = this.#rule;
      const { langDetector, skipLangs = [] } = this.#setting;
      if (fromLang === "auto") {
        // 偵測用的文字與語言旁證和整頁翻譯相同（見 #processNode）
        deLang = await tryDetectLang(this.#detectionText(node), langDetector, {
          hintLang: this.#declaredLang(node),
          toLang,
        });
        if (
          deLang &&
          (toLang.slice(0, 2) === deLang.slice(0, 2) ||
            skipLangs.includes(deLang))
        ) {
          if (!force) {
            if (this.#hoverBubbleRunId === currentRunId) {
              this.#hideHoverBubble();
            }
            return;
          }
          // 使用者指定要翻：不拿猜錯的結果當原文語言，交給翻譯服務自己判斷
          deLang = "";
        }
      }

      const { trText, isSame } = await this.#translateFetch(text, deLang);
      if (
        this.#hoverBubbleRunId !== currentRunId ||
        this.#hoverBubbleTarget !== node
      ) {
        return;
      }

      // 譯文和原文一模一樣的短句不必再顯示一次；按快捷鍵指定的照樣顯示（同 #translateNodeGroup）
      if (
        !trText ||
        (!force && (isSame || this.#isUnchangedShortText(text, trText)))
      ) {
        this.#hideHoverBubble();
        return;
      }

      this.#showHoverBubble(Array.isArray(trText) ? trText[0] : trText);
    } catch (err) {
      kissLog("hover bubble translate error: ", this.#formatErrorDetail(err));
      // 擴充功能已失效：和整頁翻譯一樣凍結（氣泡跟著收掉），改由頁面上方的提示說明
      if (
        isContextInvalidatedError(err) &&
        reportContextLost({ inUse: true })
      ) {
        this.freeze();
        return;
      }
      if (
        this.#hoverBubbleRunId !== currentRunId ||
        this.#hoverBubbleTarget !== node
      ) {
        return;
      }
      this.#showHoverBubble(this.#formatPageError(err), "error");
    }
  }

  // 处理节点转为翻译字符串
  #serializeForTranslation(nodes, termsStyle) {
    let replaceCounter = 0; // {{n}}
    let wrapCounter = 0; // <tagn>
    let hasTerms = false; // 有沒有換過自訂術語
    const placeholderMap = new Map();
    const { startDelimiter, endDelimiter } = this.#placeholderConfig;

    const pushReplace = (html) => {
      replaceCounter++;
      const placeholder = `${startDelimiter}${replaceCounter}${endDelimiter}`;
      placeholderMap.set(placeholder, html);
      return placeholder;
    };

    const traverse = (node) => {
      if (
        node.nodeType !== Node.ELEMENT_NODE &&
        node.nodeType !== Node.TEXT_NODE
      ) {
        return "";
      }

      // 文本节点
      if (node.nodeType === Node.TEXT_NODE) {
        let text = node.textContent;
        if (!text.trim()) return "";

        // 专业术语替换
        if (this.#combinedTermsRegex) {
          this.#combinedTermsRegex.lastIndex = 0;
          text = text.replace(this.#combinedTermsRegex, (...args) => {
            const groups = args.slice(1, -2);
            const matchedIndex = groups.findIndex(
              (group) => group !== undefined
            );
            const fullMatch = args[0];
            const termValue = this.#termValues[matchedIndex];
            hasTerms = true;

            // 🔒 術語和它的樣式可能來自別人分享的規則清單，fullMatch 是網頁上的文字：都當純文字，
            //    裡面寫到的 <img …>、引號、&#117;rl( 才不會變成真的標籤和樣式（瀏覽器會去載那個網址）
            const style = escapeAttribute(
              `${this.#fontSizeStyle}${termsStyle}`
            );
            return pushReplace(
              `<i class="${Translator.KISS_CLASS.term}" style="${style}">${escapeHTML(termValue || fullMatch)}</i>`
            );
          });
        }

        return escapeHTML(text);
      }

      // 元素节点
      if (node.nodeType === Node.ELEMENT_NODE) {
        // 收藏词高亮只影响原文显示，不应改变翻译请求的结构
        if (node.classList.contains(Translator.KISS_CLASS.highlight)) {
          return Array.from(node.childNodes, traverse).join("");
        }

        // 🔒 擴充功能自己的 UI 與非內容元素（script、style、textarea…）一律不送翻譯。
        //    keepSelector 是規則資料（訂閱、使用者規則），不能拿它把這些元素的原始碼帶進譯文副本
        if (
          node.matches(
            `${Translator.KISS_IGNORE_SELECTOR}, ${Translator.NON_CONTENT_SELECTOR}`
          )
        ) {
          return "";
        }

        const matchesKeepSelector = this.#matchesKeep(
          node,
          "keepSelector match error"
        );

        // 與 #shouldBreak 一致：同時符合忽略清單與 keepSelector 時保留在譯文裡，
        // 否則它既不是分段點也不會被送出，會從譯文中消失
        if (this.#isIgnoredElement(node) && !matchesKeepSelector) {
          return "";
        }

        // XML 文件（XHTML）的 tagName 是小寫，比對前統一轉大寫
        const upperTagName = node.tagName?.toUpperCase();

        // 注音（振假名）不送翻譯、也不放進譯文副本，不論有沒有開富文本；網頁上的原文不動，讀音照舊顯示。
        // 規則的 keepSelector 指名要保留時照規則
        if (
          !matchesKeepSelector &&
          Translator.RUBY_ANNOTATION_TAGS.has(upperTagName)
        ) {
          return "";
        }

        if (
          (this.#rule.hasRichText === "true" &&
            Translator.TAGS.REPLACE.has(upperTagName)) ||
          matchesKeepSelector ||
          // node.matches(this.#ignoreSelector) ||
          !node.textContent.trim()
        ) {
          if (
            node.tagName?.toUpperCase() === "IMG" ||
            node.tagName?.toUpperCase() === "SVG"
          ) {
            // 不能改寫網頁自己的元素：尺寸只寫在譯文用的複本上。
            // 量不到尺寸（還沒載入、SVG 沒有 offsetWidth）就不寫，免得複本被設成 0x0
            const serializedNode = node.cloneNode(true);
            const width = node.offsetWidth;
            const height = node.offsetHeight;
            if (typeof width === "number" && width > 0) {
              serializedNode.style.width = `${width}px`;
            }
            if (typeof height === "number" && height > 0) {
              serializedNode.style.height = `${height}px`;
            }
            return pushReplace(serializedNode.outerHTML);
          }
          return pushReplace(node.outerHTML);
        }

        let innerContent = "";
        node.childNodes.forEach((child) => {
          try {
            innerContent += traverse(child);
          } catch (err) {
            kissLog("traverse child error", child.nodeName, err);
          }
        });

        if (
          this.#rule.hasRichText === "true" &&
          Translator.TAGS.WARP.has(upperTagName) &&
          // ruby 拿掉讀音之後只剩被注音的字，不必再包一層占位標籤（還原回來會是沒有讀音的空 ruby）
          upperTagName !== "RUBY" &&
          // 只當標記用的包裝不帶格式，換成占位標籤只會逼譯文照原文的句子邊界切開
          !node.matches(Translator.MARKER_SELECTOR)
        ) {
          wrapCounter++;
          const { tagName, format } = this.#placeholderConfig;

          // 存储序号对应的原始标签对（使用TAG_前缀避免与普通占位符{{1}}冲突）
          placeholderMap.set(`TAG_${wrapCounter}`, {
            openTag: buildOpeningTag(node),
            closeTag: `</${node.localName}>`,
          });

          // 生成占位符
          let startPlaceholder, endPlaceholder;
          if (format === "attribute") {
            // 属性格式：<a i=1>content</a>
            startPlaceholder = `<${tagName} i=${wrapCounter}>`;
            endPlaceholder = `</${tagName}>`;
          } else {
            // 简洁格式：<a1>content</a1>
            startPlaceholder = `<${tagName}${wrapCounter}>`;
            endPlaceholder = `</${tagName}${wrapCounter}>`;
          }

          return `${startPlaceholder}${innerContent}${endPlaceholder}`;
        }

        return innerContent;
      }

      return "";
    };

    function buildOpeningTag(node) {
      let tag = `<${node.tagName.toLowerCase()}`;
      for (const attr of node.attributes) {
        tag += ` ${attr.name}="${escapeAttribute(attr.value)}"`;
      }
      tag += ">";
      return tag;
    }

    let processedString = nodes.map(traverse).join("").trim();

    // 先清理整个翻译片段两端的源码排版空白，再保护正文内部的换行和 Tab。
    // 不能逐个 trim 文本节点，否则会破坏行内元素之间的必要空格。
    processedString = processedString.replace(/\r?\n|\t/g, (whitespace) =>
      pushReplace(whitespace === "\t" ? "&#9;" : "&#10;")
    );

    return [processedString, placeholderMap, hasTerms];
  }

  // 将翻译后的文本与之前序列化时抽离的 HTML 占位符、标签和术语映射进行合并还原，恢复原网页的富文本格式与 DOM 结构
  // 🔒 服務自己寫的圖片、影音、樣式一律不要，瀏覽器會去別的網站抓檔案（見 libs/serviceHtml.js）。
  // 每一條路徑都要在換回網頁自己的標籤和圖片「之前」清理：換回來之後就分不出是誰的了
  #restoreFromTranslation(translatedText, placeholderMap) {
    // 閱讀器裡，服務自己加的標籤也要寫明字級（見下面的 3a），所以譯文帶標籤時照樣往下走
    const sizesOwnTags =
      Boolean(this.#fontSizeStyle) && /<[a-z]/i.test(translatedText || "");
    if (!placeholderMap.size && !sizesOwnTags) {
      return cleanServiceHtml(translatedText);
    }

    if (!translatedText) return "";

    const { safeTag, openRegex, closeRegex } = this.#placeholderConfig;
    let textToParse = translatedText;
    let result = "";

    try {
      // 1. 规范化占位符：将不同翻译源返回的不同占位标签（如 <a1>... </a1> 或 <span i=1>...）统一替换为统一的临时标记格式 `<span data-kiss-restore="序号">`
      // 沒有占位符要換回時不動：「屬性格式」的收尾標籤沒有編號，會把服務自己寫的 </i> 也當成占位符，
      // 斜體就一路斜到段落結尾
      if (placeholderMap.size) {
        textToParse = textToParse.replace(
          openRegex,
          `<${safeTag} ${RESTORE_ATTR}="$1">`
        );
        textToParse = textToParse.replace(closeRegex, `</${safeTag}>`);
      }

      // 2. DOM 静态解析：使用 DOMParser 将规范后的 HTML 字符串解析成一个虚拟 DOM 树，以便精确操作和避免正则嵌套标签还原出错的问题
      const parser = new DOMParser();
      const doc = parser.parseFromString(
        trustedTypesHelper.createHTML(cleanServiceHtml(textToParse)),
        "text/html"
      );

      // 3. 查找所有临时标记节点
      const selector = `${safeTag}[${RESTORE_ATTR}]`;
      const placeholders = Array.from(doc.querySelectorAll(selector));

      // 3a. 閱讀器：這時譯文裡的標籤都是服務寫的，編號對得上的等一下會換回書裡的標籤。對不上的、服務自己加的
      // <b>、<i> 會留在譯文裡，沒有行內字級就比旁邊的字小（見 #fontSizeStyle）。要在換回之前寫：
      // 書裡的標籤沒寫字級，表示它本來就和章節的基本字級一樣大，不能動
      if (sizesOwnTags) {
        doc.body.querySelectorAll("*").forEach((node) => {
          node.style?.setProperty("font-size", "1em");
        });
      }

      // 4. 自底向上倒序还原：为了保证嵌套标签的父子包含层级不被破坏，必须从最深处的子节点开始依次向外层父节点还原。
      // 这里的 placeholders.reverse() 正是实现了自底向上（倒序）替换 DOM 节点，逻辑非常严密！
      placeholders.reverse().forEach((node) => {
        const index = node.getAttribute(RESTORE_ATTR);
        if (index) {
          const tagPair = placeholderMap.get(`TAG_${index}`);
          if (tagPair) {
            // 使用原本的 HTML 标签对 (如 <a href="...">...</a>) 完整包裹当前节点的内容，并使用 outerHTML 替换整个临时 span 节点
            node.outerHTML = trustedTypesHelper.createHTML(
              `${tagPair.openTag}${node.innerHTML}${tagPair.closeTag}`
            );
          }
        }
      });

      // 获取还原完毕后的富文本 HTML 字符串
      result = doc.body.innerHTML;
    } catch (e) {
      kissLog("DOMParser restore failed, fallback to raw", e);
      // 如果 DOMParser 解析出错（比如翻译源返回了破碎的 HTML 片段），则回退，继续尝试用正则直接替换普通占位符
      result = cleanServiceHtml(translatedText);
    }

    // 5. 还原普通无语义占位符（如术语、换行符、行内图片或不可翻译标记 {{1}}、{{2}} 等）
    result = result.replace(
      this.#placeholderConfig.placeholderRegex,
      (match) => placeholderMap.get(match) || match
    );

    return result;
  }

  // 串流預覽用：把 {n} 占位符對應的 HTML 換成純文字（圖片這類沒有文字的元素是空字串）
  #getPlaceholderPreviewTexts(placeholderMap) {
    const texts = new Map();
    let parser = null;
    placeholderMap.forEach((html, key) => {
      // TAG_n 存的是成對標籤，不是 {n} 占位符
      if (typeof html !== "string") return;
      try {
        // DOMParser 產生的文件不執行腳本、不載入圖片，只用來取純文字
        parser = parser || new DOMParser();
        const doc = parser.parseFromString(
          trustedTypesHelper.createHTML(html),
          "text/html"
        );
        texts.set(key, doc.body.textContent || "");
      } catch {
        texts.set(key, "");
      }
    });
    return texts;
  }

  // 串流中的暫時譯文：去掉占位標籤、把 {n} 換成原文純文字、解開常見 HTML 實體，
  // 並丟掉結尾還沒傳完的標籤、實體或占位符。結果只會寫成純文字節點
  #formatStreamPreview(text, placeholderTexts) {
    if (typeof text !== "string") return String(text ?? "");

    const { openRegex, closeRegex, placeholderRegex, startDelimiter } =
      this.#placeholderConfig;
    // 這幾個正規表示式帶 g 旗標，先把 lastIndex 歸零
    openRegex.lastIndex = 0;
    closeRegex.lastIndex = 0;
    placeholderRegex.lastIndex = 0;

    const preview = text
      .replace(openRegex, "")
      .replace(closeRegex, "")
      .replace(/<[^>]*$/, "")
      .replace(/&#?\w*$/, "")
      .replace(
        new RegExp(`${Translator.escapeRegex(startDelimiter)}\\d*$`),
        ""
      );

    // 實體與占位符一次替換完，換進來的原文文字不會再被解碼一次
    const entities = new Map([
      ["&amp;", "&"],
      ["&lt;", "<"],
      ["&gt;", ">"],
      ["&quot;", '"'],
      ["&#39;", "'"],
      ["&nbsp;", "\u00a0"],
    ]);
    const tokenRegex = new RegExp(
      `&(?:amp|lt|gt|quot|#39|nbsp);|${placeholderRegex.source}`,
      "g"
    );
    return preview.replace(tokenRegex, (match) =>
      entities.has(match)
        ? entities.get(match)
        : (placeholderTexts.get(match) ?? "")
    );
  }

  // 发起翻译请求
  // refreshCache：重新翻譯，不讀快取（見 apis/index.js）；isUrgent：批次佇列的急件判斷（見 #urgencyOf）。
  // 兩個都只跟著這一次請求，不放在實例上：串流、重送都是非同步的，放在實例上會被別的請求讀到
  #translateFetch(
    text,
    deLang = "",
    onStreamChunk = null,
    textFormat = TEXT_FORMAT_TEXT,
    { refreshCache = false, isUrgent } = {}
  ) {
    // 🔒 規則選的翻譯服務已經不在清單裡（被刪除、或匯入了別台電腦的規則）：#apiSetting 會退回預設的
    //    Google 2，而且不經過「沒有金鑰」的判斷。使用者允許改用 Google 才照舊，否則送出前就停下
    if (
      !this.#apisMap.has(this.#rule.apiSlug) &&
      !isKeyFallbackActive(this.#setting)
    ) {
      return Promise.reject(createMissingServiceError());
    }

    const { toLang } = this.#rule;
    const fromLang = deLang || this.#rule.fromLang;
    const rawApiSetting = { ...this.#apiSetting };

    const apiSetting = resolveApiPromptSettings(
      rawApiSetting,
      this.#setting.prompts,
      this.#setting.subtitleSetting
    );

    // 規則的 transStartHook／transEndHook／injectJs 不再執行：Chrome 線上應用程式商店不允許
    // 執行套件以外的程式碼，Sval 直譯器已移除（2026-12）。舊設定裡留著的值一律忽略。
    // 沒填金鑰時要不要改用 Google 翻譯由基本設定決定
    return apiTranslate({
      text,
      fromLang,
      toLang,
      apiSetting,
      glossary: { ...this.#glossary },
      onStreamChunk,
      textFormat,
      // 開關打開、而且使用者同意使用第三方服務才會改用 Google（見 config/setting.js）
      fallbackOnMissingKey: isKeyFallbackActive(this.#setting),
      ...(refreshCache && { refreshCache: true }),
      isUrgent,
    });
  }

  // 查找指定节点下所有译文节点
  #findTranslationWrappers(parentNode) {
    return parentNode.querySelectorAll(
      `:scope > .${Translator.KISS_CLASS.warpper}`
    );
  }

  // 清理所有插入的译文dom
  // 以下三個清理都是整批移除，共用一次錨點保護（見 #withViewportAnchor）
  #cleanupAllNodes() {
    this.#withViewportAnchor(
      () =>
        this.#rootNodes.forEach((root) => this.#cleanupAllTranslations(root)),
      { batch: true }
    );
    // 關閉翻譯或重新掃描：失敗的組都不算了（包括已經不在根節點底下、上面清不到的）
    this.#forgetAllFailedGroups();
  }

  // 清理节点下面所有译文dom
  #cleanupAllTranslations(root) {
    this.#withViewportAnchor(
      () =>
        root
          .querySelectorAll(`.${Translator.KISS_CLASS.warpper}`)
          .forEach((el) => this.#removeTranslationElement(el)),
      { batch: true }
    );
  }

  // 清理子节点译文dom
  #cleanupDirectTranslations(node) {
    this.#withViewportAnchor(
      () =>
        this.#findTranslationWrappers(node).forEach((el) => {
          this.#removeTranslationElement(el);
        }),
      { batch: true }
    );
  }

  #collectExistingTranslationNodes(wrapper) {
    const { transOrder = "original-first" } = this.#rule;
    const nodes = [];
    const isOriginalBefore = transOrder !== "translation-first";
    let current = isOriginalBefore
      ? wrapper.previousSibling
      : wrapper.nextSibling;

    while (current) {
      if (
        this.#shouldBreak(current) &&
        !Translator.TAGS.WARP.has(current.nodeName?.toUpperCase())
      ) {
        break;
      }

      if (
        current.nodeType === Node.ELEMENT_NODE ||
        current.nodeType === Node.TEXT_NODE
      ) {
        if (isOriginalBefore) {
          nodes.unshift(current);
        } else {
          nodes.push(current);
        }
      }

      current = isOriginalBefore
        ? current.previousSibling
        : current.nextSibling;
    }

    // 跟建立分組時一樣，頭尾被忽略、畫面上什麼都沒有的元素不算在這一組（見 #trimSilentEdges）
    return this.#trimSilentEdges(nodes);
  }

  #getTranslationBackup(wrapper) {
    return wrapper.querySelector(
      `:scope > template.${Translator.KISS_CLASS.backup}`
    );
  }

  #getOrCreateTranslationBackup(wrapper) {
    let backup = this.#getTranslationBackup(wrapper);
    if (!backup) {
      backup = document.createElement("template");
      backup.className = Translator.KISS_CLASS.backup;
      wrapper.appendChild(backup);
    }
    return backup;
  }

  #tryAdoptExistingTranslationHost(hostNode) {
    if (!Translator.isElementOrFragment(hostNode)) return false;

    const wrappers = Array.from(hostNode.children || []).filter((child) =>
      child.classList?.contains(Translator.KISS_CLASS.warpper)
    );
    if (!wrappers.length) return false;

    wrappers.forEach((wrapper) => {
      const backup = this.#getTranslationBackup(wrapper);
      const backupNodes = backup ? Array.from(backup.content.childNodes) : [];
      const hasBackupNodes = backupNodes.length > 0;
      const nodes = hasBackupNodes
        ? backupNodes
        : this.#collectExistingTranslationNodes(wrapper);
      this.#translationNodes.set(wrapper, {
        nodes,
        isHide: hasBackupNodes,
      });
      nodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          this.#processedNodes.set(node, { ...this.#rule });
        }
      });
    });

    this.#processedNodes.set(hostNode, { ...this.#rule });
    this.#observedNodes.add(hostNode);
    this.#viewNodes.add(hostNode);
    return true;
  }

  // 清理译文
  #removeTranslationElement(el) {
    this.#withViewportAnchor(() => {
      const parentElement = el.parentElement;
      this.#processedNodes.delete(parentElement);

      // 如果是仅显示译文模式，先恢复原文
      const { nodes, isHide } = this.#translationNodes.get(el) || {};
      if (isHide) {
        this.#restoreOriginal(el, nodes);
      }

      this.#translationNodes.delete(el);
      this.#forgetFailedGroup(el);
      el.remove();

      // todo: 可能不应深度清除
      if (this.#rule.highlightWords === OPT_HIGHLIGHT_WORDS_AFTERTRANS) {
        this.#removeHighlights(parentElement);
      }
      this.#removeBrTags(parentElement);
    });
  }

  // 這一段是從前面的頁延續過來的，譯文又放在它的最後面：可以自成一塊
  #canOwnBlock(nodes, hostNode) {
    if (!this.#continuedHosts.has(hostNode)) return false;
    let next = nodes[nodes.length - 1].nextSibling;
    while (next && !next.textContent.trim() && next.nodeName !== "BR") {
      next = next.nextSibling;
    }
    return (
      !next &&
      nodes[0].parentNode === hostNode &&
      window.getComputedStyle(hostNode).display === "block"
    );
  }

  // 隔開原文和譯文（換行或空白），原文收起來時不用。
  // 閱讀器裡從前面的頁延續過來的段落改成譯文自成一塊：瀏覽器至少讓一段的兩行排在同一頁，
  // 結尾只剩一行時會把前一頁的最後一行帶過來。用換行接上譯文的話就不只一行了，那一行會退回前一頁，
  // 讀者眼前的第一行就不見了；自成一塊時原文和譯文分開算，原文留在原地
  #separate(wrapper, isOriginalHidden) {
    const isOwnBlock = this.#ownBlocks.has(wrapper);
    if (isOwnBlock) {
      wrapper.style.display = isOriginalHidden ? "" : "block";
      wrapper.style.textIndent = isOriginalHidden ? "" : "0";
    }
    const separator = wrapper.querySelector(
      `:scope > br, :scope > span.${Translator.KISS_CLASS.space}`
    );
    if (separator) separator.hidden = isOwnBlock || isOriginalHidden;
  }

  // 恢复原文
  #restoreOriginal(el, nodes) {
    if (nodes) {
      const frag = document.createDocumentFragment();
      nodes.forEach((n) => frag.appendChild(n));
      const parent = el.parentElement;
      parent?.insertBefore(frag, el);
    }
  }

  // 移除多个节点
  #removeNodes(nodes, wrapper) {
    if (nodes && wrapper) {
      const backup = this.#getOrCreateTranslationBackup(wrapper);
      nodes.forEach((n) => backup.content.appendChild(n));
    } else if (nodes) {
      const frag = document.createDocumentFragment();
      nodes.forEach((n) => frag.appendChild(n));
    }
  }

  // 切换译文和双语显示
  #toggleTranslationOnly(node, transOnly) {
    const { transOrder = "original-first" } = this.#rule;
    this.#findTranslationWrappers(node).forEach((el) => {
      const entry = this.#translationNodes.get(el);
      if (!entry) {
        // 還在等回應（或失敗後只剩重試圖示）的容器還沒有登記原文節點：只切換分隔，
        // 不能登記成已完成的譯文，否則 #hasPendingTranslation 會把它當成已完成，
        // 懸停再觸發時就把進行中的容器移除。原文留到回應回來時由 #translateNodeGroup 依當下的規則處理
        this.#separate(el, transOnly === "true");
        return;
      }
      const { nodes } = entry;
      if (transOnly === "true") {
        // 双语变为仅译文
        this.#withViewportAnchor(() => {
          this.#separate(el, true);
          this.#removeNodes(nodes, el);
        });
        this.#translationNodes.set(el, { nodes, isHide: true });
      } else {
        // 仅译文变为双语
        this.#withViewportAnchor(() => {
          this.#separate(el, false);
          if (nodes && nodes.length) {
            const frag = document.createDocumentFragment();
            nodes.forEach((n) => frag.appendChild(n));
            const parent = el.parentElement;
            if (parent) {
              if (transOrder === "translation-first") {
                // 译文在上：原文节点应在 wrapper 之后
                el.after(frag);
              } else {
                // 原文在上：原文节点应在 wrapper 之前
                el.before(frag);
              }
            }
          }
        });
        this.#translationNodes.set(el, { nodes, isHide: false });
      }
    });
  }

  // 根据 transOrder 调整 wrapper 位置
  #adjustWrapperPosition(wrapper, nodes, transOrder) {
    if (!nodes || !nodes.length) return;

    // 获取第一个和最后一个原文节点的位置
    const firstNode = nodes[0];
    const lastNode = nodes[nodes.length - 1];

    // 获取 wrapper 和原文节点的父容器
    const wrapperParent = wrapper.parentElement;
    const firstNodeParent = firstNode?.parentElement;
    const lastNodeParent = lastNode?.parentElement;

    // 仅在同一父容器下才需要调整位置
    if (wrapperParent !== firstNodeParent || wrapperParent !== lastNodeParent) {
      return;
    }

    // br 是 wrapper 的子节点，只需调整 wrapper 相对于原文节点的位置
    if (transOrder === "translation-first") {
      // 译文在上：wrapper 应在原文节点前面
      if (firstNode.previousElementSibling !== wrapper) {
        firstNode.before(wrapper);
      }
    } else {
      // 原文在上（默认）：wrapper 应在原文节点后面
      if (lastNode.nextElementSibling !== wrapper) {
        lastNode.after(wrapper);
      }
    }
  }

  // 更新样式。有的樣式行高不同，有的多了框線和內距，段落會變高或變矮：
  // 和換譯文位置一樣要留住畫面，閱讀器也要重新量頁數，不然這一章最後的內容可能翻不到
  #updateStyle(node, oldStyle, newStyle) {
    this.#findTranslationWrappers(node).forEach((el) => {
      const inner = el.querySelector(
        `:scope > .${Translator.KISS_CLASS.inner}`
      );
      this.#withViewportAnchor(() => {
        inner.classList.remove(this.#textClass[oldStyle]);
        inner.classList.add(this.#textClass[newStyle]);
      });
    });
  }

  // 更新文本顺序
  #updateTransOrder(node, transOrder) {
    this.#findTranslationWrappers(node).forEach((el) => {
      const { nodes } = this.#translationNodes.get(el) || {};
      if (nodes && nodes.length) {
        this.#withViewportAnchor(() => {
          this.#adjustWrapperPosition(el, nodes, transOrder);
        });
      }
    });
  }

  // 刷新节点翻译
  // 清掉譯文之後一律拿掉「已處理」記號：被跳過、或譯文和原文一樣被拿掉的段落沒有譯文可清，
  // 記號留著的話 #processNode 直接返回，換了譯文語言或翻譯服務也不會重翻。
  // 沒有譯文的段落只在整頁翻譯開著時重翻（關著時是懸停翻譯碰過的段落，不替使用者送出）
  #refreshNode(node) {
    const hadTranslation = this.#findTranslationWrappers(node).length > 0;
    this.#cleanupDirectTranslations(node);
    this.#processedNodes.delete(node);
    if (hadTranslation || this.#enabled) {
      this.#processNode(node);
    }
  }

  // 段落當初套用的規則和現在的差在翻譯服務、語言或富文本：譯文要整段重翻
  #needsRetranslate(appliedRule) {
    const { apiSlug, fromLang, toLang, hasRichText } = this.#rule;
    return (
      appliedRule.apiSlug !== apiSlug ||
      appliedRule.fromLang !== fromLang ||
      appliedRule.toLang !== toLang ||
      appliedRule.hasRichText !== hasRichText
    );
  }

  // 使指定节点的状态与当前的全局同步
  // isContinuing：這一段從前面的頁延續過來（見 #syncDisplayOnly）
  #performSyncNode(node, { isContinuing = false } = {}) {
    // 凍結之後不同步：規則不同時會先清掉這一段的譯文再重翻，凍結後只剩清掉
    if (this.#frozen) return;
    const appliedRule = this.#processedNodes.get(node);
    if (!appliedRule) {
      this.#enabled && this.#processNode(node);
      return;
    }

    const {
      apiSlug,
      fromLang,
      toLang,
      hasRichText,
      textStyle,
      transOnly,
      transOrder = "original-first",
    } = this.#rule;

    const needsRefresh = this.#needsRetranslate(appliedRule);

    // 需要重新翻译
    if (needsRefresh) {
      Object.assign(appliedRule, {
        apiSlug,
        fromLang,
        toLang,
        hasRichText,
        textStyle,
        transOnly,
        transOrder,
      });
      this.#refreshNode(node); // 会自动应用新样式
      return;
    }

    this.#syncDisplayOnly(node, appliedRule, { isContinuing });
  }

  // 只同步顯示方式（譯文樣式、譯文位置、要不要收起原文）。都是搬動已經在頁面上的節點，
  // 不會送出請求：服務或語言改了要重新翻譯的判斷留在 #performSyncNode
  #syncDisplayOnly(node, appliedRule, { isContinuing = false } = {}) {
    const { textStyle, transOnly, transOrder = "original-first" } = this.#rule;

    // 样式规则过时
    if (appliedRule.textStyle !== textStyle) {
      const oldStyle = appliedRule.textStyle;
      appliedRule.textStyle = textStyle;
      this.#updateStyle(node, oldStyle, textStyle);
    }

    // 閱讀器裡從前面的頁延續過來的：原文一收起來，這一頁的內容會整個移走，讀到哪裡就找不到了。
    // 所以等翻回它開頭的那一頁再改。樣式照樣馬上換：行高不同時頂多一到三行退到前一頁，
    // 不換的話，這一頁最上面（有時是整頁）看起來像按了沒有反應
    if (isContinuing) return;

    // 文本顺序规则过时
    if (appliedRule.transOrder !== transOrder) {
      appliedRule.transOrder = transOrder;
      this.#updateTransOrder(node, transOrder);
    }

    // 切换原文显示
    if (
      appliedRule.transOnly !== transOnly ||
      this.#isHiddenOtherwise(node, transOnly === "true")
    ) {
      appliedRule.transOnly = transOnly;
      this.#toggleTranslationOnly(node, transOnly);
    }
  }

  // 這一段裡有沒有哪一組譯文，原文收起來沒有和 isHide 不同。譯文回來時一律照當時的規則收起原文
  // （見 #translateNodeGroup），可能和段落記下的不同：還在載入時按了「隱藏原文」，
  // 而它從前面的頁延續過來、先不動；譯文回來之後再按「顯示原文」，記下的就和規則一樣，原文卻還收著
  #isHiddenOtherwise(node, isHide) {
    return Array.from(this.#findTranslationWrappers(node)).some((wrapper) => {
      const entry = this.#translationNodes.get(wrapper);
      return Boolean(entry) && entry.isHide !== isHide;
    });
  }

  // 規則只改了顯示方式時，把頁面上已經有譯文的段落一次同步完，不等它們各自捲進畫面。
  // 以前只同步畫面上的段落，其餘的捲到才變：往回捲時前面的內容邊捲邊縮；
  // 閱讀器裡先翻好的下一頁，翻過去才從舊的樣子跳成新的，頁數也跟著一頁一頁變
  #syncTranslatedHosts() {
    // 懸停時暫時放回來的原文先收回去（見 #showOriginalTemporarily），
    // 否則下面會照「原文已收起」的紀錄去搬已經放回頁面的原文
    this.#clearTransOnlyRevertTimer();
    if (this.#transOnlyRevertTarget) {
      this.#hideOriginalTemporarily(this.#transOnlyRevertTarget);
    }

    const hosts = new Set();
    this.#rootNodes.forEach((root) => {
      root
        .querySelectorAll(`.${Translator.KISS_CLASS.warpper}`)
        .forEach((wrapper) => {
          // 只碰已經處理過的段落；沒處理過的交給 #performSyncNode，這裡不替它開始翻譯
          const host = wrapper.parentNode;
          if (host && this.#processedNodes.has(host)) hosts.add(host);
        });
    });
    if (!hosts.size) return;

    // 閱讀器的章節 iframe（Kobo）：只同步畫面上第一段和它後面的段落。
    // 章節不能捲動、補償不了：前面幾頁一起變短（或變長）的話，目前這一頁的內容會整個移走，
    // 讀到哪裡就找不到了。前面的段落照舊等翻回去時才同步（從前面的頁延續過來的那一段先只換樣式，
    // 見 #syncDisplayOnly）；畫面上沒有段落時整章都照舊
    let isInScope = () => true;
    let isShown = () => true;
    // 開著「立即翻譯全部段落」（transAllnow）時段落不經過可見性觀察，沒有「翻回去時才同步」這回事：
    // 留著不同步就永遠不會變，所以整章一次同步（以前是整章清掉重翻，版面的變化一樣，只是不再重送請求）
    if (this.#hostRelayout && !this.#scanAllnow) {
      const area = getReaderVisibleArea();
      const starting = this.#firstViewNode(
        (node) => !this.#startsBefore(node, area)
      );
      const continued = this.#findContinuedNode();
      // 這一頁沒有段落從這裡開始（整頁都是同一段的中間）：從那一段開始，不然按了整頁都沒有變
      const first = starting || this.#firstViewNode() || continued;
      if (!first) return;
      isShown = (host) => host === continued || this.#viewNodes.has(host);
      // 看得到的只有它的譯文時不用收原文：原文在前面的頁，收了之後譯文整個往前移，眼前反而變成空白
      const isIncluded =
        starting ||
        this.#rule.transOnly !== "true" ||
        this.#showsOriginal(first, area);
      isInScope = (host) => {
        if (host === first) return isIncluded;
        const position = first.compareDocumentPosition(host);
        return (
          !(position & Node.DOCUMENT_POSITION_DISCONNECTED) &&
          !!(position & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      };
    }

    // 整批只量一次版面、只請閱讀器重排一次
    this.#withViewportAnchor(
      () =>
        hosts.forEach((host) => {
          // 一段出錯不拖累其他段落
          try {
            const appliedRule = this.#processedNodes.get(host);
            const isContinuing = !isInScope(host);
            if (appliedRule && (!isContinuing || isShown(host))) {
              this.#syncDisplayOnly(host, appliedRule, { isContinuing });
            }
          } catch (err) {
            kissLog("sync translated host", err);
          }
        }),
      { batch: true }
    );
  }

  // 畫面上的段落裡，照文件順序最前面的那一個
  #firstViewNode(isWanted = () => true) {
    let first = null;
    this.#viewNodes.forEach((node) => {
      if (!node.isConnected || !isWanted(node)) return;
      if (
        !first ||
        node.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING
      ) {
        first = node;
      }
    });
    return first;
  }

  // 停止监听，重置参数
  #resetOptions() {
    this.#removeShadowRootListener();

    this.#io.disconnect();
    this.#mo.disconnect();
    this.#viewNodes.clear();
    this.#rootNodes.clear();
    this.#observedNodes = new WeakSet();
    this.#translationNodes = new WeakMap();
    this.#processedNodes = new WeakMap();
    this.#forcedHosts = new WeakSet();
    this.#continuedHosts = new WeakSet();
    this.#plainTextPreprocessingNodes = new WeakSet();
    this.#forgetAllFailedGroups(); // 停止時也在這裡拿掉網路恢復的監聽與計時器
    this.#io = this.#createIntersectionObserver();
  }

  // 开启鼠标悬停翻译
  #enableMouseHover() {
    if (this.#mouseHoverEnabled) return;
    this.#mouseHoverEnabled = true;
    this.#setting.mouseHoverSetting.useMouseHover = true;

    document.addEventListener("mousemove", this.#boundMouseMoveHandler);
    const { mouseHoverKey = [], mouseHoverKey2 = [] } =
      this.#setting.mouseHoverSetting;
    if (mouseHoverKey.length === 0 && mouseHoverKey2.length === 0) {
      // mouseHoverKey = DEFAULT_MOUSEHOVER_KEY;
      return;
    }
    const hasPrimaryShortcut = mouseHoverKey.length > 0;
    const hasAltShortcut = mouseHoverKey2.length > 0;
    this.#removeKeydownHandler = hasPrimaryShortcut
      ? shortcutRegister(mouseHoverKey, this.#boundKeyDownHandler)
      : undefined;
    const isSameShortcut =
      hasPrimaryShortcut &&
      hasAltShortcut &&
      mouseHoverKey.length === mouseHoverKey2.length &&
      mouseHoverKey.every((key, idx) => key === mouseHoverKey2[idx]);
    this.#removeKeydownHandler2 =
      hasAltShortcut && !isSameShortcut
        ? shortcutRegister(mouseHoverKey2, this.#boundKeyDownHandler)
        : undefined;
  }

  // 禁用鼠标悬停翻译
  #disableMouseHover() {
    if (!this.#mouseHoverEnabled) return;
    this.#mouseHoverEnabled = false;
    this.#setting.mouseHoverSetting.useMouseHover = false;
    this.#hideHoverBubble();

    document.removeEventListener("mousemove", this.#boundMouseMoveHandler);
    this.#removeKeydownHandler?.();
    this.#removeKeydownHandler2?.();
  }

  #enableTransOnlyRevert() {
    if (this.#transOnlyRevertEnabled) return;
    this.#transOnlyRevertEnabled = true;

    this.#boundTransOnlyMouseOver = (e) => {
      // 滑鼠到了別處（另一段譯文、這一段以外）：先把正在顯示的原文收回去。
      // 一般是 mouseout 收的，這裡再擋一次，不會同時有兩段開著
      const shown = this.#transOnlyRevertTarget;
      if (shown && !this.#isInTransOnlyRevertZone(shown, e.target)) {
        this.#hideOriginalTemporarily(shown);
      }

      const wrapper = e.target.closest?.(`.${Translator.KISS_CLASS.warpper}`);
      if (wrapper) {
        const data = this.#translationNodes.get(wrapper);
        if (!data || !data.isHide) return;
        if (this.#transOnlyRevertTarget === wrapper) return;

        this.#clearTransOnlyRevertTimer();
        // 先記著這一段，滑鼠在這一段裡真的移動了才開始計時（見下方 mousemove）：
        // 翻頁或捲動時，內容從靜止的滑鼠底下換過去，瀏覽器也會送 mouseover。
        // 用鍵盤或點一下翻頁時，滑鼠常停在文字上，不能每翻一頁就把底下那一段換成原文
        this.#transOnlyRevertPending = wrapper;
      }
    };

    this.#boundTransOnlyMouseMove = (e) => {
      const wrapper = this.#transOnlyRevertPending;
      if (
        !wrapper ||
        e.target?.closest?.(`.${Translator.KISS_CLASS.warpper}`) !== wrapper
      ) {
        return;
      }
      this.#transOnlyRevertPending = null;
      const data = this.#translationNodes.get(wrapper);
      if (!data || !data.isHide) return;
      const delay = parseFloat(this.#rule.transOnlyRevertDelay) || 0.5;
      this.#transOnlyRevertTimer = setTimeout(() => {
        this.#showOriginalTemporarily(wrapper, data);
      }, delay * 1000);
    };

    this.#boundTransOnlyMouseOut = (e) => {
      if (!this.#transOnlyRevertTarget) {
        const wrapper = e.target.closest?.(`.${Translator.KISS_CLASS.warpper}`);
        if (wrapper) this.#clearTransOnlyRevertTimer();
        return;
      }

      const wrapper = this.#transOnlyRevertTarget;
      // relatedTarget 是 null（滑鼠離開文件）也算離開
      if (this.#isInTransOnlyRevertZone(wrapper, e.relatedTarget)) return;

      this.#clearTransOnlyRevertTimer();
      this.#hideOriginalTemporarily(wrapper);
    };

    document.addEventListener("mouseover", this.#boundTransOnlyMouseOver);
    document.addEventListener("mouseout", this.#boundTransOnlyMouseOut);
    document.addEventListener("mousemove", this.#boundTransOnlyMouseMove, {
      passive: true,
    });
  }

  // 暫時顯示原文時，滑鼠還在「這一段」裡就繼續顯示。
  // 以前只認譯文容器和原文節點本身：一般段落的原文是文字節點，文字節點收不到滑鼠事件，
  // 滑鼠底下的元素其實是段落，兩個都對不上，所以原文一出現就被收回去，
  // 滑鼠又回到譯文上、計時重來，每隔 transOnlyRevertDelay 閃一次。
  // 現在以譯文容器所在的段落為範圍；段落裡另一段譯文、另外翻譯的子區塊不算
  #isInTransOnlyRevertZone(wrapper, node) {
    if (!node || typeof node.nodeType !== "number") return false;
    if (wrapper === node || wrapper.contains(node)) return true;

    // 宿主也可能是 ShadowRoot，所以用 parentNode
    const host = wrapper.parentNode;
    if (!host?.contains?.(node)) return false;

    let current = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
    while (current && current !== host) {
      if (
        current.classList?.contains(Translator.KISS_CLASS.warpper) ||
        this.#observedNodes.has(current)
      ) {
        return false;
      }
      current = current.parentNode;
    }
    return true;
  }

  #disableTransOnlyRevert() {
    if (!this.#transOnlyRevertEnabled) return;
    this.#transOnlyRevertEnabled = false;

    this.#clearTransOnlyRevertTimer();
    if (this.#transOnlyRevertTarget) {
      this.#hideOriginalTemporarily(this.#transOnlyRevertTarget);
    }

    document.removeEventListener("mouseover", this.#boundTransOnlyMouseOver);
    document.removeEventListener("mouseout", this.#boundTransOnlyMouseOut);
    document.removeEventListener("mousemove", this.#boundTransOnlyMouseMove);
    this.#boundTransOnlyMouseOver = null;
    this.#boundTransOnlyMouseOut = null;
    this.#boundTransOnlyMouseMove = null;
  }

  #clearTransOnlyRevertTimer() {
    this.#transOnlyRevertPending = null;
    if (this.#transOnlyRevertTimer) {
      clearTimeout(this.#transOnlyRevertTimer);
      this.#transOnlyRevertTimer = null;
    }
  }

  #showOriginalTemporarily(wrapper, data) {
    // 計時到的時候還有另一段開著：先收回去，否則下面改掉 #transOnlyRevertTarget 之後，
    // 那一段的原文就一直留在頁面上、譯文一直藏著
    const shown = this.#transOnlyRevertTarget;
    if (shown && shown !== wrapper) {
      this.#hideOriginalTemporarily(shown);
    }
    // 等計時的期間這一段可能已經被移除、重翻或切回雙語，那就不用再放原文
    if (!wrapper.isConnected || !this.#translationNodes.get(wrapper)?.isHide) {
      return;
    }

    const { nodes } = data;
    this.#withViewportAnchor(
      () => {
        this.#restoreOriginal(wrapper, nodes);
        const inner = wrapper.querySelector(
          `:scope > .${Translator.KISS_CLASS.inner}`
        );
        if (inner) inner.style.display = "none";
        const br = wrapper.querySelector(":scope > br");
        if (br) br.hidden = true;
      },
      { temporary: true }
    );
    this.#transOnlyRevertTarget = wrapper;
  }

  #hideOriginalTemporarily(wrapper) {
    const data = this.#translationNodes.get(wrapper);
    if (!data) {
      // 這一段的譯文已經被清掉（關閉翻譯、重新掃描），沒有東西可收；不留著指向它
      if (this.#transOnlyRevertTarget === wrapper) {
        this.#transOnlyRevertTarget = null;
      }
      return;
    }
    const { nodes } = data;
    this.#withViewportAnchor(
      () => {
        this.#removeNodes(nodes, wrapper);
        const inner = wrapper.querySelector(
          `:scope > .${Translator.KISS_CLASS.inner}`
        );
        if (inner) inner.style.display = "";
      },
      { temporary: true }
    );
    this.#transOnlyRevertTarget = null;
  }

  // 送給 background 的單向通知：擴充功能 context 失效、注入被擋等失敗只記到 kissLog，
  // 同步丟出的錯誤也接住，不讓它變成內容腳本裡沒人處理的 rejection
  #notifyBg(action, args, label) {
    try {
      Promise.resolve(sendBgMsg(action, args)).catch((err) =>
        kissLog(label, err)
      );
    } catch (err) {
      kissLog(label, err);
    }
  }

  // 注入JS/CSS
  #initInjector() {
    if (this.#isJsInjected) {
      return;
    }
    this.#isJsInjected = true;

    try {
      // 只注入規則的 CSS。規則的 injectJs 不再執行（Sval 已移除，見 #translateFetch）
      const { injectCss } = this.#rule;

      if (isExt) {
        injectCss && this.#notifyBg(MSG_INJECT_CSS, injectCss, "inject css");
      } else {
        injectCss && injectInternalCss(injectCss);
      }
    } catch (err) {
      kissLog("inject css", err);
    }
  }

  // 移除JS/CSS
  #removeInjector() {
    document
      .querySelectorAll(`[data-source^="kiss-inject"]`)
      ?.forEach((el) => el.remove());
  }

  // 切换鼠标悬停翻译
  toggleMouseHover() {
    this.#mouseHoverEnabled
      ? this.#disableMouseHover()
      : this.#enableMouseHover();
  }

  // 开启翻译
  enable() {
    if (this.#enabled || this.#frozen) return;
    this.#enabled = true;
    this.#rule.transOpen = "true";
    this.#runId++;

    if (this.#isInitialized) {
      // 這一頁是在「立即翻譯全部段落」下掃描的（#scanAllnow），之後設定頁把它關掉了：
      // 段落沒有在觀察，只重新觀察不會翻任何東西，要重新掃描一次（換成照可見性觀察）
      if (this.#transAllnow || this.#scanAllnow) {
        this.rescan();
      } else {
        this.#reIOViewNodes();
      }
    } else {
      this.#init();
    }

    if (this.#rule.transTitle === "true") {
      this.#translateTitle();
    }

    isExt && this.#notifyBg(MSG_UPDATE_ICON, true, "update icon");
  }

  // 翻译页面标题
  async #translateTitle() {
    if (this.#frozen) return;
    const docInfo = getDocInfo();
    if (!docInfo?.title) return;

    try {
      const deLang = await tryDetectLang(docInfo.title);
      const { trText } = await this.#translateFetch(docInfo.title, deLang);
      this.#docInfo.title = document.title; // 缓存原标题
      document.title = trText || docInfo.title;
    } catch (err) {
      kissLog("tanslate title", err);
    }
  }

  // 关闭翻译
  disable() {
    if (!this.#enabled) return;
    this.#enabled = false;
    this.#rule.transOpen = "false";
    this.#runId++;

    // 清掉譯文、放回規則改過的行內樣式在同一次錨點保護裡：只量一次版面，閱讀器也只重排一次
    this.#withViewportAnchor(
      () => {
        this.#cleanupAllNodes();
        this.#restoreAppendedStyles();
      },
      { batch: true }
    );
    clearFetchPool();
    clearAllBatchQueue();

    // 恢复页面标题
    if (this.#rule.transTitle === "true" && this.#docInfo.title) {
      document.title = this.#docInfo.title;
    }

    isExt && this.#notifyBg(MSG_UPDATE_ICON, false, "update icon");
  }

  // 重新扫描页面
  rescan() {
    if (!this.#isInitialized || this.#frozen) return;
    this.#runId++;

    this.#cleanupAllNodes();
    this.#resetOptions();
    clearFetchPool();
    clearAllBatchQueue();

    // 重新初始化
    this.#init();
  }

  // 從往返快取回到這一頁（按「上一頁」「下一頁」，見 TranslatorManager 的 pageshow）。頁面和翻譯器的狀態都原封不動，
  // 翻好的譯文照樣有效：不再像 rescan() 那樣整頁清掉重翻（譯文全部消失再出現、「僅顯示譯文」時先閃一下原文、
  // 畫面外的段落要捲到才翻回來，快取過期時還要重新計費）。只補離開當下沒翻完的：
  // - 失敗的組（重試圖示）照失敗紀錄馬上自動補翻一次，規則同網路恢復、回到分頁（見 #autoRetryFailedGroups）：
  //   只補暫時性的失敗；AI 服務的逾時、金鑰錯誤、額度用完這些照舊等讀者自己按重試圖示
  // - 還在等回應的組不動：進往返快取時瀏覽器會關掉和背景頁的訊息通道，這種失敗請求池會自己重送
  //   （見 libs/pool.js），一模一樣的請求也共用同一個結果，這裡再送一次只會多清掉、放回一次
  // - 觀察範圍內的段落重新觀察一次：離開前還沒處理的照常翻，翻好的只同步顯示方式、不送請求
  // 不遞增 #runId，在路上的請求回來照常寫入。關著翻譯、已凍結（擴充功能已更新）或還沒開始時什麼都不做
  resume() {
    if (!this.#enabled || this.#frozen || !this.#isInitialized) return;
    this.#autoRetryFailedGroups();
    this.#reIOViewNodes();
  }

  // 只重掃網頁換過內容的那一塊（Turbo 載入完一個 frame，見 TranslatorManager 的 turbo:frame-load）：
  // 跟網頁自己加內容時一樣排進重掃佇列（見 #queueForRescan），只清掉、重翻那一區，不再整頁清掉重翻。
  // frame 本身就是重掃的範圍，不往上找區塊（見 #findExactRescanContainer）
  rescanSubtree(target) {
    if (!this.#isInitialized || this.#frozen) return;
    if (!Translator.isElementOrFragment(target)) return;
    this.#rescanExactTargets.add(target);
    this.#queueForRescan(target);
  }

  // 重新翻譯畫面上的段落（Popup 與網頁面板的按鈕，見 MSG_TRANS_REFRESH）：AI 偶爾翻壞一段時，
  // 不必清掉全部快取、讓讀過的內容都重新計費。這幾段不讀快取、也不跟正在路上的一般請求共用，
  // 一定重新送出；新的譯文照樣寫回快取，蓋掉舊的那一筆（見 apis/index.js 的 refreshCache）。
  // - 只動畫面上的段落（見 #isOnScreen）：一般網頁不含 rootMargin 多看的上下一大段，畫面外的譯文不動、不重送
  // - 還在等回應的段落跳過，等它自己回來
  // - 只動有譯文或重試圖示的段落：譯文和原文一樣而被拿掉的段落（人名、數字、短標籤）畫面上看不出差別，
  //   不白白再計費一次
  // - 只剩重試圖示的段落照失敗紀錄重送那幾組（同按重試圖示，見 #failedGroups）；
  //   有譯文的段落整段清掉重翻，跟換了翻譯服務時一樣（見 #refreshNode）；
  //   按懸停快捷鍵指定要翻的段落照樣帶 force，否則語言偵測又會跳過它（見 #forcedHosts）
  // 清掉舊譯文的部分包在同一次錨點保護裡；新的載入中容器要等語言偵測完，之後照一般的
  // #translateNodeGroup 流程放上去（同 #refreshNode），不在這一次錨點保護裡。
  // 回傳重新送出的段落數；關著翻譯或已凍結時什麼都不做、回傳 0
  retranslateVisible() {
    if (!this.#enabled || this.#frozen) return 0;

    // 閱讀器裡從前面的頁延續到這一頁的那一段也在畫面上，只是觀察者不會回報
    const continued = this.#findContinuedNode();
    const candidates = new Set(continued ? [continued] : []);
    this.#viewNodes.forEach((node) => candidates.add(node));
    // 「立即翻譯全部段落」時段落不經過可見性觀察，#viewNodes 是空的：改從頁面上的譯文找段落。
    // 章節 iframe 不這樣找（它的視窗是整章的寬度，量位置分不出哪一頁在畫面上）；
    // 跨來源的子 iframe 也不這樣找：量不到自己在外層視窗的位置，整個 iframe 在畫面外時
    // 它的段落一樣會被當成在畫面上（見 #isOnScreen），按一下就把整個 iframe 重新送出、再計費一次
    if (
      this.#scanAllnow &&
      !this.#hostRelayout &&
      this.#canReachTopViewport()
    ) {
      this.#rootNodes.forEach((root) =>
        root
          .querySelectorAll(`.${Translator.KISS_CLASS.warpper}`)
          .forEach((wrapper) => candidates.add(wrapper.parentNode))
      );
    }
    const hosts = [...candidates].filter(
      (host) =>
        this.#processedNodes.has(host) &&
        this.#findTranslationWrappers(host).length > 0 &&
        (host === continued || this.#isOnScreen(host)) &&
        !this.#hasPendingTranslation(host)
    );
    if (!hosts.length) return 0;

    // 懸停時暫時放回來的原文先收回去（同 #syncTranslatedHosts），清掉譯文時才不會照舊紀錄搬錯原文
    this.#clearTransOnlyRevertTimer();
    if (this.#transOnlyRevertTarget) {
      this.#hideOriginalTemporarily(this.#transOnlyRevertTarget);
    }
    const failed = new Map(this.#liveFailedGroups());
    this.#withViewportAnchor(
      () =>
        hosts.forEach((host) => {
          const wrappers = [...this.#findTranslationWrappers(host)];
          if (wrappers.length && wrappers.every((el) => failed.has(el))) {
            wrappers.forEach((wrapper) => {
              const group = failed.get(wrapper);
              this.#resendOwnGroup(
                wrapper,
                group.nodes,
                group.hostNode,
                group.deLang,
                {
                  autoTried: group.autoTried,
                  force: group.force,
                  refresh: true,
                }
              );
            });
            return;
          }
          // 失敗的組也在這裡一起清掉（#removeTranslationElement 會拿掉它的紀錄），整段重翻
          this.#cleanupDirectTranslations(host);
          const force = this.#forcedHosts.has(host);
          this.#processedNodes.delete(host);
          this.#processNode(host, { refresh: true, force });
        }),
      { batch: true }
    );
    return hosts.length;
  }

  // 切换是否翻译
  toggle() {
    this.#enabled ? this.disable() : this.enable();
  }

  toggleTransOnly() {
    if (!this.#enabled) {
      this.#rule.transOnly = "true";
      this.enable();
    } else {
      const newValue = this.#rule.transOnly === "true" ? "false" : "true";
      this.updateRule({ transOnly: newValue });
    }
  }

  // 快速切换模糊样式：再按一次回到切換前的樣式（沒有紀錄時退回「無」）
  toggleStyle() {
    if (this.#rule.textStyle !== OPT_STYLE_FUZZY) {
      this.#styleBeforeFuzzy = this.#rule.textStyle;
      this.updateRule({ textStyle: OPT_STYLE_FUZZY });
      return;
    }
    this.updateRule({ textStyle: this.#styleBeforeFuzzy ?? OPT_STYLE_NONE });
  }

  // 切换划词翻译
  toggleTransbox() {
    this.#setting.tranboxSetting.transOpen =
      !this.#setting.tranboxSetting.transOpen;
  }

  // 切换输入框翻译
  toggleInputTranslate() {
    this.#setting.inputRule.transOpen = !this.#setting.inputRule.transOpen;
  }

  // 停止运行
  stop() {
    this.disable();
    // 關著翻譯時懸停翻譯的段落也會附加樣式（那時 disable 直接返回），停止時一樣放回去
    this.#restoreAppendedStyles();
    this.#resetOptions();
    this.#disableMouseHover();
    this.#disableTransOnlyRevert();
    this.#removeInjector();
    // 停止後不再回頭請閱讀器重排（restart 會建新的 Translator，由它自己的監看接手）
    this.#hostRelayout?.stop();
    this.#stopPageWatch?.();
    this.#isInitialized = false;
  }

  // 擴充功能的執行環境失效（重新載入或更新）之後凍結：管理器發現失效時呼叫，
  // 翻譯請求自己發現時也會呼叫（見 #translateNodeGroup 的 catch）。
  // 和 stop() 不同，已經翻好的譯文留在頁面上：讀者還在讀，「僅顯示譯文」時原文也收在譯文容器裡；
  // 只停掉之後會送請求或改動頁面的東西，再把等不到譯文的載入中容器拿掉。
  // - 不遞增 #runId：過期請求的處理在 wrapper 還在頁面上時會重送一次，重送只會再失敗。
  // - 不停 #hostRelayout，也不停看翻頁的（它要知道讀者翻到了哪裡）：都不碰擴充功能 API，
  //   拿掉載入中的容器後章節變短要請閱讀器重排一次，之後讀者改字級時譯文還在頁面上，也還需要它對頁數。
  // - 失敗的重試圖示留著（#failedGroups 不清）：按了會改成提示重新整理（見 #retryFailedGroups）。
  freeze() {
    if (this.#frozen) return;
    this.#frozen = true;

    this.#removeShadowRootListener();
    this.#debouncedFindShadowRoot.cancel();
    this.#io.disconnect();
    this.#mo.disconnect();
    this.#rescanQueue.clear();
    this.#rescanExactTargets.clear();
    this.#failedIo.disconnect();
    this.#stopRecoveryWatch();
    this.#disableMouseHover();
    clearFetchPool();
    clearAllBatchQueue();

    // 經 #removeOwnWrapper 拿掉：一併從失敗紀錄移除；整批只量一次版面、只請閱讀器重排一次
    const wrapperSelector = `.${Translator.KISS_CLASS.warpper}`;
    this.#withViewportAnchor(
      () => {
        this.#rootNodes.forEach((root) =>
          root
            .querySelectorAll(`${wrapperSelector} [aria-busy="true"]`)
            .forEach((inner) =>
              this.#removeOwnWrapper(inner.closest(wrapperSelector))
            )
        );
        // 失敗段落旁邊的那句原因也拿掉：之後捲動、翻頁不會再跟著換位置，裡面的連結也打不開設定頁了
        this.#updateFailedReason();
      },
      { batch: true }
    );
  }

  // 更新规则
  updateRule(newRule) {
    if (this.#frozen) return;
    let hasChanged = false;
    let needsRescan = false;
    const changedKeys = [];
    const oldTransAllnow = this.#transAllnow;
    const oldRootMargin = this.#rootMargin;
    // 🔒 執行期更新可能由網頁發出：只套用白名單內、值合法的欄位（見 libs/ruleSecurity.js）。
    //    腳本、注入 CSS、選擇器等只能來自啟動時從儲存載入的規則。
    const patch = pickRuntimeRulePatch(newRule);
    for (const key in patch) {
      if (
        Object.prototype.hasOwnProperty.call(this.#rule, key) &&
        this.#rule[key] !== patch[key]
      ) {
        this.#rule[key] = patch[key];
        this.#runtimeOverrides[key] = patch[key];
        changedKeys.push(key);
        if (
          key === "autoScan" ||
          key === "blockSelector" ||
          key === "hasShadowroot" ||
          key === "scanAll" ||
          key === "isPlainText"
        ) {
          needsRescan = true;
        } else {
          hasChanged = true;
        }
      }
    }

    // 配置变更时清空正则缓存
    this.#placeholderCache = null;
    this.#blockSelectorInvalid = false;

    const needsTriggerRescan =
      this.#enabled &&
      (oldTransAllnow !== this.#transAllnow ||
        String(oldRootMargin) !== String(this.#rootMargin));

    // 「滑鼠停留時顯示原文」只開關懸停的監聽（#syncTransOnlyRevert），不改譯文的樣子、也不必重翻。
    // 只改了它（Popup 的開關）就只同步監聽，不走下面的 rescan：開著「立即翻譯全部段落」時
    // 那會把整頁譯文清掉重翻一次。和其他欄位一起改時，照其他欄位的處理
    const displayKeys = changedKeys.filter((key) => key !== "transOnlyRevert");
    if (changedKeys.length > 0 && displayKeys.length === 0) {
      this.#syncTransOnlyRevert();
      return;
    }

    // 只改了顯示方式（僅顯示譯文、譯文樣式、譯文位置）：已經翻好的段落直接換個樣子，
    // 整頁一次同步完。不重新掃描、不重送請求；開著「立即翻譯全部段落」（transAllnow）時也一樣，
    // 以前會走到下面的 rescan()，把整頁譯文清掉再全部重翻一次
    if (
      this.#enabled &&
      displayKeys.length > 0 &&
      displayKeys.every((key) => Translator.DISPLAY_ONLY_RULE_KEYS.has(key))
    ) {
      this.#syncTranslatedHosts();
      // 畫面上還沒翻的段落照舊重新觀察一次
      this.#reIOViewNodes();
      this.#syncTransOnlyRevert();
      return;
    }

    // 這一頁是在「立即翻譯全部段落」下掃描的（#scanAllnow）時也重新掃描：段落沒有在觀察，
    // 設定頁即時關掉這個選項之後，只重新觀察的話換了服務或語言也不會重翻
    if (
      needsRescan ||
      needsTriggerRescan ||
      (this.#enabled && (this.#transAllnow || this.#scanAllnow))
    ) {
      this.rescan();
      this.#syncTransOnlyRevert();
      return;
    }

    if (hasChanged) {
      this.#reIOViewNodes();
      this.#syncTransOnlyRevert();
    }
  }

  // 換設定前用過的金鑰（見 updateSetting、#errorSecrets）；只在這個分頁的記憶體裡，不寫進儲存
  #retiredSecrets = new Set();

  // 設定頁改了翻譯服務（金鑰、模型、網址）、提示詞，或「沒有金鑰時改用 Google」：開著的分頁直接換上
  // （見 TranslatorManager 的設定監看）。只收 libs/liveSetting.js 列的欄位，換掉後重建服務查找表；
  // 不重新掃描、不重翻已經翻好的段落，之後送出的請求（含按重試圖示）才用新的設定。
  // 已經排進佇列的請求維持排入時帶的設定。規則選的服務被刪掉時，#translateFetch 照舊依
  // 「找不到服務」的規則處理（沒同意改用 Google 就不送出），和重新整理後一樣。
  // 「立即翻譯全部段落」與預讀距離也在服務設定裡：這裡不重新掃描，這一頁照原本的觀察方式（#scanAllnow），
  // 下一次重新掃描（關掉再打開翻譯、換服務或語言、Kobo 換章、重新整理）才換成新的
  updateSetting(newSetting) {
    if (this.#frozen) return;
    const patch = pickLiveSettingPatch(newSetting);
    if (Object.keys(patch).length === 0) return;

    // 已經排進佇列的請求還帶著換掉前的金鑰：那些請求失敗時，錯誤文字一樣要把舊金鑰遮掉
    collectConfiguredKeys(this.#apisMap.values()).forEach((key) =>
      this.#retiredSecrets.add(key)
    );
    // 原地換欄位：劃詞翻譯框、輸入框翻譯的開關（tranboxSetting、inputRule）留在同一個物件裡
    Object.assign(this.#setting, patch);
    this.#apisMap = new Map(
      (Array.isArray(this.#setting.transApis)
        ? this.#setting.transApis
        : []
      ).map((api) => [api.apiSlug, api])
    );
    // 占位符的寫法跟著服務設定走
    this.#placeholderCache = null;
  }

  #syncTransOnlyRevert() {
    const shouldEnable =
      this.#rule.transOnly === "true" && this.#rule.transOnlyRevert === "true";
    if (shouldEnable && !this.#transOnlyRevertEnabled) {
      this.#enableTransOnlyRevert();
    } else if (!shouldEnable && this.#transOnlyRevertEnabled) {
      this.#disableTransOnlyRevert();
    }
  }

  get setting() {
    return { ...this.#setting };
  }

  get rule() {
    return { ...this.#rule };
  }

  // 啟動之後經由 updateRule 實際改過的規則欄位與目前的值（副本）
  get runtimeOverrides() {
    return { ...this.#runtimeOverrides };
  }

  get eventName() {
    return this.#eventName;
  }
}
