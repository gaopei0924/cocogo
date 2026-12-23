/**
 * Kobo 閱讀器重新排版之後，照它翻頁時記下的位置回去。第一個字是譯文、或那一句被收起來時，
 * 它會回到別的一頁（見 readerPlace.js 開頭）。這裡看 Cocogo 有沒有先擋下來、或幫它找到對的那一頁。
 *
 * jsdom 沒有排版：用固定大小的字排成一頁 100 個（一行 10 個、10 行），一頁一頁往右排。
 * 閱讀器用一個照同樣規則記位置、回位置的替身。真的排版另外用瀏覽器量過（e2e 的 Kobo 幾組）。
 */
import { createReaderPlace } from "./readerPlace";
import { getReaderPageBounds, getReaderVisibleArea } from "./readerPage";

jest.mock("./readerPage", () => ({
  getReaderPageBounds: jest.fn(),
  getReaderVisibleArea: jest.fn(),
}));

const ORIGIN = 300; // 第一頁從哪裡開始
const LINE = 10; // 一行幾個字
const CELLS = 100; // 一頁幾個字
const PAGE = 600; // 頁寬（像素）
const sheet = { cells: CELLS, width: PAGE }; // 改字級、視窗大小之後不一樣

// ---- 排版 ----

const STAND_IN = ".cocogo-place";
const isText = (node) => node.nodeType === Node.TEXT_NODE;
// 佔幾格。看不見的替身（零寬度的字）不佔
const cellsOf = (node) =>
  isText(node) ? node.nodeValue.replace(/\u200b/g, "").length : CELLS;

// 每個文字節點、圖片和替身從第幾格開始排。段落從新的一行開始
const arrange = () => {
  const starts = new Map();
  let at = 0;
  const visit = (node) => {
    if (isText(node) || node.localName === "img") {
      starts.set(node, at);
      at += cellsOf(node);
    } else {
      if (node.localName === "p") at = Math.ceil(at / LINE) * LINE;
      if (node.matches(STAND_IN)) starts.set(node, at);
      node.childNodes.forEach(visit);
    }
  };
  visit(document.body);
  return { starts, total: at };
};

const pageOf = (left) => Math.floor((left - ORIGIN) / sheet.width);
const leftOf = (cell) =>
  ORIGIN +
  Math.floor(cell / sheet.cells) * sheet.width +
  20 +
  (cell % LINE) * 56;
const topOf = (cell) => Math.floor((cell % sheet.cells) / LINE) * 20;
const boxOf = (cell, cells) => {
  const [left, top] = [leftOf(cell), topOf(cell)];
  const width = cells * 56;
  return {
    left,
    right: left + width,
    top,
    bottom: top + 20,
    width,
    height: 20,
  };
};
// 沒有寬度的一點，跟在前一格的後面
const pointAt = (cell) => {
  const { right, top } = boxOf(Math.max(0, cell - 1), cell ? 1 : 0);
  return { left: right, right, top, bottom: top + 20, width: 0, height: 20 };
};

const rectsOf = (from, to) => {
  if (from === to) return [pointAt(from)];
  const rects = [];
  for (let at = from; at < to; ) {
    const end = Math.min(to, at - (at % LINE) + LINE);
    rects.push(boxOf(at, end - at));
    at = end;
  }
  return rects;
};

const unionOf = (rects) => {
  const list = rects.length ? rects : [boxOf(0, 0)];
  const pick = (choose, side) => choose(...list.map((rect) => rect[side]));
  const box = {
    left: rects.length ? pick(Math.min, "left") : 0,
    right: rects.length ? pick(Math.max, "right") : 0,
    top: pick(Math.min, "top"),
    bottom: pick(Math.max, "bottom"),
  };
  const height = rects.length ? box.bottom - box.top : 0;
  return { ...box, width: box.right - box.left, height };
};

// 替身跟在前一個字的後面，再從那裡推多遠
const pushOf = (el) => parseFloat(el.style.marginLeft) || 0;
const standInRect = (el) => {
  const { left, ...rest } = pointAt(arrange().starts.get(el) ?? 0);
  return { ...rest, left: left + pushOf(el), right: left + pushOf(el) };
};

const elementRects = (el) => {
  if (el.matches(STAND_IN)) return [standInRect(el)];
  if (el === document.body) return [{ ...boxOf(0, LINE), height: 200 }];
  return [...arrange().starts]
    .filter(([node]) => el.contains(node) && !node.matches?.(STAND_IN))
    .filter(([node]) => cellsOf(node))
    .flatMap(([node, start]) => rectsOf(start, start + cellsOf(node)));
};

const rangeRects = (range) => {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const inside = startContainer.parentElement?.closest(STAND_IN);
  if (inside) return [standInRect(inside)];
  return [...arrange().starts]
    .filter(([node]) => !node.matches?.(STAND_IN) && range.intersectsNode(node))
    .flatMap(([node, start]) => {
      const standIn = node.parentElement?.closest(STAND_IN);
      if (standIn) return [standInRect(standIn)];
      return rectsOf(
        start + (node === startContainer ? startOffset : 0),
        start + (node === endContainer ? endOffset : cellsOf(node))
      );
    });
};

// ---- 閱讀器的替身 ----

const reader = {
  page: 0,
  pages: 0, // 量好的頁數
  spread: 1,
  kept: null, // 記下的位置

  // 元素裡的每一個字（替身也算）在哪裡
  charsOf(el) {
    const { starts } = arrange();
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const lefts = [];
    while (texts.nextNode()) {
      const node = texts.currentNode;
      const standIn = node.parentElement.closest(STAND_IN);
      for (let i = 0; i < node.nodeValue.length; i += 1) {
        lefts.push(
          standIn ? standInRect(standIn).left : leftOf(starts.get(node) + i)
        );
      }
    }
    return lefts;
  },

  /**
   * 這一頁第一個看得到的字，往外找書裡的標記（整章都沒有時找閱讀器自己編的號碼），
   * 記它是標記裡的第幾個字；找不到時記下一頁在整章的百分之幾，空白的一頁記 "#"
   */
  remember() {
    const edge = ORIGIN + reader.page * sheet.width;
    const shown = [...arrange().starts].find(
      ([node, start]) =>
        !node.matches?.(STAND_IN) &&
        cellsOf(node) &&
        start + cellsOf(node) > reader.page * sheet.cells &&
        (!isText(node) || /\S/.test(node.nodeValue))
    );
    if (!shown) {
      reader.kept = { id: "#", offset: 0 };
      return;
    }
    const [key, selector] = document.querySelector('span[id^="kobo."]')
      ? ["id", '[id^="kobo."]']
      : ["data-index", "[data-index]"];
    const marked = shown[0].parentElement.closest(selector);
    if (!marked) {
      reader.kept = { share: (reader.page + 1) / reader.pages };
      return;
    }
    const startsHere = marked.getBoundingClientRect().left >= edge;
    const offset = startsHere
      ? 0
      : reader.charsOf(marked).findIndex((left) => left > edge);
    reader.kept = { key, id: marked.getAttribute(key), offset };
  },

  /** 重新量頁數，回到記下的位置 */
  relayout() {
    const needed = Math.max(1, Math.ceil(arrange().total / sheet.cells));
    reader.pages = Math.ceil(needed / reader.spread) * reader.spread;
    reader.page = reader.find();
    reader.page -= reader.page % reader.spread;
  },

  find() {
    const { key = "id", id, offset, share } = reader.kept;
    if (!id) return Math.floor(share * reader.pages + 1e-9);
    const el = document.querySelector(`[${key}="${id}"]`);
    const lefts = el ? reader.charsOf(el) : [];
    // 找不到、沒有那麼多字：回到第一頁。剛好是最後一個字的後面時還找得到
    if (offset > lefts.length || !lefts.length) return 0;
    const left = offset < lefts.length ? lefts[offset] : lefts[offset - 1];
    return pageOf(left);
  },
};

// ---- 書和譯文 ----

