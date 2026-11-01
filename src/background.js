import browser from "webextension-polyfill";
import {
  MSG_FETCH,
  MSG_GET_HTTPCACHE,
  MSG_PUT_HTTPCACHE,
  MSG_TRANS_TOGGLE,
  MSG_TRANS_TOGGLE_ONLY,
  MSG_OPEN_OPTIONS,
  MSG_SAVE_RULE,
  MSG_TRANS_TOGGLE_STYLE,
  MSG_OPEN_TRANBOX,
  MSG_TRANSBOX_TOGGLE,
  MSG_CONTEXT_MENUS,
  MSG_COMMAND_SHORTCUTS,
  MSG_INJECT_CSS,
  MSG_UPDATE_CSP,
  MSG_BUILTINAI_DETECT,
  MSG_BUILTINAI_TRANSLATE,
  CMD_TOGGLE_TRANSLATE,
  CMD_TOGGLE_TRANSLATE_ONLY,
  CMD_TOGGLE_STYLE,
  CMD_OPEN_OPTIONS,
  CMD_OPEN_TRANBOX,
  CMD_TOGGLE_TRANBOX,
  CMD_OPEN_SEPARATE_WINDOW,
  CLIENT_THUNDERBIRD,
  MSG_SET_LOGLEVEL,
  MSG_CLEAR_CACHES,
  MSG_OPEN_SEPARATE_WINDOW,
  STOKEY_SEPARATE_WINDOW,
  PORT_STREAM_FETCH,
  MSG_UPDATE_ICON,
  MSG_SHA256,
  MSG_SYNC_RULES,
  MSG_SYNC_DATA,
  MSG_RELAY_TO_FRAMES,
  KV_SETTING_KEY,
  KV_RULES_KEY,
  KV_WORDS_KEY,
} from "./config";
import {
  getSettingWithDefault,
  tryInitDefaultData,
  runDataMigration,
  migrateStoredTransApis,
} from "./libs/storage";
import { trySyncSettingAndRules, trySyncRules, syncData } from "./libs/sync";
import { fetchHandle, fetchStreamNative } from "./libs/fetch";
import { tryClearCaches, getHttpCache, putHttpCache } from "./libs/cache";
import { sendTabMsg } from "./libs/msg";
import { trySyncAllSubRules } from "./libs/subRules";
import { saveRule } from "./libs/rules";
import { getCurTabId } from "./libs/msg";
import { kissLog, logger } from "./libs/log";
import { chromeDetect, chromeTranslate } from "./libs/builtinAI";
import { sha256 } from "./libs/utils";
import { DEFAULT_UI_LANG, mapBrowserLangToUiLang } from "./libs/uiLanguage";
import {
  MAX_NETWORK_RULE_ENTRIES,
  buildCspRules,
  buildOriginRules,
} from "./libs/networkRules";
import { markApiKeyNoticePending } from "./views/Options/apiKeyOnboarding";
import { relayToFrames } from "./libs/frameRelay";

globalThis.__KISS_CONTEXT__ = "background";

/**
 * 根据前台翻译的激活状态更新浏览器插件栏图标。
 * @param {boolean} isActive 翻译器是否激活 (是否处于高亮彩色状态)
 * @param {number} tabId 目标标签页 ID
 */
async function updateIcon(isActive, tabId) {
  const suffix = isActive ? "_active" : "";
  const path = {
    16: `images/logo16${suffix}.png`,
    32: `images/logo32${suffix}.png`,
    48: `images/logo48${suffix}.png`,
    128: `images/logo128${suffix}.png`,
    192: `images/logo192${suffix}.png`,
  };
  try {
    // 兼容 MV3 (browser.action) 和 MV2 (browser.browserAction) 规范下的 Firefox 和 Chrome
    if (browser.action) {
      await browser.action.setIcon({ path, tabId });
    } else {
      await browser.browserAction.setIcon({ path, tabId });
    }
  } catch (err) {
    kissLog("updateIcon error", err);
  }
}

// declarativeNetRequest 动态规则的起始 ID 段，避免 ID 冲突
const CSP_RULE_START_ID = 1;
const ORI_RULE_START_ID = 10000;

// 独立窗口 (TranBox 独立窗口模式) 的全局状态变量
let separateWindowId = null; // 当前已打开窗口的 ID
let lastKnownBounds = null; // 缓存窗口最后一次有效的屏幕位置坐标与大小

