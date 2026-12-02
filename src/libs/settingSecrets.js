/**
 * @file settingSecrets.js
 * @description 設定檔匯出／匯入時的機密欄位處理（純函式）。
 *
 * 匯出的設定檔常被存到雲端硬碟、傳給別人或附在問題回報裡，所以預設不含任何機密：
 * - 每個翻譯服務的 key、customHeader、customBody（與 libs/ruleSecurity.js 的
 *   API_SECRET_KEYS 同一份清單，自訂標頭與請求內容常被用來放權杖）
 * - 舊版設定殘留在頂層的同步憑證（見 SETTING_SECRET_KEYS）
 * 使用者明確要求時才輸出明文。
 *
 * 匯入的設定檔來源不可信（可能是別人傳來的），處理分兩步（見 prepareSettingImport）：
 * 1. Hook：reqHook / resHook 以前會被 Sval 執行，能讀到請求標頭裡的金鑰、改寫請求網址。
 *    2026-12 拿掉 Sval 後已不會執行，這裡仍照樣處理（多一層保險）。
 *    與使用者目前的 Hook、內建預設都不同的，一律換回使用者自己的值（比照匯入規則剝除腳本）。
 * 2. 金鑰：不含金鑰的檔案匯入後，只有「連線去向」與目前完全相同的接口（類型、請求網址、
 *    模型列表網址、Hook 都一樣）才補回使用者目前的金鑰。否則別人的檔案只要沿用公開的
 *    apiSlug、把網址改成自己的，就能在下一次翻譯時拿到使用者的金鑰。
 *
 * 3. 樣式：譯文自訂樣式、懸停氣泡與字幕的 CSS 會插進使用者造訪的網頁，與目前不同的值
 *    一律清理成不能載入外部資源（見 libs/cssSanitize.js），使用者自己原本的值原樣保留。
 *
 * 另外，會改變網路行為、遠端內容或資料去向的設定（見 NETWORK_SETTING_KEYS）與目前不同時，
 * 由呼叫端列出來請使用者確認（findNetworkSettingChanges）；不確認就保留目前的值
 * （keepCurrentNetworkSettings），其他設定照常匯入。
 */
import { DEFAULT_API_LIST, fillDefaultApiModelListUrl } from "../config/api";
import {
  DEFAULT_MOUSE_HOVER_SETTING,
  DEFAULT_ORILIST,
  DEFAULT_SUBRULES_LIST,
  DEFAULT_SUBTITLE_SETTING,
} from "../config/setting";
import { DEFAULT_CUSTOM_STYLES } from "../config/styles";
import { API_SECRET_KEYS, redactApiSetting } from "./ruleSecurity";
import { parseNetworkRuleList, toNetworkRuleTarget } from "./networkRules";
import { sanitizeImportedStyleCode, sanitizeRemoteCss } from "./cssSanitize";

// 舊版（v1）設定曾把同步憑證存在設定物件頂層（同步設定後來才移到獨立的儲存鍵），
// 升級時是淺層合併，這些欄位可能仍殘留在使用者的設定中。
export const SETTING_SECRET_KEYS = Object.freeze(["syncKey", "syncEncryptKey"]);

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isFilled = (value) => typeof value === "string" && value.trim() !== "";

// 接口的 Hook 欄位（以前會被 Sval 執行，2026-12 起不再執行，匯入時仍照樣處理）
const API_HOOK_KEYS = Object.freeze(["reqHook", "resHook"]);

const textOf = (value) => (typeof value === "string" ? value.trim() : "");

// 解析得了的網址比對正規化後的 href（大小寫、預設連接埠等寫法不同仍視為同一個），否則比對原字串
const normalizeUrl = (value) => {
  const text = textOf(value);
  if (!text) return "";
  try {
    return new URL(text).href;
  } catch {
    return text;
  }
};

const apisOf = (setting) =>
  Array.isArray(setting?.transApis) ? setting.transApis : [];

// apiSlug → 使用者目前的接口；同一個 apiSlug 出現多次時以第一個為準
const indexApisBySlug = (setting) => {
  const bySlug = new Map();
  apisOf(setting).forEach((api) => {
    if (isPlainObject(api) && api.apiSlug && !bySlug.has(api.apiSlug)) {
      bySlug.set(api.apiSlug, api);
    }
  });
  return bySlug;
};