const text = (n, length) => `${n}:`.padEnd(length, "abcdefgh ");
const build = (...lengths) => {
  document.body.innerHTML = lengths
    .map(
      (length, i) =>
        `<p id="p${i + 1}"><span id="kobo.${i + 1}.1">${text(i + 1, length)}</span></p>`
    )
    .join("");
  reader.pages = Math.ceil(arrange().total / sheet.cells);
};
// 沒有位置標記的書：閱讀器替每一個直接放著文字的元素編號
const buildNumbered = (...contents) => {
  document.body.innerHTML = contents
    .map((content, i) => {
      const inner =
        typeof content === "number" ? text(i + 1, content) : content;
      return `<p id="p${i + 1}" data-index="${i + 1}">${inner}</p>`;
    })
    .join("");
  reader.pages = Math.ceil(arrange().total / sheet.cells);
};
const paragraph = (n) => document.getElementById(`p${n}`);
const wrapperOf = (n) => paragraph(n).querySelector("cocogo-t");
// 原文下面加上譯文
const translate = (n, length) => {
  const wrapper = document.createElement("cocogo-t");
  wrapper.className = "cocogo-wrapper";
  wrapper.innerHTML = `<font class="cocogo-inner">${"譯".repeat(length)}</font>`;
  paragraph(n).append(wrapper);
};
// 對話這種整段只有一句的，譯文放在那一句的標記裡
const translateInside = (n, length) => {
  translate(n, length);
  paragraph(n).firstChild.append(wrapperOf(n));
};
// 隱藏原文：收進譯文裡的 <template>
const hide = (n) => {
  const template = document.createElement("template");
  template.content.append(paragraph(n).firstChild);
  wrapperOf(n).append(template);
};
// 整段只有一句的，收起來的只有字，那一句的標記還在
const hideInside = (n) => {
  const template = document.createElement("template");
  template.content.append(paragraph(n).firstChild.firstChild);
  wrapperOf(n).append(template);
};
// 整段的原文不只一截（中間有斜體、連結）
const hideAll = (n) => {
  const template = document.createElement("template");
  const wrapper = wrapperOf(n);
  while (paragraph(n).firstChild !== wrapper) {
    template.content.append(paragraph(n).firstChild);
  }
  wrapper.append(template);
};
const unhide = (n) => {
  const template = wrapperOf(n).querySelector("template");
  paragraph(n).prepend(template.content);
  template.remove();
};
const each = (from, to, change) => {
  for (let n = from; n <= to; n += 1) change(n);
};
const html = () => document.documentElement.outerHTML;
const hasText = (page, n) =>
  elementRects(paragraph(n)).some(({ left }) => pageOf(left) === page);

