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