const DEFAULT_SEPARATE_WINDOW_BOUNDS = {
  left: 100,
  top: 100,
  width: 400,
  height: 400,
};

/**
 * 将独立窗口的位置及宽高数据持久化保存到 storage.local 中。
 * @param {Object} bounds 坐标大小数据
 */
async function persistSeparateWindowBounds(bounds) {
  if (!bounds) return;
  try {
    await browser.storage.local.set({ [STOKEY_SEPARATE_WINDOW]: bounds });
    kissLog("Final separate window bounds saved to storage", bounds);
  } catch (err) {
    kissLog("Save separate window bounds error", err);
  }
}

/**
 * 读取上次保存的窗口位置与大小，启动/聚焦翻译独立窗口。
 */
async function openSeparateWindowWithSavedBounds() {
  try {
    // REVIEW: 窗口单例机制。若窗口已存在且被创建过，则通过查询所有窗口状态直接聚焦，避免重复创建
    if (separateWindowId !== null) {
      const allWindows = await browser.windows.getAll();
      const existingWin = allWindows.find((w) => w.id === separateWindowId);
      if (existingWin) {
        await browser.windows.update(separateWindowId, { focused: true });
        kissLog("Separate window is ready");
        return existingWin;
      }
    }

    const stored = await browser.storage.local.get(STOKEY_SEPARATE_WINDOW);
    const saved = stored && stored[STOKEY_SEPARATE_WINDOW];
    const bounds = Object.assign(
      {},
      DEFAULT_SEPARATE_WINDOW_BOUNDS,
      saved || {}
    );

    const win = await browser.windows.create({
      url: "popup.html#tranbox",
      type: "popup", // 以弹出窗口（无地址栏、无工具栏）形式创建
      left: Math.round(bounds.left),
      top: Math.round(bounds.top),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
      focused: true,
    });

    separateWindowId = win.id;
    lastKnownBounds = {
      left: win.left,
      top: win.top,
      width: win.width,
      height: win.height,
    };

    return win;
  } catch (err) {
    kissLog("open separate window error", err);
  }
}

/**
 * 从实际的窗口实例中同步并更新内存缓存的坐标尺寸。
 * @param {number} windowId 窗口 ID
 */
async function updateCacheFromActual(windowId) {
  try {
    const win = await browser.windows.get(windowId);
    // 只有在窗口处于正常状态时才更新，最小化或最大化时不保存其 bounds
    if (win && win.state === "normal") {
      lastKnownBounds = {
        left: Math.round(win.left),
        top: Math.round(win.top),
        width: Math.round(win.width),
        height: Math.round(win.height),
      };
      kissLog("Bounds cached via fallback:", lastKnownBounds);
      // REVIEW: 针对“获取到的 left 和 top 均为 0”以及“重启后窗口越来越大”的问题：
      // 在一些 Linux 窗口管理器、macOS 或 Firefox 兼容层中，如果窗口刚创建就立即触发或在焦点切换时，
      // OS 返回的 window.left/top 经常会存在暂时的 0 值。应该在 left/top 均不为 0 时才允许覆盖 lastKnownBounds。
    }
  } catch (e) {
    // 忽略窗口已被关闭时的查询异常
  }
}

/**
 * 监听窗口焦点切换事件 (用于兼容不支持 boundsChanged 的 Firefox)
 */
browser.windows?.onFocusChanged?.addListener?.(async (windowId) => {
  if (separateWindowId !== null) {
    await updateCacheFromActual(separateWindowId);
  }
});

/**
 * 监听窗口大小及位置移动变化。
 * 此时只实时更新内存中的 lastKnownBounds 缓存，不频繁写入 Storage，防止 Storage API 限频报错。
 */
browser.windows?.onBoundsChanged?.addListener?.((win) => {
  if (separateWindowId !== null && win.id === separateWindowId) {
    // REVIEW: 同样需要警惕在拖拽过程中 win.left / top 偶尔返回 0 的异常，此处可判定 if (win.left !== 0 && win.top !== 0) 再予更新
    lastKnownBounds = {
      left: win.left ?? lastKnownBounds.left,
      top: win.top ?? lastKnownBounds.top,
      width: win.width ?? lastKnownBounds.width,
      height: win.height ?? lastKnownBounds.height,
    };
  }
});

