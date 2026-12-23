import {
  STOKEY_SETTING,
  STOKEY_SETTING_BACKUP_V1_BEFORE_V2,
  STOKEY_SETTING_OLD,
  STOKEY_RULES,
  STOKEY_RULES_OLD,
  STOKEY_WORDS,
  STOKEY_FAB,
  STOKEY_TRANBOX,
  STOKEY_SUBTITLE_POS,
  STOKEY_PANEL,
  STOKEY_SYNC,
  STOKEY_BDAUTH,
  STOKEY_RULESCACHE_PREFIX,
  STOKEY_DISABLED_SUB_RULES,
  DEFAULT_SETTING,
  DEFAULT_RULES,
  INSTALL_DEFAULT_RULES,
  DEFAULT_SYNC,
  BUILTIN_RULES,
  getSettingVersion,
  migrateSettingPromptsToV2,
  SETTINGS_VERSION_V2,
  normalizeTransApis,
} from "../config";
import { isExt, isGm } from "./client";
import { browser } from "./browser";
import { kissLog } from "./log";
import { debounce } from "./utils";
import { runDetached } from "./extContext";
import { getGmMethod } from "./gm";

/**
 * 获取适用于当前环境的 GM (Greasemonkey) 存储引擎方法集合。
 * 返回的对象包含跨环境安全调用的 setValue, getValue, deleteValue 方法。
 * 查找优先级：
 * 1. window.KISS_GM：用于网页沙盒内通过 CustomEvent 与特权层通信的代理对象。
 * 2. 原生 GM Promise API (如 GM.setValue)。
 * 3. 旧版 GM_xxx 同步 API。
 * @returns {{setValue: Function, getValue: Function, deleteValue: Function}} 封装好的存储方法集合
 */
function getGmStorage() {
  return {
    setValue: getGmMethod("setValue", "GM_setValue", [window.KISS_GM]),
    getValue: getGmMethod("getValue", "GM_getValue", [window.KISS_GM]),
    deleteValue: getGmMethod("deleteValue", "GM_deleteValue", [window.KISS_GM]),
  };
}

/**
 * 跨平台存储底层写入操作。
 * 会自动适配 Chrome Extension (browser.storage.local)、Userscript 油猴环境 (GM.setValue)
 * 以及普通网页环境 (localStorage)。
 * @param {string} key 键名
 * @param {*} val 待写入的字符串数据
 */
async function set(key, val) {
  if (isExt) {
    await browser.storage.local.set({ [key]: val });
  } else if (isGm) {
    await getGmStorage().setValue(key, val);
  } else {
    window.localStorage.setItem(key, val);
  }
}

/**
 * 跨平台存储底层读取操作。
 * @param {string} key 键名
 * @returns {Promise<string|null>} 读取到的原始字符串数据
 */
async function get(key) {
  if (isExt) {
    const val = await browser.storage.local.get([key]);
    return val[key];
  } else if (isGm) {
    const val = await getGmStorage().getValue(key);
    return val;
  }
  return window.localStorage.getItem(key);
}

/**
 * 跨平台存储底层删除操作。
 * @param {string} key 键名
 */
async function del(key) {
  if (isExt) {
    await browser.storage.local.remove([key]);
  } else if (isGm) {
    await getGmStorage().deleteValue(key);
  } else {
    window.localStorage.removeItem(key);
  }
}

/**
 * 写入序列化后的对象数据。
 * @param {string} key 键名
 * @param {Object|Array} obj 待存入 of JS 对象或数组
 */
async function setObj(key, obj) {
  await set(key, JSON.stringify(obj));
}

/**
 * 尝试写入默认对象数据。仅在当前键名不存在任何值时才会触发写入。
 * @param {string} key 键名
 * @param {Object|Array} obj 默认值对象
 */
async function trySetObj(key, obj) {
  if (!(await get(key))) {
    await setObj(key, obj);
  }
}