describe("createReaderPlace", () => {
  let place;
  let other; // 前面或後面的另一章
  let shown; // 畫面上的是哪一章的哪裡
  let win;

  const layout = () => {
    const pages = Math.max(1, Math.ceil(arrange().total / sheet.cells));
    const framePages = reader.pages;
    return {
      pages,
      framePages,
      overflow: pages > framePages,
      underflow: framePages - pages >= 2,
    };
  };
  const decide = () => place.decide(layout());

  const show = (at) => {
    shown = {
      win,
      area: {
        left: ORIGIN + at * sheet.width,
        right: ORIGIN + (at + reader.spread) * sheet.width,
      },
    };
  };
  // 閱讀器先記位置，再移動書頁。during 是滑到一半時內容的變動
  const turnTo = (page, during) => {
    const from = reader.page;
    reader.page = page;
    reader.remember();
    place.moving();
    if (during) {
      show((from + page) / 2);
      place.beforeChange();
      during();
    }
    show(page);
    place.turned();
  };
  // 閱讀器照請求重排：回到記下的位置，外殼會動一下
  const relayout = () => {
    reader.relayout();
    show(reader.page);
    place.moving();
    place.turned({ keepsMarks: true });
  };

  // 讀者改了字級，一頁只放得下這麼多字：閱讀器自己重新量頁數、回到記下的位置
  const changeFont = (cells) => {
    sheet.cells = cells;
    reader.relayout();
    place.resized();
    show(reader.page);
    place.moving();
    place.turned({ isRelayout: true });
  };
  const shorten = (n, length) => {
    wrapperOf(n).querySelector(".cocogo-inner").textContent = "譯".repeat(
      length
    );
  };

  beforeEach(() => {
    // 兩個元素帶著同一個 id 時，瀏覽器給文件裡的第一個，jsdom 給先放上去的那一個
    jest
      .spyOn(document, "getElementById")
      .mockImplementation((id) => document.querySelector(`[id="${id}"]`));
    jest
      .spyOn(Element.prototype, "getClientRects")
      .mockImplementation(function () {
        return elementRects(this);
      });
    jest
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function () {
        return unionOf(elementRects(this));
      });
    Range.prototype.getClientRects = function () {
      return rangeRects(this);
    };
    Range.prototype.getBoundingClientRect = function () {
      return unionOf(rangeRects(this));
    };
    Object.defineProperty(document.documentElement, "clientWidth", {
      configurable: true,
      get: () => reader.pages * sheet.width,
    });

    other = {
      document: document.implementation.createHTMLDocument("另一章"),
    };
    win = {
      document,
      getComputedStyle: (el) => window.getComputedStyle(el),
      Event: window.Event,
      parent: {
        document: {
          querySelectorAll: () => [
            { contentWindow: win },
            { contentWindow: other },
          ],
        },
      },
    };
    getReaderVisibleArea.mockImplementation((one) =>
      one === shown.win ? shown.area : null
    );
    getReaderPageBounds.mockImplementation((x) => ({
      left: ORIGIN + pageOf(x) * sheet.width,
      width: sheet.width,
    }));

    Object.assign(reader, { page: 0, spread: 1, kept: null });
    Object.assign(sheet, { cells: CELLS, width: PAGE });
  });

  afterEach(() => {
    place?.stop();
    place = null;
    jest.restoreAllMocks();
    delete Range.prototype.getClientRects;
    delete Range.prototype.getBoundingClientRect;
    delete document.documentElement.clientWidth;
    document.body.removeAttribute("style");
    document.body.innerHTML = "";
  });

  // 打開一章，停在某一頁
  const open = (page = 0) => {
    show(page);
    reader.page = page;
    reader.remember();
    place = createReaderPlace({ wrapperSelector: ".cocogo-wrapper", win });
    place.turned();
  };

  describe("這一頁第一個字是書裡的句子", () => {
    test("請：前面的內容變長了，也回到同一句", () => {
      build(50, 50, 50, 50, 50, 50);
      open(1); // 第三段開頭
      translate(1, 100);
      translate(2, 50);

      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(2);
      expect(hasText(2, 3)).toBe(true);
    });

    test("跨頁的長段落：回到同一個字，不是那一段的開頭", () => {
      build(50, 400, 50);
      open(3); // 第二段的第 250 個字
      expect(reader.kept).toMatchObject({ id: "kobo.2.1", offset: 250 });
      translate(1, 100);

      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(4);
    });
  });

  describe("這一頁第一個字是譯文", () => {
    // 十段、每段一頁，前三段翻好了：第二頁整頁是第一段的譯文
    beforeEach(() => {
      build(...Array(10).fill(100));
      open(0);
      [1, 2, 3].forEach((n) => translate(n, 100));
    });

    test("會被帶到後面的一頁：先不請，翻到開頭是原文的一頁再請", () => {
      turnTo(1);
      expect(decide()).toBe("wait");
      // 現在請的話會到第三頁
      reader.relayout();
      expect(reader.page).toBe(2);

      reader.pages = 10;
      turnTo(2);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(2);
      expect(reader.pages).toBe(13);
    });

    // 記的是下一頁的百分比，所以整章變短一些時剛好對得上
    test("照百分之幾也會回到同一頁：請", () => {
      turnTo(1);
      [2, 3].forEach((n) => wrapperOf(n).remove());
      [8, 9, 10].forEach((n) => paragraph(n).remove());

      expect(layout()).toMatchObject({ pages: 8, underflow: true });
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(1);
    });

    test("先不請，之後讀者自己翻到那一頁：照那一頁重新記", () => {
      turnTo(1);
      expect(decide()).toBe("wait");
      reader.relayout();
      expect(reader.page).toBe(2);

      reader.pages = 10;
      turnTo(2);
      expect(reader.kept).toMatchObject({ id: "kobo.2.1", offset: 0 });
      shorten(1, 200);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3);
      expect(hasText(3, 2)).toBe(true);
    });

    test("先不請的時候不留下任何東西", () => {
      turnTo(1);
      const before = html();
      decide();
      expect(html()).toBe(before);
    });

    // 再翻就換下一章，後面那幾頁會整個被跳過
    test("已經在量好的最後一頁，後面還有內容：一定要請", () => {
      translate(4, 300); // 第八頁到第十頁
      turnTo(8);
      expect(layout()).toMatchObject({ framePages: 10, overflow: true });
      expect(decide()).toBe("wait");
      place.release();
      turnTo(9);
      expect(reader.kept).toEqual({ share: 1 });
      expect(decide()).toBe("ask");
    });

    // 還在量（或還有譯文在載入）時就翻到最後一頁：那時才加就來不及了，會被帶到下一章
    test("快到最後時，內容一變就先加標記，不等量完", () => {
      translate(4, 150);
      place.prepare();
      expect(document.querySelector("cocogo-t[id]")).toBeNull(); // 離結尾還遠

      turnTo(7); // 第四段的譯文
      expect(document.querySelector("cocogo-t[id]")).toBeNull(); // 沒有事情在等
      place.prepare();
      expect(document.querySelectorAll("cocogo-t[id]")).toHaveLength(4);

      // 之後才放進來的也有
      translate(5, 150);
      place.prepare();
      expect(wrapperOf(5).id).not.toBe("");
    });

    test("還沒量就停在快到最後的地方：停好時就加", () => {
      translate(4, 150);
      reader.page = 7;
      reader.remember();
      place.moving();
      show(7);
      place.turned({ keepsMarks: true });
      expect(document.querySelectorAll("cocogo-t[id]")).toHaveLength(4);
    });

    // 等到最後一頁才請就來不及了：先讓後面的譯文都帶著標記，下一次翻頁記下的就回得來
    test("快到最後時先加標記：翻到下一頁就回得來，用完拿掉", () => {
      translate(5, 200);
      const before = html();
      turnTo(8); // 第五段譯文的前半
      expect(decide()).toBe("wait");
      const borrowed = wrapperOf(5).id;
      expect(borrowed).toMatch(/^kobo\.0\.0\.\d+$/);

      reader.page = 9; // 後半，也是量好的最後一頁
      reader.remember();
      expect(reader.kept).toMatchObject({ id: borrowed, offset: 100 });
      place.moving();
      show(9);
      place.turned({ keepsMarks: true });
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(9);
      expect(reader.pages).toBe(15);

      // 頁數對上了：閱讀器記著的那一個留到下一次翻頁，其他的拿掉
      place.release();
      expect(wrapperOf(5).id).toBe(borrowed);
      expect(document.querySelectorAll("cocogo-t[id]")).toHaveLength(1);
      turnTo(10);
      expect(html()).toBe(before);
    });
  });

  // 閱讀器記的是百分之幾，讀者停在哪裡要自己記著
  describe("譯文重寫了", () => {
    const openTranslation = () => {
      build(100, 100, 100, 100);
      translate(1, 150);
      reader.pages = 6;
      open(2); // 第一段譯文的第 100 個字
      expect(reader.kept).toEqual({ share: 3 / 6 });
    };

    test("邊翻邊顯示，後面又多了：眼前還是第 100 個字，不是原本的三分之二", () => {
      openTranslation();
      shorten(1, 300);
      expect(layout().pages).toBe(7); // 照百分之幾會到第四頁
      expect(decide()).toBe("wait");
    });

    test("整段換了一份譯文：在新的譯文裡找差不多的地方", () => {
      build(300, 100, 100, 100);
      translate(1, 300);
      reader.pages = 9;
      open(4); // 譯文的第 100 個字
      wrapperOf(1).remove();
      translate(1, 300);
      paragraph(4).remove(); // 整章少了一頁，照百分之幾剛好回到同一頁
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(4);
    });

    // 記下新的一頁時，前一次的替身還在這一段譯文裡
    test("譯文裡有替身：不算在字數裡", () => {
      build(100, 300, 100);
      open(3); // 第二段的第 200 個字
      translate(2, 350);
      hide(2);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3);
      expect(document.querySelectorAll(STAND_IN)).toHaveLength(1);

      turnTo(4); // 譯文的第 300 個字
      shorten(2, 450); // 重寫，後面又多了一些
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(4);
    });
  });

  describe("記下的那一句收起來了（隱藏原文）", () => {
    test("沒有處理的話會回到這一章的第一頁；放一個替身，回到它的譯文", () => {
      build(...Array(14).fill(100));
      open(4);
      each(5, 14, (n) => {
        translate(n, 60);
        hide(n);
      });
      const before = html();
      reader.relayout();
      expect(reader.page).toBe(0);

      reader.pages = 14;
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(4);
      expect(hasText(4, 5)).toBe(true);

      // 跟在譯文的字後面，改字級也會一起走；看不見、不佔位置，也不會被念出來
      const standIn = document.getElementById("kobo.5.1");
      expect(wrapperOf(5).contains(standIn)).toBe(true);
      expect(pushOf(standIn)).toBe(0);
      expect(standIn.style).toMatchObject({
        position: "absolute",
        visibility: "hidden",
        pointerEvents: "none",
      });
      expect(standIn.getAttribute("aria-hidden")).toBe("true");
      expect(standIn.textContent.trim()).toMatch(/^\u200b+$/);

      // 翻頁之後就不用了
      turnTo(5);
      expect(standIn.isConnected).toBe(false);
      turnTo(6);
      expect(html()).toBe(before);
    });

    test("讀到長段落的中間：回到譯文差不多的地方", () => {
      build(300, 100, 100, 100, 100, 100);
      open(2); // 第一段的第 200 個字
      translate(1, 150); // 譯文短一半：對應的地方在第 100 個字
      hide(1);

      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(1);
    });

    // 記下的是借給譯文的標記，後來譯文換了一個比較短的：第幾個字已經找不到了
    test("借了標記的譯文變短：標記改給替身，回到同一段", () => {
      build(100, 100, 100, 100, 100, 100);
      open(0);
      translate(4, 200);
      hide(4);
      place.prepare();
      turnTo(3);
      place.prepare();
      const borrowed = wrapperOf(4).id;
      expect(borrowed).toBe("kobo.4.1");
      reader.page = 4; // 譯文的後半
      reader.remember();
      place.moving();
      show(4);
      place.turned({ keepsMarks: true });
      expect(reader.kept).toMatchObject({ id: borrowed, offset: 100 });

      wrapperOf(4).firstChild.textContent = "譯".repeat(80);
      translate(1, 100);
      expect(decide()).toBe("ask");
      expect(document.querySelectorAll(`[id="${borrowed}"]`)).toHaveLength(1);
      expect(wrapperOf(4).id).not.toBe(borrowed);
      expect(wrapperOf(4).contains(document.getElementById(borrowed))).toBe(
        true
      );
      relayout();
      expect(hasText(reader.page, 4)).toBe(true);
    });

    // 書裡的元素不能動（畫線、書籤也靠它找），只在它的最後補字
    test("書裡的標記還在，只是那麼多字已經沒有了：補字，回到同一段", () => {
      build(300, 100, 100, 100, 100, 100);
      open(2);
      const mark = paragraph(1).firstChild;
      mark.textContent = text(1, 150);
      const before = html();

      expect(decide()).toBe("ask");
      expect(document.getElementById("kobo.1.1")).toBe(mark);
      expect(mark.lastChild.matches(STAND_IN)).toBe(true);
      expect(mark.lastChild.id).toBe("");
      relayout();
      expect(reader.page).toBe(1);
      expect(hasText(1, 1)).toBe(true);

      turnTo(3);
      expect(html()).toBe(before);
    });

    test("譯文太長，這一段的開頭還在這一頁：停在同一頁", () => {
      build(100, 50, 100, 100, 100, 100);
      open(1);
      translate(2, 180);
      hide(2);

      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(1);
      expect(hasText(1, 2)).toBe(true);
    });

    // 重排之後閱讀器記的還是原本那個字，不是新的這一頁最上面的字
    test("重排換了一頁之後才收起來：還是找得到", () => {
      build(50, 50, 300, 100, 100, 100);
      open(2);
      expect(reader.kept).toMatchObject({ id: "kobo.3.1", offset: 100 });
      translate(1, 100);
      translate(2, 50);
      decide();
      relayout();
      expect(reader.page).toBe(3); // 最上面是第三段的第 50 個字

      translate(3, 45);
      hide(3);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(2);
      expect(hasText(2, 3)).toBe(true);
    });

    test("回來之後沒有翻頁，再請一次還是回到同一頁", () => {
      build(...Array(10).fill(100));
      open(4);
      for (let n = 5; n <= 10; n += 1) {
        translate(n, 60);
        hide(n);
      }
      decide();
      relayout();
      translate(1, 100);

      expect(decide()).toBe("ask");
      relayout();
      expect(hasText(reader.page, 5)).toBe(true);
    });

    // 一個詞跨了兩頁：替身跟在它後面的話，會到下一頁
    test("那個字在一頁的最後，詞很長：直接指到那一頁", () => {
      build(...Array(8).fill(100));
      open(4);
      translate(5, 100);
      wrapperOf(5).firstChild.textContent = "abcdefghij".repeat(10);
      hide(5);
      translate(1, 90); // 第五段的譯文從第 490 格開始
      expect(decide()).toBe("ask");
      // 推到那一頁的右邊就好：推得越少，之後改字級時差得越少
      const { left } = standInRect(document.getElementById("kobo.5.1"));
      expect(left).toBeGreaterThan(ORIGIN + 4.5 * PAGE);
      expect(left).toBeLessThan(ORIGIN + 5 * PAGE);
      relayout();
      expect(reader.page).toBe(4);
      expect(hasText(4, 5)).toBe(true);
    });

    // 補的那一個拿掉之後，譯文上還留著的那一個標記就不算了：閱讀器記的又是百分之幾
    test("書裡的標記一個都不剩，讀同一段譯文的下一頁：照百分之幾", () => {
      build(...Array(14).fill(100));
      each(1, 14, (n) => {
        translate(n, n === 2 ? 400 : 100);
        hide(n);
      });
      reader.pages = 16;
      open(1);
      each(13, 14, (n) => paragraph(n).remove());
      expect(decide()).toBe("ask"); // 請之前每一段都加了標記
      expect(document.querySelector('span[id^="kobo."]')).not.toBeNull();
      turnTo(2);
      expect(reader.kept).toMatchObject({ id: "kobo.2.1", offset: 100 });
      expect(wrapperOf(2).id).toBe("kobo.2.1");
      expect(document.querySelector('span[id^="kobo."]')).toBeNull();

      turnTo(3);
      expect(reader.kept).toEqual({ share: 4 / 16 });
      each(11, 12, (n) => shorten(n, 400));
      expect(decide()).toBe("wait");
    });

    // 書裡的標記一個都不剩時，閱讀器會改記別的，借給譯文的標記就沒有用了
    test("整章的原文都收起來：補一個標記，用完拿掉", () => {
      build(100, 100, 100);
      open(1);
      each(1, 3, (n) => {
        translate(n, 60);
        hide(n);
      });
      const before = html();
      expect(document.querySelector('span[id^="kobo."]')).toBeNull();

      place.prepare();
      const spare = document.querySelector('span[id^="kobo."]');
      expect(spare.hidden).toBe(true);
      expect(document.body.contains(spare)).toBe(false);
      // 閱讀器存位置時會數第幾個元素：不能放在 <body> 前面
      expect(document.body.previousElementSibling).toBe(document.head);
      // 收起來的那一句的標記，就借給它的譯文；閱讀器記著的那一句已經給替身了
      expect(wrapperOf(1).id).toBe("kobo.1.1");
      expect(wrapperOf(2).id).toMatch(/^kobo\.0\.0\.\d+$/);
      expect(wrapperOf(3).id).toBe("kobo.3.1");
      expect(reader.find()).toBe(0); // 第二段的譯文現在從第一頁開始
      each(0, 1, (page) => {
        reader.page = page;
        reader.remember();
        expect(reader.kept.id).toBe(wrapperOf(page + 1).id);
        expect(reader.find()).toBe(page);
      });

      place.stop();
      expect(html()).toBe(before);
    });

    // 每一頁最上面都是譯文。在最後一頁按「顯示原文」一定要重排，那時才加標記就來不及了
    test("快到最後時一直帶著標記：在最後一頁按「顯示原文」，不會跳到下一章", () => {
      build(100, 100, 100, 100);
      each(1, 4, (n) => {
        translate(n, 150);
        hide(n);
      });
      reader.pages = 6;
      const before = html();
      open(0);
      turnTo(1);
      expect(html()).toBe(before);
      turnTo(3);
      // 只借收起來的那一句自己的標記：書裡沒有的不能一直留著
      const lent = () =>
        [1, 2, 3, 4].map((n) => wrapperOf(n).id.replace(/\.\d+$/, ""));
      expect(lent()).toEqual(["kobo.1", "kobo.2", "kobo.3", "kobo.4"]);
      unhide(1);
      place.prepare();
      expect(lent()).toEqual(["kobo.0.0", "kobo.2", "kobo.3", "kobo.4"]);
      place.release();
      expect(lent()).toEqual(["", "kobo.2", "kobo.3", "kobo.4"]);
      hide(1);
      turnTo(4);
      turnTo(5); // 第四段譯文的第 50 個字
      expect(reader.kept).toMatchObject({ id: "kobo.4.1", offset: 50 });

      each(4, 4, unhide);
      place.prepare();
      expect(layout()).toMatchObject({ pages: 7, overflow: true });
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(5); // 同一段的原文，也是第 50 個字
      expect(hasText(5, 4)).toBe(true);

      // 離開這一章：書裡沒有的標記都拿掉
      shown = {};
      place.moving();
      place.turned();
      expect(lent()).toEqual(["kobo.1", "kobo.2", "kobo.3", ""]);
    });

    // 上一章的最後一頁不一定是一頁一頁翻到的
    test("從下一章翻回最後一頁：按「顯示原文」也不會又跳到下一章", () => {
      build(100, 100, 100, 100);
      each(1, 4, (n) => {
        translate(n, 150);
        hide(n);
      });
      reader.pages = 6;
      const before = html();
      open(0);
      // 從目錄跳到下一章
      shown = {};
      place.moving();
      place.turned();
      expect(wrapperOf(4).id).toBe("kobo.4.1");

      turnTo(5);
      expect(reader.kept).toMatchObject({ id: "kobo.4.1", offset: 50 });
      unhide(4);
      place.prepare();
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(5);
      expect(hasText(5, 4)).toBe(true);

      // 翻到前面就拿掉；沒有收起來的原文時，離開也不留
      hide(4);
      turnTo(0);
      turnTo(1);
      expect(wrapperOf(4).id).toBe("");
      shown = {};
      place.moving();
      place.turned();
      expect(wrapperOf(4).id).toBe("kobo.4.1");
      place.stop();
      expect(html()).toBe(before);
    });

    test("原文都放回來了：不管在不在這一章，什麼都不留", () => {
      build(100, 100, 100, 100);
      each(1, 4, (n) => translate(n, 150));
      reader.pages = 10;
      const before = html();
      const leave = () => {
        shown = {};
        place.moving();
        place.turned();
      };
      open(8);
      leave();
      expect(html()).toBe(before);

      each(1, 4, hide);
      leave();
      expect(document.querySelectorAll("[id^='kobo.']")).toHaveLength(5); // 四段譯文和補的那一個
      each(1, 4, unhide);
      place.prepare();
      place.release();
      expect(html()).toBe(before);
    });

    test("又放回來（顯示原文）：譯文不能和原文帶著同一個標記", () => {
      build(100, 100, 100, 100);
      open(1);
      each(2, 4, (n) => {
        translate(n, 60);
        hide(n);
      });
      place.prepare();
      expect(wrapperOf(4).id).toBe("kobo.4.1");

      each(2, 4, unhide);
      place.prepare();
      each(1, 4, (n) => {
        const found = document.querySelectorAll(`[id="kobo.${n}.1"]`);
        expect(found).toHaveLength(1);
        expect(found[0]).toBe(paragraph(n).firstChild);
      });
      // 還沒量完，後面的譯文還是要帶著標記
      expect(wrapperOf(4).id).toMatch(/^kobo\.0\.0\.\d+$/);
    });

    test("整章的原文都收起來，記下的那一句也在裡面：放替身", () => {
      build(100, 100, 100);
      open(1);
      [1, 2, 3].forEach((n) => {
        translate(n, 60);
        hide(n);
      });

      expect(decide()).toBe("ask");
      relayout();
      expect(hasText(reader.page, 2)).toBe(true);
    });
  });

  // 替身的字閱讀器也算：記下的第幾個字，在替身拿掉之後會變成別的地方
  test("翻到同一段譯文的下一頁：替身拿掉之後也找得到", () => {
    build(100, 300, 100);
    open(3); // 第二段的第 200 個字
    translate(2, 250);
    hide(2);
    expect(decide()).toBe("ask");
    relayout();
    expect(reader.page).toBe(2);

    turnTo(3);
    expect(reader.kept.id).toBe("kobo.0.0.1");
    expect(reader.kept.offset).toBe(200 + 201); // 譯文 200 個字，加上替身的 201 個
    expect(document.querySelectorAll(STAND_IN)).toHaveLength(1);
    expect(reader.find()).toBe(3); // 讀者這時改字級，也回得來

    translate(1, 100);
    expect(decide()).toBe("ask");
    relayout();
    expect(reader.page).toBe(4);
  });

  // 對話這種整段只有一句的，譯文也在那一句的標記裡：記下的第幾個字會算到譯文裡
  describe("譯文和原文在同一個標記裡", () => {
    beforeEach(() => {
      build(...Array(10).fill(60));
      each(1, 10, (n) => translateInside(n, 60));
      reader.pages = 12;
      open(7); // 第六段的譯文，第 40 個字
      expect(reader.kept).toMatchObject({ id: "kobo.6.1", offset: 100 });
    });

    // 閱讀器本來就照那一句的標記記，換成書裡沒有的反而不好：存到伺服器的位置、書籤也會用到
    test("不用借標記", () => {
      shorten(10, 120); // 後面多了一頁
      turnTo(9);
      place.prepare();
      expect(decide()).toBe("ask");
      expect(document.querySelector("cocogo-t[id]")).toBeNull();
      hideInside(10);
      place.prepare();
      place.release();
      expect(document.querySelector("cocogo-t[id]")).toBeNull();
    });

    test("關掉翻譯：沒有處理會回到第一頁；補字之後回到同一句的原文", () => {
      each(1, 10, (n) => wrapperOf(n).remove());
      const before = html();
      expect(reader.find()).toBe(0);

      expect(decide()).toBe("ask");
      expect(document.querySelectorAll('[id="kobo.6.1"]')).toHaveLength(1);
      relayout();
      expect(reader.page).toBe(3);
      expect(hasText(3, 6)).toBe(true);

      turnTo(4);
      expect(html()).toBe(before);
    });

    test("重新翻譯之後譯文變短：補字，跟在新的譯文後面", () => {
      each(1, 10, (n) => {
        wrapperOf(n).remove();
        translateInside(n, 20);
      });

      expect(decide()).toBe("ask");
      const standIn = wrapperOf(6).querySelector(STAND_IN);
      expect(pushOf(standIn)).toBe(0);
      relayout();
      expect(reader.page).toBe(4); // 第六段的譯文在第 460 到 479 格
      expect(hasText(4, 6)).toBe(true);
    });

    test("新的譯文還在載入（之後會整個重寫）：放在它外面", () => {
      each(1, 10, (n) => {
        wrapperOf(n).remove();
        translateInside(n, 5);
        wrapperOf(n).firstChild.setAttribute("aria-busy", "true");
      });

      expect(decide()).toBe("ask");
      const standIn = wrapperOf(6).firstChild;
      expect(standIn.matches(STAND_IN)).toBe(true);
      relayout();
      expect(hasText(reader.page, 6)).toBe(true);
    });
  });

  // 前一頁的最後幾行退回去一點點就跟著翻回前一頁的話，讀者看起來是自己換頁
  describe("最上面的字退到前一頁", () => {
    test.each([
      [20, 3],
      [30, 3],
      [40, 2],
    ])("前面少了 %i 個字（一行十個字）：停在第 %i 頁", (fewer, page) => {
      build(100, 100, 100);
      each(1, 3, (n) => translate(n, 100));
      reader.pages = 6;
      open(4);
      place.prepare();
      turnTo(3); // 第二段的譯文，從第一個字開始
      const { id } = wrapperOf(2);
      expect(reader.kept).toMatchObject({ id, offset: 0 });

      shorten(1, 100 - fewer);
      expect(reader.find()).toBe(2); // 不處理的話會回到前一頁
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(page);
      expect(hasText(page, 2)).toBe(true);
    });

    test("雙頁並排：退到前一個跨頁的右邊那一頁", () => {
      reader.spread = 2;
      build(...Array(6).fill(100));
      each(1, 6, (n) => translate(n, 100));
      reader.pages = 12;
      open(10);
      place.prepare();
      paragraph(1).querySelector("span").textContent = "";
      turnTo(6); // 第四段的譯文
      expect(wrapperOf(4).id).toBe(reader.kept.id);

      shorten(2, 80);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(6);

      shorten(2, 50);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(4);
    });

    test("最上面是書裡的句子：不能動它，等下一次翻頁", () => {
      build(150, 150, 150, 150);
      open(3); // 第三段開頭
      paragraph(1).firstChild.firstChild.nodeValue = text(1, 130);

      expect(reader.find()).toBe(2);
      expect(decide()).toBe("wait");
      expect(document.querySelector(STAND_IN)).toBeNull();
    });
  });

  // 閱讀器一開始翻頁就記下位置，比 Cocogo 改這一頁的內容早
  describe("翻頁途中內容變了", () => {
    test("照變之前的算：記下的是剛被收起來的那一句", () => {
      build(...Array(10).fill(100));
      open(5);
      [4, 5, 6].forEach((n) => translate(n, 60));
      reader.pages = 10;

      turnTo(3, () => hide(4));
      expect(reader.kept.id).toBe("kobo.4.1");
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3);
    });

    // 閱讀器只記一次，途中又變了也還是一開始那一次
    test("途中變了兩次：照第一次變之前的算", () => {
      build(...Array(10).fill(100));
      open(5);
      each(4, 6, (n) => translate(n, 60));
      reader.pages = 10;

      turnTo(3, () => {
        hide(4);
        place.beforeChange();
        hide(5);
      });
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3);
    });

    test("從目錄跳到很遠的一頁也一樣", () => {
      build(...Array(20).fill(100));
      open(2);
      each(12, 20, (n) => translate(n, 60));
      reader.pages = 20;

      turnTo(11, () => hide(12));
      expect(reader.kept.id).toBe("kobo.12.1");
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(11);
    });

    test("最上面的字沒有變：照常", () => {
      build(...Array(10).fill(100));
      open(5);

      turnTo(3, () => translate(7, 100));
      expect(decide()).toBe("ask");
    });

    test("之後又接著翻：說不準記了什麼，等下一次翻頁", () => {
      build(...Array(10).fill(100));
      open(5);
      [4, 5, 6].forEach((n) => translate(n, 60));

      place.moving();
      show(4.5);
      place.beforeChange();
      hide(4);
      place.moving(); // 還沒停好又翻一頁
      show(3);
      place.turned();
      expect(decide()).toBe("wait");

      turnTo(4);
      expect(decide()).toBe("ask");
    });

    // 途中剛好又重新量了頁數：變之前沒有這一頁，算不出那時會記到什麼
    test("算不出記了什麼：標記先不拿掉，不請；到了最後一頁就不能再等", () => {
      build(...Array(10).fill(100));
      each(1, 10, (n) => translate(n, 100));
      reader.pages = 18;
      open(16);
      place.prepare();
      const count = document.querySelectorAll("cocogo-t[id]").length;
      expect(count).toBe(10);

      place.beforeChange();
      place.moving();
      place.beforeChange();
      reader.pages = 19;
      place.moving();
      show(18);
      place.turned();
      place.release();
      expect(document.querySelectorAll("cocogo-t[id]")).toHaveLength(count);
      expect(layout()).toMatchObject({ pages: 20, overflow: true });
      expect(decide()).toBe("ask"); // 第十九頁，後面還有一頁

      reader.pages = 22;
      expect(decide()).toBe("wait");
      place.release();
      expect(document.querySelectorAll("cocogo-t[id]")).toHaveLength(count);
      turnTo(17);
      expect(document.querySelectorAll("cocogo-t[id]").length).toBeLessThan(2);
    });

    test("之後又接著翻，不過最上面的字沒有變：照常", () => {
      build(...Array(10).fill(100));
      open(5);

      place.moving();
      show(4.5);
      place.beforeChange();
      translate(7, 100);
      place.moving();
      reader.page = 3;
      reader.remember();
      show(3);
      place.turned();
      expect(decide()).toBe("ask");
    });
  });

  describe("重新排版的前後", () => {
    // 請的那一刻讀者剛好翻頁：閱讀器記的是那時那一頁的第一個字，排完停在有那個字的一頁
    test("剛好翻了頁：那時和現在最上面的字都算", () => {
      build(250, 250, 250, 250);
      open(4); // 第二段的第 150 個字
      translate(1, 30);
      expect(decide()).toBe("ask"); // 會停在同一頁

      reader.page = 5;
      reader.remember();
      expect(reader.kept).toMatchObject({ id: "kobo.2.1", offset: 220 });
      translate(1, 20); // 排的時候又多了一段譯文
      relayout();
      expect(reader.page).toBe(5); // 最上面是第 200 個字

      translate(1, 85); // 兩個字分在兩頁了，不知道會回到哪一頁
      expect(decide()).toBe("wait");
      turnTo(6);
      expect(decide()).toBe("ask");
    });

    test("途中這一章有一下子不在畫面上：記下的還是原本那一句", () => {
      build(...Array(10).fill(100));
      open(4);
      each(5, 10, (n) => {
        translate(n, 60);
        hide(n);
      });
      expect(decide()).toBe("ask");

      shown = {};
      place.moving();
      place.turned({ keepsMarks: true });
      relayout();
      expect(reader.page).toBe(4);

      translate(1, 100);
      expect(decide()).toBe("ask");
      relayout();
      expect(hasText(reader.page, 5)).toBe(true);
    });

    test("途中離開過這一章：回來時可能重新記了，兩個都算", () => {
      build(...Array(6).fill(150));
      open(3); // 第三段開頭
      translate(1, 60);
      expect(decide()).toBe("ask"); // 會停在同一頁，最上面是第二段的第 90 個字
      shown = {};
      place.moving();
      place.turned({ keepsMarks: true });
      show(3);
      place.moving();
      place.turned();

      translate(2, 60); // 兩個字分在兩頁了
      expect(decide()).toBe("wait");
    });

    // 讀者看著的是原本那一句，不是新的一頁最上面的字
    test("停在同一頁，之後那一句被推到下一頁：跟著它走", () => {
      build(...Array(6).fill(150));
      open(3); // 第三段開頭
      translate(1, 60);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3); // 最上面是第二段的第 90 個字

      translate(2, 60);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(4);
      expect(hasText(4, 3)).toBe(true);
    });

    test("有兩種可能時，照停在哪一頁就知道是哪一個", () => {
      build(...Array(10).fill(100));
      open(8);
      show(9);
      place.moving();
      place.turned({ isRelayout: true }); // 第九段或第十段
      translate(10, 200);
      expect(decide()).toBe("ask"); // 最後一頁了，不能再等
      relayout(); // 是第九段
      expect(reader.page).toBe(8);

      translate(1, 100);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(9);
    });

    // 還沒排好，內容又變了一次
    test("接連請兩次：替身照新的內容重放", () => {
      build(...Array(10).fill(100));
      open(4);
      each(5, 10, (n) => {
        translate(n, 60);
        hide(n);
        wrapperOf(n).firstChild.setAttribute("aria-busy", "true");
      });
      expect(decide()).toBe("ask");
      const standIn = document.getElementById("kobo.5.1");
      expect(pushOf(standIn)).not.toBe(0); // 還在載入的譯文會重寫，不能放在裡面
      expect(standIn.style.top).toBe("0px"); // 接在 <body> 下面會多出高度
      expect(document.documentElement.firstElementChild).toBe(document.head);
      expect(document.documentElement.lastElementChild).toBe(standIn);

      translate(1, 100);
      expect(decide()).toBe("ask");
      expect(document.querySelectorAll(STAND_IN)).toHaveLength(1);
      relayout();
      expect(reader.page).toBe(5);
      expect(hasText(5, 5)).toBe(true);
    });

    // 重排之後停的那一頁，最上面的字不一定是記下的那一個
    test.each([
      ["排好了", true],
      ["閱讀器沒有理", false],
    ])("%s，之後再翻到同一頁：重新記", (_, isDone) => {
      build(...Array(6).fill(150));
      open(3); // 第三段開頭
      translate(1, 130);
      expect(decide()).toBe("ask");
      if (isDone) {
        relayout();
        expect(reader.page).toBe(4); // 最上面是第二段的最後
        turnTo(5);
      } else {
        place.settled();
      }
      turnTo(4);
      expect(reader.kept).toMatchObject({ id: "kobo.2.1", offset: 120 });

      translate(2, 60);
      hide(2);
      expect(decide()).toBe("ask");
      relayout();
      expect(hasText(reader.page, 2)).toBe(true);
    });
  });

  describe("讀者改了字級、視窗大小", () => {
    test("閱讀器回到記下的那個字，接著讀的還是同一個地方", () => {
      build(250, 250, 250, 250);
      open(3); // 第二段的第 50 個字
      changeFont(60);
      expect(reader.page).toBe(5);

      translate(1, 100);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(6); // 第二段的第 50 個字在第 400 格
      expect(reader.kept).toMatchObject({ id: "kobo.2.1", offset: 50 });
    });

    // 改完停的那一頁，最上面不是記下的那個字：不能當成也可能記了那一個
    test.each([
      ["字級", PAGE],
      ["視窗大小", 900],
    ])("改%s之後內容又變了：照原本記下的字算", (_, width) => {
      build(250, 250, 250, 250);
      open(3); // 第二段的第 50 個字
      sheet.width = width;
      changeFont(70);
      expect(reader.page).toBe(4); // 最上面是第二段的第 30 個字

      translate(1, 45); // 兩個字分在兩頁了
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(5);
    });

    test.each([
      ["雙頁變單頁", 2, 1, 5],
      ["單頁變雙頁", 1, 2, 4],
    ])("視窗大小讓%s：一樣照原本記下的字算", (_, from, to, page) => {
      build(250, 250, 250, 250);
      reader.spread = from;
      open(4); // 第二段的第 150 個字
      reader.spread = to;
      changeFont(75);
      expect(reader.page).toBe(page); // 最上面是第二段的別的字

      translate(1, 60); // 兩個字分在兩頁了
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(6);
    });

    // 記下的那一句短短的，隱藏原文之後譯文退到前一頁的最後，替身要從那裡推到這一頁。
    // 推的距離不能是固定的位置：字變大之後，那裡已經是前面很遠的地方
    test("替身是推到這一頁的：也跟著旁邊的文字走", () => {
      build(100, 100, 100, 20, 100, 100, 100);
      open(3); // 第四段
      translateInside(4, 20);
      hideInside(4);
      paragraph(1).firstChild.textContent = text(1, 80);
      expect(hasText(2, 4)).toBe(true);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3);

      changeFont(50);
      expect(reader.page).toBe(6);
      expect(hasText(6, 5)).toBe(true);
    });

    // 替身跟在譯文的字後面，會跟著字一起移動
    test("隱藏原文之後還沒量完就改：也回到同一段", () => {
      build(...Array(10).fill(100));
      open(4);
      each(5, 10, (n) => {
        translate(n, 60);
        hide(n);
      });
      place.prepare();
      changeFont(50);
      expect(reader.page).toBe(8);
      expect(hasText(8, 5)).toBe(true);

      changeFont(200);
      expect(reader.page).toBe(2);
      expect(hasText(2, 5)).toBe(true);
    });

    test("停在第一頁、本來在看的字也不在了：之後照第一頁的內容算", () => {
      build(...Array(10).fill(100));
      open(4);
      paragraph(5).remove(); // 記下的那一句整段不見了
      changeFont(50);
      expect(reader.page).toBe(0);

      // 譯文放在原文上面，第一頁的內容往後推了兩頁
      translate(1, 100);
      paragraph(1).prepend(wrapperOf(1));
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(2);
    });

    test("雙頁並排，還沒停好時：照樣知道是這一章的最後", () => {
      build(...Array(10).fill(100));
      reader.spread = 2;
      open(8);
      place.resized();
      expect(place.isAtEnd()).toBe(true);
    });

    test("停在別的地方了：從新的地方開始算", () => {
      build(...Array(10).fill(100));
      open(4);
      paragraph(5).remove(); // 記下的那一句整段不見了
      changeFont(50);
      expect(reader.page).toBe(0);

      translate(1, 100);
      place.prepare();
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(0);
    });

    test("途中這一章有一下子不在畫面上：記下的還是原本那一句", () => {
      build(...Array(10).fill(100));
      open(4);
      each(5, 10, (n) => {
        translate(n, 60);
        hide(n);
      });
      place.prepare();
      sheet.cells = 50;
      reader.relayout();
      place.resized();
      shown = {};
      place.moving();
      place.turned({ isRelayout: true });
      show(reader.page);
      place.moving();
      place.turned({ isRelayout: true });

      translate(1, 100);
      place.prepare();
      expect(document.getElementById("kobo.5.1")).not.toBeNull();
      expect(decide()).toBe("ask");
      relayout();
      expect(hasText(reader.page, 5)).toBe(true);
    });

    // 閱讀器一開始翻頁就記了要去的那一頁，這裡記下的還是前一頁的
    describe("翻頁還沒停好就改了", () => {
      const at = (ms) => jest.spyOn(Date, "now").mockReturnValue(ms);

      test("說不準記了什麼：借的標記先留著、不請，翻一頁就好了", () => {
        build(...Array(10).fill(100));
        each(1, 10, (n) => translate(n, 60));
        reader.pages = 16;
        open(13);
        at(0);
        changeFont(100); // 之前也重新排版過
        place.prepare(); // 快到最後了，每一段譯文都借標記

        at(1000);
        reader.page = 14; // 最上面是第九段的譯文
        reader.remember();
        place.moving();
        show(13.5);
        at(1350);
        place.moving(); // 重新排版時外殼也會動一下，接著才輪到章節
        changeFont(90);
        expect(reader.page).toBe(15); // 最上面換成第九段的原文，記的還是它的譯文
        expect(document.getElementById(reader.kept.id)).toBe(wrapperOf(9));

        shorten(1, 10);
        expect(decide()).toBe("wait");
        turnTo(16);
        expect(decide()).toBe("ask");
      });

      // 重新排版也會移動書頁，章節的大小緊接著就變
      test("緊接著變的是同一次重新排版：照常", () => {
        build(...Array(10).fill(100));
        open(4);
        at(1000);
        place.moving();
        changeFont(50);
        translate(1, 100);
        expect(decide()).toBe("ask");
      });

      test("拖著改視窗大小，接連重新排版好幾次：照常", () => {
        build(...Array(10).fill(100));
        open(4);
        at(1000);
        reader.relayout();
        place.resized();
        place.moving();
        at(1400);
        changeFont(50);
        translate(1, 100);
        expect(decide()).toBe("ask");
      });
    });

    test("這一章不在畫面上時不用理", () => {
      build(100, 100, 100);
      open(1);
      shown = {};
      place.moving();
      place.turned();
      const before = html();
      expect(() => place.resized()).not.toThrow();
      expect(html()).toBe(before);
    });
  });

  // 翻過去的時候章節已經變短、或在最後一頁按了「隱藏原文」
  describe("這一頁是空白的", () => {
    test("本來就停在空白的一頁：請，回到有字的最後一頁", () => {
      build(100, 100, 100);
      reader.pages = 6;
      const before = html();
      open(4);
      expect(reader.kept).toMatchObject({ id: "#", offset: 0 });
      expect(place.isAtEnd()).toBe(true);
      expect(place.isUrgent(layout())).toBe(true);
      expect(place.isEmptied(layout())).toBe(false);

      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(2);
      expect(reader.pages).toBe(3);
      // 閱讀器存位置時會數第幾個元素：不能放在 <body> 前面
      expect(document.body.previousElementSibling).toBe(document.head);

      turnTo(1);
      expect(html()).toBe(before);
    });

    test("讀到一半變空白了：只差一頁也要請，回到原本在讀的地方", () => {
      build(100, 100, 150);
      each(1, 3, (n) => translate(n, 40));
      reader.pages = 5;
      open(4); // 第三段的原文，第 120 個字
      expect(reader.kept).toMatchObject({ id: "kobo.3.1", offset: 120 });
      expect(place.isEmptied(layout())).toBe(false);

      hide(3);
      expect(layout()).toMatchObject({ pages: 4, underflow: false });
      expect(place.isEmptied(layout())).toBe(true);
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3);
      expect(hasText(3, 3)).toBe(true);
      expect(place.isEmptied(layout())).toBe(false);
    });

    // 記的是百分之百，重排之後會到下一章的第一頁。空白的一頁往回翻就有字了
    test("會被帶到下一章時不請；差很多頁才請，往回翻一頁就好", () => {
      build(100, 100, 100);
      each(1, 3, (n) => translate(n, 40));
      reader.pages = 5;
      open(4); // 第三段的譯文
      expect(reader.kept).toEqual({ share: 1 });

      hide(3);
      expect(place.isEmptied(layout())).toBe(true);
      expect(decide()).toBe("wait");

      each(1, 2, (n) => wrapperOf(n).remove());
      each(1, 2, (n) => paragraph(n).remove());
      expect(layout().pages).toBe(1);
      expect(decide()).toBe("ask");
    });

    test("不知道閱讀器記了什麼：反正是空白的，請", () => {
      build(...Array(6).fill(100));
      open(2);
      place.beforeChange();
      place.moving();
      place.beforeChange();
      reader.pages = 8;
      place.moving();
      show(7);
      place.turned();
      expect(decide()).toBe("ask");
    });
  });

  describe("是不是在這一章的最後", () => {
    test("再翻就換下一章的那一頁才是", () => {
      build(...Array(10).fill(100));
      open(8);
      expect(place.isAtEnd()).toBe(false);
      turnTo(9);
      expect(place.isAtEnd()).toBe(true);

      reader.spread = 2;
      turnTo(8);
      expect(place.isAtEnd()).toBe(true);
      turnTo(6);
      expect(place.isAtEnd()).toBe(false);
    });

    test("在最後而且後面還有內容：不能等", () => {
      build(...Array(10).fill(100));
      open(8);
      translate(10, 100);
      expect(place.isUrgent(layout())).toBe(false);
      turnTo(9);
      expect(place.isUrgent(layout())).toBe(true);
      wrapperOf(10).remove();
      expect(place.isUrgent(layout())).toBe(false);
    });

    test("這一章不在畫面上：不是", () => {
      build(100, 100, 100);
      open(2);
      shown = {};
      place.moving();
      place.turned();
      expect(place.isAtEnd()).toBe(false);
      expect(place.isUrgent(layout())).toBe(false);
      expect(place.isEmptied(layout())).toBe(false);
    });
  });

  test("借用的標記被別人換掉了：不拿掉", () => {
    build(100, 100, 100);
    open(1);
    translate(3, 60);
    place.prepare();
    expect(wrapperOf(3).id).not.toBe("");
    wrapperOf(3).id = "mine";
    place.release();
    expect(wrapperOf(3).id).toBe("mine");
  });

  describe("不是讀者翻的頁", () => {
    beforeEach(() => {
      build(...Array(10).fill(100));
      open(3);
      translate(4, 60);
      hide(4);
    });

    test("前後的章節載入好了，外殼動一下：記下的還是原本那一句", () => {
      place.moving();
      place.turned();
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3);
    });

    test("翻走又翻回來：重新記過了，現在第一個字是譯文", () => {
      reader.remember();
      place.moving();
      place.moving();
      place.turned();
      // 分不出來有沒有重新記，等下一次翻頁
      expect(decide()).toBe("wait");
    });

    test("閱讀器自己重新排版：停在別的一頁時，分不出來記的是哪一個，等下一次翻頁", () => {
      turnTo(6);
      place.moving();
      place.turned({ isRelayout: true });
      expect(decide()).toBe("ask");

      show(5);
      place.moving();
      place.turned({ isRelayout: true });
      expect(decide()).toBe("wait");
    });
  });

  test("雙頁並排：從左邊那一頁算，回到同一個跨頁", () => {
    reader.spread = 2;
    build(...Array(12).fill(100));
    open(6);
    for (let n = 7; n <= 12; n += 1) {
      translate(n, 60);
      hide(n);
    }
    translate(1, 100);
    translate(2, 100);

    expect(decide()).toBe("ask");
    relayout();
    expect(reader.page).toBe(8);
    expect(hasText(8, 7)).toBe(true);
  });

  test("雙頁並排，照百分之幾會回到同一個跨頁的右邊：請", () => {
    reader.spread = 2;
    build(...Array(10).fill(100));
    open(0);
    [2, 6].forEach((n) => translate(n, 100));
    turnTo(4);
    turnTo(2); // 左頁是第二段的譯文
    expect(reader.kept).toEqual({ share: 3 / 10 });

    expect(decide()).toBe("ask");
    relayout();
    expect(reader.page).toBe(2);
    expect(reader.pages).toBe(12);
  });

  // 雙頁並排時，頁數是單數的話閱讀器會補成雙數
  test("雙頁並排，照百分之幾算的是補成雙數之後的頁數", () => {
    reader.spread = 2;
    build(...Array(6).fill(100));
    translate(4, 100);
    reader.pages = 8;
    open(4); // 左頁是第四段的譯文
    expect(reader.kept).toEqual({ share: 5 / 8 });

    translate(6, 150);
    expect(layout().pages).toBe(9);
    expect(decide()).toBe("wait");
    reader.relayout();
    expect(reader.pages).toBe(10);
    expect(reader.page).toBe(6);
  });

  // 不是從 Kobo 書店買的書可能沒有位置標記，閱讀器會自己編號（data-index），照編號記
  describe("書裡沒有位置標記，閱讀器自己編號", () => {
    const hasMarks = () => Boolean(document.querySelector('[id^="kobo."]'));

    test("隱藏原文之後段落裡沒有那麼多字了：補字，回到譯文差不多的地方", () => {
      buildNumbered(300, 100, 100, 100, 100, 100);
      open(2);
      expect(reader.kept).toEqual({ key: "data-index", id: "1", offset: 200 });
      translate(1, 150); // 譯文短一半：對應的地方在第 100 個字
      hide(1);
      reader.relayout();
      expect(reader.page).toBe(0); // 沒有處理的話會回到這一章的第一頁

      reader.pages = 8;
      reader.page = 2;
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(1);

      turnTo(2);
      expect(document.querySelectorAll(STAND_IN)).toHaveLength(0);
      expect(hasMarks()).toBe(false);
    });

    test("還沒量頁數讀者就改了字級：也回到同一段", () => {
      buildNumbered(100, 100, 300, 100, 100);
      open(4); // 第三段的第 200 個字
      translate(3, 150);
      hide(3);
      place.prepare();

      changeFont(50);
      expect(hasText(reader.page, 3)).toBe(true);
    });

    test("記下的是段落裡收起來的一截（斜體）：放一個同樣編號的替身", () => {
      const slanted = `<em data-index="9">${"slant ".repeat(20)}</em>`;
      buildNumbered(100, 100, text(3, 100) + slanted, 100, 100);
      open(3);
      expect(reader.kept).toEqual({ key: "data-index", id: "9", offset: 0 });
      translate(1, 100);
      translate(3, 110);
      hideAll(3);

      expect(decide()).toBe("ask");
      const standIn = document.querySelector('[data-index="9"]');
      expect(wrapperOf(3).contains(standIn)).toBe(true);
      expect(standIn.id).toBe("");
      relayout();
      expect(hasText(reader.page, 3)).toBe(true);

      // 原文又放回來了：同一個編號不能有兩個
      unhide(3);
      place.prepare();
      const found = document.querySelectorAll('[data-index="9"]');
      expect(found).toHaveLength(1);
      expect(found[0].localName).toBe("em");
    });

    // 頁面上只要有一個 kobo. 的標記，閱讀器就不看自己編的號碼了
    test("快到最後、或最上面是譯文時也不借標記", () => {
      buildNumbered(100, 100, 100, 100);
      open(1);
      each(1, 4, (n) => translate(n, 60));
      place.prepare();
      expect(hasMarks()).toBe(false);

      expect(decide()).toBe("ask");
      expect(hasMarks()).toBe(false);
      relayout();
      expect(hasText(reader.page, 2)).toBe(true);

      turnTo(reader.page + 1);
      place.prepare();
      expect(hasMarks()).toBe(false);
      place.release();
      expect(html()).not.toContain("kobo.");
    });

    test("譯文放在編了號的段落裡：最上面是譯文也回得來", () => {
      buildNumbered(...Array(10).fill(100));
      open(0);
      each(1, 3, (n) => translate(n, 100));
      reader.pages = 13;
      turnTo(3); // 第二段的譯文
      expect(reader.kept).toEqual({ key: "data-index", id: "2", offset: 100 });
      translate(1, 200);

      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(5);
      expect(hasText(5, 2)).toBe(true);
    });

    test("連編號都沒有：什麼都不加，照舊直接請", () => {
      document.body.innerHTML = `<p id="p1">${text(1, 300)}</p>`;
      reader.pages = 3;
      open(1);
      translate(1, 100);
      const before = html();

      place.prepare();
      expect(decide()).toBe("ask");
      expect(html()).toBe(before);
    });
  });

  describe("照舊直接請", () => {
    test("由右往左的書、或量不到版面", () => {
      build(...Array(10).fill(100));
      open(0);
      [1, 2, 3].forEach((n) => translate(n, 100));
      turnTo(1);
      expect(decide()).toBe("wait");

      expect(place.decide(null)).toBe("ask");
      document.body.style.direction = "rtl";
      expect(decide()).toBe("ask");
    });

    test("第一個看得到的是圖片：沒有標記，照百分之幾", () => {
      build(...Array(8).fill(100));
      paragraph(3).innerHTML = "<img>";
      open(2);
      translate(4, 100);
      translate(5, 100);
      expect(reader.kept).toEqual({ share: 3 / 8 });
      expect(decide()).toBe("wait"); // 會到第四頁

      // 前面的內容也變長了，圖片已經被推到第五頁：第四頁比眼前這一頁近
      translate(1, 100);
      translate(2, 100);
      [4, 5].forEach((n) => wrapperOf(n).remove());
      expect(decide()).toBe("ask");
      relayout();
      expect(reader.page).toBe(3);

      // 之後讀者看的就是第四頁了：不能再為了那張圖片把他帶走
      translate(7, 200);
      expect(decide()).toBe("wait"); // 會到第五頁，圖片就在那裡
    });
  });

  // 閱讀器排完是照畫面上那一章的位置回去的，所以交給那一章決定什麼時候請
  describe("這一章不在畫面上", () => {
    let heard;

    beforeEach(() => {
      build(...Array(10).fill(100));
      open(3);
      translate(1, 300);
      shown = { win: other, area: { left: 0, right: sheet.width } };
      place.moving();
      place.turned();
      heard = jest.fn();
    });

    test("那一章也有 Cocogo：交過去", () => {
      const there = createReaderPlace({
        wrapperSelector: ".cocogo-wrapper",
        win: { ...win, document: other.document },
      });
      there.listen(heard);

      expect(decide()).toBe("handed");
      expect(heard).toHaveBeenCalledTimes(1);

      there.stop();
      expect(decide()).toBe("ask");
      expect(heard).toHaveBeenCalledTimes(1);
    });

    test("閱讀器自己編號的書也交過去，不借標記；連編號都沒有就自己請", () => {
      const there = createReaderPlace({
        wrapperSelector: ".cocogo-wrapper",
        win: { ...win, document: other.document },
      });
      there.listen(heard);
      buildNumbered(100, 100, 100);
      translate(1, 300);

      expect(decide()).toBe("handed");
      expect(html()).not.toContain("kobo.");

      each(1, 3, (n) => paragraph(n).removeAttribute("data-index"));
      expect(decide()).toBe("ask");
      expect(heard).toHaveBeenCalledTimes(1);
      there.stop();
    });

    test("只交給畫面上的那一章", () => {
      const hidden = {
        document: document.implementation.createHTMLDocument("還有一章"),
      };
      win.parent.document.querySelectorAll = () =>
        [hidden, win, other].map((contentWindow) => ({ contentWindow }));
      const listeners = [hidden, other].map(({ document: doc }) => {
        const there = createReaderPlace({
          wrapperSelector: ".cocogo-wrapper",
          win: { ...win, document: doc },
        });
        const listener = jest.fn();
        there.listen(listener);
        return listener;
      });

      expect(decide()).toBe("handed");
      expect(listeners.map(({ mock }) => mock.calls.length)).toEqual([0, 1]);
    });

    test("畫面上的那一章沒有人接、或找不到：自己請", () => {
      expect(decide()).toBe("ask");
      shown = {};
      expect(decide()).toBe("ask");
    });

    test("交過來時沒有人在聽也不會出錯", () => {
      const event = new Event("cocogo-reader-relayout", { cancelable: true });
      expect(() => document.dispatchEvent(event)).not.toThrow();
      expect(event.defaultPrevented).toBe(true);
    });

    test("離開時記下的不算了：翻回來重新記", () => {
      turnTo(4);
      expect(decide()).toBe("ask");
      relayout();
      expect(hasText(reader.page, 2)).toBe(true);
    });

    // 離開時最上面是第四段；第一段的譯文載入之後，同一頁的最上面換成譯文了
    test("翻回離開時的那一頁，也重新記", () => {
      turnTo(3);
      expect(reader.kept).toEqual({ share: 4 / 10 });
      expect(decide()).toBe("wait");
    });
  });
});