/**
 * 监听窗口关闭事件。
 * 在独立窗口彻底销毁后，才将最终的 lastKnownBounds 写入磁盘（Storage.local）中持久化，
 * 并释放全局引用。该时机设计得非常好，能极大节约 IO 开销。
 */
browser.windows?.onRemoved?.addListener?.(async (windowId) => {
  if (windowId === separateWindowId) {
    if (lastKnownBounds) {
      await persistSeparateWindowBounds(lastKnownBounds);
    }

    separateWindowId = null;
    lastKnownBounds = null;
  }
});

/**
 * 动态增删及配置右键快捷菜单。
 * @param {number} contextMenuType 菜单类型标识 (1: 简易模式, 2: 完整模式)
 */
async function addContextMenus(contextMenuType = 1) {
  try {
    // 添加右键菜单前，务必先全部清空，防止因为重复添加相同 ID 菜单导致插件崩溃
    await browser.contextMenus.removeAll();
  } catch (err) {
    kissLog("remove contextMenus", err);
  }

  switch (contextMenuType) {
    case 1:
      // 简易模式：仅提供“双语对照翻译”与“翻译所选文本”
      browser.contextMenus.create({
        id: CMD_TOGGLE_TRANSLATE,
        title: browser.i18n.getMessage("toggle_translate"),
        contexts: ["page"],
      });
      browser.contextMenus.create({
        id: CMD_OPEN_TRANBOX,
        title: browser.i18n.getMessage("translate_selection"),
        contexts: ["selection"],
      });
      break;
    case 2:
      // 完整模式：额外提供“仅显示翻译”、样式切换、打开独立翻译面板以及进入选项设置页
      browser.contextMenus.create({
        id: CMD_TOGGLE_TRANSLATE,
        title: browser.i18n.getMessage("toggle_translate"),
        contexts: ["page", "selection"],
      });
      browser.contextMenus.create({
        id: CMD_TOGGLE_TRANSLATE_ONLY,
        title: browser.i18n.getMessage("toggle_translate_only"),
        contexts: ["page", "selection"],
      });
      browser.contextMenus.create({
        id: CMD_TOGGLE_STYLE,
        title: browser.i18n.getMessage("toggle_style"),
        contexts: ["page", "selection"],
      });
      browser.contextMenus.create({
        id: CMD_OPEN_TRANBOX,
        title: browser.i18n.getMessage("open_tranbox"),
        contexts: ["page", "selection"],
      });
      browser.contextMenus.create({
        id: "options_separator",
        type: "separator",
        contexts: ["page", "selection"],
      });
      browser.contextMenus.create({
        id: CMD_OPEN_OPTIONS,
        title: browser.i18n.getMessage("open_options"),
        contexts: ["page", "selection"],
      });
      break;
    default:
  }
}

// 記錄中每份名單最多列出幾個被略過的項目、每個項目最多幾個字元
const MAX_LOGGED_ENTRIES = 20;
const MAX_LOGGED_ENTRY_LENGTH = 100;

const shortenEntry = (entry) =>
  entry.length > MAX_LOGGED_ENTRY_LENGTH
    ? `${entry.slice(0, MAX_LOGGED_ENTRY_LENGTH)}…`
    : entry;

/**
 * 記錄名單中沒有套用的項目（格式不符、超過數量上限），使用者才查得到規則為什麼沒生效。
 * @param {string} listName 設定欄位名稱（csplist / orilist）
 * @param {{invalid: string[], overflow: string[]}} result buildCspRules 等的結果
 */
function logSkippedEntries(listName, { invalid, overflow }) {
  if (invalid.length > 0) {
    kissLog(
      `${listName}: ignored entries that are not a plain http(s) URL or host`,
      invalid.slice(0, MAX_LOGGED_ENTRIES).map(shortenEntry)
    );
  }
  if (overflow.length > 0) {
    kissLog(
      `${listName}: only the first ${MAX_NETWORK_RULE_ENTRIES} entries are applied, ignored`,
      overflow.length
    );
  }
}

