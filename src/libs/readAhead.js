/**
 * @file readAhead.js
 * @description 閱讀器的章節 iframe（Kobo）先翻好畫面後面的段落：翻到下一頁時譯文已經在了，
 * 不用每翻一頁都先看到原文、再等譯文出來。
 *
 * 一般網頁靠 IntersectionObserver 的 rootMargin 先翻畫面上下多出的一段。閱讀器把整章排成一欄一欄
 * （左右翻頁），再由外殼把目前這一頁以外的部分裁掉；rootMargin 只放大最外層的視窗範圍，
 * 中間被裁掉的部分不算，所以下一頁的段落一直不會被回報成「看得到」，要等翻過去才開始翻。
 *
 * 所以這裡不看位置，改照文件順序：從畫面上最後一個段落往後，取差不多一個畫面份量的原文。
 * - 份量是畫面上這些段落的原文字數（不算已經放進去的譯文），夾在 READ_AHEAD_MIN_CHARS 與
 *   READ_AHEAD_MAX_CHARS 之間。雙語對照時一個畫面大約只放得下一半的原文，算出來約一頁；
 *   還沒翻過的畫面算出來約兩頁（翻好之後版面變長，剛好接上）。
 *   「僅顯示譯文」時原文收在譯文容器裡、畫面上看不到，一樣要算（由呼叫端的 textLength 負責）：
 *   算出來是眼前這一頁譯文背後的原文，也是約一頁。
 * - 已經翻過或正在翻的段落也算進份量：譯文寫進去之後版面會動，觀察者又會回報一次，
 *   如果只算還沒翻的，每回報一次就再往後翻一段，最後把整章翻完。
 * - 由右往左排的書一樣適用：文件順序就是閱讀順序，跟下一頁在左邊還是右邊無關。
 */

// 至少先翻這麼多字：畫面上只有一張圖或一兩行字時，還是先翻好一小段
export const READ_AHEAD_MIN_CHARS = 600;
// 最多先翻這麼多字：畫面很大或字很小時，不要一次先翻好幾頁（使用者不一定會翻過去，翻了就要付費）
export const READ_AHEAD_MAX_CHARS = 6000;

const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING

/**
 * 挑出要先翻的段落。
 *
 * @param {Object} options
 * @param {Iterable<Element>} options.visible 畫面上的段落
 * @param {Document|DocumentFragment} options.root 從哪個文件往後找；不在這個文件裡的段落（例如 Shadow DOM）不算
 * @param {(el: Element) => boolean} options.isUnit 是不是翻譯器在觀察的段落
 * @param {(el: Element) => boolean} options.isDone 已經翻過、正在翻，或確定不用翻
 * @param {(el: Element) => number} options.textLength 段落的原文字數（不算譯文）
 * @param {(el: Element) => boolean} [options.skip] 連同裡面整個略過的元素（例如譯文容器）
 * @param {number} [options.minChars]
 * @param {number} [options.maxChars]
 * @returns {Element[]} 要先翻的段落，照文件順序；畫面上沒有段落時是空陣列
 */
export function pickReadAhead({
  visible,
  root,
  isUnit,
  isDone,
  textLength,
  skip = () => false,
  minChars = READ_AHEAD_MIN_CHARS,
  maxChars = READ_AHEAD_MAX_CHARS,
}) {
  if (!root || typeof root.contains !== "function") return [];

  let last = null;
  let visibleChars = 0;
  for (const node of visible || []) {
    if (!node?.isConnected || !root.contains(node)) continue;
    visibleChars += textLength(node);
    if (!last || last.compareDocumentPosition(node) & FOLLOWING) {
      last = node;
    }
  }
  if (!last) return [];

  const budget = Math.min(maxChars, Math.max(minChars, visibleChars));
  const doc = last.ownerDocument;
  const walker = doc.createTreeWalker(root, 1 /* NodeFilter.SHOW_ELEMENT */, {
    acceptNode: (el) =>
      skip(el) ? 2 /* NodeFilter.FILTER_REJECT */ : 1 /* FILTER_ACCEPT */,
  });
  walker.currentNode = last;

  const picked = [];
  let used = 0;
  while (used < budget) {
    const el = walker.nextNode();
    if (!el) break;
    if (!isUnit(el)) continue;
    used += textLength(el);
    if (!isDone(el)) picked.push(el);
  }
  return picked;
}

// 這一塊碰到眼前的範圍了嗎（只露出一條邊也算）
const isTouching = (rect, area) =>
  rect.left < area.right &&
  rect.right > area.left &&
  rect.top < area.bottom &&
  rect.bottom > area.top;

