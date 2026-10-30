/**
 * @file networkRules.js
 * @description 把「停用 CSP 名單」「停用 Origin 名單」轉成 declarativeNetRequest 動態規則（純函式）。
 *
 * DNR 的 urlFilter 沒有錨點時是子字串比對：像 "http" 這樣的項目會套用到所有網址，
 * 變成移除每個網站的 CSP、改寫每個 XHR 的 Origin。所以每個項目都先驗證成單純的
 * http(s) 網址或網域，再轉成有錨點、比對不到無關網站的 urlFilter：
 * - 含協定的網址（https://dict.youdao.com）只比對這個來源：`|https://dict.youdao.com^`；
 *   有路徑時比對該來源下的路徑開頭：`|https://example.com/api`
 * - 只寫網域（dict.youdao.com）比對這個網域與它的子網域，http 與 https 都算：`||dict.youdao.com^`
 * 萬用字元與 DNR 的特殊符號（* | ^）、其他協定、帳密、查詢字串與錨點一律不接受；
 * 只寫網域時也不接受單段主機名（含協定的 http://nas:5000 只比對這台主機，可以接受）。
 * 舊版說明允許萬用字元，意思明確的舊寫法會先換成新格式（見 normalizeLegacyEntry）。
 */

// 每份名單最多套用幾個項目，避免灌爆動態規則數量上限
export const MAX_NETWORK_RULE_ENTRIES = 100;

// 單一項目的長度上限
const MAX_ENTRY_LENGTH = 512;

// 需要從 HTTP 回應標頭移除的 CSP 鍵名
export const CSP_REMOVE_HEADERS = Object.freeze([
  "content-security-policy",
  "content-security-policy-report-only",
  "x-webkit-csp",
  "x-content-security-policy",
]);

