/**
 * @file rules.js
 * @description 翻译规则引擎。提供选择器的继承与差分算法（如支持加减号追加/剔除选择器）、三级优先级规则合并（个人规则 > 订阅规则 > 全局规则）以及规则数据的健全性清洗校验与保存。
 */

import { matchValue, type, isMatch, isAllchar } from "./utils";
import {
  GLOBAL_KEY,
  OPT_LANGS_FROM,
  OPT_LANGS_TO,
  DEFAULT_RULE,
  GLOBLA_RULE,
  OPT_SPLIT_PARAGRAPH_ALL,
  OPT_HIGHLIGHT_WORDS_ALL,
} from "../config";
import { loadOrFetchSubRules } from "./subRules";
import {
  getRulesWithDefault,
  setRules,
  getDisabledSubRules,
  getSettingWithDefault,
} from "./storage";
import { trySyncRulesPolyfill } from "./syncPolyfill";
import { kissLog } from "./log";
import { stripRuleScripts } from "./ruleSecurity";
import { hasExternalResources, sanitizeRemoteCss } from "./cssSanitize";
import { getDomainOptions } from "./url";

// 規則中會注入網頁的 CSS：injectCss 是整份樣式表，其餘是加在譯文或目標元素上的宣告
const RULE_CSS_KEYS = Object.freeze([
  "injectCss",
  "termsStyle",
  "highlightStyle",
  "textExtStyle",
  "selectStyle",
  "parentStyle",
  "grandStyle",
]);

// 清理後與原值不同的 CSS 欄位：[[key, 清理後的 CSS], ...]
const unsafeCssFields = (rule) =>
  RULE_CSS_KEYS.filter((key) => typeof rule[key] === "string" && rule[key])
    .map((key) => [key, sanitizeRemoteCss(rule[key])])
    .filter(([key, css]) => css !== rule[key]);

/**
 * 規則的 CSS 裡有沒有會載入外部資源的寫法（匯入規則檔時，用來告訴使用者少了什麼）
 * @param {object|null|undefined} rule
 * @returns {boolean}
 */
export const loadsExternalFiles = (rule) =>
  RULE_CSS_KEYS.some((key) => hasExternalResources(rule?.[key]));

/**
 * 移除遠端規則 CSS 中會載入外部資源的寫法（url()、@import 等，見 libs/cssSanitize.js）。
 * 版面修正這類單純的宣告照常保留，預設訂閱規則的 injectCss 就是這種用法。
 * @param {object|null|undefined} rule
 * @returns {object|null|undefined} 有變動時回傳新物件，否則回傳原引用
 */
const stripRuleCssResources = (rule) => {
  if (!rule || typeof rule !== "object") {
    return rule;
  }
  const fields = unsafeCssFields(rule);
  if (fields.length === 0) {
    return rule;
  }
  kissLog(
    "remote rule: removed external resources from CSS",
    fields.map(([key]) => key)
  );
  return { ...rule, ...Object.fromEntries(fields) };
};

/**
 * 清理遠端訂閱規則：剝除可執行腳本欄位，並讓 CSS 不能載入或外送任何資源。
 *
 * 安全邊界：只信任使用者本機輸入的個人規則可攜帶腳本與任意 CSS；任何經由網路取得的規則
 * 一律視為不可信資料。腳本欄位 2026-12 起已不會執行（Sval 已移除），仍照樣剝除。
 * 腳本欄位清單統一定義於 libs/ruleSecurity.js。
 * CSS 不能執行程式碼，但 url() 搭配屬性選擇器能把頁面內容送出去，所以只拿掉外部資源。
 *
 * @param {object|null} rule 由遠端訂閱來源取得並比對成功的規則物件
 * @returns {object|null} 清理後的規則物件（不變更傳入物件）
 */
export function sanitizeRemoteRule(rule) {
  return stripRuleCssResources(stripRuleScripts(rule));
}

/**
 * 差分合并 CSS 选择器。
 * 支持用户使用 “+” 号前缀在默认/基准选择器上追加自定义选择器，
 * 以及使用 “-” 号前缀从基准选择器中剔除某些被误伤的默认选择器。
 * 若无前缀（非补丁模式），则认为完全覆盖基准选择器。
 * @param {string} defaultStr 默认/基准 CSS 选择器字符串（逗号分割）
 * @param {string} userStr 覆盖的 CSS 选择器字符串（逗号分割）
 * @returns {string} 合并后的最终 CSS 选择器字符串
 */
function mergeSelectors(defaultStr, userStr) {
  if (!userStr || !userStr.trim()) {
    return defaultStr;
  }

  const defaultList = defaultStr
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const userList = userStr
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // 判断是否属于追加/删除的补丁（Patch）模式（即列表中包含任意一个带 "+" 或 "-" 的项）
  const isPatchMode = userList.some(
    (s) => s.startsWith("+") || s.startsWith("-")
  );

  // 纯覆盖模式：直接去重并返回用户的选择器
  if (!isPatchMode) {
    return [...new Set(userList)].join(", ");
  }

  // 补丁差分模式
  let finalSet = new Set(defaultList);
  let currentMode = "add"; // 默认修饰动作为“添加”
  userList.forEach((item) => {
    let selector = item;

    if (item.startsWith("+")) {
      currentMode = "add";
      selector = item.slice(1).trim();
    } else if (item.startsWith("-")) {
      currentMode = "remove";
      selector = item.slice(1).trim();
    }

    if (!selector) return;

    if (currentMode === "remove") {
      finalSet.delete(selector); // 剔除选择器
    } else {
      finalSet.add(selector); // 追加选择器
    }
  });

  return [...finalSet].join(", ");
}