/**
 * 读取并自动反序列化 JSON 字符串为 JS 对象。
 * @param {string} key 键名
 * @returns {Promise<Object|Array|null>} 返回反序列化后的数据，发生解析错误或为空时返回 null
 */
async function getObj(key) {
  const val = await get(key);
  if (val === null || val === undefined) return null;
  try {
    return JSON.parse(val);
  } catch (err) {
    kissLog("parse json in storage err: ", key);
  }
  return null;
}

/**
 * 局部合并并更新已存的对象数据。
 * REVIEW: 该方法采用 ES6 属性展开符进行浅拷贝合并。若原对象含有较深的嵌套子结构，
 * 在调用此方法更新子结构时需要调用者自行处理好深度合并，否则会导致深层字段丢失。
 * @param {string} key 键名
 * @param {Object} obj 待合并的数据切片
 */
async function putObj(key, obj) {
  const cur = (await getObj(key)) ?? {};
  await setObj(key, { ...cur, ...obj });
}

// 同一個鍵的「先讀再寫」排隊執行：同一個 frame 裡很接近的兩次修改（連按兩下、兩個元件各改一項）
// 才不會讀到同一份舊值、後寫的把先寫的蓋掉。不同分頁之間 storage 沒有交易可用，仍是後寫的贏
const updateQueues = new Map();

/**
 * 先讀出儲存裡目前的值，交給 updater 算出新值再寫回（read-modify-write）。
 * 給「手上的資料可能是很久以前讀的」的畫面用（開了很久的分頁裡的翻譯框、網頁上的面板）：
 * 只改要改的欄位，不把整份舊資料寫回去蓋掉別處後來的修改。
 * @param {string} key 键名
 * @param {(current: any) => any} updater 收到目前存的值（沒有或解析失敗時是 null），回傳要存的新值；回傳 undefined 表示不寫入
 * @returns {Promise<{value: any, changed: boolean}>} value 是寫入後（或原本）存的值；內容沒變時不寫入，changed 為 false
 */
function updateObj(key, updater) {
  const run = async () => {
    const cur = await getObj(key);
    const next = updater(cur);
    if (next === undefined || JSON.stringify(next) === JSON.stringify(cur)) {
      return { value: cur, changed: false };
    }
    await setObj(key, next);
    return { value: next, changed: true };
  };

  const task = (updateQueues.get(key) ?? Promise.resolve()).then(run, run);
  updateQueues.set(key, task);
  // 排在最後的那一筆跑完就清掉，不留著上一次的結果
  const cleanup = () => {
    if (updateQueues.get(key) === task) {
      updateQueues.delete(key);
    }
  };
  task.then(cleanup, cleanup);
  return task;
}

/**
 * 对外暴露的底层通用 storage 接口封装
 */
export const storage = {
  get,
  set,
  del,
  setObj,
  trySetObj,
  getObj,
  putObj,
  updateObj,
};

/**
 * 訂閱某個儲存鍵的變動：別的分頁、設定頁、背景頁，或同一頁裡別的程式寫入這個鍵時都會通知。
 * 只有擴充功能有這個事件；油猴腳本與網頁版不訂閱，回傳的取消函式什麼都不做。
 * 擴充功能重新載入或更新後，舊分頁裡的內容腳本呼叫擴充功能 API 可能丟錯，這裡一律接住。
 * @param {string} key 键名
 * @param {(change: {newValue?: string, oldValue?: string}) => void} callback
 *   收到儲存裡的原始值（setObj 寫入的是 JSON 字串）；鍵被刪除時 newValue 是 undefined
 * @returns {() => void} 取消訂閱
 */
export const onStorageKeyChanged = (key, callback) => {
  if (!isExt) {
    return () => {};
  }

  const listener = (changes, areaName) => {
    if (
      areaName !== "local" ||
      !changes ||
      !Object.prototype.hasOwnProperty.call(changes, key)
    ) {
      return;
    }
    try {
      callback({
        newValue: changes[key]?.newValue,
        oldValue: changes[key]?.oldValue,
      });
    } catch (err) {
      kissLog(`storage change handler error for key: ${key}`, err);
    }
  };

  try {
    browser.storage.onChanged.addListener(listener);
  } catch (err) {
    kissLog(`storage change subscribe error for key: ${key}`, err);
    return () => {};
  }

  return () => {
    try {
      browser.storage.onChanged.removeListener(listener);
    } catch (err) {
      // 執行環境已失效（擴充功能重新載入後的舊分頁）：沒有東西可以取消
    }
  };
};

