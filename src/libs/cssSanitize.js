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
 *
 * 匯入設定檔中的譯文樣式另用 sanitizeImportedStyleCode：它會經過 @emotion/css 處理，
 * 所以註解要先換成空白，大括號也要補齊。
 */

// 會載入外部資源的函式名稱（已解開跳脫、轉小寫）
const RESOURCE_FUNCTION = /^(?:-[a-z0-9]+-)?(?:url|src|image|image-set)$/;
const RESOURCE_REPLACEMENT = "none";

// CSS Syntax 3.3 的前處理：瀏覽器斷詞前先把 \r\n、\r、\f 換成 \n、NUL 換成 U+FFFD。
// 不先換掉的話，「\」接 \r\n 會被當成只跳脫 \r，字串在 \n 結束；
// 瀏覽器卻把它讀成續行，兩邊對字串結尾的判斷就不一樣了。
const preprocess = (css) => css.replace(/\r\n?|\f/g, "\n").replace(/\0/g, "�");

const isHexDigit = (ch) => /^[0-9a-f]$/i.test(ch);
// 前處理後換行只剩 \n
const isNewline = (ch) => ch === "\n";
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
 * 換行與 NUL 會先依 CSS 規格換掉（見 preprocess），對瀏覽器來說意思不變。
 * @param {unknown} input 遠端取得的 CSS（整份樣式表或一串宣告）
 * @returns {string} 不是字串時回傳空字串
 */
export function sanitizeRemoteCss(input) {
  if (typeof input !== "string") {
    return "";
  }
  const css = preprocess(input);
  let out = "";
  let i = 0;
  while (i < css.length) {
    const [text, next] = scanAt(css, i);
    out += text;
    i = next;
  }
  return out;
}

/**
 * CSS 裡有沒有會載入外部資源的寫法。只有換行格式不同（例如 Windows 的 \r\n）不算。
 * @param {unknown} input
 * @returns {boolean}
 */
export function hasExternalResources(input) {
  return (
    typeof input === "string" && sanitizeRemoteCss(input) !== preprocess(input)
  );
}

// 註解換成一個空白：@emotion/css 組 CSS 時會刪掉註解，ur/**/l( 就會被接成 url(；
// 換成空白後，兩邊都讀成分開的兩個字
const replaceComments = (css) => {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const next = skipInert(css, i);
    if (next === -1) {
      out += css[i];
      i += 1;
    } else {
      out += css.startsWith("/*", i) ? " " : css.slice(i, next);
      i = Math.min(next, css.length);
    }
  }
  return out;
};

// 補上沒關的大括號前先換行：換行會結束沒收尾的字串，多一個換行給結尾的「\」續行用掉
const CLOSE_PREFIX = "\n\n";

// 丟掉多出來的「}」、補上沒關的「{」，讓樣式不能跳出它所屬的 class
const balanceBraces = (css) => {
  let out = "";
  let depth = 0;
  let i = 0;
  while (i < css.length) {
    const next = skipInert(css, i);
    if (next !== -1) {
      out += css.slice(i, next);
      i = Math.min(next, css.length);
      continue;
    }
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") depth -= 1;
    if (depth >= 0) {
      out += css[i];
    } else {
      depth = 0;
    }
    i += 1;
  }
  return depth > 0 ? `${out}${CLOSE_PREFIX}${"}".repeat(depth)}` : out;
};

/**
 * 清理匯入的譯文樣式（customStyles[].styleCode）。
 *
 * 這段 CSS 會包成一個 class 插進網頁：一份經過 @emotion/css 插進網頁本身，
 * 一份直接放進樣式表（見 libs/style.js genTextClass）。除了 sanitizeRemoteCss 的處理，
 * 還會把註解換成空白（@emotion/css 會刪掉註解），並補齊大括號（多出來的「}」會讓後面的規則
 * 跳出這個 class，套用到整個網頁）。巢狀規則（&:hover { … }）照常保留。
 * @param {unknown} input 匯入檔中的樣式程式碼
 * @returns {string} 不是字串時回傳空字串
 */
export function sanitizeImportedStyleCode(input) {
  if (typeof input !== "string") {
    return "";
  }
  return balanceBraces(sanitizeRemoteCss(replaceComments(preprocess(input))));
}