// 只寫網域的樣式：整段看起來就是一個主機名稱，例如 readnow.kobo.com、*.wikipedia.org、*.*.c.example.com、
// localhost、localhost:*、192.168.1.1:8080、[::1]:8080（「一律翻譯這個網站」存的選項大多是這種，見 libs/url.js getDomainOptions）。
// 開頭的 *. 後面至少要有兩段網域，* 也不能夾在字中間：*.pdf、github.com*issues 這種舊規則是要比對
// 路徑或查詢字串，照 2.2.2 的做法比對整串網址，升級後才不會突然失效。
// 沒有點、也沒有連接埠的單字（watch、issues、epub）也照 2.2.2 比對整串網址：看不出是網域還是路徑裡的字，
// 以前寫這種規則多半是要比對路徑。代價是只寫 nas 的規則（內網的 http://nas/）也比對整串網址，和 2.2.2 一樣；
// 面板存的是 http://nas/（見 libs/url.js getDomainOptions）。localhost 一定是主機，仍只比對網域
const HOST_ONLY_PATTERN_RE =
  /^(?:(?:(?:\*\.)+[a-z0-9_-]+(?:\.[a-z0-9_-]+)+|[a-z0-9_-]+(?:\.[a-z0-9_-]+)+|\[[0-9a-f:.]+\])(?::(?:\d+|\*))?|[a-z0-9_-]+:(?:\d+|\*)|localhost)$/i;

// http(s) 網址的主機名稱（含連接埠）；其他網址（file:// 等）或解析不了時是 null。
// 結尾多一個點的（https://example.com./）是同一個網站，把點拿掉再比
const httpHostOf = (href) => {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.host.replace(/\.(?=:|$)/, "")
      : null;
  } catch {
    return null;
  }
};

/**
 * 只寫網域的樣式管不管這個主機：網域要一段一段比，只有它自己和它的子網域才算。
 * 以前只看有沒有含有同一串字：在 x.com 打開「一律翻譯這個網站」，dropbox.com、netflix.com 也會
 * 自動翻譯；example.com 的規則也管到 myexample.com 和 example.com.tw。沒選的網站就這樣整頁送了出去。
 * 沒寫連接埠，就是每個連接埠都算。網域一律當成寫完整了：只寫前半段的 read.amazon 不會管到
 * read.amazon.com。替它開例外的話，在 notebooklm.google 打開開關，notebooklm.google.com 也會自動翻譯。
 * @param {string} host 主機名稱，可以帶連接埠
 * @param {string} pattern 符合 HOST_ONLY_PATTERN_RE 的樣式
 * @returns {boolean}
 */
const isHostCovered = (host, pattern) => {
  const hasPort = /:(?:\d+|\*)$/.test(pattern);
  // 前後補上界線，isMatch 的子字串比對就不會從一段的中間開始或結束
  const target = `.${hasPort ? host : host.replace(/:\d+$/, "")}/`;
  return isMatch(target, `.${pattern}/`);
};

/**
 * 在给定的规则列表中，依据当前的 URL 匹配适合的规则
 *
 * 只寫網域的樣式（「一律翻譯這個網站」存的就是這種）只比對 http(s) 網址的主機名稱，而且一段一段比
 * （見 isHostCovered）。以前拿整串網址比，搜尋結果頁（?q=readnow.kobo.com）或別的網站的
 * /readnow.kobo.com 這種網址也會套用這條規則、自動把那一頁的內容送去翻譯。
 * 寫了路徑或查詢的樣式、看不出是網域的樣式（見 HOST_ONLY_PATTERN_RE）、http(s) 以外的網址照舊比對整串網址，
 * 含有同一串字就算（見 isMatch）。
 * @param {Array<Object>} rules 待遍历的规则数组
 * @param {string} href 当前页面的完整 URL (如 location.href)
 * @returns {Object|undefined} 匹配到的首条规则，未匹配返回 undefined
 */
const findMatchingRule = (rules, href) => rules.find(appliesTo(href));

// 這個網址會不會套用某一條規則（停用的、全域的都不算），規則見上方說明
const appliesTo = (href) => {
  const host = httpHostOf(href);
  const matches = (piece) => {
    const pattern = piece.trim();
    return host !== null && HOST_ONLY_PATTERN_RE.test(pattern)
      ? isHostCovered(host, pattern)
      : isMatch(href, pattern);
  };
  return (r) =>
    r.pattern !== GLOBAL_KEY &&
    r.enabled !== false &&
    splitPattern(r.pattern).some(matches);
};

// 規則的網域可以用逗號或換行寫好幾個
const splitPattern = (pattern) => pattern.split(/\n|,/);

/**
 * 合并两条规则，高优先级（overrideRule）覆盖基准低优先级规则（baseRule）
 * 对于选择器字段（selector, keepSelector 等），会调用 mergeSelectors 进行智能继承/差分合并；
 * 对于枚举或普通字段，高优先级若为 `*` (GLOBAL_KEY) 或为空则继承低优先级，否则予以覆盖。
 * @param {Object} baseRule 基准低优先级规则
 * @param {Object} overrideRule 覆盖高优先级规则
 * @returns {Object} 合并后的最终规则
 */