// --- 应用设置 (Settings) 数据存取 ---
export const getSetting = () => getObj(STOKEY_SETTING);
export const getSettingOld = () => getObj(STOKEY_SETTING_OLD);
const writeSettingBackupBeforeV2 = (setting) =>
  setObj(STOKEY_SETTING_BACKUP_V1_BEFORE_V2, setting);
const mergeSettingWithDefault = (setting) => ({
  ...DEFAULT_SETTING,
  ...(setting || {}),
  version: setting?.version ?? DEFAULT_SETTING.version,
});

/**
 * 正規化設定中的翻譯接口列表（補齊舊欄位、遷移已停用模型）。
 * 無變更時回傳原設定物件引用。
 * @param {object} setting 設定物件
 * @returns {object}
 */
const normalizeSettingTransApis = (setting) => {
  const transApis = normalizeTransApis(setting?.transApis);
  return transApis === setting?.transApis ? setting : { ...setting, transApis };
};

/**
 * 將儲存中的已停用模型改寫為替代模型並寫回（擴充功能更新時執行一次）。
 * 執行期讀取另有 getSettingWithDefault 的記憶體內修正兜底，此處負責讓儲存值本身也正確，
 * 使設定頁顯示的是實際使用的模型。
 */
export const migrateStoredTransApis = async () => {
  try {
    const stored = await getSetting();
    if (!stored || !Array.isArray(stored.transApis)) {
      return;
    }
    const next = normalizeSettingTransApis(stored);
    if (next !== stored) {
      await setObj(STOKEY_SETTING, next);
      kissLog("Deprecated translation models migrated.");
    }
  } catch (err) {
    kissLog("Deprecated model migration failed:", err);
  }
};
export const migrateStoredSettingToV2 = async (
  setting,
  backupSetting = setting
) => {
  if (getSettingVersion(setting) >= SETTINGS_VERSION_V2) {
    return setting;
  }

  await writeSettingBackupBeforeV2(backupSetting);
  return migrateSettingPromptsToV2(setting);
};

export const runDataMigration = async () => {
  const rawSetting = await getSetting();
  if (rawSetting && getSettingVersion(rawSetting) < SETTINGS_VERSION_V2) {
    try {
      const nextSetting = await migrateStoredSettingToV2(
        rawSetting,
        rawSetting
      );
      await setObj(STOKEY_SETTING, nextSetting);
      kissLog("Migration to V2 completed.");
    } catch (err) {
      kissLog("Data migration to V2 failed:", err);
    }
  }
  await migrateStoredTransApis();
};

export const getSettingWithDefault = async () => {
  const rawSetting = await getSetting();
  if (!rawSetting) {
    return DEFAULT_SETTING;
  }

  const setting =
    getSettingVersion(rawSetting) < SETTINGS_VERSION_V2
      ? migrateSettingPromptsToV2(rawSetting)
      : rawSetting;

  return normalizeSettingTransApis(mergeSettingWithDefault(setting));
};
export const setSetting = async (val) => setObj(STOKEY_SETTING, val);
export const putSetting = async (obj) => {
  const cur = (await getSetting()) ?? {};
  await setSetting({ ...cur, ...obj });
};

// --- 用户翻译规则 (Rules) 数据存取 ---
export const getRules = () => getObj(STOKEY_RULES);
export const getRulesOld = () => getObj(STOKEY_RULES_OLD);
export const getRulesWithDefault = async () =>
  (await getRules()) || DEFAULT_RULES;
export const setRules = (val) => setObj(STOKEY_RULES, val);

