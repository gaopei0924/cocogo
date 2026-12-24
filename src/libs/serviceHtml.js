/**
 * @file serviceHtml.js
 * @description 清理翻譯服務回覆的 HTML：只留文字和簡單的文字格式。
 *
 * 整頁翻譯要保留連結、粗體，所以譯文是當成 HTML 寫進網頁的。DOMPurify 的預設設定擋得住程式碼，
 * 但圖片、影音、style 裡的 url() 都會留著：瀏覽器一看到就去那個網址抓檔案，不但附上使用者在那裡的 Cookie，
 * 網址裡還能夾帶這一段的內容。隱私權政策寫的是只連到列出的對象、而且不附 Cookie，所以服務自己寫的這些一律不要。
 * 不必是壞掉的服務才會遇到：網頁上教人寫 HTML 的 `<img src="…">` 本來是文字，模型把它還原成標籤就會了。
 *
 * 網頁自己的圖片、連結和樣式不經過這裡：送出前就換成占位符，清理之後才換回來
 * （見 translator.js 的 #restoreFromTranslation）。
 */

import DOMPurify from "dompurify";

// 清理之後要換回網頁標籤的位置
export const RESTORE_ATTR = "data-kiss-restore";

const TEXT_ONLY = {
  // 只影響文字怎麼呈現的標籤
  ALLOWED_TAGS: [
    // 行內
    ...["b", "strong", "i", "em", "u", "s", "strike", "del", "ins", "mark"],
    ...["small", "big", "sub", "sup", "code", "kbd", "samp", "var", "tt"],
    ...["q", "cite", "abbr", "dfn", "span", "font", "bdi", "bdo"],
    ...["ruby", "rt", "rp", "br", "wbr"],
    // 有的模型會把譯文分段，或寫成清單、表格
    ...["p", "div", "blockquote", "pre", "hr", "ul", "ol", "li"],
    ...["dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6"],
    ...["table", "thead", "tbody", "tfoot", "tr", "th", "td"],
  ],
  // 其他標籤拿掉，裡面的字留著；只有這幾種連裡面的字一起拿掉（本來就不是給人看的，或是重複的）。
  // DOMPurify 預設的清單還有公式（math、mi、mn、mo…），公式的字要留著，所以自己列
  FORBID_CONTENTS: [
    ...["annotation", "annotation-xml", "audio", "desc", "foreignobject"],
    ...["iframe", "noembed", "noframes", "noscript", "plaintext"],
    ...["script", "selectedcontent", "style", "svg", "template", "title"],
    ...["video", "xmp"],
  ],
  // 屬性都不留：除了 src、style，class 和 data-* 也可能讓網頁自己的程式去抓檔案（延遲載入圖片就是這樣做的）
  ALLOWED_ATTR: [RESTORE_ATTR],
  // 記號的內容只能是編號（DOMPurify 用這個規則檢查留下來的屬性）。寫了別的，例如 {1} 後面接 <img …>，
  // 換回 {1} 時引號會提早結束，後面寫的就變成真的標籤
  ALLOWED_URI_REGEXP: /^\d+$/,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

// 沒有收尾時，後面整段話都會算進標籤裡的那幾種（開頭和收尾都找）：
// 上面連字一起拿掉的，加上瀏覽器自己會這樣讀的
const SWALLOWING_TAGS = [
  ...TEXT_ONLY.FORBID_CONTENTS,
  ...["math", "select", "textarea"],
];
const SWALLOWING_TAG = new RegExp(
  `<(/?)(${SWALLOWING_TAGS.join("|")})(?![^\\s/>])`,
  "gi"
);

/**
 * 教人寫 HTML 的網頁上，模型把文字「<title>」還原成標籤的話，後面的譯文會整段不見：
 * 後面沒有收尾的，當成文字顯示。先記下每一種最後在哪裡收尾，回覆再長也只掃兩遍。
 *
 * @param {string} html
 * @returns {string}
 */
const showUnclosedTags = (html) => {
  const lastClosing = {};
  for (const { 1: slash, 2: name, index } of html.matchAll(SWALLOWING_TAG)) {
    if (slash) lastClosing[name.toLowerCase()] = index;
  }
  return html.replace(SWALLOWING_TAG, (tag, slash, name, index) =>
    slash || lastClosing[name.toLowerCase()] > index
      ? tag
      : `&lt;${tag.slice(1)}`
  );
};

/**
 * 🔒 只留文字和文字格式，不會載入任何東西。
 * 占位標籤（<i1>…</i1>）要先換成帶 RESTORE_ATTR 的 <span> 再傳進來，不然會被當成不認得的標籤拿掉。
 *
 * @param {string} html 翻譯服務回覆的 HTML
 * @returns {string}
 */
export const cleanServiceHtml = (html) =>
  DOMPurify.sanitize(showUnclosedTags(String(html ?? "")), TEXT_ONLY);

/**
 * HTML 裡有沒有字。只有標籤、空白的不算：回覆的只是一張圖片時，清理後就什麼都不剩。
 *
 * @param {string} html 清理過、換回網頁標籤的譯文
 * @returns {boolean}
 */
export const hasVisibleText = (html) =>
  html.replace(/<[^>]*>|&(?:nbsp|#9|#10);/g, "").trim() !== "";