const defaultApiOf = (apiType) =>
  DEFAULT_API_LIST.find((api) => api.apiType === apiType);

/**
 * 產生去除機密的設定副本（不改動原物件）。
 * @param {object} setting
 * @returns {object}
 */
export function redactSettingSecrets(setting) {
  const rest = Object.fromEntries(
    Object.entries(setting || {}).filter(
      ([key]) => !SETTING_SECRET_KEYS.includes(key)
    )
  );
  if (!Array.isArray(rest.transApis)) {
    return rest;
  }
  return { ...rest, transApis: rest.transApis.map(redactApiSetting) };
}

/**
 * 將設定序列化為匯出檔內容。
 * @param {object} setting
 * @param {{includeSecrets?: boolean}} [options] includeSecrets 為 true 才輸出明文機密
 * @returns {string}
 */
export function serializeSettingForExport(
  setting,
  { includeSecrets = false } = {}
) {
  const data = includeSecrets ? setting : redactSettingSecrets(setting);
  return JSON.stringify(data, null, 2);
}

// 會改變網路行為、遠端內容或資料去向的設定：
// - orilist：背景頁轉成瀏覽器層級的 DNR 規則（改寫 Origin）。「停用 CSP 名單」csplist 2026-12 拿掉，
//   匯入檔裡的值直接丟掉（見 OBSOLETE_SETTING_KEYS）
// - subrulesList：從哪些網址下載訂閱規則
// - transApis：翻譯內容與金鑰送往哪裡（只看類型、請求網址與模型列表網址）
// - customStyles：插進每個翻譯網頁的譯文樣式（整段 CSS，經過清理仍能改變整個網頁的外觀）
// 同步設定存在另外的儲存鍵，不在設定檔裡；頂層殘留的舊同步憑證見 SETTING_SECRET_KEYS。
export const NETWORK_SETTING_KEYS = Object.freeze([
  "orilist",
  "subrulesList",
  "transApis",
  "customStyles",
]);

// 舊版設定可能沒有這些欄位，比照設定頁以預設值為準
const NETWORK_LIST_DEFAULTS = Object.freeze({
  orilist: DEFAULT_ORILIST.join(",\n"),
});

// 已經拿掉的設定：匯入檔帶來的值一律丟掉，不存進設定
// - csplist：「停用 CSP 名單」，會移除網站的 CSP 回應標頭（2026-12 拿掉，見 background.js 的 updateCspRules）
export const OBSOLETE_SETTING_KEYS = Object.freeze(["csplist"]);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const isSubscription = (item) =>
  isPlainObject(item) && typeof item.url === "string";

const isCustomStyle = (item) =>
  isPlainObject(item) &&
  typeof item.styleSlug === "string" &&
  (item.styleCode === undefined || typeof item.styleCode === "string");

// 網路設定陣列中每一項的格式
const NETWORK_ITEM_VALIDATORS = Object.freeze({
  subrulesList: isSubscription,
  transApis: isPlainObject,
  customStyles: isCustomStyle,
});

// 單一欄位的檢查結果：[] 表示丟棄，否則是要保留的 [key, value]
const reviewNetworkEntry = ([key, value]) => {
  if (OBSOLETE_SETTING_KEYS.includes(key)) {
    return [];
  }
  if (hasOwn(NETWORK_LIST_DEFAULTS, key)) {
    return typeof value === "string" ? [[key, value]] : [];
  }
  const isValidItem = NETWORK_ITEM_VALIDATORS[key];
  if (!isValidItem) {
    return [[key, value]];
  }
  return Array.isArray(value) ? [[key, value.filter(isValidItem)]] : [];
};

// 格式不符的網路設定直接丟棄（保留目前的值）：介面與背景頁都假設名單是字串、
// 訂閱與接口是物件陣列，型別不對會讓設定頁或翻譯直接出錯
const dropMalformedNetworkSettings = (setting) =>
  Object.fromEntries(Object.entries(setting).flatMap(reviewNetworkEntry));