// --- 个人生词本词汇 (Fav Words) 数据存取 ---
export const getWords = () => getObj(STOKEY_WORDS);
export const getWordsWithDefault = async () => (await getWords()) || {};
export const setWords = (val) => setObj(STOKEY_WORDS, val);

// --- 订阅翻译规则 (Subscription Rules Cache) 数据存取 ---
export const getSubRules = (url) => getObj(STOKEY_RULESCACHE_PREFIX + url);
export const getSubRulesWithDefault = async () => (await getSubRules()) || [];
export const delSubRules = (url) => del(STOKEY_RULESCACHE_PREFIX + url);
export const setSubRules = (url, val) =>
  setObj(STOKEY_RULESCACHE_PREFIX + url, val);

/**
 * 获取指定订阅源中被用户手动禁用/屏蔽的匹配规则 (Pattern)。
 * @param {string} url 订阅规则的 URL
 * @returns {Promise<Array<string>>} 禁用的规则模式列表
 */
export const getDisabledSubRules = async (url) => {
  if (!url) return [];
  const raw = await getObj(STOKEY_DISABLED_SUB_RULES);
  if (!raw) return [];
  if (typeof raw === "object") {
    const list = raw[url];
    return Array.isArray(list) ? list : [];
  }
  return [];
};

/**
 * 屏蔽/禁用订阅规则中的特定规则匹配模式。
 * @param {string} url 订阅规则的 URL
 * @param {Array<string>} patterns 屏蔽的规则 pattern 数组
 */
export const setDisabledSubRules = async (url, patterns) => {
  if (!url) return;
  const map = (await getObj(STOKEY_DISABLED_SUB_RULES)) || {};
  const arr = Array.isArray(patterns) ? [...new Set(patterns)] : [];
  if (arr.length === 0) {
    if (map[url]) delete map[url];
  } else {
    map[url] = arr;
  }
  await setObj(STOKEY_DISABLED_SUB_RULES, map);
};

/**
 * 解除指定订阅规则源的所有屏蔽配置。
 * @param {string} url 订阅规则的 URL
 */
export const removeDisabledSubRules = async (url) => {
  if (!url) return;
  const raw = await getObj(STOKEY_DISABLED_SUB_RULES);
  if (!raw || typeof raw !== "object") return;
  if (raw[url]) {
    delete raw[url];
    await setObj(STOKEY_DISABLED_SUB_RULES, raw);
  }
};

// --- 悬浮球 (Fab Button) 位置及偏好存取 ---
export const getFab = () => getObj(STOKEY_FAB);
export const getFabWithDefault = async () => (await getFab()) || {};
export const setFab = (obj) => setObj(STOKEY_FAB, obj);
export const putFab = (obj) => putObj(STOKEY_FAB, obj);

// --- 交互翻译框 (TranBox UI) 位置与大小存取 ---
export const getTranBox = () => getObj(STOKEY_TRANBOX);
// 給的是使用者剛剛動過的：大小 { w, h }、位置 { x, y, vh }，或兩樣都有。沒給的那一樣，存著的不變：
// 同時開著好幾個分頁時，比較早打開的那一頁記著的是舊的，不能拿來蓋掉他後來在別頁調好的。
// 他自己放過的位置（own）也不會被別的分頁蓋掉：那一頁比他放的時候更早打開，框還在預設的地方，
// 在那裡拉左邊、上面時位置會跟著變，一樣只寫大小
export const putTranBox = ({ w, h, ...place }) =>
  updateObj(STOKEY_TRANBOX, (cur) => ({
    ...cur,
    ...(w > 0 && h > 0 && { w, h }),
    ...(cur?.own && !place.own ? null : place),
  }));
// 拖動時一路上會呼叫很多次，停下來 0.3 秒才寫一次；這段時間裡動過的都留著，先拖再拉大小兩樣都存得到。
// 使用者拖動框時會寫，沒有人等結果：擴充功能更新後舊分頁寫不進去時安靜略過（見 runDetached）
let tranBoxChange = null;
const writeTranBoxChange = debounce(() => {
  const change = tranBoxChange;
  tranBoxChange = null;
  runDetached(() => putTranBox(change));
}, 300);
export const debouncePutTranBox = (change) => {
  tranBoxChange = { ...tranBoxChange, ...change };
  writeTranBoxChange();
};

