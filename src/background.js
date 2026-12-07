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
  CLIENT_CHROME,
  CLIENT_EDGE,
  STOKEY_SETTING,
  MSG_SET_LOGLEVEL,
  MSG_CLEAR_CACHES,
  MSG_CACHE_USAGE,
  MSG_OPEN_SEPARATE_WINDOW,
  STOKEY_SEPARATE_WINDOW,
  PORT_STREAM_FETCH,
  MSG_UPDATE_ICON,
  MSG_SHA256,
  MSG_SYNC_RULES,
  MSG_SYNC_DATA,
  MSG_RELAY_TO_FRAMES,
  MSG_TRANS_GETRULE,
  MSG_TRANS_TOP_STATE,
  KV_SETTING_KEY,
  KV_RULES_KEY,
  KV_WORDS_KEY,
  STOKEY_HOUSEKEEPING_AT,
  cacheDaysToSeconds,
} from "./config";
import {
  getSettingWithDefault,
  tryInitDefaultData,
  runDataMigration,
  migrateStoredTransApis,
} from "./libs/storage";
import { trySyncSettingAndRules, trySyncRules, syncData } from "./libs/sync";
import { fetchHandle, fetchStreamNative } from "./libs/fetch";
import {
  tryClearCaches,
  tryGetCacheUsage,
  getHttpCache,
  putHttpCache,
  pruneExpiredHttpCache,
} from "./libs/cache";
import {
  createCacheMaxAgeReader,
  setCacheMaxAgeResolver,
} from "./libs/cacheRetention";
import { sendTabMsg, toBgMessageError, isNoReceiverError } from "./libs/msg";
import { trySyncAllSubRules } from "./libs/subRules";
import { saveRule } from "./libs/rules";
import { getCurTabId } from "./libs/msg";
import { kissLog, logger } from "./libs/log";
import { chromeDetect, chromeTranslate } from "./libs/builtinAI";
import { sha256 } from "./libs/utils";
import { DEFAULT_UI_LANG, mapBrowserLangToUiLang } from "./libs/uiLanguage";
import {
  MAX_NETWORK_RULE_ENTRIES,
  buildOriginRules,
} from "./libs/networkRules";
import { markApiKeyNoticePending } from "./views/Options/apiKeyOnboarding";
import { relayToFrames } from "./libs/frameRelay";
import { pickFrameInheritPatch } from "./libs/ruleSecurity";
import { OPTIONS_API_PATH, buildApiSettingPath } from "./libs/optionsLink";
import { getDomainOptions } from "./libs/url";
import { createYouTubeCaptionHookSync } from "./subtitle/youtubeCaptionHook";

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
let separateWindowIdRestore = null; // 本次 worker 啟動後從 storage.session 讀回視窗 id 的 Promise（只讀一次）

// 獨立視窗 id 存在 storage.session 的鍵名（瀏覽器關閉即清除）
const STOKEY_SEPARATE_WINDOW_ID = `${STOKEY_SEPARATE_WINDOW}_id`;
// 獨立視窗最後的位置也在 storage.session 留一份：視窗移動後 worker 才重啟、接著直接關掉視窗時，
// 記憶體裡的 lastKnownBounds 已歸零，要靠這份才能把位置寫回 storage.local
const STOKEY_SEPARATE_WINDOW_LAST_BOUNDS = `${STOKEY_SEPARATE_WINDOW}_last_bounds`;

const DEFAULT_SEPARATE_WINDOW_BOUNDS = {
  left: 100,
  top: 100,
  width: 400,
  height: 400,
};

/**
 * MV3 的 service worker 閒置後會被關掉，下次事件再重新啟動，模組變數會歸零，
 * 所以獨立視窗的 id 另存一份在 storage.session。
 * 刻意不退回 storage.local：它會跨瀏覽器重啟保留，而視窗 id 重啟後會被重複使用，
 * 舊 id 可能讓快捷鍵聚焦到不相干的視窗。沒有 storage.session 的瀏覽器維持只存在記憶體。
 * @returns {Object|undefined}
 */
const getSessionStorage = () => browser.storage?.session;

async function saveSeparateWindowId(windowId) {
  try {
    await getSessionStorage()?.set({ [STOKEY_SEPARATE_WINDOW_ID]: windowId });
  } catch (err) {
    kissLog("save separate window id", err);
  }
}

/**
 * 更新記憶體裡的獨立視窗位置，並同步一份到 storage.session。
 * storage.session 放在記憶體、不寫磁碟；storage.local 仍只在視窗關閉時寫一次。
 * @param {Object} bounds 視窗的座標與大小
 */