const mergeRules = (baseRule, overrideRule) => {
  if (!overrideRule) return { ...baseRule };
  if (!baseRule) return { ...overrideRule };

  const merged = { ...baseRule };

  // 1. 合并 CSS 选择器类型的属性，支持追加/剔除
  [
    "selector",
    "keepSelector",
    "blockSelector",
    "rootsSelector",
    "ignoreSelector",
  ].forEach((key) => {
    merged[key] = mergeSelectors(baseRule[key] || "", overrideRule[key] || "");
  });

  // 2. 合并非空字符串类型的属性 (如自定义 JS/CSS/术语表样式)
  [
    "terms",
    "aiTerms",
    "termsStyle",
    "highlightStyle",
    "textExtStyle",
    "selectStyle",
    "parentStyle",
    "grandStyle",
    "injectJs",
    "injectCss",
    "transStartHook",
    "transEndHook",
    // "transRemoveHook",
  ].forEach((key) => {
    if (overrideRule[key]?.trim()) {
      merged[key] = overrideRule[key];
    }
  });

  // 3. 合并枚举类型的属性，若高优先级属性为星号 '*' 则继续继承，否则直接覆盖
  [
    "apiSlug",
    "fromLang",
    "toLang",
    "transOpen",
    "transOnly",
    "transOnlyRevert",
    "transOrder",
    "autoScan",
    "hasRichText",
    "hasShadowroot",
    "scanAll",
    "transTag",
    "transTitle",
    "splitParagraph",
    "highlightWords",
    "textStyle",
  ].forEach((key) => {
    if (overrideRule[key] && overrideRule[key] !== GLOBAL_KEY) {
      merged[key] = overrideRule[key];
    }
  });

  // 4. 合并数字数值类型属性
  ["splitLength", "transOnlyRevertDelay"].forEach((key) => {
    if (overrideRule[key] && overrideRule[key] !== GLOBAL_KEY) {
      merged[key] = overrideRule[key];
    }
  });

  // 5. 覆盖 pattern (URL 匹配模板)
  if (overrideRule.pattern) {
    merged.pattern = overrideRule.pattern;
  }

  return merged;
};

/**
 * 執行讀取並把結果或錯誤收成物件，回傳的 Promise 不會 reject（同步丟出的錯誤也收起來）。
 * @param {Function} read
 * @returns {Promise<{ok: true, value: *}|{ok: false, error: *}>}
 */
const settle = async (read) => {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    return { ok: false, error };
  }
};

/**
 * 取出 settle 收起來的結果；讀取失敗時在這裡才丟出原本的錯誤。
 * @param {{ok: boolean, value?: *, error?: *}} result
 * @returns {*}
 */
const unwrapSettled = (result) => {
  if (!result.ok) {
    throw result.error;
  }
  return result.value;
};

/**
 * 同時開始讀選中訂閱的規則與它的停用清單（兩者都只看訂閱網址，彼此不相依）。
 * 回傳的 Promise 不會 reject：每一項的結果或錯誤都收起來，交給 matchRule 照原本的先後順序取用與記錄。
 * @param {Array<Object>} subrulesList 設定中的訂閱清單
 * @returns {Promise<{selected: {ok: boolean, value?: string, error?: *}, subRules?: Object, disabled?: Object}>}
 */
const readSelectedSubRules = async (subrulesList) => {
  // 同步找出選中的訂閱，下面兩個讀取才會和個人規則在同一輪開始
  let selected;
  try {
    selected = {
      ok: true,
      value: subrulesList.find((item) => item.selected)?.url,
    };
  } catch (error) {
    selected = { ok: false, error };
  }
  if (!selected.ok || !selected.value) {
    return { selected };
  }
  const url = selected.value;
  const [subRules, disabled] = await Promise.all([
    settle(() => loadOrFetchSubRules(url)),
    settle(() => getDisabledSubRules(url)),
  ]);
  return { selected, subRules, disabled };
};

/**
 * 根据href匹配规则
 * 合并匹配到的个人规则、订阅规则、全局规则
 * 优先级：个人规则 > 订阅规则 > 全局规则
 * @param {*} rules
 * @param {string} href
 * @param {Object} [options]
 * @param {boolean} [options.skipPersonal=false] 不套用比對到的個人規則：回傳這個網站「沒有個人規則時」
 *   會沿用的規則（全域規則加上訂閱／內建規則），存本站規則時用它判斷哪些值不必另外存
 * @returns
 */
export const matchRule = async (
  href,
  { injectRules, subrulesList },
  { skipPersonal = false } = {}
) => {
  // 個人規則、訂閱規則與停用清單彼此不相依，同時開始讀，不必一個等一個。
  // 訂閱這兩項的結果先收著（見 readSelectedSubRules），下面照原本的順序取用：
  // 優先順序、錯誤記錄與退回全域規則的方式都不變。個人規則讀不到時照舊整個丟出錯誤
  const [personalRules, subRead] = await Promise.all([
    getRulesWithDefault(),
    injectRules ? readSelectedSubRules(subrulesList) : null,
  ]);

  // 获取全局规则
  const globalRule = {
    ...GLOBLA_RULE,
    ...(personalRules.find((r) => r.pattern === GLOBAL_KEY) || {}),
  };

  // 查找匹配的个人规则（排除全局规则）
  const matchedPersonalRule = skipPersonal
    ? undefined
    : findMatchingRule(personalRules, href);

  // 获取订阅规则并查找匹配
  let matchedSubRule = null;
  if (injectRules) {
    try {
      const selectedUrl = unwrapSettled(subRead.selected);
      if (selectedUrl) {
        const subRules = unwrapSettled(subRead.subRules);
        // 🔒 安全邊界：遠端訂閱規則一律剝除可執行腳本欄位。
        //    這些欄位以前會被 Sval 直譯器執行（transStartHook / transEndHook / injectJs），
        //    等同讓訂閱來源的持有者在使用者造訪的任何網頁執行任意 JS。
        //    2026-12 拿掉 Sval 後已不會執行，仍照樣剝除，讓遠端資料連程式碼字串都留不下來。
        //    使用者自行在本機輸入的個人規則不受影響。
        matchedSubRule = sanitizeRemoteRule(findMatchingRule(subRules, href));
        // If the matched subscribed rule is disabled by user for this source, ignore it
        try {
          const disabled = unwrapSettled(subRead.disabled);
          if (matchedSubRule && disabled.includes(matchedSubRule.pattern)) {
            matchedSubRule = null;
          }
        } catch (err) {
          kissLog("getDisabledSubRules", err);
        }
      }
    } catch (err) {
      kissLog("load injectRules", err);
    }
  }

  // 如果没有匹配到任何规则，返回全局规则
  if (!matchedPersonalRule && !matchedSubRule) {
    return globalRule;
  }

  // 合并规则：全局规则 <- 订阅规则 <- 个人规则
  // 优先级：个人规则 > 订阅规则 > 全局规则
  let finalRule = { ...globalRule };
  finalRule = mergeRules(finalRule, matchedSubRule);
  finalRule = mergeRules(finalRule, matchedPersonalRule);

  return finalRule;
};

