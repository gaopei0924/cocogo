/**
 * @file pageText.js
 * @description 閱讀器的章節裡，字排在哪裡：一頁最上面是哪個字、第幾個字在什麼位置。
 *
 * 章節是一欄一欄往右排的（見 libs/readerPage.js），所以「排在這一頁之前」就是在這一頁左緣的左邊。
 * findFirstShown、countBefore、rectAt 照 Kobo 網頁閱讀器記位置、回位置的規則（見 libs/readerPlace.js），
 * 差一個字就可能差一頁。
 *
 * 「一個字的位置」（spot）是 { node, index }：文字節點的第幾個字；圖片這類沒有文字的是元素本身、第 0 個。
 * 「一段文字」（texts）是照順序排好的文字節點，連起來算第幾個字。
 */

// 沒有文字也算「看得到的第一個」的元素
const GRAPHIC = /^(?:img|video|canvas|svg|br)$/i;

export const isText = (node) => node.nodeType === Node.TEXT_NODE;

const boxOf = (node) => {
  if (!isText(node)) return node.getBoundingClientRect();
  const range = node.ownerDocument.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
};

/**
 * 一頁第一個看得到的字（文字節點）或圖片：照文件順序，右緣過了這一頁左緣的第一個。
 * 這一頁是空白的時候回傳 null。一頁一頁往後找時可以從前一頁找到的（from）開始，不用每次都從頭
 */
export const findFirstShown = (doc, left, from = null) => {
  const walker = doc.createTreeWalker(
    doc.body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => {
      if (isText(node)) {
        return /\S/.test(node.nodeValue)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      }
      if (GRAPHIC.test(node.localName)) return NodeFilter.FILTER_ACCEPT;
      // 整個排在前面幾頁的元素，裡面不用一個一個看。內容比自己的框長的不算：
      // 書的樣式把外層固定成一頁高（height: 100%）時，框只在第一頁，裡面的字照樣往後面排
      const { width, height, right } = node.getBoundingClientRect();
      return (width || height) &&
        Math.floor(right) <= left &&
        node.scrollHeight <= node.clientHeight
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_SKIP;
    }
  );
  if (from) walker.currentNode = from;
  for (let node = from || walker.nextNode(); node; node = walker.nextNode()) {
    const { width, height, right } = boxOf(node);
    if (width && height && Math.floor(right) > left) return node;
  }
  return null;
};

// ---- 一段文字 ----

/** 元素裡有字的文字節點，照順序。isWanted 可以跳過其中幾個 */
export const listTexts = (root, isWanted = () => true) => {
  const texts = [];
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue && isWanted(node)) texts.push(node);
  }
  return texts;
};

export const lengthOf = (texts) =>
  texts.reduce((sum, { nodeValue }) => sum + nodeValue.length, 0);

/** 這個字（或元素）前面有幾個字 */
export const countTo = (texts, { node, index = 0 }) =>
  index +
  lengthOf(
    texts.filter(
      (text) =>
        text.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING
    )
  );

/** 第幾個字；沒有那麼多字時是最後一個，一個字都沒有時回傳 null */
export const spotIn = (texts, offset) => {
  let rest = Math.min(offset, lengthOf(texts) - 1);
  for (const node of texts) {
    const { length } = node.nodeValue;
    if (rest < length) return { node, index: rest };
    rest -= length;
  }
  return null;
};

/** 排到幾成（0 到 1）的那個字 */
export const spotAtShare = (texts, share) =>
  spotIn(texts, Math.floor(share * lengthOf(texts)));

// ---- 位置 ----

const rangeFrom = ({ node, index }) => {
  const range = node.ownerDocument.createRange();
  range.selectNode(node);
  if (isText(node)) range.setStart(node, index);
  return range;
};

/** 這個字的位置（從這個字開始的那一行）；沒有排出來時回傳 null */
export const rectOf = (spot) => rangeFrom(spot).getClientRects()[0] || null;

// 文字節點裡有幾個字排在這一頁之前。一欄一欄往右排，所以可以對半找
const countInText = (node, left) => {
  const { length } = node.nodeValue;
  if (boxOf(node).right <= left) return length;

  const range = node.ownerDocument.createRange();
  const isShown = (index) => {
    for (let at = index; at < length; at += 1) {
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const box = range.getBoundingClientRect();
      // 併掉的空白沒有位置，看它後面的字
      if (box.width || box.height) return box.left > left;
    }
    return true;
  };
  let low = 0;
  let high = length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isShown(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
};

/** 這個元素（或文字節點）有幾個字排在這一頁之前 */
export const countBefore = (node, left) => {
  if (isText(node)) return countInText(node, left);
  if (node.getBoundingClientRect().left >= left) return 0;

  let passed = 0;
  for (const text of listTexts(node)) {
    const count = countInText(text, left);
    passed += count;
    if (count < text.nodeValue.length) break;
  }
  return passed;
};

// 元素裡的第幾個字，照閱讀器的找法。剛好在兩段文字的交界時是後面那一段的開頭；
// 緊接著的是沒有文字的元素（<br>、圖片）或沒有東西了，才是前面那一段的最後
const findCounted = (el, offset) => {
  if (isText(el)) return { node: el, index: offset };
  let rest = offset;
  for (const child of el.childNodes) {
    const { length } = child.textContent;
    const isLast = !child.nextSibling?.textContent;
    if (length && (rest < length || (rest === length && isLast))) {
      return findCounted(child, rest);
    }
    rest -= length;
  }
  return offset ? null : { node: el, index: 0 };
};

/**
 * 閱讀器照「哪個元素的第幾個字」找到的位置。
 * 沒有那麼多字（換成比較短的譯文）、或沒有排出來時回傳 null
 */
export const rectAt = (el, offset) => {
  const spot = findCounted(el, offset);
  if (!spot) return null;
  const range = rangeFrom(spot);
  range.setEndAfter(el); // 那個字沒有位置（併掉的空白）時，看元素裡它後面的字
  return range.getClientRects()[0] || null;
};

/** 從這個字到另一個字之前，一共多高。跨了一欄的話是一整欄那麼高 */
export const heightBetween = (from, { node, index }) => {
  const range = rangeFrom(from);
  if (index) range.setEnd(node, index);
  else range.setEndBefore(node);
  // 沒有寬度的是另一個字開頭的那個點，它在下一欄
  const lines = [...range.getClientRects()].filter(({ width }) => width);
  if (!lines.length) return 0;
  return (
    Math.max(...lines.map(({ bottom }) => bottom)) -
    Math.min(...lines.map(({ top }) => top))
  );
};

// 從頭開始的那個詞有幾個字。中文沒有空白，照瀏覽器選詞的方式切
const wordLength = (text) => {
  if (typeof Intl.Segmenter !== "function") return Math.min(1, text.length);
  const words = new Intl.Segmenter(undefined, { granularity: "word" });
  const { value } = words.segment(text)[Symbol.iterator]().next();
  return value ? value.segment.length : 0;
};
const WORD_MAX = 40; // 只看後面這幾個字，不用把整段都切開

/**
 * 在這個字所在的詞後面把文字節點切開，之後可以在 node 後面放東西。只給 Cocogo 自己的譯文用。
 * - 不能切在字的前面：那個字剛好是一行的第一個時，放進去的會變成上一行的最後面，可能就是上一頁。
 * - 切在詞的後面，連按兩下選詞時才不會只選到半個
 */
export const splitWord = ({ node, index }) => {
  if (!isText(node)) return;
  const end = index + wordLength(node.nodeValue.slice(index, index + WORD_MAX));
  if (end < node.nodeValue.length) node.splitText(end);
};
