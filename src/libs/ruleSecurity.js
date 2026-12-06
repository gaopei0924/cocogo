/**
 * @file ruleSecurity.js
 * @description 網頁翻譯規則與使用者腳本的安全邊界（純函式、零依賴）。
 *
 * 信任模型
 * - 可信：啟動時從本機儲存載入、由使用者在設定頁親手輸入的個人規則。
 * - 不可信：遠端訂閱規則、匯入的規則檔，以及**執行期**的規則更新 —— 後者可能來自
 *   網頁本身（油猴模式的 window message；以前還有公開事件 "cocogo_translator"，已移除）。
 *   擴充功能模式的 frame 轉發改經背景頁，背景頁與 iframe 收到時仍各過一次白名單。
 *
 * 規則中的腳本欄位以前會被 Sval 直譯器在擴充功能的內容腳本環境執行。2026-12 為了上架
 * Chrome 線上應用程式商店拿掉了 Sval，這些欄位已經不會執行；這裡仍照樣剝除它們，
 * 讓不可信來源的資料連程式碼字串都存不進來（多一層保險，也讓「不含遠端程式碼」的答案單純）。
 * 執行期規則更新採白名單（pickRuntimeRulePatch）：只接受擴充功能介面實際會送的欄位。
 */

// 規則裡的 JavaScript 欄位（以前會被 Sval 執行，2026-12 起不再執行，仍一律剝除）
export const RULE_SCRIPT_KEYS = Object.freeze([
  "injectJs",
  "transStartHook",
  "transEndHook",
]);

// 執行期一律不接受變更的欄位：腳本，加上經背景頁注入的 CSS。
// 執行期的規則更新可能來自網頁，而沒有任何正當用途需要在執行期改寫這些欄位。
// 實際的防線是下方的白名單 RULE_RUNTIME_PATCH_KEYS；這份清單保留作為不變式（白名單永遠不得包含它們）。
export const RULE_RUNTIME_LOCKED_KEYS = Object.freeze([
  ...RULE_SCRIPT_KEYS,
  "injectCss",
]);

// 執行期字串欄位（語言代碼、服務識別、樣式識別）的長度上限，擋掉灌爆記憶體的惡意值
const RUNTIME_STRING_MAX_LENGTH = 200;

const isRuntimeString = (value) =>
  typeof value === "string" && value.length <= RUNTIME_STRING_MAX_LENGTH;

// 規則中的開關欄位以字串 "true" / "false" 儲存
const isRuntimeFlag = (value) => value === "true" || value === "false";

const isBoolean = (value) => typeof value === "boolean";

// 執行期規則更新的白名單：欄位 → 值的驗證函式。
// 執行期更新的來源包括網頁可觸達的管道（油猴模式的 window message），
// 所以只收錄擴充功能自己的介面實際會送出的欄位：
// - Popup（含頁面內 Popup）的開關與選單：views/Popup/PopupCont.js 的 handleChange
// - Translator 內部：toggleTransOnly（transOnly）、toggleStyle（textStyle）
// 翻譯開關、劃詞、懸停、輸入框等功能各有專屬的訊息動作，不經由規則更新。
// 新增欄位前請確認它不能被用來執行程式碼、改變擷取範圍或注入樣式。
// transOnlyRevert（「隱藏原文」底下的「滑鼠停留時顯示原文」）只開關 Translator 自己的懸停監聽，
// 顯示的是頁面上本來就有的原文，不送請求；延遲秒數（transOnlyRevertDelay）面板改不到，不收
const RULE_RUNTIME_PATCH_VALIDATORS = Object.freeze({
  fromLang: isRuntimeString,
  toLang: isRuntimeString,
  apiSlug: isRuntimeString,
  textStyle: isRuntimeString,
  transOnly: isRuntimeFlag,
  transOnlyRevert: isRuntimeFlag,
  autoScan: isRuntimeFlag,
  scanAll: isRuntimeFlag,
  hasRichText: isRuntimeFlag,
  isPlainText: isBoolean,
});

export const RULE_RUNTIME_PATCH_KEYS = Object.freeze(
  Object.keys(RULE_RUNTIME_PATCH_VALIDATORS)
);

// 使用者腳本永遠看不到的翻譯接口欄位（金鑰，以及常被用來放權杖的自訂標頭與請求體）
export const API_SECRET_KEYS = Object.freeze([
  "key",
  "customHeader",
  "customBody",
]);

// transStartHook 回傳值中允許合併回翻譯請求的欄位與型別。
// 刻意不含 apiSetting：若允許 hook 改寫接口設定，即使先遮蔽金鑰，hook 也能改掉 url，
// 讓擴充功能帶著真實金鑰把請求送往外部網址。
const HOOK_RESULT_FIELDS = Object.freeze({
  text: "string",
  fromLang: "string",
  toLang: "string",
  glossary: "object",
});

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * 判斷規則是否攜帶任何非空的腳本欄位。
 * @param {object|null|undefined} rule
 * @returns {boolean}
 */
