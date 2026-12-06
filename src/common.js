import { BRAND_NAME, DOM_PREFIX, OPT_HIGHLIGHT_WORDS_DISABLE } from "./config";
import {
  getFabWithDefault,
  getSettingWithDefault,
  getWordsWithDefault,
} from "./libs/storage";
import { isIframe } from "./libs/iframe";
import { genEventName } from "./libs/utils";
import { handlePing, injectScript } from "./libs/gm";
import { matchRule } from "./libs/rules";
import { trySyncAllSubRules } from "./libs/subRules";
import { isInBlacklist } from "./libs/blacklist";
import {
  isPdfContentType,
  isTranslatableContentType,
} from "./libs/documentType";
import { runSubtitle } from "./subtitle/subtitle";
import { logger } from "./libs/log";
import { injectInlineJs } from "./libs/injector";
import TranslatorManager from "./libs/translatorManager";
import { applyTopFrameState, queryTopFrameState } from "./libs/frameState";
import { resolveFrameHref } from "./libs/frameHref";
import {
  installContextLostFilter,
  isContextInvalidatedError,
} from "./libs/extContext";

/**
 * 油猴脚本特权桥接设置。
 * 当用户在浏览器中打开插件设置页时（打包后的 options.html 或是 dev 调试页面），
 * 该函数负责把油猴特权 GM 接口暴露给页面环境，以便设置页面能直接读写油猴配置项。
 */
function runSettingPage() {
  // 若油猴实际提供了 unsafeWindow (直通宿主 window 权限)，则直接挂载
  if (hasUnsafeWindowBridge()) {
    unsafeWindow.GM = GM;
    unsafeWindow.APP_INFO = {
      name: process.env.REACT_APP_NAME,
      version: process.env.REACT_APP_VERSION,
    };
  } else {
    // 否则，回退到注册 CustomEvent 监听器进行间接通信代理
    const ping = genEventName();
    window.addEventListener(ping, handlePing);
    injectInlineJs(
      `(${injectScript})("${ping}")`,
      `${DOM_PREFIX}-options-injector`
    );
  }
}

function hasUnsafeWindowBridge() {
  return typeof unsafeWindow !== "undefined";
}

/**
 * 检查指定的 URL 是否属于扩展/脚本的设置页面。
 * 用于匹配本地开发、打包产物及外置挂载的不同设置页路由。
 * @param {string} href 需要检测的当前页面完整 URL
 * @returns {boolean} 若当前处于设置页面则返回 true
 */
function isOptionsPageHref(href) {
  return [
    process.env.REACT_APP_OPTIONSPAGE,
    process.env.REACT_APP_OPTIONSPAGE_DEV,
    process.env.REACT_APP_OPTIONSPAGE_DEV2,
    process.env.REACT_APP_OPTIONSPAGE_LOCAL,
  ]
    .filter(Boolean)
    .some((optionsPage) => href.startsWith(optionsPage));
}

/**
 * 建立旧式 GM_* API 到现代 GM 对象的兼容垫片。
 * 必须在任何 storage 访问前执行，避免旧油猴环境在数据迁移阶段缺少 GM。
 */
function ensureUserscriptGM() {
  globalThis.GM = globalThis.GM || {};

  globalThis.GM.xmlHttpRequest =
    globalThis.GM.xmlHttpRequest || globalThis.GM_xmlhttpRequest;
  globalThis.GM.registerMenuCommand =
    globalThis.GM.registerMenuCommand || globalThis.GM_registerMenuCommand;
  globalThis.GM.unregisterMenuCommand =
    globalThis.GM.unregisterMenuCommand || globalThis.GM_unregisterMenuCommand;
  globalThis.GM.setValue = globalThis.GM.setValue || globalThis.GM_setValue;
  globalThis.GM.getValue = globalThis.GM.getValue || globalThis.GM_getValue;
  globalThis.GM.deleteValue =
    globalThis.GM.deleteValue || globalThis.GM_deleteValue;
  globalThis.GM.info = globalThis.GM.info || globalThis.GM_info;
}

/**
 * 在页面顶部弹出一个悬浮的红色错误提示 Banner 框，持续 10 秒后自动淡出。
 * @param {string} message 错误内容信息
 */