/**
 * 依「停用 CSP 名單」「停用 Origin 名單」重建 declarativeNetRequest 動態規則。
 *
 * 🔒 名單會被轉成瀏覽器層級的網路規則（移除 CSP 回應標頭、改寫 XHR 的 Origin），
 *    而 urlFilter 沒有錨點時是子字串比對。每個項目都要先通過 libs/networkRules.js 的驗證，
 *    轉成只比對該網站的條件；格式不符的項目略過並記錄。
 *
 * @param {Object} params
 * @param {Array<string>|string} [params.csplist] 需移除 CSP 回應標頭的網址名單；undefined 表示不變
 * @param {Array<string>|string} [params.orilist] 需改寫 Origin 請求標頭的網址名單；undefined 表示不變
 */
async function updateCspRules({ csplist, orilist } = {}) {
  try {
    const oldRules = await browser.declarativeNetRequest.getDynamicRules();
    const rulesToAdd = [];
    const idsToRemove = [];

    if (csplist !== undefined) {
      idsToRemove.push(
        ...oldRules
          .filter(
            (rule) =>
              rule.id >= CSP_RULE_START_ID && rule.id < ORI_RULE_START_ID
          )
          .map((rule) => rule.id)
      );
      const result = buildCspRules(csplist, CSP_RULE_START_ID);
      logSkippedEntries("csplist", result);
      rulesToAdd.push(...result.rules);
    }

    if (orilist !== undefined) {
      idsToRemove.push(
        ...oldRules
          .filter((rule) => rule.id >= ORI_RULE_START_ID)
          .map((rule) => rule.id)
      );
      const result = buildOriginRules(orilist, ORI_RULE_START_ID);
      logSkippedEntries("orilist", result);
      rulesToAdd.push(...result.rules);
    }

    // REVIEW: 部分不支援 MV3 動態規則的舊瀏覽器（如舊版 Firefox）會丟錯，
    // 由 catch 記錄即可，基本功能不受影響，只是無法移除 CSP 限制。
    if (idsToRemove.length > 0 || rulesToAdd.length > 0) {
      await browser.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: idsToRemove,
        addRules: rulesToAdd,
      });
    }
  } catch (err) {
    kissLog("update csp rules", err);
  }
}

/**
 * 在 Thunderbird (雷鸟邮件客户端) 中注册脚本，实现邮件正文区域的注入翻译。
 */
async function registerMsgDisplayScript() {
  await messenger.messageDisplayScripts.register({
    js: [{ file: "/content.js" }],
  });
}

/**
 * 适配并转换当前浏览器的 UI 显示语言，映射为本项目支持的语言键名。
 * 对应规则（含港澳与 zh-Hant 归入繁体）见 libs/uiLanguage.js。
 * @returns {Promise<string>} 本项目识别的语言简写 (zh_TW / zh / ja / ko / en)
 */
async function getUiLanguage() {
  try {
    const lang = await browser.i18n.getUILanguage();
    return mapBrowserLangToUiLang(lang);
  } catch (err) {
    kissLog("get UI language error", err);
    return DEFAULT_UI_LANG;
  }
}

/**
 * 监听扩展安装/升级事件 (onInstalled)。
 * 此时触发数据库默认初始化、右键菜单生成、CSP 网络过滤器注册、以及拉取网络订阅规则。
 */
browser.runtime.onInstalled.addListener(async (details) => {
  const uiLang = await getUiLanguage();
  await tryInitDefaultData(uiLang);
  if (details?.reason === "install") {
    // 只有全新安裝才在設定頁提示填 API 金鑰；更新版本的既有使用者不打擾
    await markApiKeyNoticePending();
  }
  if (details?.reason === "update") {
    await runDataMigration();
  }

  // 在 Thunderbird 场景下注册特定的邮件脚本
  if (process.env.REACT_APP_CLIENT === CLIENT_THUNDERBIRD) {
    registerMsgDisplayScript();
  }

  const { contextMenuType, csplist, orilist, subrulesList } =
    await getSettingWithDefault();

  addContextMenus(contextMenuType);
  updateCspRules({ csplist, orilist });
  trySyncAllSubRules({ subrulesList });
});

/**
 * 监听浏览器/扩展启动事件 (onStartup)。
 * 此时从本地恢复日志级别、清空不需要的翻译长缓存、重建右键菜单，并与云端同步设置、本地规则与订阅规则。
 */
