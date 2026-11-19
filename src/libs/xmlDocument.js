/**
 * @file xmlDocument.js
 * @description 讓譯文也能寫進 XML 文件（例如 application/xhtml+xml 的 EPUB 章節）。
 *
 * 瀏覽器把 XHTML 當成 XML 文件處理，和一般網頁（HTML 文件）有兩個差別會影響翻譯：
 * 1. tagName／nodeName 不會轉成大寫（<p> 的 tagName 是 "p"），比對標籤名稱前要先統一大小寫。
 * 2. innerHTML 以 XML 語法解析：<br>、<img ...> 這類沒有結尾的標籤、&nbsp; 這類具名實體
 *    都不是合法的 XML，寫入時會丟 SyntaxError，整段譯文就寫不進去。
 *
 * Kobo 網頁閱讀器（readnow.kobo.com）的章節很可能就是這種文件：閱讀器把章節內容包成 Blob，
 * 型別用書裡登記的 media-type（EPUB 內文是 application/xhtml+xml），再載入章節 iframe
 * （查證紀錄見 config/rules.js 的 Kobo 規則）。
 */

// XML 的 MIME 型別：text/xml、application/xml，或子型別以 +xml 結尾（MIME Sniffing 標準的定義）
const XML_MIME_PATTERN = /^(?:text|application)\/xml$|\+xml$/i;

/**
 * 文件是不是 XML 文件。
 * @param {Document|null|undefined} doc
 * @returns {boolean}
 */
export const isXmlDocument = (doc) =>
  typeof doc?.contentType === "string" &&
  XML_MIME_PATTERN.test(doc.contentType);

// HTML 解析器把 xmlns、xml:space 這類名稱當成沒有命名空間的一般屬性
// （SVG／MathML 元素上的 xmlns、xlink:href 會被放進正確的命名空間，不在此列）。
// XML 文件裡的元素序列化後（outerHTML）會帶 xmlns，原文的副本就是這樣把它帶進譯文的
const isXmlOnlyAttribute = (attr) =>
  attr.namespaceURI === null &&
  (attr.name === "xmlns" || attr.name.includes(":"));

/**
 * 把已清洗的 HTML 寫成元素的內容，HTML 文件與 XML 文件都適用。
 *
 * HTML 文件照舊寫 innerHTML。XML 文件改用 HTML 解析器先解析成節點（DOMParser 產生的文件
 * 不執行腳本、不載入資源），再匯入目標文件：匯入的元素仍屬於 HTML 命名空間，
 * 在 XHTML 文件裡的顯示與行為和原本一樣。名稱是 xmlns 或帶冒號、卻沒有命名空間的屬性
 * 在 XML 裡不合法（文件之後無法再序列化成合法的 XML），匯入時拿掉。
 *
 * 🔒 傳進來的必須是 trustedTypesHelper.createHTML 的結果（已經過 DOMPurify）；這裡不再清洗。
 *
 * @param {Element} element 要寫入的元素
 * @param {string|TrustedHTML} trustedHTML 已清洗的 HTML
 */
export const setElementHtml = (element, trustedHTML) => {
  const doc = element.ownerDocument;
  if (!isXmlDocument(doc)) {
    element.innerHTML = trustedHTML;
    return;
  }

  const parsed = new DOMParser().parseFromString(trustedHTML, "text/html");
  const fragment = doc.createDocumentFragment();
  parsed.body.childNodes.forEach((child) => {
    fragment.appendChild(doc.importNode(child, true));
  });
  fragment.querySelectorAll("*").forEach((el) => {
    Array.from(el.attributes)
      .filter(isXmlOnlyAttribute)
      .forEach((attr) => el.removeAttribute(attr.name));
  });
  element.textContent = "";
  element.appendChild(fragment);
};