/**
 * 检查、清洗并过滤规则列表数据。
 * 支持输入 JSON 字符串或数组，对所有字段进行格式规范化与去重。
 * @param {Array<Object>|string} rules 待校验的规则数组或 JSON 字符串
 * @returns {Array<Object>} 校验规范化后的规则数组
 * @throws {Error} 如果解析失败或数据格式不为数组，则抛出 "data error" 异常
 */
export const checkRules = (rules) => {
  // 如果是 JSON 字符串，先尝试解析为 JavaScript 对象
  if (type(rules) === "string") {
    rules = JSON.parse(rules);
  }
  // 必须是数组格式
  if (type(rules) !== "array") {
    throw new Error("data error");
  }

  const fromLangs = OPT_LANGS_FROM.map((item) => item[0]);
  const toLangs = OPT_LANGS_TO.map((item) => item[0]);
  const patternSet = new Set();

  // 过滤并映射规则列表
  rules = rules
    .filter((rule) => type(rule) === "object") // 过滤出有效的规则对象
    .filter(({ pattern }) => {
      // 过滤掉没有 pattern 或 pattern 重复的规则
      if (type(pattern) !== "string" || patternSet.has(pattern.trim())) {
        return false;
      }
      patternSet.add(pattern.trim());
      return true;
    })
    .map(
      ({
        pattern,
        enabled,
        selector,
        keepSelector,
        blockSelector,
        rootsSelector,
        ignoreSelector,
        terms,
        aiTerms,
        termsStyle,
        highlightStyle,
        textExtStyle,
        selectStyle,
        parentStyle,
        grandStyle,
        injectJs,
        injectCss,
        apiSlug,
        fromLang,
        toLang,
        textStyle,
        transOpen,
        transOnly,
        transOnlyRevert,
        transOnlyRevertDelay,
        transOrder,
        autoScan,
        hasRichText,
        hasShadowroot,
        scanAll,
        transTag,
        transTitle,
        transStartHook,
        transEndHook,
        // transRemoveHook,
        splitParagraph,
        splitLength,
        highlightWords,
      }) => ({
        // 确保字段类型及取值的合法性，不合法或空值时回退到默认占位符或空值
        pattern: pattern.trim(),
        enabled: type(enabled) === "boolean" ? enabled : true,
        selector: type(selector) === "string" ? selector : "",
        keepSelector: type(keepSelector) === "string" ? keepSelector : "",
        blockSelector: type(blockSelector) === "string" ? blockSelector : "",
        rootsSelector: type(rootsSelector) === "string" ? rootsSelector : "",
        ignoreSelector: type(ignoreSelector) === "string" ? ignoreSelector : "",
        terms: type(terms) === "string" ? terms : "",
        aiTerms: type(aiTerms) === "string" ? aiTerms : "",
        termsStyle: type(termsStyle) === "string" ? termsStyle : "",
        highlightStyle: type(highlightStyle) === "string" ? highlightStyle : "",
        textExtStyle: type(textExtStyle) === "string" ? textExtStyle : "",
        selectStyle: type(selectStyle) === "string" ? selectStyle : "",
        parentStyle: type(parentStyle) === "string" ? parentStyle : "",
        grandStyle: type(grandStyle) === "string" ? grandStyle : "",
        injectJs: type(injectJs) === "string" ? injectJs : "",
        injectCss: type(injectCss) === "string" ? injectCss : "",
        apiSlug:
          type(apiSlug) === "string" && apiSlug.trim() !== ""
            ? apiSlug.trim()
            : GLOBAL_KEY,
        fromLang: matchValue([GLOBAL_KEY, ...fromLangs], fromLang),
        toLang: matchValue([GLOBAL_KEY, ...toLangs], toLang),
        textStyle:
          type(textStyle) === "string" && textStyle.trim() !== ""
            ? textStyle.trim()
            : GLOBAL_KEY,
        transOpen: matchValue([GLOBAL_KEY, "true", "false"], transOpen),
        transOnly: matchValue([GLOBAL_KEY, "true", "false"], transOnly),
        transOnlyRevert: matchValue(
          [GLOBAL_KEY, "true", "false"],
          transOnlyRevert
        ),
        transOnlyRevertDelay:
          type(transOnlyRevertDelay) === "string" &&
          !isNaN(parseFloat(transOnlyRevertDelay))
            ? transOnlyRevertDelay
            : GLOBAL_KEY,
        transOrder: matchValue(
          [GLOBAL_KEY, "original-first", "translation-first"],
          transOrder
        ),
        autoScan: matchValue([GLOBAL_KEY, "true", "false"], autoScan),
        hasRichText: matchValue([GLOBAL_KEY, "true", "false"], hasRichText),
        hasShadowroot: matchValue([GLOBAL_KEY, "true", "false"], hasShadowroot),
        scanAll: matchValue([GLOBAL_KEY, "true", "false"], scanAll),
        transTag: matchValue([GLOBAL_KEY, "span", "font"], transTag),
        transTitle: matchValue([GLOBAL_KEY, "true", "false"], transTitle),
        transStartHook: type(transStartHook) === "string" ? transStartHook : "",
        transEndHook: type(transEndHook) === "string" ? transEndHook : "",
        splitParagraph: matchValue(
          [GLOBAL_KEY, ...OPT_SPLIT_PARAGRAPH_ALL],
          splitParagraph
        ),
        splitLength: Number.isInteger(splitLength) ? splitLength : 0,
        highlightWords: matchValue(
          [GLOBAL_KEY, ...OPT_HIGHLIGHT_WORDS_ALL],
          highlightWords
        ),
      })
    );

  return rules;
};