browser.runtime.onStartup.addListener(async () => {
  const {
    clearCache,
    contextMenuType,
    subrulesList,
    csplist,
    orilist,
    logLevel,
  } = await getSettingWithDefault();

  logger.setLevel(logLevel);

  // 模型的停用日可能落在兩次擴充更新之間，啟動時也把已停用的模型寫回替代模型
  migrateStoredTransApis();

  if (clearCache) {
    tryClearCaches();
  }

  if (process.env.REACT_APP_CLIENT === CLIENT_THUNDERBIRD) {
    registerMsgDisplayScript();
  }

  // REVIEW: 针对“Firefox 重启后菜单消失”的系统 Bug，此处在启动时必须重新添加一次 addContextMenus
  addContextMenus(contextMenuType);

  updateCspRules({ csplist, orilist });
  trySyncSettingAndRules();
  trySyncAllSubRules({ subrulesList });
});

/**
 * 決定注入目標：發出訊息的分頁與 frame，而不是目前作用中的分頁（發送的分頁可能在背景）。
 * 每個 frame 的翻譯器各自比對規則、各自送出注入請求，與油猴版在自己的文件裡注入相同，
 * 所以只注入發送的那個 frame；沒有 frameId 才涵蓋該分頁所有 frame。
 * 不是從分頁送來的（例如擴充功能頁面）才退回目前作用中的分頁。
 * @param {Object} [sender] runtime.onMessage 的 sender
 * @returns {Promise<Object>} scripting.insertCSS 的 target
 */
const getSenderTarget = async (sender) => {
  const tabId = sender?.tab?.id;
  if (!Number.isInteger(tabId)) {
    return { tabId: await getCurTabId(), allFrames: true };
  }
  // frameId 0 是頂層 frame，不能用真假值判斷
  if (Number.isInteger(sender.frameId)) {
    return { tabId, frameIds: [sender.frameId] };
  }
  return { tabId, allFrames: true };
};

/**
 * 沒有 scripting API 的 MV2 環境（舊版 Firefox／Thunderbird）改用 tabs.insertCSS。
 * tabs.insertCSS 一次只能指定一個 frame，所以 frameIds 逐一注入。
 * @param {Object} target getSenderTarget 的結果
 * @param {string} css
 */
const insertCssWithTabs = ({ tabId, frameIds, allFrames }, css) =>
  Array.isArray(frameIds)
    ? Promise.all(
        frameIds.map((frameId) =>
          browser.tabs.insertCSS(tabId, { code: css, frameId })
        )
      )
    : browser.tabs.insertCSS(tabId, { code: css, allFrames });

/**
 * 把規則的自訂 CSS 注入發出訊息的分頁與 frame。
 *
 * 用擴充功能的樣式表注入（scripting.insertCSS），不在網頁主環境執行任何程式，
 * 也不受網頁 CSP 的 style-src 限制；沒有 scripting API 時退回 tabs.insertCSS。
 * 注入失敗（例如沒有該頁的權限）時錯誤原樣交回發送端。
 * @param {unknown} css 規則的 injectCss
 * @param {Object} [sender] runtime.onMessage 的 sender
 */
const insertCssToSender = async (css, sender) => {
  if (typeof css !== "string" || css.trim() === "") {
    return;
  }
  const target = await getSenderTarget(sender);
  if (typeof browser.scripting?.insertCSS === "function") {
    await browser.scripting.insertCSS({ target, css });
    return;
  }
  await insertCssWithTabs(target, css);
};

// 前台可以請背景頁同步的設定檔：hooks/Setting、FavWords、Rules 傳給 useStorage 的 syncKey
const PAGE_SYNC_KEYS = new Set([KV_SETTING_KEY, KV_RULES_KEY, KV_WORDS_KEY]);

/**
 * 代前台頁面同步單一設定檔，回傳 sync.js syncData 的結果（錯誤原樣交回前台）。
 * 只接受已知的同步檔名，避免任意鍵名在雲端寫出多餘的檔案。
 * @param {Object} [params]
 * @param {string} params.key 同步檔名
 * @param {*} params.value 前台的本地最新資料
 * @returns {Promise<{value: *, isNew: boolean}|undefined>}
 */
const syncDataForPage = async ({ key, value } = {}) => {
  if (!PAGE_SYNC_KEYS.has(key)) {
    throw new Error(`sync key is not allowed: ${key}`);
  }
  return syncData(key, value);
};

/**
 * 不帶 frameId 的 tabs.sendMessage：送到分頁裡所有載入了內容腳本的 frame。
 * @param {number} tabId
 * @param {Object} message
 * @returns {Promise<unknown>}
 */
const sendToAllFramesOfTab = (tabId, message) =>
  browser.tabs.sendMessage(tabId, message);