// 這一塊露在眼前嗎。左右看中心點：外殼一次露出整頁（雙頁並排是兩頁），旁邊那一頁的中心一定在外面，
// 不會被邊界上的小數誤差或翻頁動畫剛露出的一條邊騙過去
const isShown = (rect, area) => {
  const center = (rect.left + rect.right) / 2;
  return (
    rect.right > rect.left &&
    rect.bottom > rect.top &&
    center >= area.left &&
    center < area.right &&
    isTouching(rect, area)
  );
};

/**
 * 從前面的頁延續到眼前這一頁（雙頁並排是兩頁）的那一段。
 *
 * 段落跨頁時，IntersectionObserver 只看它開頭的那一塊：翻到它延續的那一頁，觀察者說它不在畫面上，
 * 之後也不會再回報。只照觀察者說的做，讀者眼前的這一段就會漏掉：直接打開讀到一半的書時沒有譯文、
 * 「隱藏原文」時只有它還留著原文、「重新翻譯畫面上的段落」也不包含它，除非翻回它開頭的那一頁。
 * 所以另外看位置：有一塊露在眼前、開頭那一塊不在的就是它（開頭在眼前的，觀察者自己會回報）。
 * - 這一頁有段落是從這裡開始的（first）：只可能是緊接在它前面的那一段。
 * - 一段都沒有（整頁都是同一段的中間，或章節最後一頁只剩一段的結尾）：從後往前一段段找。
 *
 * 眼前是哪裡（area）一律在用的時候才量，不用觀察者回報時帶的位置：只有一句話的段落觀察的是行內元素，
 * 瀏覽器看的是每一行合起來的範圍，往後翻頁時前後都看得到、不會再回報，記下來的位置會停在上一頁，
 * 已經結束在上一頁的段落就被當成還在眼前。直向捲動的章節整章是一欄，也只有量了才知道捲到哪裡。
 *
 * @param {Object} options
 * @param {Element|null} options.first 觀察者回報的段落裡，照文件順序最前面的那一個
 * @param {{left: number, right: number, top: number, bottom: number}|null} options.area
 *   外殼現在露出章節的哪一塊（見 libs/readerPage.js 的 getReaderVisibleArea）；
 *   null 是整章都不在畫面上，或量不到
 * @param {Document|DocumentFragment} options.root 從哪個文件找
 * @param {(el: Element) => boolean} options.isUnit 是不是翻譯器在觀察的段落
 * @param {(el: Element) => boolean} [options.skip] 連同裡面整個略過的元素（例如譯文容器）
 * @param {(x: number) => {left: number, width: number}|null} [options.pageAt]
 *   章節裡的橫向位置 x 在哪一頁（見 libs/readerPage.js 的 getReaderPageBounds）
 * @returns {Element|null}
 */
export function findContinued({
  first,
  area,
  root,
  isUnit,
  skip = () => false,
  pageAt = () => null,
}) {
  if (!area || !root) return null;
  let page = area;
  // 跨頁的段落一欄一塊，getClientRects 照順序給
  const isContinued = (rects) =>
    !isShown(rects[0], page) && rects.some((rect) => isShown(rect, page));

  if (!first) {
    // 一次拿全部元素比 TreeWalker 快好幾倍（一千段的一章最久約 1 毫秒）
    const elements = root.querySelectorAll("*");
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      if (!isUnit(elements[i])) continue;
      const rects = [...elements[i].getClientRects()];
      if (rects.length && isContinued(rects)) return elements[i];
    }
    return null;
  }

  if (!first.isConnected || !root.contains?.(first)) return null;
  // 翻頁的動畫剛開始，first 只露出一條邊，量到的眼前還是上一頁：正要翻到的是它開頭的那一頁。
  // 不等動畫跑完，這一段才會和那一頁的其他段落一起送，不會多一個請求。
  // 要用整頁的寬度：first 只有一句短短的對話時，它自己那一塊只有幾個字寬，前一段的中心不在裡面。
  // 雙頁並排時只看得到 first 那一半，另外一半的等停好了再補（見 libs/readerPage.js 的 watchPageShown）
  const start = first.getClientRects()[0];
  if (start && isTouching(start, area) && !isShown(start, area)) {
    const { left, width } = pageAt((start.left + start.right) / 2) || start;
    page = { ...area, left, right: left + width };
  }

  const walker = first.ownerDocument.createTreeWalker(
    root,
    1 /* NodeFilter.SHOW_ELEMENT */,
    {
      acceptNode: (el) =>
        skip(el) ? 2 /* NodeFilter.FILTER_REJECT */ : 1 /* FILTER_ACCEPT */,
    }
  );
  walker.currentNode = first;
  for (let el = walker.previousNode(); el; el = walker.previousNode()) {
    if (!isUnit(el)) continue;
    // 沒有排進版面的（隱藏的段落）再往前找
    const rects = [...el.getClientRects()];
    if (rects.length) return isContinued(rects) ? el : null;
  }
  return null;
}