// Popup 與網頁面板存得進個人規則的欄位：只有面板上改得到的選項，而且都是「* 表示沿用」的欄位
// （mergeRules 第 3 段）。面板手上的是合併後的規則（全域 + 訂閱／內建 + 個人），選擇器、樣式、
// 術語這些它改不到的欄位如果照存，會把訂閱／內建規則當時的內容凍結成個人規則，之後它們更新
// （例如 Kobo 規則的修正）就不再生效。isPlainText 是分頁當下的狀態，不是規則欄位，也不存。
// transOnlyRevert 是「隱藏原文」底下的「滑鼠停留時顯示原文」；延遲秒數面板改不到，不存
const SITE_RULE_TEXT_KEYS = ["apiSlug", "fromLang", "toLang", "textStyle"];
const SITE_RULE_FLAG_KEYS = [
  "transOpen",
  "transOnly",
  "transOnlyRevert",
  "autoScan",
  "scanAll",
  "hasRichText",
];
export const SITE_RULE_KEYS = Object.freeze([
  ...SITE_RULE_TEXT_KEYS,
  ...SITE_RULE_FLAG_KEYS,
]);

// 服務、樣式代號的長度上限（與執行期規則更新相同，見 libs/ruleSecurity.js）
const SITE_RULE_VALUE_MAX_LENGTH = 200;

// 語言只收清單裡有的代號（與 checkRules 相同；* 表示沿用）
const SITE_RULE_LANGS = {
  fromLang: [GLOBAL_KEY, ...OPT_LANGS_FROM.map(([lang]) => lang)],
  toLang: [GLOBAL_KEY, ...OPT_LANGS_TO.map(([lang]) => lang)],
};

/**
 * 從面板送來的值裡只挑出 SITE_RULE_KEYS，而且值要合法：開關是字串 "true"／"false"，
 * 語言是清單裡的代號，服務與樣式是不超過長度上限的非空字串。
 * 其他欄位與不合法的值一律丟掉（不會動到規則裡原本的值）。
 * @param {unknown} values
 * @returns {Object} 新物件；沒有可存的欄位時是空物件
 */
export const pickSiteRuleValues = (values) => {
  if (type(values) !== "object") {
    return {};
  }
  const picked = {};
  SITE_RULE_KEYS.forEach((key) => {
    const value = values[key];
    let isValid;
    if (SITE_RULE_FLAG_KEYS.includes(key)) {
      isValid = value === "true" || value === "false";
    } else if (SITE_RULE_LANGS[key]) {
      isValid = SITE_RULE_LANGS[key].includes(value);
    } else {
      isValid =
        typeof value === "string" &&
        value.trim() !== "" &&
        value.length <= SITE_RULE_VALUE_MAX_LENGTH;
    }
    if (isValid) {
      picked[key] = value;
    }
  });
  return picked;
};

const hasPattern = (rule, pattern) =>
  typeof rule?.pattern === "string" && rule.pattern.trim() === pattern;

// 樣式寫的是哪個主機：https:// 和路徑拿掉；開頭的 *. 換成不會有網站叫這個名字的 -.（*.kobo.com 是
// -.kobo.com；換成 x 的話，*.com 會變成 x.com 這個真的網站），localhost:* 是 localhost:0；
// 其他開頭的 * 拿掉就好（*github.com/foo、http*github.com/foo，比對時前後本來就會補 *）；
// 夾在後面的 * 可能已經是路徑了（github.com*issues）。只寫路徑的（/issues/）得到的是路徑的第一段
const hostInPattern = (pattern) =>
  pattern
    .replace(/^(?:(?:[\w*]*:)?\/\/|https?(?=\*))/, "")
    .replace(/^(?:\*\.)+/, (dots) => dots.replace(/\*/g, "-"))
    .replace(/^[*/]+/, "")
    .replace(":*", ":0")
    .split(/[/*?#]/)[0];

// 在這個網址上，wide 涵不涵蓋 pattern 這個範圍：把 pattern 的萬用字元換成 -（理由同上），
// 再照 appliesTo 比對網址的方式比
const coversOn = (href) => {
  const isWebPage = httpHostOf(href) !== null;
  const [ownOption] = getDomainOptions(href);
  return (wide, pattern) => {
    if (isWebPage && HOST_ONLY_PATTERN_RE.test(wide)) {
      return isHostCovered(hostInPattern(pattern), wide);
    }
    // 內網只有一個字的主機，選項是 http://nas/：管的是整個 nas，nas/photos 這種寫法也在裡面
    if (isWebPage && wide === ownOption) {
      return hostInPattern(pattern) === hostInPattern(wide);
    }
    return isMatch(pattern.replace(/\*/g, "-"), wide);
  };
};