function showErr(message) {
  const bannerId = `${DOM_PREFIX}-message`;
  const existingBanner = document.getElementById(bannerId);
  if (existingBanner) {
    existingBanner.remove();
  }

  const banner = document.createElement("div");
  banner.id = bannerId;

  // 设置 Banner 绝对定位和高 z-index，保证提示在前台可见
  Object.assign(banner.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "100%",
    backgroundColor: "#f44336",
    color: "white",
    textAlign: "center",
    padding: "8px 16px",
    zIndex: "1001",
    boxSizing: "border-box",
    fontSize: "16px",
    boxShadow: "0 2px 5px rgba(0,0,0,0.2)",
  });

  const closeButton = document.createElement("span");
  closeButton.textContent = "×";

  Object.assign(closeButton.style, {
    position: "absolute",
    top: "50%",
    right: "20px",
    transform: "translateY(-50%)",
    cursor: "pointer",
    fontSize: "22px",
    fontWeight: "bold",
  });

  const messageText = document.createTextNode(`${BRAND_NAME}: ${message}`);
  banner.appendChild(messageText);
  banner.appendChild(closeButton);

  document.body.appendChild(banner);

  // 渐隐淡出效果
  const removeBanner = () => {
    banner.style.transition = "opacity 0.5s ease";
    banner.style.opacity = "0";
    setTimeout(() => {
      if (banner && banner.parentNode) {
        banner.parentNode.removeChild(banner);
      }
    }, 500);
  };

  closeButton.onclick = removeBanner;
  setTimeout(removeBanner, 10000); // 10秒后自动消失
}

/**
 * 依据匹配规则，获取用户生词本中的所有单词用于高亮显示。
 * @param {Object} rule 当前页面的翻译匹配规则
 * @returns {Promise<Array<string>>} 生词本里的单词数组
 */
async function getFavWords(rule) {
  if (
    rule.highlightWords &&
    rule.highlightWords !== OPT_HIGHLIGHT_WORDS_DISABLE
  ) {
    try {
      return Object.keys(await getWordsWithDefault());
    } catch (err) {
      logger.info("get fav words", err);
    }
  }

  return [];
}

const IFRAME_TEXT_CHECK_TIMEOUT = 1000;
const IFRAME_TEXT_IGNORE_SELECTOR = [
  "script",
  "style",
  "template",
  "noscript",
  "svg",
  "canvas",
  "iframe",
  "input",
  "textarea",
  "select",
  "option",
  ".notranslate",
  "[translate='no']",
  "[contenteditable='true']",
].join(", ");

function waitForDocumentReady(timeout = IFRAME_TEXT_CHECK_TIMEOUT) {
  if (document.readyState !== "loading") {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      document.removeEventListener("DOMContentLoaded", done);
      resolve();
    };
    const timer = setTimeout(done, timeout);
    document.addEventListener("DOMContentLoaded", done, { once: true });
  });
}

function hasIframeTranslatableText() {
  if (!document.body) return false;

  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (!node.nodeValue?.trim()) {
          return NodeFilter.FILTER_REJECT;
        }

        if (node.parentElement?.closest(IFRAME_TEXT_IGNORE_SELECTOR)) {
          return NodeFilter.FILTER_REJECT;
        }

        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );

  return Boolean(walker.nextNode());
}

async function waitForIframeTranslatableText() {
  await waitForDocumentReady();
  return hasIframeTranslatableText();
}

/**
 * 前端翻译器的核心运行总入口。
 * @param {boolean} isUserscript 是否作为油猴 Userscript 脚本模式运行 (false 代表作为浏览器 Extension 运行)
 */