/**
 * 解析匯入的設定檔；不是 JSON 物件時丟出錯誤。
 * 格式不符的網路設定（見 NETWORK_SETTING_KEYS）會被丟棄。
 * @param {string} text
 * @returns {object}
 */
export function parseSettingImport(text) {
  const parsed = JSON.parse(text);
  if (!isPlainObject(parsed)) {
    throw new TypeError("Setting file must contain a JSON object");
  }
  return dropMalformedNetworkSettings(parsed);
}

// 連線目標：介面類型、請求網址、模型列表網址（取模型列表時也會帶金鑰）。
// 舊版匯出檔沒有 modelListUrl，比照讀取時補上預設值。
const networkTargetOf = (api) => {
  const filled = fillDefaultApiModelListUrl(api);
  return [
    textOf(filled.apiType),
    normalizeUrl(filled.url),
    normalizeUrl(filled.modelListUrl),
  ];
};

const sameValues = (a, b) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

const sameNetworkTarget = (importedApi, currentApi) =>
  sameValues(networkTargetOf(importedApi), networkTargetOf(currentApi));

// 金鑰的去向：連線目標，加上能改寫請求或竄改共用執行環境的 Hook
const destinationOf = (api) => [
  ...networkTargetOf(api),
  ...API_HOOK_KEYS.map((key) => textOf(api[key])),
];

const sameDestination = (importedApi, currentApi) =>
  sameValues(destinationOf(importedApi), destinationOf(currentApi));

// 匯入檔中空白、但使用者目前有值的機密欄位
const missingSecretKeys = (importedApi, currentApi) =>
  API_SECRET_KEYS.filter(
    (key) => !isFilled(importedApi[key]) && isFilled(currentApi[key])
  );

// 匯入的接口與目前同一個接口去向相同時，才把空白的機密欄位補成目前的值
const restoreOne = (importedApi, currentApi) => {
  if (!isPlainObject(importedApi) || !isPlainObject(currentApi)) {
    return importedApi;
  }
  const missing = missingSecretKeys(importedApi, currentApi);
  if (missing.length === 0 || !sameDestination(importedApi, currentApi)) {
    return importedApi;
  }
  return {
    ...importedApi,
    ...Object.fromEntries(missing.map((key) => [key, currentApi[key]])),
  };
};

/**
 * 把目前的機密欄位補回匯入的設定。
 *
 * 只補空白欄位（檔案中有值則以檔案為準），而且只補給 apiSlug 相同、連線去向也完全相同的接口；
 * 去向不同的接口保持空白，由呼叫端提醒使用者重新填寫（見 findBlockedSecretRestores）。
 *
 * @param {object} imported 匯入檔解析出的設定
 * @param {object|null|undefined} current 使用者目前的設定
 * @returns {object} 新物件，可直接交給 updateSetting 淺層合併
 */
export function restoreApiSecrets(imported, current) {
  if (!Array.isArray(imported?.transApis)) {
    return imported;
  }
  const currentBySlug = indexApisBySlug(current);
  return {
    ...imported,
    transApis: imported.transApis.map((api) =>
      restoreOne(api, currentBySlug.get(api?.apiSlug))
    ),
  };
}

/**
 * 找出因為連線去向與目前不同、而沒有補回機密欄位的接口。
 * @param {object} imported
 * @param {object|null|undefined} current
 * @returns {object[]} 匯入檔中的接口（原引用）
 */
export function findBlockedSecretRestores(imported, current) {
  const currentBySlug = indexApisBySlug(current);
  return apisOf(imported).filter((api) => {
    const currentApi = currentBySlug.get(api?.apiSlug);
    return (
      isPlainObject(api) &&
      isPlainObject(currentApi) &&
      missingSecretKeys(api, currentApi).length > 0 &&
      !sameDestination(api, currentApi)
    );
  });
}

// 可信的 Hook：使用者目前同一個接口的 Hook，或該類型的內建預設（自訂接口附有範本）
const isTrustedHook = (key, importedApi, currentApi) => {
  const value = importedApi[key];
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") return false;
  const hook = value.trim();
  return (
    hook === "" ||
    hook === textOf(currentApi?.[key]) ||
    hook === textOf(defaultApiOf(importedApi.apiType)?.[key])
  );
};

