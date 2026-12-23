/**
 * @file selectionText.js
 * @description 劃詞時只讀使用者選到的原文，把 Cocogo 自己插進網頁的譯文濾掉。
 *
 * 雙語對照時，譯文容器（class 是 cocogo-wrapper）就插在段落裡、原文的後面。
 * 連按三下選整段、或拖曳跨到下一段時，selection.toString() 會把原文和譯文一起帶出來：
 * 翻譯框把這段原文夾譯文的文字再送去翻一次（多花額度、結果也怪）；
 * AI 字典拿段落當上下文時也夾著譯文，而上下文是字典快取鍵的一部分，
 * 同一個字會因為旁邊的譯文還在載入或已經寫完而各算一次。
 *
 * - 選取的文字：範圍裡沒有 Cocogo 的節點時，結果和原本的 selection.toString() 完全一樣。
 * - AI 字典的上下文：段落裡有沒有 Cocogo 的譯文都走同一套過濾，只放畫面上看得到的文字
 *   （見 readContextText）；找不到文字所在的一段時不送上下文，不會拿整個網頁的開頭充數。
 * - 「隱藏原文」時原文已經從網頁拿掉、畫面上只剩譯文，使用者選的就是譯文，
 *   這種譯文容器照樣算數；選取的文字濾完什麼都不剩時也退回原本的選取文字。
 * - 章節可能是 XHTML（XML 文件），標籤名稱一律轉小寫再比；這裡只讀不寫。
 */
import { DOM_PREFIX } from "../config/brand";

// 與 libs/translator.js 的 KISS_CLASS.warpper、KISS_CLASS.hoverBubble 相同（測試會核對）；
// 不直接引用 Translator，免得劃詞翻譯框的模組把整個翻譯器拉進來
export const INJECTED_WRAPPER_CLASS = `${DOM_PREFIX}-wrapper`;
export const INJECTED_BUBBLE_CLASS = `${DOM_PREFIX}-hover-bubble`;
const INJECTED_SELECTOR = `.${INJECTED_WRAPPER_CLASS}, .${INJECTED_BUBBLE_CLASS}`;

// 找上下文時當成「一段」的容器（沿用劃詞原本的清單）
const CONTEXT_CONTAINER_SELECTOR =
  "p, li, blockquote, article, section, main, div";

// 內容不會顯示在畫面上的標籤（selection.toString() 也不會帶出來）；
// 下拉選單的選項、輸入框的預設文字瀏覽器也不算在選取的文字裡。
// SVG 的 <title>、<desc> 是給輔助工具的說明，畫面上也看不到
const UNRENDERED_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "title",
  "desc",
  "select",
  "textarea",
]);
// 區塊層級的標籤：前後各算一次換行，段落與段落才不會黏在一起
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "td",
  "th",
  "tr",
  "ul",
]);

// 上面的清單都找不到時（例如電子書章節直接放在 <body> 裡的標題、用表格排版的網頁），
// 改用文字所在最近的區塊元素（標題、表格的一格……）。<body>、<html> 不在裡面，
// 所以再找不到就是沒有上下文，不會拿整個網頁當上下文
const CONTEXT_FALLBACK_SELECTOR = Array.from(BLOCK_TAGS).join(", ");

const tagOf = (node) => (node?.nodeName || "").toLowerCase();

const toElement = (node) =>
  node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement || null;

/**
 * 元素算出來的樣式；讀不到（文件已經卸載、沒有視窗）時回傳 null，呼叫端當作看得到。
 */
const styleOf = (element) => {
  try {
    return (
      element.ownerDocument?.defaultView?.getComputedStyle(element) || null
    );
  } catch {
    return null;
  }
};

// 收起來的 <details>：畫面上只看得到它的 <summary>
const isClosedDetails = (element, tag) =>
  tag === "details" && !element.hasAttribute("open");

/**
 * content-visibility: hidden（包括 hidden="until-found" 收起來、還沒展開的段落）：
 * 元素本身還在版面上，裡面的內容不畫出來，使用者看不到也選不到。
 * Chrome 算得出這個值；讀不到時（例如 jsdom 不支援這個屬性）當作看得到
 */
const hidesContents = (style) =>
  (style?.contentVisibility ||
    style?.getPropertyValue?.("content-visibility")) === "hidden";