// 后台消息指令与对应处理器映射表
const messageHandlers = {
  [MSG_FETCH]: (args) => fetchHandle(args), // 跨域请求代理
  [MSG_GET_HTTPCACHE]: (args) => getHttpCache(args), // 读取翻译 HTTP 缓存
  [MSG_PUT_HTTPCACHE]: (args) => putHttpCache(args), // 存入翻译 HTTP 缓存
  [MSG_SHA256]: ({ text = "", salt = "" } = {}) => sha256(text, salt), // 代算缓存签名
  [MSG_OPEN_OPTIONS]: () => browser.runtime.openOptionsPage(), // 打开设置选项页
  [MSG_SAVE_RULE]: (args) => saveRule(args, trySyncRules), // 写入/保存规则，並由背景頁直接同步
  [MSG_SYNC_RULES]: () => trySyncRules(), // 代前台同步個人規則
  [MSG_SYNC_DATA]: (args) => syncDataForPage(args), // 代設定頁同步單一設定檔
  [MSG_INJECT_CSS]: (args, sender) => insertCssToSender(args, sender), // 注入 CSS 样式到发送消息的 frame
  [MSG_UPDATE_CSP]: (args) => updateCspRules(args), // 触发 CSP 重写规则变更
  [MSG_CONTEXT_MENUS]: (args) => addContextMenus(args), // 切换右键菜单样式
  [MSG_COMMAND_SHORTCUTS]: () => browser.commands.getAll(), // 获取 manifest 注册的所有快捷键
  [MSG_BUILTINAI_DETECT]: (args) => chromeDetect(args), // 触发 Chrome 127+ 内置 Gemini AI 语言检测
  [MSG_BUILTINAI_TRANSLATE]: (args) => chromeTranslate(args), // 触发 Chrome 内置 AI 翻译接口
  [MSG_SET_LOGLEVEL]: (args) => logger.setLevel(args), // 修改运行时的日志记录等级
  [MSG_CLEAR_CACHES]: () => tryClearCaches(), // 清空翻译缓存
  [MSG_OPEN_SEPARATE_WINDOW]: () => openSeparateWindowWithSavedBounds(), // 打开独立翻译小窗口
  [MSG_UPDATE_ICON]: (args, sender) => updateIcon(args, sender?.tab?.id), // 变更页面的插件高亮图标
  // 🔒 頂層 frame 的指令廣播給同分頁所有 frame；只收分頁內容腳本送來、可轉發的動作（見 libs/frameRelay.js）
  [MSG_RELAY_TO_FRAMES]: (args, sender) =>
    relayToFrames(args, sender, sendToAllFramesOfTab),
};

/**
 * 注册全局统一的 runtime.onMessage 消息通道监听器。
 */
browser.runtime.onMessage.addListener(async ({ action, args }, sender) => {
  const handler = messageHandlers[action];
  if (!handler) {
    throw new Error(`Message action is unavailable: ${action}`);
  }

  // 执行对应的处理器并回传结果给发送方 (Content Script / Popup)
  return handler(args, sender);
});

/**
 * 监听浏览器系统快捷键事件 (browser.commands)。
 * 用户在 manifest 中声明的快捷键按下时，后台直接将对应的翻译指令广播给前台 content 脚本。
 */
browser.commands?.onCommand?.addListener?.((command) => {
  switch (command) {
    case CMD_TOGGLE_TRANSLATE:
      sendTabMsg(MSG_TRANS_TOGGLE);
      break;
    case CMD_TOGGLE_TRANSLATE_ONLY:
      sendTabMsg(MSG_TRANS_TOGGLE_ONLY);
      break;
    case CMD_OPEN_TRANBOX:
      sendTabMsg(MSG_OPEN_TRANBOX);
      break;
    case CMD_TOGGLE_TRANBOX:
      sendTabMsg(MSG_TRANSBOX_TOGGLE);
      break;
    case CMD_TOGGLE_STYLE:
      sendTabMsg(MSG_TRANS_TOGGLE_STYLE);
      break;
    case CMD_OPEN_OPTIONS:
      browser.runtime.openOptionsPage();
      break;
    case CMD_OPEN_SEPARATE_WINDOW:
      if (messageHandlers[MSG_OPEN_SEPARATE_WINDOW]) {
        messageHandlers[MSG_OPEN_SEPARATE_WINDOW]();
      }
      break;
    default:
  }
});