const foreignHookKeys = (importedApi, currentApi) =>
  isPlainObject(importedApi)
    ? API_HOOK_KEYS.filter(
        (key) => !isTrustedHook(key, importedApi, currentApi)
      )
    : [];

// 剝除後的替代值：使用者目前的 Hook；沒有這個接口時用該類型的內建預設
const replacementHook = (key, importedApi, currentApi) => {
  const source = isPlainObject(currentApi)
    ? currentApi
    : defaultApiOf(importedApi.apiType);
  return typeof source?.[key] === "string" ? source[key] : "";
};

/**
 * 找出帶有陌生 Hook（與使用者目前的、內建預設都不同）的匯入接口。
 * @param {object} imported
 * @param {object|null|undefined} current
 * @returns {object[]} 匯入檔中的接口（原引用）
 */
export function findForeignApiHooks(imported, current) {
  const currentBySlug = indexApisBySlug(current);
  return apisOf(imported).filter(
    (api) => foreignHookKeys(api, currentBySlug.get(api?.apiSlug)).length > 0
  );
}

/**
 * 把匯入接口中的陌生 Hook 換回使用者目前的值（沒有這個接口時用內建預設）。
 * @param {object} imported
 * @param {object|null|undefined} current
 * @returns {object} 新物件；沒有 transApis 時回傳原引用
 */
export function stripForeignApiHooks(imported, current) {
  if (!Array.isArray(imported?.transApis)) {
    return imported;
  }
  const currentBySlug = indexApisBySlug(current);
  return {
    ...imported,
    transApis: imported.transApis.map((api) => {
      const currentApi = currentBySlug.get(api?.apiSlug);
      const keys = foreignHookKeys(api, currentApi);
      if (keys.length === 0) return api;
      return {
        ...api,
        ...Object.fromEntries(
          keys.map((key) => [key, replacementHook(key, api, currentApi)])
        ),
      };
    }),
  };
}

// ---- 匯入的樣式 ----

const customStylesOf = (setting) =>
  Array.isArray(setting?.customStyles)
    ? setting.customStyles
    : DEFAULT_CUSTOM_STYLES;

// 可信的譯文樣式：與使用者目前同一個樣式、或內建預設的程式碼相同，或是空白
const isTrustedStyleCode = (style, current) => {
  const code = textOf(style.styleCode);
  const sameSlug = (item) =>
    isPlainObject(item) && item.styleSlug === style.styleSlug;
  return (
    code === "" ||
    [customStylesOf(current), DEFAULT_CUSTOM_STYLES].some((styles) =>
      styles.some((item) => sameSlug(item) && textOf(item.styleCode) === code)
    )
  );
};

const cleanCustomStyles = (imported, current) => {
  if (!Array.isArray(imported.customStyles)) return imported;
  return {
    ...imported,
    customStyles: imported.customStyles.map((style) =>
      !isPlainObject(style) || isTrustedStyleCode(style, current)
        ? style
        : { ...style, styleCode: sanitizeImportedStyleCode(style.styleCode) }
    ),
  };
};

// 物件設定中的 CSS 宣告（以 style.cssText 套用）：設定 → [欄位, 內建預設]
const NESTED_STYLE_FIELDS = Object.freeze({
  mouseHoverSetting: [["bubbleStyle"], DEFAULT_MOUSE_HOVER_SETTING],
  subtitleSetting: [
    ["windowStyle", "originStyle", "translationStyle"],
    DEFAULT_SUBTITLE_SETTING,
  ],
});

// 與使用者目前、內建預設都不同的 CSS 才清理
const cleanStyleValue = (value, trustedValues) =>
  typeof value !== "string" ||
  trustedValues.some((trusted) => textOf(trusted) === textOf(value))
    ? value
    : sanitizeRemoteCss(value);