/**
 * 這個元素自己的文字，瀏覽器會不會算進選取的文字：
 * visibility 藏起來的、不讓使用者選取的（user-select: none）都不算。
 * 這兩個樣式子元素可以自己改回來，所以每一層各看各的，不是整棵子樹跳過。
 */
const isTextSelectable = (style) => {
  if (!style) return true;
  if (style.visibility === "hidden" || style.visibility === "collapse") {
    return false;
  }
  return (style.userSelect || style.webkitUserSelect) !== "none";
};

/**
 * 譯文容器是不是取代了原文（「僅顯示譯文」）：這時容器裡的分隔（<br> 或空白）是藏起來的，
 * 見 libs/translator.js 建立容器與切換顯示方式的地方。
 */
const replacesOriginal = (wrapper) =>
  Array.from(wrapper.children || []).some((child) =>
    child.hasAttribute?.("hidden")
  );

/**
 * 這個元素是不是 Cocogo 加在原文旁邊的內容（雙語對照的譯文、懸停翻譯的氣泡）。
 */
const isBesideOriginal = (element) => {
  const classes = element?.classList;
  if (!classes) return false;
  if (classes.contains(INJECTED_BUBBLE_CLASS)) return true;
  return classes.contains(INJECTED_WRAPPER_CLASS) && !replacesOriginal(element);
};

/**
 * 節點底下有沒有要濾掉的 Cocogo 內容；可以再用 intersects 限定範圍。
 * 節點自己就在譯文裡（在譯文裡選字）時找不到東西，呼叫端因此照原樣處理。
 */
const hasContentBesideOriginal = (root, intersects = () => true) => {
  const element = toElement(root);
  if (!element?.querySelectorAll) return false;
  return Array.from(element.querySelectorAll(INJECTED_SELECTOR)).some(
    (node) => isBesideOriginal(node) && intersects(node)
  );
};

/**
 * 從 root 往下收集文字，跳過 Cocogo 加在原文旁邊的內容與不會顯示的標籤。
 * 連續的空白併成一個（和畫面上看到的一樣，<pre> 裡除外），區塊之間與 <br> 換行。
 *
 * 瀏覽器的 selection.toString() 只給畫面上看得到、選得到的文字；這裡是自己走 DOM，
 * 所以藏起來的內容（display: none、visibility: hidden、content-visibility: hidden、
 * 收起來的 <details>）與不讓選取的文字（user-select: none）也要自己跳過，
 * 不然使用者沒看到、沒選到的網頁文字會被送去翻譯或當成 AI 字典的上下文。
 * 起點本身是 Cocogo 的譯文時（在譯文裡選字）照讀，只跳過起點底下的譯文與氣泡。
 *
 * @param {Node} root 起點
 * @param {(node: Node) => boolean} include 節點是否在範圍內
 * @param {(textNode: Text) => string} read 取出文字節點在範圍內的那一段
 * @param {number} [limit] 收集到這麼多字就停（上下文只用得到開頭一段）
 * @returns {string}
 */