/**
 * 把右鍵選單的指令送到被點擊的分頁（它不一定是目前作用中的分頁）。
 * 拿不到分頁時（tab 缺少或為 tabs.TAB_ID_NONE）才退回作用中的分頁。
 * 分頁裡沒有內容腳本（例如瀏覽器內建頁面）時只記錄，不丟出錯誤。
 * @param {Object} [tab] contextMenus.onClicked 的 tab
 * @param {string} action 指令
 * @param {*} [args] 指令參數
 */
const sendToClickedTab = async (tab, action, args) => {
  const tabId = tab?.id;
  try {
    if (Number.isInteger(tabId) && tabId >= 0) {
      await browser.tabs.sendMessage(tabId, { action, args });
    } else {
      await sendTabMsg(action, args);
    }
  } catch (err) {
    kissLog("context menu message", err);
  }
};

// 右鍵選單項目 → 送給分頁的指令
const CONTEXT_MENU_ACTIONS = {
  [CMD_TOGGLE_TRANSLATE]: MSG_TRANS_TOGGLE,
  [CMD_TOGGLE_TRANSLATE_ONLY]: MSG_TRANS_TOGGLE_ONLY,
  [CMD_TOGGLE_STYLE]: MSG_TRANS_TOGGLE_STYLE,
  [CMD_OPEN_TRANBOX]: MSG_OPEN_TRANBOX,
  [CMD_TOGGLE_TRANBOX]: MSG_TRANSBOX_TOGGLE,
};

/**
 * 监听全局右键菜单的点击项。
 * 觸發時把對應指令轉發給使用者點擊的那個分頁的 Content Script。
 */
browser?.contextMenus?.onClicked?.addListener?.(
  ({ menuItemId, selectionText }, tab) => {
    if (menuItemId === CMD_OPEN_OPTIONS) {
      browser.runtime.openOptionsPage();
      return;
    }
    const action = CONTEXT_MENU_ACTIONS[menuItemId];
    if (!action) {
      return;
    }
    // 只有「翻譯所選文字」需要帶上選取的文字
    const args =
      menuItemId === CMD_OPEN_TRANBOX ? { text: selectionText } : undefined;
    sendToClickedTab(tab, action, args);
  }
);

/**
 * 专门处理 SSE/翻译大模型的流式数据请求通道。
 * 使用 for-await 逐帧读取流式 chunk，通过 port.postMessage 实时推送到前台，避免 onMessage 一次性通信无法传输流数据的限制。
 * @param {Port} port 专属长连接通信端口
 * @param {Object} args 流式请求参数 (包含接口 input, fetch 配置 init 等)
 */
async function handleStreamFetch(port, args) {
  const { input, init, opts } = args;
  const controller = new AbortController();
  let disconnected = false;
  const handleDisconnect = () => {
    disconnected = true;
    // 前台 Port 断开代表调用方已停止消费流，必须同步中止后台 fetch。
    controller.abort();
  };
  port.onDisconnect.addListener(handleDisconnect);

  try {
    for await (const chunk of fetchStreamNative(input, init, {
      httpTimeout: opts.httpTimeout,
      signal: controller.signal,
    })) {
      if (disconnected) break;
      // 实时向发送端传送当前收到的流式增量文本块
      port.postMessage({ type: "delta", data: chunk });
    }
    // 只有 Port 仍连接时才发送完成信号，避免断开后继续 postMessage。
    if (!disconnected) {
      port.postMessage({ type: "done" });
    }
  } catch (error) {
    // 过滤用户主动取消导致的 AbortError，保留真正的上游请求错误。
    if (error.name !== "AbortError") {
      if (!disconnected) {
        port.postMessage({ type: "error", error: error.message });
      }
    }
  } finally {
    port.onDisconnect.removeListener?.(handleDisconnect);
  }
}

/**
 * 监听 runtime.onConnect 连接事件。
 * 筛选流式专属端口名 PORT_STREAM_FETCH，监听 start 开始指令并启动 handleStreamFetch 异步流处理程序。
 */
browser.runtime.onConnect.addListener((port) => {
  if (port.name === PORT_STREAM_FETCH) {
    port.onMessage.addListener((message) => {
      if (message.action === "start") {
        handleStreamFetch(port, message.args);
      }
    });
  }
});