// --- 影片字幕框的位置與大小存取（{ bottomRatio, zoom }：距離播放器底部的高度比例、倍率）---
export const getSubtitlePos = () => getObj(STOKEY_SUBTITLE_POS);
// 位置與大小各自寫自己的那一項，排隊一次寫一件：拖完馬上連按「＋」時才不會讀到舊的，把剛選好的大小蓋回去。
// 舊分頁在擴充功能更新後寫不進去會丟錯；沒存到不影響使用，所以吞掉
export const putSubtitlePos = (obj) =>
  updateObj(STOKEY_SUBTITLE_POS, (cur) => ({ ...cur, ...obj })).catch(() => {});
export const debouncePutSubtitlePos = debounce(putSubtitlePos, 300);

// --- Cocogo 面板的狀態存取（{ moreOptions }：「更多選項」是不是展開的）---
export const getPanelState = () => getObj(STOKEY_PANEL);
export const putPanelState = (obj) => putObj(STOKEY_PANEL, obj);

// --- 云同步元数据 (Sync Settings & Timestamps) 存取 ---
export const getSync = () => getObj(STOKEY_SYNC);
export const getSyncWithDefault = async () => (await getSync()) || DEFAULT_SYNC;
export const putSync = (obj) => putObj(STOKEY_SYNC, obj);
export const putSyncMeta = async (key) => {
  const { syncMeta = {} } = await getSyncWithDefault();
  syncMeta[key] = { ...(syncMeta[key] || {}), updateAt: Date.now() };
  await putSync({ syncMeta });
};
// 节流处理同步时间元数据的更新
export const debounceSyncMeta = debounce(putSyncMeta, 300);

// --- 百度云服务授权 Token 存取 ---
export const getBdauth = () => getObj(STOKEY_BDAUTH);
export const setBdauth = (val) => setObj(STOKEY_BDAUTH, val);

/**
 * 油猴腳本沒有安裝事件，改在第一次執行時補寫新安裝的預設規則。
 * 只有設定與規則都還沒存過（真正的第一次執行）才寫入；已在用、但從沒存過規則的使用者
 * 維持程式內的退路（「無」樣式），不會被默默換成閱讀樣式。
 * @returns {Promise<boolean>} 這次有沒有寫入
 */
export const tryInitFirstRunRules = async () => {
  try {
    if ((await getSetting()) || (await getRules())) {
      return false;
    }
    await setRules(INSTALL_DEFAULT_RULES);
    return true;
  } catch (err) {
    kissLog("init first-run rules", err);
    return false;
  }
};

/**
 * 首次加载或升级时，尝试向本地写入系统默认初始数据。
 * @param {string} uiLang 系统的默认语言设置
 */
export const tryInitDefaultData = async (uiLang) => {
  try {
    await trySetObj(STOKEY_SETTING, { ...DEFAULT_SETTING, uiLang });
    // 新安裝的規則用「閱讀（推薦）」；已存的規則（含每次更新）都不覆蓋
    await trySetObj(STOKEY_RULES, INSTALL_DEFAULT_RULES);
    await trySetObj(STOKEY_SYNC, DEFAULT_SYNC);
    // 先放一份內建規則當基本版訂閱的快取；背景頁隨即同步訂閱時，會被遠端資料整份覆寫。
    // 覆寫後 Cocogo 自己加的規則（COCOGO_ONLY_RULES，如 Kobo）不會消失：
    // 讀取時 withBuiltinRules（libs/subRules.js）會補上遠端沒有的那幾條
    await trySetObj(
      `${STOKEY_RULESCACHE_PREFIX}${process.env.REACT_APP_RULESURL}`,
      BUILTIN_RULES
    );
  } catch (err) {
    kissLog("init default", err);
  }
};