// 空白、萬用字元、DNR 的錨點與分隔符號、反斜線、查詢字串、錨點、帳密
const FORBIDDEN_CHARS = /[\s*|^\\?#@]/;
const SCHEME_PREFIX = /^([a-z][a-z0-9+.-]*):\/\//i;
const ALLOWED_SCHEMES = new Set(["http", "https"]);
// 只寫網域時：主機名稱、可選的連接埠、可選的路徑
const BARE_ENTRY = /^[^/:]+(?::\d{1,5})?(?:\/.*)?$/;

// 主機名稱的一段；底線不合 DNS 規範，但區網主機常用，瀏覽器也接受
const DOMAIN_LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const DOMAIN_NAME = new RegExp(`^(?:${DOMAIN_LABEL}\\.)+${DOMAIN_LABEL}$`);
const SINGLE_LABEL = new RegExp(`^${DOMAIN_LABEL}$`);
const IPV4_ADDRESS = /^(?:\d{1,3}\.){3}\d{1,3}$/;

// 至少兩段的網域（最後一段不能全是數字）、IPv4 位址或 localhost；
// 單段名稱（"com"、"http"）在網域錨點下會比對到整個頂級網域，只寫網域時不接受。
// 含協定時規則是 |https://nas^，只比對這台主機，單段名稱也可以
const isAllowedHostname = (hostname, bare) =>
  hostname === "localhost" ||
  IPV4_ADDRESS.test(hostname) ||
  (DOMAIN_NAME.test(hostname) && !/^\d+$/.test(hostname.split(".").pop())) ||
  (!bare && SINGLE_LABEL.test(hostname) && !/^\d+$/.test(hostname));

// 舊版說明允許「*」，只換掉意思明確的兩種寫法，其餘的「*」照樣不接受：
// - 結尾的「/*」（任何路徑）→ 拿掉
// - 主機開頭的「*.」（所有子網域）→ 只寫網域（新格式本來就包含子網域），協定一併拿掉
const LEGACY_ANY_PATH = /\/\*$/;
const LEGACY_SUBDOMAINS = /^(?:https?:\/\/)?\*\./i;

const normalizeLegacyEntry = (entry) =>
  entry.replace(LEGACY_ANY_PATH, "").replace(LEGACY_SUBDOMAINS, "");

/**
 * 把儲存的名單（換行或英文逗號分隔的字串，或字串陣列）拆成項目。
 * @param {unknown} value
 * @returns {string[]}
 */
export function parseNetworkRuleList(value) {
  const items =
    typeof value === "string"
      ? value.split(/\n|,/)
      : Array.isArray(value)
        ? value.filter((item) => typeof item === "string")
        : [];
  return items.map((item) => item.trim()).filter(Boolean);
}

const parseUrl = (text) => {
  try {
    return new URL(text);
  } catch {
    return null;
  }
};

// 項目 → 解析後的網址與是否只寫了網域；格式不符時回傳 null
const parseEntry = (entry) => {
  if (entry.length > MAX_ENTRY_LENGTH || FORBIDDEN_CHARS.test(entry)) {
    return null;
  }
  const scheme = entry.match(SCHEME_PREFIX)?.[1];
  if (scheme) {
    return ALLOWED_SCHEMES.has(scheme.toLowerCase())
      ? { url: parseUrl(entry), bare: false }
      : null;
  }
  return BARE_ENTRY.test(entry)
    ? { url: parseUrl(`https://${entry}`), bare: true }
    : null;
};

/**
 * 驗證單一項目並轉成 DNR 用的比對條件。
 * @param {string} entry 名單中的一個項目
 * @returns {{entry: string, urlFilter: string, origin: string, hostname: string}|null}
 *   格式不符時回傳 null
 */
export function toNetworkRuleTarget(entry) {
  const parsed = parseEntry(normalizeLegacyEntry(entry));
  const url = parsed?.url;
  if (!url || url.username || url.password || url.search || url.hash) {
    return null;
  }
  if (!isAllowedHostname(url.hostname, parsed.bare)) {
    return null;
  }
  // 沒有路徑時用 "^" 收尾，"example.com" 才不會比對到 "example.com.evil.example"
  const tail = url.pathname === "/" ? "^" : url.pathname;
  return {
    entry,
    urlFilter: parsed.bare ? `||${url.host}${tail}` : `|${url.origin}${tail}`,
    origin: url.origin,
    hostname: url.hostname,
  };
}

/**
 * 可註冊網域（取最後兩段，足以涵蓋有道等常見翻譯來源），用於 excludedInitiatorDomains，
 * 讓目標網站自己的所有子網域頁面都不受影響。IP 位址與 localhost 原樣回傳。
 * @param {string} hostname 已驗證的主機名稱
 * @returns {string}
 */
export function registrableDomainOf(hostname) {
  if (IPV4_ADDRESS.test(hostname)) {
    return hostname;
  }
  return hostname.split(".").slice(-2).join(".");
}

// 驗證、去除重複並套用數量上限
const collectTargets = (list) => {
  const targets = [];
  const invalid = [];
  const seen = new Set();
  parseNetworkRuleList(list).forEach((entry) => {
    const target = toNetworkRuleTarget(entry);
    if (!target) {
      invalid.push(entry);
    } else if (!seen.has(target.urlFilter)) {
      seen.add(target.urlFilter);
      targets.push(target);
    }
  });
  return {
    targets: targets.slice(0, MAX_NETWORK_RULE_ENTRIES),
    invalid,
    overflow: targets
      .slice(MAX_NETWORK_RULE_ENTRIES)
      .map((target) => target.entry),
  };
};

/**
 * 名單中不會套用的項目（格式不符，或超過數量上限），供設定頁在欄位下方提醒使用者。
 * @param {unknown} list 名單（字串或陣列）
 * @returns {string[]} 依「格式不符、超過上限」的順序
 */
export function findIgnoredNetworkEntries(list) {
  const { invalid, overflow } = collectTargets(list);
  return [...invalid, ...overflow];
}

/**
 * 「停用 CSP 名單」→ 移除頁面與 iframe 回應中 CSP 標頭的規則。
 * @param {unknown} list 名單（字串或陣列）
 * @param {number} startId 第一條規則的 ID
 * @returns {{rules: object[], invalid: string[], overflow: string[]}}
 *   invalid 是格式不符而略過的項目，overflow 是超過數量上限而略過的項目
 */
export function buildCspRules(list, startId) {
  const { targets, invalid, overflow } = collectTargets(list);
  const rules = targets.map((target, index) => ({
    id: startId + index,
    action: {
      type: "modifyHeaders",
      responseHeaders: CSP_REMOVE_HEADERS.map((header) => ({
        operation: "remove",
        header,
      })),
    },
    condition: {
      urlFilter: target.urlFilter,
      resourceTypes: ["main_frame", "sub_frame"],
    },
  }));
  return { rules, invalid, overflow };
}

/**
 * 「停用 Origin 名單」→ 把發往該網站的 XHR 的 Origin 改成該網站本身的規則。
 *
 * 目標網站自己的頁面發出的請求不改（excludedInitiatorDomains），
 * 否則反而會觸發該網站的跨域檢查失敗（CORS AllowOriginMismatch，見 issue #759）。
 *
 * @param {unknown} list 名單（字串或陣列）
 * @param {number} startId 第一條規則的 ID
 * @returns {{rules: object[], invalid: string[], overflow: string[]}}
 */
export function buildOriginRules(list, startId) {
  const { targets, invalid, overflow } = collectTargets(list);
  const rules = targets.map((target, index) => ({
    id: startId + index,
    action: {
      type: "modifyHeaders",
      requestHeaders: [
        { header: "Origin", operation: "set", value: target.origin },
      ],
    },
    condition: {
      urlFilter: target.urlFilter,
      resourceTypes: ["xmlhttprequest"],
      excludedInitiatorDomains: [registrableDomainOf(target.hostname)],
    },
  }));
  return { rules, invalid, overflow };
}