// 規則寫的網域裡，有哪些整個落在 wide 裡面、而且範圍比它小（readnow.kobo.com 在 *.kobo.com 裡面）：
// 全部都是，或至少有一個
const narrowerPieces = (rule, wide, covers) => {
  const pieces = splitPattern(rule.pattern)
    .map((piece) => piece.trim())
    .filter(Boolean);
  const inside = pieces.filter(
    (piece) => covers(wide, piece) && !covers(piece, wide)
  );
  return {
    all: pieces.length > 0 && inside.length === pieces.length,
    some: inside.length > 0,
  };
};

/**
 * 新存的規則要放在第幾條。個人規則只套用第一條比對到的：
 * - 範圍比它小的規則（在 Kobo 商店頁存 *.kobo.com 時，書的 readnow.kobo.com）留在它前面，
 *   不然那些網站自己的設定就被蓋掉了，書也不再自動翻譯。
 * - 這個網址原本會套用的、範圍不比它小的規則要在它後面，剛存的才會生效。
 * @param {Array<Object>} rules 不含要放進去的那一條
 * @param {string} pattern 要放進去的那一條的網域
 * @param {string} href 頁面網址
 * @returns {number}
 */
const findRuleIndex = (rules, pattern, href) => {
  const [applies, covers] = [appliesTo(href), coversOn(href)];
  let index = 0;
  for (let i = 0; i < rules.length; i += 1) {
    const { all, some } = narrowerPieces(rules[i], pattern, covers);
    if (applies(rules[i]) && !all) break;
    if (some) index = i + 1;
  }
  return index;
};

// 整條規則除了網域以外都是沿用值（空值或 *，與 mergeRules 判斷「不覆蓋」的條件相同）
const inheritsEverything = (rule) =>
  Object.entries(rule).every(
    ([key, value]) =>
      key === "pattern" ||
      key === "enabled" ||
      !value ||
      value === GLOBAL_KEY ||
      (typeof value === "string" && value.trim() === "")
  );

// 這條個人規則是不是只靠面板的開關建立的：網域是面板寫得出來的那幾種，而且除了「一律翻譯這個網站」
// 和跟著它記住的「隱藏原文」「滑鼠停留時顯示原文」，其他都是沿用值。
// 使用者自己在設定頁寫的規則，網域不是那幾種的（例如一條管好幾個網站）不算；寫得一模一樣的分不出來，也算
const isMadeBySwitches = (rule, href) => {
  // 2.3.x 的面板還存過兩種現在不給的寫法：foo.com.tw 可以選 *.com.tw（第一段換成 *），
  // 內網只有一個字的主機存成 nas（沒有點，下面不會動到它）
  const older = httpHostOf(href)
    ?.replace(/:\d+$/, "")
    .replace(/^[^.]+(?=\.[^.]+\.)/, "*");
  return (
    [...getDomainOptions(href), older].includes(rule.pattern.trim()) &&
    inheritsEverything({
      ...rule,
      transOpen: "",
      transOnly: "",
      transOnlyRevert: "",
    })
  );
};

/**
 * 讀出一個網址目前的三層規則：
 * - baseline：沒有個人規則時會沿用的規則（全域規則加上比對到的訂閱／內建規則）
 * - rules：全部個人規則
 * - matched：這個網址實際套用的那條個人規則（與 matchRule 相同，取第一條比對到的；沒有就是 undefined）
 * 訂閱設定讀儲存裡最新的，不用分頁載入當時的那一份。
 * @param {string} href
 * @returns {Promise<{baseline: Object, rules: Array<Object>, matched: Object|undefined}>}
 */
const readSiteRuleLayers = async (href) => {
  const setting = await getSettingWithDefault();
  const [baseline, rules] = await Promise.all([
    matchRule(href, setting, { skipPersonal: true }),
    getRulesWithDefault(),
  ]);
  return { baseline, rules, matched: findMatchingRule(rules, href) };
};

/**
 * 這個網址下次打開時會不會自動翻譯（儲存裡的規則合併後的 transOpen，不是分頁當下的開關），
 * 以及它套用的是哪一條個人規則。給 Popup 的「一律翻譯這個網站」開關顯示用。
 * @param {string} href 頁面網址
 * @returns {Promise<{transOpen: boolean, pattern: string, autoPatterns: Array<string>}>}
 *   pattern 是套用中的個人規則網域，沒有就是空字串；
 *   autoPatterns 是「套用到哪個網站」選得到的範圍裡，自己有一條規則、而且開著自動翻譯的那幾個
 *   （選著它關掉時會一起關，見 writeSiteRule 的 alsoTurnsOff）
 */
export const getSiteRuleState = async (href) => {
  const { baseline, rules, matched } = await readSiteRuleLayers(href);
  const opens = (rule) => mergeRules(baseline, rule).transOpen === "true";
  return {
    transOpen: opens(matched),
    pattern: matched?.pattern || "",
    autoPatterns: getDomainOptions(href).filter((option) => {
      const own = rules.find((rule) => hasPattern(rule, option));
      return Boolean(own) && own.enabled !== false && opens(own);
    }),
  };
};

