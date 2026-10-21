/**
 * @file ruleSecurity.js
 * @description 網頁翻譯規則與使用者腳本的安全邊界（純函式、零依賴）。
 *
 * 信任模型
 * - 可信：啟動時從本機儲存載入、由使用者在設定頁親手輸入的個人規則。
 * - 不可信：遠端訂閱規則、匯入的規則檔，以及**執行期**的規則更新 —— 後者可能來自
 *   網頁本身（公開事件 "cocogo_translator"、iframe / 油猴模式的 window message）。
 *
 * 規則中的腳本欄位會被 Sval 直譯器在擴充功能的內容腳本環境執行，能讀取擴充功能的資料。
 * 因此腳本只能來自可信來源，而且即使是可信腳本，也不交給它任何 API 金鑰。
 */

// 會被 Sval 直譯器實際執行的 JavaScript 欄位
export const RULE_SCRIPT_KEYS = Object.freeze([
  "injectJs",
  "transStartHook",
  "transEndHook",
]);

// 執行期一律不接受變更的欄位：腳本，加上經背景頁注入的 CSS。
// 執行期的規則更新可能來自網頁，而沒有任何正當用途需要在執行期改寫這些欄位。
export const RULE_RUNTIME_LOCKED_KEYS = Object.freeze([
  ...RULE_SCRIPT_KEYS,
  "injectCss",
]);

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