const collectText = (root, include, read, limit = Infinity) => {
  let output = "";
  let pendingBreak = false;

  const append = (raw, preformatted) => {
    let text = preformatted ? raw : raw.replace(/[ \t\r\n\f]+/g, " ");
    if (!preformatted && (pendingBreak || output.endsWith(" "))) {
      text = text.replace(/^ /, "");
    }
    if (!text) return;
    if (pendingBreak) {
      output = output.replace(/ $/, "");
      if (output) output += "\n";
      pendingBreak = false;
    }
    output += text;
  };

  // selectable：這個節點所在的元素，文字算不算數（見 isTextSelectable）
  // isRoot：起點本身（見上面：起點是譯文時照讀）
  const visit = (node, preformatted, selectable, isRoot = false) => {
    if (output.length >= limit || !include(node)) return;

    if (node.nodeType === Node.TEXT_NODE) {
      if (selectable) append(read(node), preformatted);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = tagOf(node);
    if (UNRENDERED_TAGS.has(tag)) return;
    if (!isRoot && isBesideOriginal(node)) return;
    const style = styleOf(node);
    if (style?.display === "none") return;
    if (tag === "br") {
      pendingBreak = true;
      return;
    }

    const isBlock = BLOCK_TAGS.has(tag);
    const summaryOnly = isClosedDetails(node, tag);
    const childSelectable = isTextSelectable(style);
    if (isBlock) pendingBreak = true;
    if (!hidesContents(style)) {
      node.childNodes.forEach((child) => {
        if (summaryOnly && tagOf(child) !== "summary") return;
        visit(child, preformatted || tag === "pre", childSelectable);
      });
    }
    if (isBlock) pendingBreak = true;
  };

  // 起點是文字節點時（選取範圍都在同一個文字節點裡），它所在的元素已經是使用者選得到的
  visit(root, Boolean(toElement(root)?.closest?.("pre")), true, true);
  return output;
};

/**
 * 讀選取的文字（已去頭尾空白）。範圍裡有雙語對照的譯文時只留原文；
 * 沒有、或讀不出來時，就是原本的 selection.toString().trim()。
 *
 * @param {Selection|null|undefined} selection
 * @returns {string}
 */
export function readSelectionText(selection) {
  const raw = selection?.toString()?.trim() || "";
  if (!raw) return "";

  try {
    if (!selection.rangeCount) return raw;
    const range = selection.getRangeAt(0);
    const root = range?.commonAncestorContainer;
    if (!root || typeof range.intersectsNode !== "function") return raw;

    const inRange = (node) => range.intersectsNode(node);
    if (!hasContentBesideOriginal(root, inRange)) return raw;

    const cleaned = collectText(root, inRange, (textNode) => {
      const start = textNode === range.startContainer ? range.startOffset : 0;
      const end =
        textNode === range.endContainer
          ? range.endOffset
          : textNode.data.length;
      return textNode.data.slice(start, end);
    }).trim();

    // 濾完是空的：照原本的選取文字，查詢不會因此失效
    return cleaned || raw;
  } catch {
    return raw;
  }
}

/**
 * 兩份原文是不是同一段時，拿這個比：空白全部拿掉、字母一律大寫。
 * 同一段選取，瀏覽器給的（範圍裡沒有譯文時）和這裡走 DOM 收集的（濾掉譯文時）寫法會差一點：
 * 換行的算法不同；網頁用 text-transform 顯示成大寫的標題，瀏覽器給的是大寫，DOM 裡是原本的寫法
 * （轉大寫而不是小寫：德文的 ß 顯示成大寫是 SS，轉小寫對不起來）。
 *
 * @param {string|null|undefined} text
 * @returns {string}
 */
export const comparableText = (text) =>
  (text || "").replace(/\s+/g, "").toUpperCase();

/**
 * 找出節點所在的「一段」，當成 AI 字典上下文的來源。
 * 在雙語對照的譯文裡選字時，這一段就是那段譯文本身，不是外面夾著原文的段落。
 * 不在段落、清單、div 這類容器裡時，改用最近的區塊元素（例如標題、表格的一格）；
 * 再找不到就回傳 null（不送上下文），<body>、<html> 不算一段。
 *
 * @param {Node|null|undefined} node 選取範圍的共同祖先，或事件目標
 * @returns {Element|null}
 */
export function findContextContainer(node) {
  const element = toElement(node);
  if (typeof element?.closest !== "function") return null;
  return (
    element.closest(`.${INJECTED_WRAPPER_CLASS}`) ||
    element.closest(CONTEXT_CONTAINER_SELECTOR) ||
    element.closest(CONTEXT_FALLBACK_SELECTOR)
  );
}

/**
 * 讀一段裡畫面上看得到的文字，當成 AI 字典的上下文。段落裡有沒有 Cocogo 的譯文都一樣：
 * Cocogo 加在原文旁邊的譯文與氣泡、藏起來的內容（display: none、visibility: hidden、
 * content-visibility: hidden、收起來的 <details>）、不讓選取的文字、
 * 不會顯示的標籤（<script>、<style> 這類）都不算（見 collectText）。
 * container 本身就是譯文（在譯文裡選字）時讀那段譯文。
 * 讀不出來或什麼都不剩時回傳空字串（不送上下文），不會退回 textContent。
 * 呼叫端自己整理空白與長度。
 *
 * @param {Element|null|undefined} container
 * @param {number} [limit] 最多收集多少字
 * @returns {string}
 */
export function readContextText(container, limit = Infinity) {
  if (!container) return "";

  try {
    return collectText(
      container,
      () => true,
      (textNode) => textNode.data,
      limit
    );
  } catch {
    return "";
  }
}