// saveRule 遇到同網域、但被使用者停用的個人規則時丟出的錯誤訊息。
// 會經過背景頁訊息傳回網頁面板，所以用固定字串比對，不用錯誤類別
export const SAVE_RULE_DISABLED_ERROR =
  "save rule: a disabled rule with this pattern exists";

/**
 * 把 Popup／網頁面板對目前網站的修改存成個人規則（「記住本站設定」與「一律翻譯這個網站」共用）。
 * 外面一律呼叫下面的 saveRule，它會排隊。
 *
 * - 只存 SITE_RULE_KEYS，其餘欄位不碰（見上方說明）。
 * - 每個值跟「沒有個人規則時會沿用的值」比：一樣就存 *（沿用），不一樣才存下來。
 *   以前是跟全域規則比，訂閱／內建規則把某一項設成別的值時，使用者改回全域的值會被存成 *，
 *   重新整理後又變回訂閱規則的值（例如選用 ON 訂閱源後，想關掉某個網站的自動翻譯）。
 * - 寫在哪一條：這個網址目前套用的個人規則網域剛好是 pattern 就原地改（位置不動）。套用的是另一條
 *   （比較寬的網域）時，另存一條放在它前面，內容從那一條複製過來：個人規則之間不會合併，只取
 *   第一條比對到的，從空白規則開始存的話，原本那條的術語、選擇器、樣式在這個網域就全部失效了。
 *   都沒有才從空白規則開始。以前用子字串比對找舊規則，存 readnow.kobo.com 會改到 kobo.com 那一條。
 * - 選的範圍比這個網址自己的規則大（在書裡選 *.kobo.com）：兩條都存。自己那一條留在前面、原地改，
 *   這一頁才會照剛存的；給其他網站的那一條不從它複製，不然「一律翻譯」會一起帶過去，
 *   別的網站一打開就自動翻譯。放在第幾條見 findRuleIndex。
 * - 同網域但被前面比較寬的規則蓋住的舊規則：以它自己的內容為底改，搬到前面才會生效
 *   （規則的網域不能重複，設定頁與 checkRules 都這樣要求）。它自己的術語、選擇器、樣式都保留；
 *   「自動翻譯」這次沒有要改的話，照這個網站現在的樣子，不會因為它又生效就悄悄打開。
 * - 要新增的整條都是沿用值時不存：沒有任何作用，還會蓋住後面的規則。
 * - 同網域但被使用者停用的舊規則：不存，丟出 SAVE_RULE_DISABLED_ERROR，請使用者到設定頁處理。
 *   直接重新啟用會連同它裡面的舊選擇器、樣式一起悄悄生效；另存一條又會讓網域重複或丟掉它的內容。
 * - 存下來的規則一律帶齊 DEFAULT_RULE 的欄位，設定頁的規則編輯器看到的形狀不變。
 *   其他個人規則不會被改寫或搬移。
 *
 * @param {Object} params
 * @param {string} params.href 頁面網址。🔒 背景頁要用瀏覽器給的 sender 網址，不能用訊息裡帶的
 * @param {string} params.pattern 新增規則時要用的網域（面板「套用到哪個網站」選的那一項）
 * @param {Object} params.values 要存的欄位與值，會再過一次 pickSiteRuleValues
 * @param {boolean} [params.inPlace=false] 「一律翻譯這個網站」與跟著它記住的「隱藏原文」用：
 *   有套用中的個人規則就只改那一條（不管它的網域寫法），沒有才用 pattern 新增；
 *   改完整條都是沿用值就移除，不留空規則。
 *   這個網站自己的規則被套用中的那一條整個蓋住時例外，改的是它自己的（舊版在 Kobo 商店頁存 *.kobo.com
 *   會蓋住書的 readnow.kobo.com；改到前面那一條的話，商店頁也會跟著自動翻譯）。
 *   關掉「一律翻譯這個網站」（transOpen 存成 "false"）時，只靠開關建立的規則連「隱藏原文」一起收回；
 *   移除之後輪到的那一條和使用者要的相反的話，改成留著並明確存成要的值。
 *   關掉時選的範圍另外有一條也在自動翻譯的規則：一起關掉。這個網站自己有規則時選 *.網域 打開，存下來的
 *   就是兩條；只關自己那一條的話，其他子網域照樣一打開就翻譯
 * @param {Function} [syncRules] 存檔後觸發的雲端同步。背景頁直接傳入 sync.js 的 trySyncRules；
 *   其餘環境經由 syncPolyfill（擴充功能前台請背景頁代為同步，油猴在本地同步）。
 *   本檔會被打包進 content.js，不能直接 import sync.js，否則會連同 webdav 一起打包。
 * @returns {Promise<{pattern: string, removed: boolean}>} 實際寫入（或移除）的那條規則的網域；
 *   關掉了兩條時是範圍大的那一條
 */