const cleanNestedStyles = (imported, current) =>
  Object.entries(NESTED_STYLE_FIELDS).reduce(
    (setting, [settingKey, [fields, defaults]]) => {
      const section = setting[settingKey];
      if (!isPlainObject(section)) return setting;
      const trustedOf = (field) => [
        current?.[settingKey]?.[field],
        defaults[field],
      ];
      const cleaned = Object.fromEntries(
        fields
          .filter((field) => hasOwn(section, field))
          .map((field) => [
            field,
            cleanStyleValue(section[field], trustedOf(field)),
          ])
      );
      return { ...setting, [settingKey]: { ...section, ...cleaned } };
    },
    imported
  );

const styleValuesOf = (setting) => [
  ...(Array.isArray(setting.customStyles) ? setting.customStyles : []).map(
    (style) => style?.styleCode
  ),
  ...Object.entries(NESTED_STYLE_FIELDS).flatMap(([settingKey, [fields]]) =>
    fields.map((field) => setting[settingKey]?.[field])
  ),
];

/**
 * 清理匯入檔中與目前不同的 CSS（譯文自訂樣式、懸停氣泡、字幕樣式），讓它不能載入外部資源。
 * @param {object} imported
 * @param {object|null|undefined} current
 * @returns {{setting: object, stylesCleaned: boolean}} stylesCleaned 表示有內容被移除
 */
export function cleanImportedStyles(imported, current) {
  const setting = cleanNestedStyles(
    cleanCustomStyles(imported, current),
    current
  );
  const before = styleValuesOf(imported);
  const stylesCleaned = styleValuesOf(setting).some(
    (value, i) => value !== before[i]
  );
  return { setting, stylesCleaned };
}

/**
 * 匯入設定的完整處理：先剝除陌生 Hook、清理樣式，再把金鑰補回去向相同的接口。
 * @param {object} imported 匯入檔解析出的設定
 * @param {object|null|undefined} current 使用者目前的設定
 * @returns {{setting: object, removedHookApis: object[], blockedSecretApis: object[], stylesCleaned: boolean}}
 *   setting 可直接交給 updateSetting；其餘供介面提醒使用者
 */
export function prepareSettingImport(imported, current) {
  const removedHookApis = findForeignApiHooks(imported, current);
  const { setting: styled, stylesCleaned } = cleanImportedStyles(
    stripForeignApiHooks(imported, current),
    current
  );
  return {
    setting: restoreApiSecrets(styled, current),
    removedHookApis,
    blockedSecretApis: findBlockedSecretRestores(styled, current),
    stylesCleaned,
  };
}

// ---- 網路相關設定的匯入確認 ----

// 名單項目的比對鍵：能轉成 DNR 規則的用規則條件（https://a.example 與 https://a.example/ 相同），
// 否則用原字串
const listEntryKey = (entry) => toNetworkRuleTarget(entry)?.urlFilter ?? entry;

// 匯入的名單中目前沒有的項目；只移除項目會讓規則更嚴格，不需要確認
const addedListEntries = (key, imported, current) => {
  const currentValue = hasOwn(current || {}, key)
    ? current[key]
    : NETWORK_LIST_DEFAULTS[key];
  const known = new Set(parseNetworkRuleList(currentValue).map(listEntryKey));
  return parseNetworkRuleList(imported[key])
    .filter((entry) => !known.has(listEntryKey(entry)))
    .map((value) => ({ value }));
};

const subscriptionsOf = (setting) =>
  Array.isArray(setting?.subrulesList)
    ? setting.subrulesList
    : DEFAULT_SUBRULES_LIST;

// 匯入的訂閱中目前沒有的網址；在使用者已有的訂閱之間切換不需要確認
const addedSubscriptions = (imported, current) => {
  const known = new Set(
    subscriptionsOf(current)
      .filter(isSubscription)
      .map((item) => normalizeUrl(item.url))
  );
  const incoming = Array.isArray(imported.subrulesList)
    ? imported.subrulesList
    : [];
  return [
    ...new Set(
      incoming.filter(isSubscription).map((item) => normalizeUrl(item.url))
    ),
  ]
    .filter((url) => url && !known.has(url))
    .map((value) => ({ value }));
};

const defaultApiBySlug = (apiSlug) =>
  DEFAULT_API_LIST.find((api) => api.apiSlug === apiSlug);