async function rememberSeparateWindowBounds(bounds) {
  lastKnownBounds = bounds;
  try {
    await getSessionStorage()?.set({
      [STOKEY_SEPARATE_WINDOW_LAST_BOUNDS]: bounds,
    });
  } catch (err) {
    kissLog("save separate window bounds", err);
  }
}

async function clearSavedSeparateWindowId() {
  try {
    await getSessionStorage()?.remove([
      STOKEY_SEPARATE_WINDOW_ID,
      STOKEY_SEPARATE_WINDOW_LAST_BOUNDS,
    ]);
  } catch (err) {
    kissLog("clear separate window id", err);
  }
}

async function readSavedSeparateWindow() {
  try {
    const stored = await getSessionStorage()?.get([
      STOKEY_SEPARATE_WINDOW_ID,
      STOKEY_SEPARATE_WINDOW_LAST_BOUNDS,
    ]);
    const windowId = stored?.[STOKEY_SEPARATE_WINDOW_ID];
    const bounds = stored?.[STOKEY_SEPARATE_WINDOW_LAST_BOUNDS];
    return {
      windowId: Number.isInteger(windowId) ? windowId : null,
      bounds: bounds && typeof bounds === "object" ? bounds : null,
    };
  } catch (err) {
    kissLog("restore separate window id", err);
    return { windowId: null, bounds: null };
  }
}

/**
 * 取得目前的獨立視窗 id：worker 重啟後第一次呼叫時從 storage.session 讀回 id 與最後位置，
 * 之後所有寫入都同時更新記憶體，記憶體即為準，不再重複讀取。
 * @returns {Promise<number|null>}
 */
function restoreSeparateWindowId() {
  if (!separateWindowIdRestore) {
    separateWindowIdRestore = readSavedSeparateWindow().then(
      ({ windowId, bounds }) => {
        // 讀取期間若已開了新視窗，以記憶體裡的新 id 與位置為準
        if (separateWindowId === null && windowId !== null) {
          separateWindowId = windowId;
          // 位置只跟著同一個視窗的 id 讀回；沒有 id 的殘留位置（關閉後才寫入的）不使用
          if (lastKnownBounds === null && bounds) {
            lastKnownBounds = bounds;
          }
        }
      }
    );
  }
  return separateWindowIdRestore.then(() => separateWindowId);
}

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
    // worker 重啟後記憶體裡沒有 id，先從 storage.session 讀回
    const existingId = await restoreSeparateWindowId();
    if (existingId !== null) {
      const allWindows = await browser.windows.getAll();
      const existingWin = allWindows.find((w) => w.id === existingId);
      if (existingWin) {
        await browser.windows.update(existingId, { focused: true });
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
    // rememberSeparateWindowBounds 在第一個 await 之前就更新記憶體，與原本同步設定 lastKnownBounds 相同
    await Promise.all([
      rememberSeparateWindowBounds({
        left: win.left,
        top: win.top,
        width: win.width,
        height: win.height,
      }),
      saveSeparateWindowId(win.id),
    ]);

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
      await rememberSeparateWindowBounds({
        left: Math.round(win.left),
        top: Math.round(win.top),
        width: Math.round(win.width),
        height: Math.round(win.height),
      });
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
  const currentId = await restoreSeparateWindowId();
  if (currentId !== null) {
    await updateCacheFromActual(currentId);
  }
});

/**
 * 监听窗口大小及位置移动变化。
 * 此时只实时更新内存中的 lastKnownBounds 缓存，不频繁写入 Storage，防止 Storage API 限频报错。
 * （只另存一份到 storage.session，它在記憶體裡、不寫磁碟；storage.local 仍只在關閉時寫入。）
 * worker 重啟後 lastKnownBounds 是空的，缺少的欄位就留空，不能直接讀它的屬性。
 */
browser.windows?.onBoundsChanged?.addListener?.(async (win) => {
  const currentId = await restoreSeparateWindowId();
  if (currentId !== null && win.id === currentId) {
    // REVIEW: 同样需要警惕在拖拽过程中 win.left / top 偶尔返回 0 的异常，此处可判定 if (win.left !== 0 && win.top !== 0) 再予更新
    await rememberSeparateWindowBounds({
      left: win.left ?? lastKnownBounds?.left,
      top: win.top ?? lastKnownBounds?.top,
      width: win.width ?? lastKnownBounds?.width,
      height: win.height ?? lastKnownBounds?.height,
    });
  }
});

/**
 * 监听窗口关闭事件。
 * 在独立窗口彻底销毁后，才将最终的 lastKnownBounds 写入磁盘（Storage.local）中持久化，
 * 并释放全局引用。该时机设计得非常好，能极大节约 IO 开销。
 */