const writeSiteRule = async (
  { href, pattern, values, inPlace = false } = {},
  syncRules = trySyncRulesPolyfill
) => {
  const newPattern = typeof pattern === "string" ? pattern.trim() : "";
  if (
    typeof href !== "string" ||
    !href ||
    !newPattern ||
    isAllchar(newPattern, GLOBAL_KEY)
  ) {
    throw new Error("save rule: page url or pattern is missing");
  }
  const picked = pickSiteRuleValues(values);
  if (Object.keys(picked).length === 0) {
    throw new Error("save rule: nothing to save");
  }

  const { baseline, rules, matched } = await readSiteRuleLayers(href);
  const [applies, covers] = [appliesTo(href), coversOn(href)];
  const samePattern = rules.find((rule) => hasPattern(rule, newPattern));
  // 這個網域已經有規則，卻被套用中的那一條整個蓋住，完全沒有作用
  const isHidden =
    Boolean(matched && samePattern) &&
    !hasPattern(matched, newPattern) &&
    samePattern.enabled !== false &&
    splitPattern(matched.pattern).some((piece) =>
      covers(piece.trim(), newPattern)
    );
  const updatesMatched =
    Boolean(matched) &&
    (hasPattern(matched, newPattern) || (inPlace && !isHidden));
  const buildRule = (source, rulePattern) => {
    const rule = {
      ...DEFAULT_RULE,
      ...source,
      pattern: rulePattern,
      enabled: true,
    };
    Object.entries(picked).forEach(([key, value]) => {
      rule[key] = value === baseline[key] ? DEFAULT_RULE[key] : value;
    });
    return rule;
  };

  const opensWith = (rule) => mergeRules(baseline, rule).transOpen;

  let nextRules;
  let result;
  if (updatesMatched) {
    const turnsOff = inPlace && picked.transOpen === "false";
    nextRules = [...rules];
    const updateInPlace = (source) => {
      const index = nextRules.indexOf(source);
      const rule = buildRule(source, source.pattern);
      // 關掉「一律翻譯這個網站」，而這條規則是開關自己建立的：跟著記住的「隱藏原文」也還原，
      // 下次打開才會和沒設定過一樣。裡面有別的設定（按過「記住本站設定」等）就都留著
      if (turnsOff && isMadeBySwitches(rule, href)) {
        rule.transOnly = DEFAULT_RULE.transOnly;
        rule.transOnlyRevert = DEFAULT_RULE.transOnlyRevert;
      }
      // 開關關掉後整條都是沿用值：這條規則已經沒有作用，移除，不在設定頁留一條空規則
      let removed = inPlace && inheritsEverything(rule);
      // 拿掉之後會輪到後面的另一條（以前的版本會存下大小兩個範圍），它的「自動翻譯」可能正好相反：
      // 留著這一條、明確存成使用者要的，不然提示說已經打開（或取消），開關卻沒有變
      if (
        removed &&
        picked.transOpen &&
        opensWith(nextRules.slice(index + 1).find(applies)) !== picked.transOpen
      ) {
        rule.transOpen = picked.transOpen;
        removed = false;
      }
      nextRules.splice(index, 1, ...(removed ? [] : [rule]));
      return { pattern: rule.pattern, removed };
    };

    // 選的範圍自己還有一條也在自動翻譯：先關它。它排在這個網站自己那一條的後面，
    // 那一條能不能整條拿掉，要看它關掉之後的樣子
    const alsoTurnsOff =
      turnsOff &&
      samePattern &&
      samePattern !== matched &&
      samePattern.enabled !== false &&
      opensWith(samePattern) === "true";
    const wide = alsoTurnsOff ? updateInPlace(samePattern) : null;
    const own = updateInPlace(matched);
    result = wide || own;
  } else {
    if (samePattern?.enabled === false) {
      throw new Error(SAVE_RULE_DISABLED_ERROR);
    }
    const others = rules.filter((rule) => rule !== samePattern);
    // 這個網址自己的規則範圍比較小：它會留在前面，所以也要改，這一頁才會照剛存的
    const own =
      matched && narrowerPieces(matched, newPattern, covers).all
        ? matched
        : null;
    // 新存一條時的底：同網域但被蓋住的舊規則 > 原本套用的、範圍不比它小的個人規則 > 空白規則
    const wider = others.find(
      (rule) => applies(rule) && !narrowerPieces(rule, newPattern, covers).all
    );
    const nextRule = buildRule(samePattern || wider || {}, newPattern);
    if (isHidden && !picked.transOpen) {
      nextRule.transOpen = matched.transOpen || DEFAULT_RULE.transOpen;
    }
    // 要新增的全是沿用值，後面也沒有要蓋住的規則：不會有任何作用，不必存
    // （開關的畫面可能是舊的，例如規則剛在設定頁被刪掉，也走這裡）
    const isUseless = !samePattern && !wider && inheritsEverything(nextRule);
    if (isUseless && !own) {
      return { pattern: newPattern, removed: false };
    }
    nextRules = others.map((rule) =>
      rule === own ? buildRule(own, own.pattern) : rule
    );
    if (!isUseless) {
      nextRules.splice(findRuleIndex(others, newPattern, href), 0, nextRule);
    }
    result = { pattern: newPattern, removed: false };
  }
  await setRules(nextRules);

  // 触发跨端/多终端规则同步
  syncRules();

  return result;
};

// 存規則是「先讀再寫」，排隊一次做一件（同 libs/storage.js 的 updateObj）：面板上連按幾個開關時，
// 後面那次才讀得到前面存好的，不會拿舊的內容蓋掉它，最後留下的也一定是最後按的那一下
let lastSave = Promise.resolve();

/**
 * 把面板上的修改存成個人規則。參數、存哪些欄位、寫在哪一條見 writeSiteRule。
 * @param {Object} params
 * @param {Function} [syncRules]
 * @returns {Promise<{pattern: string, removed: boolean}>}
 */
export const saveRule = (params, syncRules) => {
  const run = () => writeSiteRule(params, syncRules);
  lastSave = lastSave.then(run, run);
  return lastSave;
};