export function hasRuleScripts(rule) {
  if (!isPlainObject(rule)) {
    return false;
  }
  return RULE_SCRIPT_KEYS.some(
    (key) => typeof rule[key] === "string" && rule[key].trim() !== ""
  );
}

/**
 * 移除規則中的腳本欄位（以空字串覆寫）。
 *
 * 以空字串而非 delete：下游 mergeRules 以 `?.trim()` 判斷是否覆蓋，空字串會被視為
 * 「未設定」而繼續繼承，行為與使用者未填寫完全一致。
 *
 * @param {object|null|undefined} rule
 * @returns {object|null|undefined} 有腳本時回傳新物件，否則回傳原引用
 */
export function stripRuleScripts(rule) {
  if (!hasRuleScripts(rule)) {
    return rule;
  }
  return {
    ...rule,
    ...Object.fromEntries(RULE_SCRIPT_KEYS.map((key) => [key, ""])),
  };
}

/**
 * 產生遮蔽了機密欄位的翻譯接口設定副本，供使用者腳本讀取。
 * @param {object|null|undefined} apiSetting
 * @returns {object|null|undefined}
 */
export function redactApiSetting(apiSetting) {
  if (!isPlainObject(apiSetting)) {
    return apiSetting;
  }
  const redacted = { ...apiSetting };
  API_SECRET_KEYS.forEach((key) => {
    if (key in redacted) {
      redacted[key] = "";
    }
  });
  return redacted;
}

/**
 * 產生遮蔽了機密欄位的接口查找表副本（不改動原 Map）。
 * @param {Map<string, object>|null|undefined} apisMap
 * @returns {Map<string, object>}
 */
export function redactApisMap(apisMap) {
  if (!(apisMap instanceof Map)) {
    return new Map();
  }
  return new Map(
    [...apisMap.entries()].map(([slug, api]) => [slug, redactApiSetting(api)])
  );
}

/**
 * 只保留 transStartHook 回傳值中允許且型別正確的欄位。
 * @param {unknown} result hook 的回傳值
 * @returns {object} 可安全合併回翻譯參數的物件
 */
export function pickHookResult(result) {
  if (!isPlainObject(result)) {
    return {};
  }
  const picked = {};
  Object.entries(HOOK_RESULT_FIELDS).forEach(([key, type]) => {
    if (!Object.prototype.hasOwnProperty.call(result, key)) {
      return;
    }
    const value = result[key];
    const valid =
      type === "object" ? isPlainObject(value) : typeof value === type;
    if (valid) {
      picked[key] = value;
    }
  });
  return picked;
}

/**
 * 從執行期規則更新中只挑出白名單內、且值合法的欄位。
 *
 * 用於所有執行期規則更新（Translator.updateRule 與 TranslatorManager 的 MSG_TRANS_PUTRULE）。
 * 白名單外的欄位（腳本、注入 CSS、選擇器、譯文標籤、樣式字串等）與型別不符的值一律丟棄。
 *
 * @param {unknown} patch 執行期收到的規則片段（可能來自網頁）
 * @returns {object} 可安全套用的新物件；沒有可套用的欄位時為空物件
 */
export function pickRuntimeRulePatch(patch) {
  if (!isPlainObject(patch)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(RULE_RUNTIME_PATCH_VALIDATORS)
      .filter(
        ([key, isValid]) =>
          Object.prototype.hasOwnProperty.call(patch, key) &&
          isValid(patch[key])
      )
      .map(([key]) => [key, patch[key]])
  );
}

// 新建立的子 frame 不從頂層沿用的執行期欄位：
// - transOnly：跟著翻譯開關另外沿用（見 libs/frameState.js），不放兩份
// - isPlainText：只給純文字文件的頂層頁面用，Translator 啟動時一律從 false 開始
const FRAME_INHERIT_EXCLUDED_KEYS = Object.freeze(["transOnly", "isPlainText"]);

/**
 * 從頂層 frame「讀者啟動後改過的規則欄位」裡，挑出之後才建立的子 frame 可以沿用的部分：
 * 執行期白名單（pickRuntimeRulePatch）再扣掉 FRAME_INHERIT_EXCLUDED_KEYS。
 * 頂層 frame 回覆時、背景頁轉交時、子 frame 套用前各呼叫一次，三邊都不信任對方給的物件。
 *
 * @param {unknown} patch
 * @returns {object} 可安全沿用的新物件；沒有可沿用的欄位時為空物件
 */
export function pickFrameInheritPatch(patch) {
  const picked = pickRuntimeRulePatch(patch);
  FRAME_INHERIT_EXCLUDED_KEYS.forEach((key) => {
    delete picked[key];
  });
  return picked;
}