export async function run(isUserscript = false) {
  try {
    const href = document?.location?.href || "";

    // 擴充功能模式：之後這個分頁如果因為擴充功能更新或重新載入而失效，
    // 舊腳本裡沒人接住的錯誤不要一筆一筆記到擴充功能的「錯誤」頁（見 libs/extContext.js）。
    // 最先裝：連下面讀設定時剛好失效也接得住
    if (!isUserscript) {
      installContextLostFilter();
    }

    if (isUserscript) {
      ensureUserscriptGM();

      // 如果当前是设置面板 URL，先建立设置页专用代理，避免 storage 读写抢跑 GM 桥接。
      if (isOptionsPageHref(href)) {
        runSettingPage();
        return;
      }

      // 0. 油猴沒有安裝與更新事件：第一次執行時補寫新安裝預設，再执行核心数据迁移
      const { runDataMigration, tryInitFirstRunRules } = await import(
        "./libs/storage"
      );
      await tryInitFirstRunRules();
      await runDataMigration();
    }

    // 1. 加载本地设置
    const setting = await getSettingWithDefault();

    // 2. 初始化全局日志配置
    logger.setLevel(setting.logLevel);

    // 3. 页面类型拦截：若是 PDF / 图片 / 音视频等非 HTML 或纯文本媒体页面，则终止执行，避免注入多余 DOM
    const contentType = document?.contentType?.toLowerCase() || "";
    const isPdfDocument = isPdfContentType(contentType);
    if (!isTranslatableContentType(contentType)) {
      logger.info("Skip running in document content type: ", contentType);
      return;
    }

    // 4. 比對規則與黑名單用的網址：srcdoc / about:blank / blob: frame 改用嵌入它的頁面網址
    //    （見 libs/frameHref.js）。設定頁判斷與字幕仍用自己的 href。
    const ruleHref = resolveFrameHref(window);

    // 5. 网页黑名单校验，命中时彻底不启动翻译
    if (isInBlacklist(ruleHref, setting.blacklist)) {
      return;
    }

    // 5.1. iframe 空内容拦截：默认允许 iframe 翻译，但空 iframe 不继续挂载后续脚本
    if (isIframe && !(await waitForIframeTranslatableText())) {
      return;
    }

    // 6. 细粒度划词/输入框/鼠标悬停组件的专属黑名单拦截，若命中则单独禁用该交互组件
    if (isInBlacklist(ruleHref, setting.tranboxSetting?.blacklist)) {
      setting.tranboxSetting.transOpen = false;
    }

    if (isInBlacklist(ruleHref, setting.inputRule?.blacklist)) {
      setting.inputRule.transOpen = false;
    }

    if (isInBlacklist(ruleHref, setting.mouseHoverSetting?.blacklist)) {
      setting.mouseHoverSetting.useMouseHover = false;
    }

    // 7. 規則、頂層的翻譯開關、浮動按鈕設定互不相依：同時開始讀，不必一趟等完再等下一趟
    //    （Kobo 翻頁時新章節 iframe 要等這幾趟 storage／背景頁來回，才開始翻譯）。
    //    queryTopFrameState 自己會吞掉錯誤；浮動按鈕設定先掛一個空的 catch，
    //    避免還沒輪到 await 就被當成沒處理的拒絕，真正的錯誤在下面 await 時照樣丟出。
    //    頂層的答案逾時後才到的話（背景程式剛被喚醒時常見）由 onLate 接手：管理器還沒建好就先記著，
    //    建立前套進規則；已經啟動了就請管理器補上（見 TranslatorManager.applyLateTopFrameState）。
    let translatorManager = null;
    let lateTopState = null;
    const onLateTopState = (state) => {
      if (translatorManager) {
        translatorManager.applyLateTopFrameState(state);
      } else {
        lateTopState = state;
      }
    };
    const topStatePromise =
      isIframe && !isUserscript
        ? queryTopFrameState(undefined, { onLate: onLateTopState })
        : null;
    const fabPromise = getFabWithDefault();
    fabPromise.catch(() => {});

    // 7.1. 匹配当前网页专用的规则 (三级规则合并：个人 > 订阅 > 内置全局)
    let rule = await matchRule(ruleHref, setting);

    // 7.2. 擴充功能模式的 iframe 沿用分頁目前的翻譯開關（見 libs/frameState.js）：
    //      Kobo 等閱讀器翻頁時才建立的章節 iframe，才會跟頂層一起翻譯或不翻；
    //      頂層在翻譯時連「僅顯示譯文」也一起沿用，在建立 Translator 前就寫進規則。
    //      讀者在頂層改過的規則欄位（翻譯服務、語言、譯文樣式等）也一起蓋上，
    //      翻譯服務要這個 frame 的設定裡有才蓋。
    //      頂層 frame 與油猴模式（沒有背景頁）照舊只看自己的規則。
    if (topStatePromise) {
      rule = applyTopFrameState(rule, await topStatePromise, setting);
    }
    const [favWords, fabConfig] = await Promise.all([
      getFavWords(rule),
      fabPromise,
    ]);
    // 等上面這兩趟的期間晚到的頂層狀態：和準時收到時一樣，在建立 Translator 前寫進規則
    if (lateTopState) {
      rule = applyTopFrameState(rule, lateTopState, setting);
    }

    // 8. 创建翻译调度器管理器并启动
    translatorManager = new TranslatorManager({
      setting,
      rule,
      fabConfig,
      favWords,
      isIframe,
      isUserscript,
      transboxOnly: isPdfDocument,
    });
    translatorManager.start();

    // 9. 若当前页面是嵌套的 iframe，不进行视频字幕翻译，避免多个 iframe 里重复跑字幕服务造成冲突
    if (isIframe || isPdfDocument) {
      return;
    }

    // 10. 启动视频字幕翻译子模块 (仅在顶级 frame 下运行)
    runSubtitle({ href, setting, rule, isUserscript });

    // 11. 在油猴环境下，每次进入顶级页面时尝试触发一次订阅规则的自动同步检查 (每日一次)
    if (isUserscript) {
      trySyncAllSubRules(setting);
    }
  } catch (err) {
    // 啟動到一半擴充功能剛好被更新或重新載入：這個分頁重新整理就好，不是需要回報的錯誤，
    // 不印 console.error（會記到擴充功能的「錯誤」頁），也不顯示寫著英文原文的紅色橫幅
    if (!isUserscript && isContextInvalidatedError(err)) {
      logger.info("Extension context lost during startup.");
      return;
    }
    console.error(`[${BRAND_NAME}]`, err);
    // 向前台页面绘制报错 Banner，便于用户感知与排查问题。
    // 只在頂層頁面顯示：子 frame 啟動失敗時每個 iframe 各畫一條沒有意義，
    // Kobo 等閱讀器的章節 iframe 多一個元素還可能讓量到的頁數多一頁
    if (!isIframe) {
      showErr(err.message);
    }
  }
}
