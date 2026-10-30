/**
 * @file cssSanitize.js
 * @description 清理遠端取得（訂閱規則）的 CSS，讓它不能載入或外送任何資源（純函式、零依賴）。
 *
 * 訂閱規則的 injectCss 與樣式欄位會注入使用者造訪的網頁。CSS 不能執行程式碼，但能用 url()
 * 等寫法對外發出請求：搭配屬性選擇器（input[value^="a"]）就能把頁面內容一個字一個字送出去，
 * 單純的背景圖也會讓規則來源知道使用者看了哪些網頁。所以：
 * - 載入資源的函式 url()、src()、image()、image-set()（含 -webkit- 等前綴）整個換成 none
 * - @import 整段移除
 * - 其餘的選擇器、宣告、字串與註解原樣保留
 * 比對名稱前先解開 CSS 跳脫字元（u\72l( 就是 url(）；字串與註解裡的文字不會被當成語法。
 * 註解也原樣保留：夾在 ur 與 l( 之間的註解若被刪掉，就會拼出 url(。
 */

// 會載入外部資源的函式名稱（已解開跳脫、轉小寫）
const RESOURCE_FUNCTION = /^(?:-[a-z0-9]+-)?(?:url|src|image|image-set)$/;
const RESOURCE_REPLACEMENT = "none";

const isHexDigit = (ch) => /^[0-9a-f]$/i.test(ch);
const isNewline = (ch) => ch === "\n" || ch === "\r" || ch === "\f";
const isWhitespace = (ch) => ch === " " || ch === "\t" || isNewline(ch);
const isNameChar = (ch) => /^[a-z0-9_-]$/i.test(ch) || ch.charCodeAt(0) >= 0x80;

// 「\」後面接的不是換行、也不是結尾，才是有效的跳脫
const isEscapeAt = (css, i) =>
  css[i] === "\\" && i + 1 < css.length && !isNewline(css[i + 1]);

const codePointOf = (hex) => {
  const code = parseInt(hex, 16);
  const invalid =
    code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff);
  return invalid ? "�" : String.fromCodePoint(code);
};

// 讀一個跳脫序列，回傳 [解開後的字元, 結束位置]
const readEscape = (css, start) => {
  let i = start + 1;
  let hex = "";
  while (hex.length < 6 && i < css.length && isHexDigit(css[i])) {
    hex += css[i];
    i += 1;
  }
  if (!hex) {
    return [css[i], i + 1];
  }
  // 十六進位跳脫後面的一個空白屬於跳脫本身
  if (css[i] === "\r" && css[i + 1] === "\n") {
    return [codePointOf(hex), i + 2];
  }
  return [codePointOf(hex), isWhitespace(css[i] ?? "") ? i + 1 : i];
};

// 讀一段名稱（含跳脫），回傳 [解開後的名稱, 結束位置]
const readName = (css, start) => {
  let i = start;
  let name = "";
  while (i < css.length) {
    if (isEscapeAt(css, i)) {
      const [char, next] = readEscape(css, i);
      name += char;
      i = next;
    } else if (isNameChar(css[i])) {
      name += css[i];
      i += 1;
    } else {
      break;
    }
  }
  return [name, i];
};

// 字串的結束位置（含結尾引號）；沒有結尾時到換行或全文結束
const skipString = (css, start) => {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    if (css[i] === "\\") {
      i += 2;
    } else if (css[i] === quote) {
      return i + 1;
    } else if (isNewline(css[i])) {
      return i;
    } else {
      i += 1;
    }
  }
  return css.length;
};

const skipComment = (css, start) => {
  const end = css.indexOf("*/", start + 2);
  return end === -1 ? css.length : end + 2;
};

// 跳過字串、註解與跳脫，回傳下一個要檢查的位置；不是這三種時回傳 -1
const skipInert = (css, i) => {
  if (css[i] === "\\") return i + 2;
  if (css[i] === '"' || css[i] === "'") return skipString(css, i);
  if (css.startsWith("/*", i)) return skipComment(css, i);
  return -1;
};

// 從開括號之後跳到對應的結束括號之後；沒有對應時到全文結束
const skipBlock = (css, start, open, close) => {
  let depth = 1;
  let i = start;
  while (i < css.length && depth > 0) {
    const next = skipInert(css, i);
    if (next !== -1) {
      i = next;
      continue;
    }
    if (css[i] === open) depth += 1;
    if (css[i] === close) depth -= 1;
    i += 1;
  }
  return Math.min(i, css.length);
};

// @import 敘述的結束位置：分號或區塊之後；遇到外層區塊的結尾就停（不吃掉它）
const skipAtRule = (css, start) => {
  let i = start;
  while (i < css.length) {
    const next = skipInert(css, i);
    if (next !== -1) {
      i = next;
    } else if (css[i] === "(") {
      i = skipBlock(css, i + 1, "(", ")");
    } else if (css[i] === "{") {
      return skipBlock(css, i + 1, "{", "}");
    } else if (css[i] === ";") {
      return i + 1;
    } else if (css[i] === "}") {
      return i;
    } else {
      i += 1;
    }
  }
  return css.length;
};

// 從 i 開始的一段：回傳 [要輸出的文字, 結束位置]
const scanAt = (css, i) => {
  // 名稱可能以跳脫開頭（\75 rl( 就是 url(），要先於一般的「\」處理
  if (isNameChar(css[i]) || isEscapeAt(css, i)) {
    const [name, end] = readName(css, i);
    return css[end] === "(" && RESOURCE_FUNCTION.test(name.toLowerCase())
      ? [RESOURCE_REPLACEMENT, skipBlock(css, end + 1, "(", ")")]
      : [css.slice(i, end), end];
  }
  if (css[i] === "@") {
    const [name, end] = readName(css, i + 1);
    return name.toLowerCase() === "import"
      ? ["", skipAtRule(css, end)]
      : [css.slice(i, end), end];
  }
  const inert = skipInert(css, i);
  if (inert !== -1) {
    const end = Math.min(inert, css.length);
    return [css.slice(i, end), end];
  }
  return [css[i], i + 1];
};

/**
 * 移除 CSS 中會載入外部資源的寫法，其餘原樣保留。
 * @param {unknown} css 遠端取得的 CSS（整份樣式表或一串宣告）
 * @returns {string} 不是字串時回傳空字串
 */
export function sanitizeRemoteCss(css) {
  if (typeof css !== "string") {
    return "";
  }
  let out = "";
  let i = 0;
  while (i < css.length) {
    const [text, next] = scanAt(css, i);
    out += text;
    i = next;
  }
  return out;
}