const hasNetworkTarget = (api) =>
  networkTargetOf(api)
    .slice(1)
    .some((url) => url !== "");

// 匯入的接口是否會把翻譯內容送到使用者沒設定過的地方：
// 已有的接口比對使用者目前的網址；新的接口除非是內建接口的預設網址，否則都算
const isRedirectedApi = (api, currentBySlug) => {
  if (!isPlainObject(api)) return false;
  const currentApi = currentBySlug.get(api.apiSlug);
  if (isPlainObject(currentApi)) {
    return !sameNetworkTarget(api, currentApi);
  }
  const builtin = defaultApiBySlug(api.apiSlug);
  if (builtin && sameNetworkTarget(api, builtin)) {
    return false;
  }
  return hasNetworkTarget(api);
};

const apiEntryOf = (api) => {
  const [, url, modelListUrl] = networkTargetOf(api);
  return {
    label: textOf(api.apiName) || textOf(api.apiSlug),
    value: url || modelListUrl,
  };
};

const redirectedApis = (imported, current) => {
  const currentBySlug = indexApisBySlug(current);
  return apisOf(imported)
    .filter((api) => isRedirectedApi(api, currentBySlug))
    .map(apiEntryOf);
};

// 匯入的譯文樣式中，程式碼與目前、內建預設都不同的
const changedCustomStyles = (imported, current) =>
  (Array.isArray(imported.customStyles) ? imported.customStyles : [])
    .filter(
      (style) => isCustomStyle(style) && !isTrustedStyleCode(style, current)
    )
    .map((style) => ({
      label: textOf(style.styleName) || style.styleSlug,
      value: textOf(style.styleCode),
    }));

const NETWORK_CHANGE_FINDERS = Object.freeze({
  orilist: (imported, current) =>
    addedListEntries("orilist", imported, current),
  subrulesList: addedSubscriptions,
  transApis: redirectedApis,
  customStyles: changedCustomStyles,
});

/**
 * 找出匯入檔中與目前不同、會改變網路行為或資料去向的設定。
 *
 * @param {object} imported parseSettingImport 解析出的設定
 * @param {object|null|undefined} current 使用者目前的設定
 * @returns {{key: string, entries: {label?: string, value: string}[]}[]}
 *   依 NETWORK_SETTING_KEYS 順序列出有變動的欄位，entries 是新加入的項目（值來自匯入檔，不可信）
 */
export function findNetworkSettingChanges(imported, current) {
  return NETWORK_SETTING_KEYS.filter((key) => hasOwn(imported || {}, key))
    .map((key) => ({
      key,
      entries: NETWORK_CHANGE_FINDERS[key](imported, current),
    }))
    .filter((change) => change.entries.length > 0);
}

// 把指向別處的接口換回使用者目前的接口，新加入的接口不匯入
const keepCurrentApis = (imported, current) => {
  const currentBySlug = indexApisBySlug(current);
  return apisOf(imported).flatMap((api) => {
    if (!isRedirectedApi(api, currentBySlug)) return [api];
    const currentApi = currentBySlug.get(api.apiSlug);
    return isPlainObject(currentApi) ? [currentApi] : [];
  });
};

/**
 * 使用者不確認時：保留目前的網路相關設定，其他設定照常匯入。
 *
 * 名單與訂閱整個欄位不匯入（交給 updateSetting 淺層合併後就是目前的值）；
 * 接口只把指向別處的換回使用者目前的、新加入的不匯入，同一個接口的其他修改照常匯入。
 *
 * @param {object} imported parseSettingImport 解析出的設定
 * @param {object|null|undefined} current 使用者目前的設定
 * @returns {object} 新物件
 */
export function keepCurrentNetworkSettings(imported, current) {
  const changedKeys = new Set(
    findNetworkSettingChanges(imported, current).map((change) => change.key)
  );
  const kept = Object.fromEntries(
    Object.entries(imported).filter(
      ([key]) => key === "transApis" || !changedKeys.has(key)
    )
  );
  return changedKeys.has("transApis")
    ? { ...kept, transApis: keepCurrentApis(imported, current) }
    : kept;
}
