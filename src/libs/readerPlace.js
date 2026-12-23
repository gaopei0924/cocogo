/**
 * @file readerPlace.js
 * @description 請閱讀器重新排版之前，先算它排完會回到哪一頁，免得讀到一半被帶走。
 *
 * Kobo 網頁閱讀器一開始翻頁就記下讀到哪裡，重新排版（見 libs/hostRelayout.js）之後照著它回去。
 * 記的是這一頁第一個看得到的字：它在哪個位置標記裡（id 是 kobo. 加數字的元素，書裡每一句外面都有一個）、
 * 是標記裡的第幾個字。整章都沒有這種標記的書，閱讀器載入時會替每一個直接放著文字的元素編號
 * （data-index），改用編號記。只有翻頁、跳頁會換掉記下的位置；重新排版幾次都用同一個。
 * Cocogo 改過頁面之後，有幾種情況會回錯地方：
 * - 第一個字是譯文。譯文不在任何標記裡，閱讀器改記「整章的百分之幾」，還是從下一頁算的；
 *   章節變長或變短之後，同樣的百分之幾多半是別的一頁（量到的是往後跳一到三頁）。
 * - 記下的那一句收起來了（隱藏原文），或它裡面沒有那麼多字了（譯文也放在同一個標記裡，後來拿掉了）。
 *   找不到，就回到這一章的第一頁。這一頁是空白的（章節變短了）也一樣。
 * （2026-12-23 讀它 v1.17.1 公開的程式，沒有登入、沒有開書；再照這些規則做仿製的閱讀器量過。）
 *
 * 所以每次翻到一頁就記下兩件事：閱讀器記了什麼（records，照它的規則算），讀者看到的第一個字是哪一個（eye）。
 * 要請它重排之前，先看 eye 現在到了哪一頁（讀者應該停在那裡），再看照 records 會回到哪一頁：
 * - 一樣：請。
 * - 不一樣，但放幾個看不見的字就能把它帶到對的那一頁：放好再請（見 steer）。
 * - 帶不過去，或不確定閱讀器記了什麼：先不請，等下一次翻頁換了位置再看。
 *   頁數晚一點對上不影響閱讀，要翻到這一章的最後才會用到。快到最後時不能再等：內容一變就先讓
 *   每一段譯文都帶著標記，下一次翻頁記下的就回得來。
 * 標記只借給 Cocogo 自己的元素，用完就拿掉：留著的話，在這種頁面加的書籤會記到書裡沒有的標記。
 */
import { DOM_PREFIX, TRANSLATION_TAG } from "../config/brand";
import {
  countBefore,
  countTo,
  findFirstShown,
  heightBetween,
  isText,
  lengthOf,
  listTexts,
  rectAt,
  rectOf,
  splitWord,
  spotAtShare,
  spotIn,
} from "./pageText";
import { getReaderPageBounds, getReaderVisibleArea } from "./readerPage";

// 閱讀器的位置標記。書裡的都是 span：閱讀器每次記位置時，頁面上要找得到這種 span 才會照標記記
const MARK = '[id^="kobo."]';
const BOOK_MARK = `span${MARK}`;
// 找不到的話，照它自己編的號碼記
const NUMBER = "data-index";
// 空白的一頁沒有字可以記，閱讀器記的是這個 id
const BLANK = "#";
// 借給譯文的標記：書裡不會有的編號
const OWN_ID = "kobo.0.0.";
// 離這一章的結尾（或閱讀器量好的最後一頁）還有幾次翻頁時，就開始幫譯文加標記
const TURNS_AHEAD = 3;
// 最上面的字退到前一頁的最後幾行以內，就不跟著翻回去
const STAY_LINES = 3;
// 重新排版時外殼跟著動，章節的大小緊接著就變。外殼開始動之後隔這麼久（毫秒）才變的，動的是翻頁
const SAME_RELAYOUT_MS = 100;
// 不在畫面上的一章要重排時，交給畫面上的那一章找機會請：閱讀器排完是照畫面上那一章的位置回去的
const HAND_OVER = `${DOM_PREFIX}-reader-relayout`;