browser.windows?.onRemoved?.addListener?.(async (windowId) => {
  if (windowId === (await restoreSeparateWindowId())) {
    if (lastKnownBounds) {
      await persistSeparateWindowBounds(lastKnownBounds);
    }

    separateWindowId = null;
    lastKnownBounds = null;
    await clearSavedSeparateWindowId();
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
 * @param {string} listName 設定欄位名稱（orilist）
 * @param {{invalid: string[], overflow: string[]}} result buildOriginRules 的結果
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
 * 依「停用 Origin 名單」重建 declarativeNetRequest 動態規則，並清掉舊版「停用 CSP 名單」留下的規則。
 *
 * 🔒 「停用 CSP 名單」2026-12 拿掉：移除網站的 CSP 回應標頭等於拿掉網站自己防範惡意程式碼的保護，
 *    原本是為了讓網站規則注入 JS，而規則的程式碼已經不會執行。設定裡留著的名單一律不套用，
 *    舊版依名單加上的規則每次都清掉（安裝、更新、啟動與設定頁變更都會跑到這裡）。
 * 🔒 Origin 名單會被轉成瀏覽器層級的網路規則（改寫 XHR 的 Origin），而 urlFilter 沒有錨點時是子字串比對。
 *    每個項目都要先通過 libs/networkRules.js 的驗證，轉成只比對該網站的條件；格式不符的項目略過並記錄。
 *
 * @param {Object} [params]
 * @param {Array<string>|string} [params.orilist] 需改寫 Origin 請求標頭的網址名單；undefined 表示不變
 *   （舊版還會傳 csplist，一律忽略）
 */
async function updateCspRules({ orilist } = {}) {
  try {
    const oldRules = await browser.declarativeNetRequest.getDynamicRules();
    const rulesToAdd = [];
    const idsToRemove = oldRules
      .filter(
        (rule) => rule.id >= CSP_RULE_START_ID && rule.id < ORI_RULE_START_ID
      )
      .map((rule) => rule.id);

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
    // 由 catch 記錄即可，基本功能不受影響。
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
 * YouTube 字幕攔截器照設定在網頁一開始就裝上（見 subtitle/youtubeCaptionHook.js）。
 * 只有 Chrome／Edge 版：Firefox、Thunderbird 照舊由內容腳本注入。
 */
const syncYouTubeCaptionHook = createYouTubeCaptionHookSync({
  scripting: [CLIENT_CHROME, CLIENT_EDGE].includes(process.env.REACT_APP_CLIENT)
    ? browser.scripting
    : null,
  getSetting: getSettingWithDefault,
  onError: (err) => kissLog("sync youtube caption hook", err),
});

// 設定一改（設定頁、Popup、同步或匯入設定）就重新對一次：關掉字幕翻譯、刪掉字幕用的服務、
// 把 YouTube 加進黑名單之後，下一次打開 YouTube 就不再提早裝上攔截器
browser.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName === "local" && changes?.[STOKEY_SETTING]) {
    syncYouTubeCaptionHook();
  }
});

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
 * 全新安裝時打開一次設定頁：載入未封裝項目後擴充功能藏在拼圖選單裡，
 * 「還沒有設定 AI 翻譯服務」的提示只在設定頁顯示，不打開就看不到。
 * 打不開時只記錄，不影響後面的右鍵選單、網路規則與訂閱同步設定。
 */
async function openOnboardingPage() {
  try {
    await browser.runtime.openOptionsPage();
  } catch (err) {
    kissLog("open onboarding page", err);
  }
}

/**
 * 监听扩展安装/升级事件 (onInstalled)。
 * 此时触发数据库默认初始化、右键菜单生成、CSP 网络过滤器注册、以及拉取网络订阅规则。
 */
browser.runtime.onInstalled.addListener(async (details) => {
  // 這裡會清快取、同步訂閱規則：這次 worker 啟動不必再跑每日整理（見 runDailyHousekeeping）
  claimHousekeeping();
  const uiLang = await getUiLanguage();
  await tryInitDefaultData(uiLang);
  if (details?.reason === "install") {
    // 只有全新安裝才在設定頁提示填 API 金鑰；更新版本的既有使用者不打擾
    await markApiKeyNoticePending();
    // 提示狀態寫好後才打開設定頁；重新載入未封裝項目屬於 update，不會再打開
    await openOnboardingPage();
  }
  if (details?.reason === "update") {
    await runDataMigration();
    // 舊版寫的快取沒有寫入時間，一律當成過期清掉（見 libs/cache.js）
    pruneExpiredHttpCache();
  }

  // 在 Thunderbird 场景下注册特定的邮件脚本
  if (process.env.REACT_APP_CLIENT === CLIENT_THUNDERBIRD) {
    registerMsgDisplayScript();
  }

  const { contextMenuType, orilist, subrulesList } =
    await getSettingWithDefault();

  addContextMenus(contextMenuType);
  updateCspRules({ orilist });
  trySyncAllSubRules({ subrulesList });
  // 新安裝的預設設定、舊版升級搬過的設定都寫好了：照設定重新登記（換掉舊版留下的登記）
  syncYouTubeCaptionHook({ reset: true });
});

/**
 * 监听浏览器/扩展启动事件 (onStartup)。
 * 此时从本地恢复日志级别、清空不需要的翻译长缓存、重建右键菜单，并与云端同步设置、本地规则与订阅规则。
 */
browser.runtime.onStartup.addListener(async () => {
  // 下面就會清快取、同步訂閱規則：這次 worker 啟動不必再跑每日整理（見 runDailyHousekeeping）
  claimHousekeeping();
  const { clearCache, contextMenuType, subrulesList, orilist, logLevel } =
    await getSettingWithDefault();

  logger.setLevel(logLevel);

  // 模型的停用日可能落在兩次擴充更新之間，啟動時也把已停用的模型寫回替代模型
  migrateStoredTransApis();

  if (clearCache) {
    tryClearCaches();
  } else {
    // 快取放滿設定頁選的保留時間（預設 7 天）就清掉；讀到過期的也會當場刪，見 libs/cache.js
    pruneExpiredHttpCache();
  }

  if (process.env.REACT_APP_CLIENT === CLIENT_THUNDERBIRD) {
    registerMsgDisplayScript();
  }

  // REVIEW: 针对“Firefox 重启后菜单消失”的系统 Bug，此处在启动时必须重新添加一次 addContextMenus
  addContextMenus(contextMenuType);

  updateCspRules({ orilist });
  trySyncSettingAndRules();
  trySyncAllSubRules({ subrulesList });
  syncYouTubeCaptionHook();
});

/**
 * 每次 service worker 啟動都套用設定裡的日誌等級。
 * onStartup 只在瀏覽器啟動時觸發；MV3 的 worker 閒置被關掉、再被事件喚醒時不會觸發，
 * 不補這一步的話，第一次閒置之後背景頁就回到預設的 INFO，DEBUG 記錄時有時無。
 */
async function restoreLogLevel() {
  try {
    const { logLevel } = (await getSettingWithDefault()) || {};
    if (logLevel !== undefined) {
      logger.setLevel(logLevel);
    }
  } catch (err) {
    kissLog("restore log level", err);
  }
}

restoreLogLevel();

// 翻譯快取保留多久照設定頁選的天數（7／30／90，預設 7）。每次 service worker 啟動都登記一次；
// 真正讀設定是第一次查到快取或清理過期快取的時候，之後最多每分鐘重讀一次（見 libs/cacheRetention.js）
setCacheMaxAgeResolver(
  createCacheMaxAgeReader(async () =>
    cacheDaysToSeconds((await getSettingWithDefault())?.cacheDays)
  )
);

// 每日整理：瀏覽器幾個星期都不關時，過期的翻譯快取、訂閱的網站規則以前要等下次重新開啟瀏覽器才處理
// （onStartup 只在瀏覽器啟動時觸發，worker 被喚醒時不會，同上面的 restoreLogLevel）。
// 所以每次 worker 啟動都排一次檢查，距離上次整理滿一天才做；不需要 alarms 權限
const HOUSEKEEPING_INTERVAL = 24 * 60 * 60 * 1000;
// worker 多半是為了查快取、送翻譯才被喚醒：晚幾秒再整理，不和那個請求搶
const HOUSEKEEPING_DELAY = 5000;
// 這次 worker 啟動已經整理過或正在整理：瀏覽器啟動、安裝與更新的事件自己會整理，延後的檢查就不再跑，
// 訂閱規則才不會在同一次啟動下載兩遍（訂閱自己的一天限制是先讀再寫，同時進來會一起通過）
let housekeepingClaimed = false;

const writeHousekeepingAt = (now) =>
  browser.storage.local.set({ [STOKEY_HOUSEKEEPING_AT]: now });

/**
 * 瀏覽器啟動、擴充功能安裝或更新的事件自己會清快取、同步訂閱：記下來，延後的每日整理這次就不跑，
 * 下一次從現在起算一天。時間寫不進去只記錄，不影響事件本身的工作。
 */
function claimHousekeeping() {
  housekeepingClaimed = true;
  try {
    Promise.resolve(writeHousekeepingAt(Date.now())).catch((err) =>
      kissLog("housekeeping time", err)
    );
  } catch (err) {
    kissLog("housekeeping time", err);
  }
}

/**
 * 每日整理，一天最多一次：清掉過期的翻譯快取（保留天數照設定頁選的，見 libs/cacheRetention.js；
 * 選了關閉瀏覽器時清除快取就跳過）、把已停用的模型改寫成替代模型、更新訂閱的網站規則
 * （網址和瀏覽器啟動時一樣，訂閱另有自己的一天限制）。每一步失敗都不影響下一步。
 * 還不到整理的時間時只交給訂閱自己的限制檢查一次（全部失敗後約一小時就到期）。
 * 開始前先寫下這次的時間：整理到一半 worker 被關掉，下次被喚醒時不會又從頭來一次。
 * @returns {Promise<boolean>} 這次有沒有整理
 */
async function runDailyHousekeeping() {
  if (housekeepingClaimed) return false;
  housekeepingClaimed = true;

  const now = Date.now();
  let due;
  try {
    const stored = await browser.storage.local.get(STOKEY_HOUSEKEEPING_AT);
    const last = Number(stored?.[STOKEY_HOUSEKEEPING_AT]) || 0;
    // 時鐘被調回去（上次的時間在未來）也算到期，不然要等到那個時間之後才會再整理
    due = !(last > 0 && last <= now && now - last < HOUSEKEEPING_INTERVAL);
    if (due) {
      await writeHousekeepingAt(now);
    }
  } catch (err) {
    // 讀寫不到上次的時間就不整理，否則每次被喚醒都會整理一次
    kissLog("daily housekeeping", err);
    return false;
  }

  let setting;
  try {
    setting = (await getSettingWithDefault()) || {};
  } catch (err) {
    kissLog("daily housekeeping", err);
    return false;
  }
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (err) {
      kissLog(`daily housekeeping: ${name}`, err);
    }
  };
  if (!due) {
    // 還不到整理的時間，訂閱規則仍交給它自己的時間限制判斷：平常一天一次，
    // 上次每個訂閱源都失敗（例如開瀏覽器時剛好沒網路）就大約一小時後再試，不必等到隔天
    await step("sync subscribed rules", () =>
      trySyncAllSubRules({ subrulesList: setting.subrulesList })
    );
    return false;
  }
  if (!setting.clearCache) {
    await step("prune cache", () => pruneExpiredHttpCache());
  }
  await step("migrate models", () => migrateStoredTransApis());
  await step("sync subscribed rules", () =>
    trySyncAllSubRules({ subrulesList: setting.subrulesList })
  );
  return true;
}

setTimeout(runDailyHousekeeping, HOUSEKEEPING_DELAY);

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

/**
 * 發送端是否為頂層 frame（frameId 0）。沒有 frameId 的發送端（例如舊瀏覽器）視為頂層。
 * 注意：Chrome 預先轉譯（prerender）頁面的主 frame 不是 0（見 libs/frameRelay.js）。
 * @param {Object} [sender] runtime.onMessage 的 sender
 * @returns {boolean}
 */
const isTopFrameSender = (sender) =>
  !Number.isInteger(sender?.frameId) || sender.frameId === 0;

/**
 * 發送端是否為分頁目前顯示的主 frame（只用來決定要不要改圖示）。
 * 預先轉譯（網址列預測、搜尋結果的 speculation rules）的頁面啟用後，主 frame 的 frameId 仍不是 0，
 * 所以 frameId 不是 0 時，發送端網址與分頁網址相同也算主 frame。
 * 章節 iframe（about:srcdoc、about:blank、blob:）與跨源嵌入的網址都與分頁不同，不會被誤認；
 * 尚未啟用的預先轉譯頁面，分頁網址還是目前顯示的頁面，也不會改到圖示。
 * @param {Object} [sender] runtime.onMessage 的 sender
 * @returns {boolean}
 */
const isTabMainFrameSender = (sender) => {
  if (isTopFrameSender(sender)) {
    return true;
  }
  const url = sender?.url;
  return typeof url === "string" && url !== "" && url === sender?.tab?.url;
};

/**
 * 依頂層 frame 的翻譯開關更新分頁圖示。
 * 每個 frame 的翻譯器開關時都會送 MSG_UPDATE_ICON，但圖示代表整個分頁；
 * 子 frame（例如 Kobo 閱讀器的章節 iframe）各自開關時不改圖示，圖示才不會顯示某個 iframe 的狀態。
 * @param {boolean} isActive
 * @param {Object} [sender] runtime.onMessage 的 sender
 */
const updateIconForSender = (isActive, sender) => {
  if (!isTabMainFrameSender(sender)) {
    return undefined;
  }
  return updateIcon(isActive, sender?.tab?.id);
};

/**
 * 子 frame 啟動時問同分頁頂層 frame（frameId 0）目前是否在翻譯（見 libs/frameState.js）。
 *
 * 只接受分頁裡子 frame 的內容腳本送來的請求：頂層 frame 不必問自己，沒有分頁的擴充功能頁面也不適用。
 * 請頂層 frame 只回兩個開關（args.stateOnly，見 translatorManager.js），每個 iframe 啟動才不必傳整份設定。
 * 讀者啟動後在分頁裡改過的規則欄位（Popup 換了翻譯服務、語言、譯文樣式等）頂層另外放在 reply.patch，
 * 一起轉給新的子 frame，翻到新的一章才不會又變回儲存的設定。
 * 🔒 不認得 stateOnly 的回覆仍會帶上整份設定（含 API 金鑰），所以這裡照樣只取出
 *    rule.transOpen 與 rule.transOnly（僅顯示譯文），兩者都必須剛好是字串 "true" 或 "false"，
 *    transOnly 不合格就不帶；patch 只從專用的 reply.patch 讀（完整回覆沒有這個欄位），
 *    再過一次白名單（pickFrameInheritPatch：只有本來就會廣播給每個 frame 的執行期欄位，值的型別正確、
 *    字串不超過 200 字），驗完是空的就不帶。回傳 {transOpen, transOnly?, patch?}。
 *    reply.rule 與設定的其他欄位絕不轉給子 frame（可能是任何網站嵌入的跨源 iframe）。
 * 問不到（頂層沒有接收端、尚未啟動、預先轉譯頁面等）或格式不符時記錄並回傳 null，子 frame 沿用自己的規則。
 * 預先轉譯中（documentLifecycle 為 "prerender"）的頁面與目前顯示的頁面同一個分頁，
 * frame 0 是目前顯示的那一頁，不是它自己的頂層，所以不問、直接回傳 null。
 * @param {Object} [sender] runtime.onMessage 的 sender
 * @returns {Promise<{transOpen: "true"|"false", transOnly?: "true"|"false", patch?: Object}|null>}
 */
const queryTopFrameStateForSender = async (sender) => {
  const tabId = sender?.tab?.id;
  if (!Number.isInteger(tabId) || tabId < 0 || isTopFrameSender(sender)) {
    return null;
  }
  if (sender.documentLifecycle === "prerender") {
    return null;
  }
  try {
    const reply = await browser.tabs.sendMessage(
      tabId,
      { action: MSG_TRANS_GETRULE, args: { stateOnly: true } },
      { frameId: 0 }
    );
    const isRuleFlag = (value) => value === "true" || value === "false";
    const transOpen = reply?.rule?.transOpen;
    if (!isRuleFlag(transOpen)) {
      return null;
    }
    // 🔒 逐欄挑出、重新組物件，不展開 reply.rule：只有驗證過的兩個字串與白名單裡的規則欄位會送出去
    const state = { transOpen };
    const transOnly = reply.rule.transOnly;
    if (isRuleFlag(transOnly)) {
      state.transOnly = transOnly;
    }
    const patch = pickFrameInheritPatch(reply.patch);
    if (Object.keys(patch).length > 0) {
      state.patch = patch;
    }
    return state;
  } catch (err) {
    kissLog("query top frame state", err);
    return null;
  }
};

/**
 * 網頁面板的「儲存本站規則」與「一律翻譯這個網站」：代內容腳本把修改存成個人規則並同步。
 *
 * 🔒 面板掛在網頁裡，訊息內容不能全信：
 * - 頁面網址用瀏覽器給的 sender.tab.url，不收訊息裡帶的網址；沿用的基準也由 saveRule 自己從儲存算。
 * - 網域必須是這個網址在面板「網域」選單裡本來就有的選項，網頁不能藉面板把規則存到別的網站或 *。
 * - 欄位只收面板改得到的那幾個（saveRule 裡的 pickSiteRuleValues），選擇器、樣式、腳本都存不進來。
 * @param {{pattern?: string, values?: Object, inPlace?: boolean}} [args]
 * @param {Object} [sender] runtime.onMessage 的 sender
 * @returns {Promise<{pattern: string, removed: boolean}>}
 */
const saveRuleForSender = async ({ pattern, values, inPlace } = {}, sender) => {
  const href = sender?.tab?.url;
  if (
    typeof href !== "string" ||
    typeof pattern !== "string" ||
    !getDomainOptions(href).includes(pattern)
  ) {
    throw new Error("save rule: pattern does not belong to the sender tab");
  }
  return saveRule(
    { href, pattern, values, inPlace: inPlace === true },
    trySyncRules
  );
};

// 后台消息指令与对应处理器映射表
// 設定頁可以直接打開的分頁（hash 路由）。🔒 只接受這份清單裡的路徑：
// 網頁內的 Cocogo 面板也會送這個訊息，不能讓它開任意網址
const OPTIONS_PAGE_PATHS = Object.freeze([OPTIONS_API_PATH]);

/**
 * 打開設定頁；指定了清單裡的分頁（例如 API 設定）就直接開那一頁。
 * API 設定可以再指定先選哪個服務（apiSlug，格式不合就忽略，見 libs/optionsLink）。
 * @param {{path?: string, apiSlug?: string}} [args]
 */
function openOptionsPage(args) {
  const path = args?.path;
  if (OPTIONS_PAGE_PATHS.includes(path)) {
    const hash =
      path === OPTIONS_API_PATH ? buildApiSettingPath(args?.apiSlug) : path;
    return browser.tabs.create({
      url: browser.runtime.getURL(`options.html#${hash}`),
    });
  }
  return browser.runtime.openOptionsPage();
}

const messageHandlers = {
  // 跨域请求代理。逾時（TimeoutError）這類 DOMException 換成同名的 Error 再交回前台，
  // 前台才認得出是逾時（見 libs/msg.js 的 toBgMessageError）
  [MSG_FETCH]: async (args) => {
    try {
      return await fetchHandle(args);
    } catch (err) {
      throw toBgMessageError(err);
    }
  },
  [MSG_GET_HTTPCACHE]: (args) => getHttpCache(args), // 读取翻译 HTTP 缓存
  // 存入翻譯 HTTP 快取。🔒 manifest 沒有設定 incognito（spanning 模式）時，無痕分頁與一般分頁
  // 共用同一個背景頁與 CacheStorage；快取鍵含整段原文，寫入會把無痕視窗讀過的內容留在一般設定檔的磁碟上。
  // 讀取不擋：只會讀到一般設定檔本來就有的資料。
  [MSG_PUT_HTTPCACHE]: (args, sender) =>
    sender?.tab?.incognito ? false : putHttpCache(args),
  [MSG_SHA256]: ({ text = "", salt = "" } = {}) => sha256(text, salt), // 代算缓存签名
  [MSG_OPEN_OPTIONS]: (args) => openOptionsPage(args), // 打开设置选项页（可指定 API 設定等分頁）
  [MSG_SAVE_RULE]: (args, sender) => saveRuleForSender(args, sender), // 写入/保存规则，並由背景頁直接同步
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
  [MSG_CACHE_USAGE]: () => tryGetCacheUsage(), // 設定頁顯示快取筆數與大約用量；只回傳數字，不含內容
  [MSG_OPEN_SEPARATE_WINDOW]: () => openSeparateWindowWithSavedBounds(), // 打开独立翻译小窗口
  [MSG_UPDATE_ICON]: (args, sender) => updateIconForSender(args, sender), // 依頂層 frame 變更分頁的擴充功能圖示
  // 🔒 頂層 frame 的指令廣播給同分頁所有 frame；只收分頁內容腳本送來、可轉發的動作（見 libs/frameRelay.js）
  [MSG_RELAY_TO_FRAMES]: (args, sender) =>
    relayToFrames(args, sender, sendToAllFramesOfTab),
  // 🔒 子 frame 問頂層 frame 目前的翻譯開關；只回傳 {transOpen, transOnly?}，不轉發設定
  [MSG_TRANS_TOP_STATE]: (_args, sender) => queryTopFrameStateForSender(sender),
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
      openTranboxInActiveTab();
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
 * 沒帶文字的「打開翻譯框」（快速鍵 Alt+S、右鍵選單沒有選取文字時）：整個分頁只開一個框。
 *
 * 1. 先送給分頁裡所有 frame，由各 frame 自己判斷（libs/tranboxRouting.js）：有選取文字、
 *    或自己的框開著的 frame 才動作並回覆 { handled: true }，其餘 frame 不回覆。
 *    以前每個 frame 都照做，Kobo 閱讀器的外殼與每個章節 iframe、網頁裡的內嵌框架各開一個空白框。
 * 2. 沒有 frame 接手（例如焦點在跨源 iframe 裡、裡面沒有選字）才請頂層 frame 開空白框。
 *    頂層沒有接收端時（預先轉譯頁面的主 frame 不是 0，見 libs/frameRelay.js）改成廣播，
 *    force 只有頂層 frame 會理會。
 * @param {number} tabId
 */
const openTranboxInTab = async (tabId) => {
  const reply = await browser.tabs.sendMessage(tabId, {
    action: MSG_OPEN_TRANBOX,
  });
  if (reply?.handled === true) {
    return;
  }

  const message = { action: MSG_OPEN_TRANBOX, args: { force: true } };
  try {
    await browser.tabs.sendMessage(tabId, message, { frameId: 0 });
  } catch (err) {
    if (!isNoReceiverError(err)) {
      throw err;
    }
    await browser.tabs.sendMessage(tabId, message);
  }
};

/**
 * 快速鍵 Alt+S：在目前作用中的分頁打開翻譯框。
 * 分頁裡沒有內容腳本（例如瀏覽器內建頁面）時不算錯誤，其他錯誤只記錄。
 */
const openTranboxInActiveTab = async () => {
  try {
    const tabId = await getCurTabId();
    if (Number.isInteger(tabId) && tabId >= 0) {
      await openTranboxInTab(tabId);
    }
  } catch (err) {
    if (!isNoReceiverError(err)) {
      kissLog("open tranbox", err);
    }
  }
};

/**
 * 右鍵選單「翻譯所選文字」：只送給按右鍵的那個 frame（選取的文字本來就在它裡面）。
 * 以前送給分頁裡所有 frame：每個 frame 各開一個翻譯框、各送一次翻譯請求，
 * 選取的文字也被放進不相干的內嵌框架（廣告、留言外掛）裡。
 * 那個 frame 沒有內容腳本、沒有接手（劃詞翻譯框沒啟用），或不知道是哪個 frame 時，
 * 改送給頂層 frame（frameId 0），不再送給所有 frame；按右鍵的就是頂層而它沒接手時到此為止。
 * 頂層沒有接收端時（預先轉譯頁面的主 frame 不是 0，見 libs/frameRelay.js）才廣播，
 * 並標上 topOnly：只有頂層 frame 會理會（hooks/useTranboxShortcuts.js），內嵌框架拿到也不開。
 * 沒有選取文字時和快速鍵一樣處理。
 * @param {number} tabId
 * @param {string} [text] 選取的文字
 * @param {number} [frameId] contextMenus.onClicked 的 frameId
 */
const openTranboxFromMenu = async (tabId, text, frameId) => {
  if (typeof text !== "string" || !text.trim()) {
    await openTranboxInTab(tabId);
    return;
  }

  const message = { action: MSG_OPEN_TRANBOX, args: { text } };
  const hasFrameId = Number.isInteger(frameId) && frameId >= 0;
  if (hasFrameId) {
    let noReceiver = false;
    try {
      const reply = await browser.tabs.sendMessage(tabId, message, { frameId });
      if (reply?.handled === true) {
        return;
      }
    } catch (err) {
      if (!isNoReceiverError(err)) {
        throw err;
      }
      noReceiver = true;
    }
    // 按右鍵的就是頂層 frame：它收到了卻沒接手（劃詞翻譯框沒啟用），不再轉給別的 frame
    if (frameId === 0 && !noReceiver) {
      return;
    }
  }

  if (!hasFrameId || frameId !== 0) {
    try {
      // 頂層收到就算數：沒接手表示它的劃詞翻譯框沒啟用，同樣到此為止
      await browser.tabs.sendMessage(tabId, message, { frameId: 0 });
      return;
    } catch (err) {
      if (!isNoReceiverError(err)) {
        throw err;
      }
    }
  }
  await browser.tabs.sendMessage(tabId, {
    action: MSG_OPEN_TRANBOX,
    args: { text, topOnly: true },
  });
};

/**
 * 把右鍵選單的指令送到被點擊的分頁（它不一定是目前作用中的分頁）。
 * 拿不到分頁時（tab 缺少或為 tabs.TAB_ID_NONE）才退回作用中的分頁。
 * 分頁裡沒有內容腳本（例如瀏覽器內建頁面）時只記錄，不丟出錯誤。
 * 「翻譯所選文字」只送給按右鍵的那個 frame（見 openTranboxFromMenu）；
 * 其餘開關類的指令照舊送給所有 frame。
 * @param {Object} [tab] contextMenus.onClicked 的 tab
 * @param {string} action 指令
 * @param {*} [args] 指令參數
 * @param {number} [frameId] 按右鍵的 frame
 */
const sendToClickedTab = async (tab, action, args, frameId) => {
  const tabId = tab?.id;
  try {
    if (Number.isInteger(tabId) && tabId >= 0) {
      if (action === MSG_OPEN_TRANBOX) {
        await openTranboxFromMenu(tabId, args?.text, frameId);
      } else {
        await browser.tabs.sendMessage(tabId, { action, args });
      }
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
  ({ menuItemId, selectionText, frameId }, tab) => {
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
    sendToClickedTab(tab, action, args, frameId);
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
        // name 一起帶過去：前台要靠它認出閒置逾時（TimeoutError），才不會再用一般請求重送一次
        port.postMessage({
          type: "error",
          error: error.message,
          name: error.name,
        });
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