/** 看不見的替身（見 steer）。不是書的內容，不能送去翻譯 */
export const STAND_IN_CLASS = `${DOM_PREFIX}-place`;
const STAND_IN_STYLE =
  "position:absolute;margin:0;padding:0;border:0;visibility:hidden;" +
  "pointer-events:none;white-space:nowrap;font-size:1px;line-height:1px;" +
  "text-indent:0";

const elementOf = (node) => (isText(node) ? node.parentElement : node);

/**
 * 看著一個章節 iframe 的閱讀位置。呼叫的人要先確定自己在閱讀器的章節裡
 * （libs/hostRelayout.js 的 canRelayoutHost）。
 *
 * @param {Object} options
 * @param {string} options.wrapperSelector 包著譯文的元素
 * @param {Window} [options.win] 章節的 window
 * @returns {{
 *   moving: () => void,
 *   beforeChange: () => void,
 *   resized: () => void,
 *   turned: (state?: {isRelayout?: boolean, keepsMarks?: boolean}) => void,
 *   prepare: () => void,
 *   isAtEnd: () => boolean,
 *   isEmptied: (layout: {pages: number}) => boolean,
 *   isUrgent: (layout: {pages: number, framePages: number, overflow: boolean}) => boolean,
 *   decide: (layout: {pages: number, framePages: number, overflow: boolean}) => "ask"|"wait"|"handed",
 *   settled: () => void,
 *   release: () => void,
 *   listen: (onHandOver: () => void) => void,
 *   stop: () => void,
 * }}
 */
export const createReaderPlace = ({ wrapperSelector, win = window }) => {
  const doc = win.document;
  let view = null; // 上一次停好時眼前的頁面（見 getView）
  // 停在這裡時的位置：page 第幾頁、eye 讀者看到的第一個字（空白的一頁是 null）、
  // records 閱讀器可能記了什麼（通常只有一個）、isUnsure 也可能都不是。這一章不在畫面上時是 null
  let place = null;
  // 這一次移動書頁：外殼動了幾次、什麼時候開始、章節的大小變過了沒有；
  // 途中內容改變之前，可能翻到的那幾頁各會記到什麼（沒有變過是 null）；又接著翻的話，之前的那幾份
  let moves = 0;
  let movedAt = 0;
  let isResized = false;
  let before = null;
  let earlier = [];
  // 閱讀器正要重新排版（我們請的，或讀者改了字級、視窗大小）：每一種記法會停在哪一頁、
  // 讀者正在看的地方在哪一頁（goal）；我們請的那一刻，每一頁各會記到什麼
  let landings = [];
  let atRequest = null;
  // 借用標記的元素 -> 借的 id
  const borrowed = new Map();
  let count = 0;
  let spare = null; // 書裡的標記一個都不剩時補的那一個（見 lendToAll）
  const standIns = new Set();
  let onHandOver = null;

  // ---- 版面 ----

  // 這一章怎麼分頁。不是由左往右一頁一頁排的書時回傳 null
  const getFrame = () => {
    const { body } = doc;
    if (!body || win.getComputedStyle(body).direction === "rtl") return null;
    const first = getReaderPageBounds(body.getBoundingClientRect().left, win);
    if (!first) return null;
    const { left: origin, width } = first;
    const framePages = Math.round(doc.documentElement.clientWidth / width);
    return { origin, width, framePages };
  };

  // 眼前是第幾頁（雙頁並排時是左邊那一頁；at 帶小數，翻頁途中會在兩頁中間）。
  // 這一章不在畫面上時回傳 null
  const getView = () => {
    const area = getReaderVisibleArea(win);
    const frame = area && getFrame();
    if (!frame) return null;
    const at = (area.left - frame.origin) / frame.width;
    const shown = (area.right - area.left) / frame.width;
    return {
      ...frame,
      at,
      page: Math.round(at),
      spread: Math.max(1, Math.round(shown)),
    };
  };

  // 雙頁並排時一律用左邊那一頁代表
  const toSpread = (page) => page - (page % view.spread);
  const toPage = (x) => toSpread(Math.floor((x - view.origin) / view.width));

  const getWrappers = (root) => [...root.querySelectorAll(wrapperSelector)];
  // 收在譯文裡的原文（隱藏原文時）
  const getHidden = (wrapper) => wrapper.querySelector("template")?.content;
  // 元素裡的文字，不算替身
  const textsOf = (root) =>
    listTexts(root, ({ parentElement }) => !standIns.has(parentElement));

  // ---- 閱讀器記的位置 ----

  // 一頁第一個看得到的字
  const firstOn = (page, { origin, width }) =>
    findFirstShown(doc, origin + page * width);

  // 現在照哪一種記：key 是寫在哪個屬性上
  const getMarkKind = () =>
    doc.querySelector(BOOK_MARK)
      ? { key: "id", selector: MARK }
      : { key: NUMBER, selector: `[${NUMBER}]` };

  const listMarked = ({ key, id }) =>
    doc.querySelectorAll(`[${key}=${JSON.stringify(id)}]`);
  const findMarked = ({ key, id }) =>
    key === NUMBER ? listMarked({ key, id })[0] : doc.getElementById(id);

  // 翻到這一頁的話，閱讀器會記下什麼
  const recordOf = (
    node,
    page,
    { origin, width, framePages },
    { key, selector } = getMarkKind()
  ) => {
    if (!node) return { id: BLANK, offset: 0 };
    const marked = elementOf(node).closest(selector);
    return marked
      ? {
          key,
          id: marked.getAttribute(key),
          offset: countBefore(marked, origin + page * width),
        }
      : { id: "", share: (page + 1) / framePages }; // 下一頁在整章的百分之幾
  };

  const isSame = (one, other) =>
    one.id === other.id &&
    one.offset === other.offset &&
    one.share === other.share;

  // 照這個記法，重排成這麼多頁之後會回到哪一頁
  const findLanding = (record, pages) => {
    if (!record.id) return toSpread(Math.floor(record.share * pages + 1e-9));
    const el = findMarked(record);
    const rect = el && rectAt(el, record.offset);
    return rect ? toPage(rect.left) : 0; // 找不到：這一章的第一頁
  };

  // 翻到每一頁各會記到什麼。讀者可能從目錄、書籤跳到任何一頁，所以整章都算
  const readPages = () => {
    const records = [];
    const frame = getFrame();
    if (!frame) return records;
    const kind = getMarkKind();
    for (let page = 0, node; page < frame.framePages; page += 1) {
      const left = frame.origin + page * frame.width;
      if (node !== null) node = findFirstShown(doc, left, node);
      records.push(recordOf(node, page, frame, kind));
    }
    return records;
  };

  // ---- 讀者看到的地方 ----

  // 譯文另外記它排在第幾個字、在這一段的譯文裡排到幾成：之後可能整段重寫，或拿掉換回原文
  const eyeOf = (node, page, { origin, width }) => {
    if (!node) return null;
    const index = isText(node) ? countBefore(node, origin + page * width) : 0;
    const wrapper = elementOf(node).closest(wrapperSelector);
    const path = []; // 從那個字往外
    for (
      let el = elementOf(node);
      el && el !== doc.body;
      el = el.parentElement
    ) {
      path.push(el);
    }
    const eye = { node, index, wrapper, path };
    if (wrapper) {
      const texts = getWrappers(wrapper.parentElement).flatMap(textsOf);
      eye.ahead = countTo(textsOf(wrapper), eye);
      eye.share = countTo(texts, eye) / (lengthOf(texts) || 1); // 還在載入時沒有字
    }
    return eye;
  };

  // 那個字現在在哪裡
  const findSpot = ({ node, index, wrapper, path, ahead, share }) => {
    if (node.isConnected) {
      if (!isText(node)) return { node, index };
      // 放過替身的文字節點是切開的（見 splitWord），所以從它的外層算
      const texts = textsOf(node.parentElement);
      return spotIn(texts, countTo(texts, { node, index }));
    }
    // 譯文重寫了（邊翻邊顯示，最後寫入）
    if (wrapper?.isConnected) return spotIn(textsOf(wrapper), ahead);

    const host = path.find((el) => el.isConnected);
    if (!host) return null;
    const wrappers = getWrappers(host);
    // 原文收起來了：整段是一起翻的，照原文排到幾成的地方找
    const cover = wrappers.find((one) => getHidden(one)?.contains(node));
    if (cover) {
      const texts = listTexts(getHidden(cover));
      const ratio = countTo(texts, { node, index }) / lengthOf(texts);
      return spotAtShare(textsOf(cover), ratio);
    }
    if (!wrapper) return null;
    // 譯文拿掉了：有新的譯文就看新的，沒有就看原文
    const translated = wrappers.flatMap(textsOf);
    return spotAtShare(translated.length ? translated : textsOf(host), share);
  };

  // 那個字沒有排出來：它的段落離這裡最近的一頁
  const findNearest = (path) => {
    for (const el of path) {
      const pages = el.isConnected
        ? Array.from(el.getClientRects(), ({ left }) => toPage(left))
        : [];
      if (pages.length) {
        return Math.min(
          Math.max(view.page, Math.min(...pages)),
          Math.max(...pages)
        );
      }
    }
    return view.page;
  };

  // 那個字只是退到前一頁的最後幾行，這一頁還是接著它的內容。瀏覽器至少讓一段的兩行排在一起，
  // 從前一頁接過來的一段多了譯文，本來被帶過來的那一行就會退回去
  const isJustBefore = (spot, { height }) => {
    const top = firstOn(view.page, view);
    if (!top) return false;
    const { lineHeight } = win.getComputedStyle(elementOf(spot.node));
    const index = isText(top)
      ? countBefore(top, view.origin + view.page * view.width)
      : 0;
    return (
      heightBetween(spot, { node: top, index }) <=
      STAY_LINES * (parseFloat(lineHeight) || height)
    );
  };

  // 這一頁上翻好的譯文，它的第一個字。書的文字不能動，還在載入的譯文會整個重寫，都不算
  const findTranslated = (page) => {
    const left = view.origin + page * view.width;
    for (const wrapper of getWrappers(doc)) {
      const texts = wrapper.querySelector("[aria-busy]")
        ? []
        : textsOf(wrapper);
      for (const node of texts) {
        const index = countBefore(node, left);
        const rect = index < node.nodeValue.length && rectOf({ node, index });
        if (rect) return toPage(rect.left) === page ? { node, index } : null;
      }
    }
    return null;
  };

  /**
   * 讀者應該停在哪一頁。spot 是那一頁上翻好的譯文裡的一個字，替身可以跟在它後面：
   * 最好就是那時最上面的那個字，不是的話用那一頁上的第一個；都沒有時是 null
   */
  const findGoal = (pages) => {
    const { eye } = place;
    const goTo = (page) => ({ page, spot: findTranslated(page) });
    // 停在空白的一頁：有字的最後一頁
    if (!eye) return goTo(Math.min(view.page, toSpread(pages - 1)));

    const spot = findSpot(eye);
    const rect = spot && rectOf(spot);
    if (!rect) return goTo(findNearest(eye.path));

    const page = toPage(rect.left);
    if (page === view.page - view.spread && isJustBefore(spot, rect)) {
      return goTo(view.page);
    }
    const wrapper = elementOf(spot.node).closest(wrapperSelector);
    const isDone = wrapper && !wrapper.querySelector("[aria-busy]");
    return isDone ? { page, spot } : goTo(page);
  };

  // ---- 替身 ----

  const dropStandIns = () => {
    standIns.forEach((el) => el.remove());
    standIns.clear();
  };

  const createStandIn = (length, { key = "id", id } = {}) => {
    const el = doc.createElement(TRANSLATION_TAG);
    el.className = STAND_IN_CLASS;
    if (id) el.setAttribute(key, id);
    el.setAttribute("aria-hidden", "true");
    el.style.cssText = STAND_IN_STYLE;
    // 不佔寬度的字：都在同一個地方，也不會動到別的字
    el.textContent = "\u200b".repeat(length);
    standIns.add(el);
    return el;
  };

  // 放好替身，不在那一頁的話從放的地方推過去，推到剛好進去就好：
  // 之後改字級、視窗大小時它會跟著旁邊的文字走，推得越少，差得越少
  const putStandIn = (el, page, { after, inside }) => {
    if (after) after.after(el);
    else inside(el);
    const { left } = el.getBoundingClientRect();
    if (toPage(left) === page) return;
    const start = view.origin + page * view.width;
    const end = start + view.spread * view.width;
    const edge = view.width / 10;
    const target = left < start ? start + edge : end - edge;
    el.style.marginLeft = `${target - left}px`;
  };

  /**
   * 照現在的頁面會回到別的一頁：放看不見的字，把閱讀器帶到對的那一頁。
   * 它用標記找到元素，再看裡面第幾個字在哪裡，所以：
   * - 頁面上沒有這個標記（那一句收起來了）：放一個帶著這個標記的替身。
   * - 標記在書的元素上：不能動它（畫線、書籤也靠它找），改在它裡面補字，讓閱讀器要找的那個字落在補的字裡。
   *   只有要找的字排在 Cocogo 的譯文裡、或已經沒有那麼多字時才行，否則就是帶不過去，什麼都不放
   */
  const steer = (record, { page, spot }) => {
    const { id, offset } = record;
    if (!id) return; // 照百分之幾
    const lent = findMarked(record);
    if (borrowed.delete(lent)) lent.removeAttribute("id");

    if (spot) splitWord(spot);
    const after = spot?.node;
    const el = findMarked(record);
    if (!el) {
      // 放在 <body> 後面：閱讀器存位置時會數它是第幾個元素，放在前面就數錯了
      const inside = (standIn) => {
        standIn.style.top = "0"; // 接在 <body> 下面的話，整章會多出一點高度
        doc.documentElement.append(standIn);
      };
      putStandIn(createStandIn(offset + 1, record), page, { after, inside });
      return;
    }

    const texts = listTexts(el);
    if (after && el.contains(after)) {
      const index = isText(after) ? after.nodeValue.length : 0;
      const passed = countTo(texts, { node: after, index });
      if (passed <= offset) {
        putStandIn(createStandIn(offset - passed + 1), page, { after });
        return;
      }
    }
    const wrapper = getWrappers(el)
      .reverse()
      .find((node) => countTo(texts, { node }) <= offset);
    const passed = wrapper
      ? countTo(texts, { node: wrapper })
      : lengthOf(texts);
    if (passed > offset) return;
    putStandIn(createStandIn(offset - passed + 1), page, {
      inside: (standIn) =>
        wrapper ? wrapper.prepend(standIn) : el.append(standIn),
    });
  };

  // 閱讀器要找的字已經不在了
  const isLost = (record) =>
    !(findMarked(record)?.textContent.length >= record.offset);
  // 先放好替身，不等量完頁數：讀者這時改字級、視窗大小的話，閱讀器會自己重新排版，
  // 找不到就回到這一章的第一頁
  const hold = (needsHelp = isLost) => {
    if (!view || !place?.eye) return;
    const lost = place.records.filter((one) => one.id && needsHelp(one));
    if (!lost.length) return;
    const goal = findGoal();
    lost.forEach((record) => steer(record, goal));
  };

  // ---- 借用標記 ----

  const lend = (el, id) => {
    el.id = id;
    borrowed.set(el, id);
  };
  const lendOwn = (el) => {
    count += 1;
    lend(el, `${OWN_ID}${count}`);
  };

  // 有沒有整段的原文是收起來的（隱藏原文）
  const hasHidden = () =>
    getWrappers(doc).some((el) => getHidden(el)?.querySelector(BOOK_MARK));
  // 沒有這種標記的書不能借：頁面上只要有一個，閱讀器就改成只照它記，不看自己編的號碼了。
  // 那種書也用不到：譯文放在編了號的段落裡，本來就有得記
  const usesMarks = () => Boolean(doc.querySelector(BOOK_MARK)) || hasHidden();

  // 讓每一段譯文都帶著標記：原文收起來的，接下原文的第一個標記；原文還在頁面上的，用書裡不會有的
  // （usesOwn）。整段只有一句的，譯文本來就在書的標記裡，不用借
  const lendToAll = ({ usesOwn = true } = {}) => {
    getWrappers(doc).forEach((wrapper) => {
      if (wrapper.id || wrapper.closest(BOOK_MARK)) return;
      const id = getHidden(wrapper)?.querySelector(MARK)?.id;
      if (id && !doc.getElementById(id)) lend(wrapper, id);
      else if (usesOwn) lendOwn(wrapper);
    });

    // 整章的原文都收起來了：補一個，閱讀器才會去找標記。放在 <body> 外面，不算在頁數裡
    if (borrowed.size && !doc.querySelector(BOOK_MARK)) {
      spare = doc.createElement("span");
      spare.id = `${OWN_ID}0`;
      spare.hidden = true;
      doc.documentElement.append(spare);
    }
  };

  // 接下原文標記的譯文，原文又放回頁面上了（顯示原文）：同一個標記不能有兩個。
  // 譯文換一個，替身就不用了
  const renewMarks = () => {
    borrowed.forEach((id, el) => {
      if (id.startsWith(OWN_ID) || !el.isConnected) return;
      if (!getHidden(el)?.getElementById(id)) lendOwn(el);
    });
    standIns.forEach((el) => {
      const key = el.id ? "id" : NUMBER;
      const id = el.getAttribute(key);
      if (!id || listMarked({ key, id }).length < 2) return;
      el.remove();
      standIns.delete(el);
    });
  };

  // 快到這一章的結尾了
  const isNearEnd = (end = view?.framePages) =>
    Boolean(view) && view.page + view.spread * TURNS_AHEAD >= end;

  const takeBack = (isKept = () => false) => {
    borrowed.forEach((id, el) => {
      if (el.isConnected && isKept(id)) return;
      if (el.id === id) el.removeAttribute("id");
      borrowed.delete(el);
    });
  };
  const dropSpare = () => {
    spare?.remove();
    spare = null;
  };

  // 拿掉借用的標記。閱讀器記著的那一個留到下一次翻頁：在那之前改字級還會用到；
  // 說不準是哪一個時全部留著
  const release = () => {
    if (place?.isUnsure) return;
    // 原文收起來時每一頁最上面都是譯文。在最後一頁按「顯示原文」一定要重排，那時記的如果是百分之幾，
    // 會被帶到下一章，所以快到最後就一直帶著。不在畫面上時也是：從下一章翻回來就是最後一頁。
    // 只用收起來那一句自己的標記，不用書裡沒有的
    const mayBeAtEnd = isNearEnd() || !getReaderVisibleArea(win);
    const staysLent = mayBeAtEnd && hasHidden();
    const kept = place?.records.map(({ id }) => id) || [];
    takeBack(
      (id) => kept.includes(id) || (staysLent && !id.startsWith(OWN_ID))
    );
    if (staysLent) lendToAll({ usesOwn: false });
    else dropSpare();
  };

  // ---- 不在畫面上的一章 ----

  const findShownChapter = () => {
    const frames = win.parent.document.querySelectorAll("iframe");
    for (const { contentWindow } of frames) {
      if (getReaderVisibleArea(contentWindow)) return contentWindow;
    }
    return null;
  };

  // 交給畫面上的那一章。那一章沒有 Cocogo（沒有人接）時回傳 false
  const handOver = () => {
    const event = new win.Event(HAND_OVER, { cancelable: true });
    return findShownChapter()?.document.dispatchEvent(event) === false;
  };

  const onHandedOver = (event) => {
    event.preventDefault();
    onHandOver?.();
  };

  // ---- 給 libs/hostRelayout.js 用的 ----

  /** 外殼動了一下：開始翻頁、連翻下一頁，或前後的章節載入好了 */
  const moving = () => {
    if (!moves) movedAt = Date.now();
    moves += 1;
    if (before) earlier.push(before);
    before = null;
  };

  /**
   * 翻頁途中，這一章的內容要變了（往回翻時收起原文、譯文回來了）：
   * 閱讀器已經照原本的內容記好了，先把可能翻到的幾頁各會記到什麼算起來
   */
  const beforeChange = () => {
    before = before || readPages();
  };

  /**
   * 內容變了，還沒量頁數對不對得上。快到這一章的結尾時先加標記：等量完再加的話，
   * 讀者可能已經翻到最後一頁，那時記下的是百分之幾，就只能看著它被帶到下一章
   */
  const prepare = () => {
    renewMarks();
    hold();
    if (isNearEnd() && usesMarks()) lendToAll();
  };

  const land = (goal, pages) => {
    landings = place.records.map((record) => ({
      record,
      page: findLanding(record, pages),
      goal,
    }));
  };

  /** 讀者改了字級、視窗大小，閱讀器正在重新排版 */
  const resized = () => {
    const frame = view && place && getFrame();
    if (!frame) return;
    // 翻頁還沒停好就改了：閱讀器記的已經是要去的那一頁，這裡記下的還是前一頁的
    if (!isResized && moves && Date.now() - movedAt > SAME_RELAYOUT_MS) {
      place.isUnsure = true;
    }
    isResized = true;
    // 改視窗大小時，雙頁可能變單頁，單頁也可能變雙頁：這裡先記是哪一頁，停好了再看是哪一面
    const { spread } = view;
    view = { ...view, ...frame, spread: 1 };
    const spot = place.eye && findSpot(place.eye);
    const rect = spot && rectOf(spot);
    land(rect ? toPage(rect.left) : null, frame.framePages);
    view.spread = spread;
  };

  /** 重新排版的結果已經看過了：之後移動書頁都不是因為那一次 */
  const settled = () => {
    landings = [];
    atRequest = null;
  };

  // 停好了、還在畫面上
  const arrive = (isRelayout) => {
    const { page, framePages } = view;
    const isHere = place?.page === page && !place.isAway;
    // 外殼只動了一下、沒有換頁（前後的章節載入好了）：不是讀者翻的，記的還是原本那一個
    if (isHere && moves <= 1 && !isRelayout) return;

    // 趁替身還在的時候算：閱讀器記的時候，它們也算在字數裡
    const node = firstOn(page, view);
    const landsHere = (record) => findLanding(record, framePages) === page;

    // 重新排版不會換掉記下的位置，照它停在這一頁的就是
    const landed = landings.filter((one) => toSpread(one.page) === page);
    if (place && !place.isAway && landed.length) {
      const { goal } = landed[0];
      const isGoal = place.eye && goal !== null && toSpread(goal) === page;
      place = {
        ...place,
        page,
        records: landed.map(({ record }) => record),
        eye: isGoal ? place.eye : eyeOf(node, page, view),
      };
    } else {
      const mayBeStill =
        place && (isRelayout || place.isAway || place.page === page);
      const now = recordOf(node, page, view);
      const found = [
        ...(mayBeStill ? place.records : []),
        // 請它重排的那一刻，讀者剛好翻了頁：記的是還沒重排時那一頁的第一個字
        ...(atRequest || []).filter(landsHere),
        // 途中內容變過：記的是變之前的。變了之後又接著翻的話，分不出來是哪一次
        ...earlier.map((records) => records[page]),
        before ? before[page] : now,
      ];
      const records = found.map((record) => record || now);
      place = {
        page,
        eye: eyeOf(node, page, view),
        records: records.filter(
          (record, i) => records.findIndex((one) => isSame(one, record)) === i
        ),
        isUnsure:
          found.includes(undefined) || Boolean(mayBeStill && place.isUnsure),
      };
      dropStandIns();
    }
    settled();
  };

  /**
   * 外殼移動過書頁、停好了：照閱讀器的規則記下位置。
   * isRelayout：讀者改了字級、視窗大小，剛重新排版過。它也會移動書頁，但閱讀器記的位置不換
   * keepsMarks：頁數還沒對上（或還沒量），借用的標記先留著
   */
  const turned = ({ isRelayout = false, keepsMarks = false } = {}) => {
    view = getView();
    if (view) {
      arrive(isRelayout);
    } else if (place && (isRelayout || landings.length)) {
      place.isAway = true; // 可能只是重新排版的途中，也可能真的離開了
    } else {
      // 離開這一章了，回來時閱讀器會重新記
      place = null;
      dropStandIns();
    }
    moves = 0;
    isResized = false;
    before = null;
    earlier = [];

    // 記的時候替身也算在字數裡，拿掉之後同樣的第幾個字可能已經是別的地方
    hold((record) => findLanding(record, view.framePages) !== view.page);
    if (!keepsMarks) {
      release();
    } else if (borrowed.size) {
      lendToAll();
    } else {
      prepare();
    }
  };

  /** 讀者在這一章的最後：再翻就換下一章，或已經停在空白的一頁 */
  const isAtEnd = () =>
    Boolean(
      view && (!place?.eye || view.page + view.spread >= view.framePages)
    );

  // 眼前這一頁已經沒有內容了（章節變短）
  const isBlank = ({ pages }) => view.page >= pages;
  // 已經在量好的最後一頁，後面還有內容：再翻就換下一章，那幾頁會整個被跳過
  const isLastChance = ({ overflow, framePages }) =>
    overflow && view.page + view.spread >= framePages;

  /** 停在這一頁時有字，現在一個都沒有了（在這一章的最後按「隱藏原文」）。只差一頁也要重排 */
  const isEmptied = (layout) => Boolean(view && place?.eye) && isBlank(layout);

  /** 頁數對不上，而且不能等還在載入的譯文 */
  const isUrgent = (layout) =>
    Boolean(view) && (isBlank(layout) || isLastChance(layout));

  /**
   * 頁數對不上了，現在要不要請閱讀器重排：
   * - "ask"：請。會回到讀者正在看的地方（或者不能再等了）
   * - "wait"：會回到別的一頁，等下一次翻頁再問
   * - "handed"：這一章不在畫面上，交給畫面上的那一章了
   */
  const decide = (layout) => {
    if (!layout) return "ask";
    const hasMarks = usesMarks();
    // 兩種標記都沒有的書，閱讀器只記百分之幾，沒有辦法帶它去別的地方
    const isKnown = hasMarks || Boolean(doc.querySelector(`[${NUMBER}]`));
    if (!getReaderVisibleArea(win)) {
      if (!isKnown) return "ask";
      if (hasMarks) lendToAll();
      return handOver() ? "handed" : "ask";
    }

    // 量不到、或不知道閱讀器記了什麼時照舊，不擋
    view = getView();
    if (!view || !place) return "ask";
    // 再不請，後面的內容就看不到了。空白的一頁往回翻就有字，會回到更遠的地方時不請
    const isForced =
      isLastChance(layout) || (isBlank(layout) && place.isUnsure);
    if (!isKnown && !isForced) return "ask";

    settled();
    dropStandIns();
    const pages = Math.ceil(layout.pages / view.spread) * view.spread;
    const goal = findGoal(pages);
    place.records.forEach((record) => {
      if (findLanding(record, pages) !== goal.page) steer(record, goal);
    });
    land(goal.page, pages);
    // 前面的內容變了很多（關掉翻譯），眼前已經是別的地方：會比現在更接近也可以
    const awayFrom = (page) => Math.abs(page - goal.page);
    const isSafe =
      !place.isUnsure &&
      landings.every(
        ({ page }) => !awayFrom(page) || awayFrom(page) < awayFrom(view.page)
      );

    const willAsk = isSafe || isForced;
    const end = Math.min(layout.pages, layout.framePages);
    // 閱讀器排好之前讀者可能又翻了一頁，記的也要回得來，所以請之前也加上標記
    if (hasMarks && (willAsk || isNearEnd(end))) lendToAll();
    if (!willAsk) {
      settled();
      return "wait";
    }
    atRequest = readPages();
    return "ask";
  };

  doc.addEventListener(HAND_OVER, onHandedOver);

  const stop = () => {
    doc.removeEventListener(HAND_OVER, onHandedOver);
    view = null;
    place = null;
    dropStandIns();
    takeBack();
    dropSpare();
  };

  return {
    moving,
    beforeChange,
    resized,
    turned,
    prepare,
    isAtEnd,
    isEmptied,
    isUrgent,
    decide,
    settled,
    release,
    listen: (callback) => {
      onHandOver = callback;
    },
    stop,
  };
};
