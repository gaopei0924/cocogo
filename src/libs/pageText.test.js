/**
 * 閱讀器章節裡的字排在哪裡。找第一個看得到的字、第幾個字的規則要和 Kobo 閱讀器一樣：
 * 差一個字就可能算成別的一頁，請它重新排版時讀者就會被帶走（見 readerPlace.js）。
 *
 * jsdom 沒有排版：這裡一個字 10 像素、全部排成一行，每 10 個字一頁（100 像素）。
 * 真的排版另外在瀏覽器裡和仿製的閱讀器一個一個比對過。
 */
import {
  countBefore,
  countTo,
  findFirstShown,
  heightBetween,
  lengthOf,
  listTexts,
  rectAt,
  rectOf,
  splitWord,
  spotAtShare,
  spotIn,
} from "./pageText";

const CHAR = 10;
const PAGE = 100;
const GAP = "\t"; // 併掉的空白：在文字裡，但是沒有排出來
let origin; // 第一個字從哪裡開始

const isText = (node) => node.nodeType === Node.TEXT_NODE;

// 每個文字節點的每一個字（最後多一個：字的後面）、每個圖片從哪裡開始
const arrange = () => {
  const starts = new Map();
  let at = origin;
  const visit = (node) => {
    if (node.dataset?.none !== undefined) return; // display: none
    if (isText(node)) {
      const lefts = [...node.nodeValue].map((char) => {
        const left = at;
        if (char !== GAP) at += CHAR;
        return left;
      });
      starts.set(node, [...lefts, at]);
    } else if (/^(img|svg|br)$/i.test(node.localName)) {
      const width = Number(node.dataset.width ?? CHAR);
      starts.set(node, [at, at + width]);
      at += width;
    } else {
      node.childNodes.forEach(visit);
    }
  };
  visit(document.body);
  return starts;
};

const rect = (left, right) => ({
  left,
  right,
  width: right - left,
  height: 20,
  top: 0,
  bottom: 20,
});
const NOWHERE = { ...rect(0, 0), height: 0 };
const unionOf = (rects) => {
  const wide = rects.filter(({ width }) => width);
  const list = wide.length ? wide : rects;
  return list.length
    ? rect(
        Math.min(...list.map(({ left }) => left)),
        Math.max(...list.map(({ right }) => right))
      )
    : NOWHERE;
};

const rangeRects = ({
  startContainer,
  startOffset,
  endContainer,
  endOffset,
  ...range
}) => {
  const rects = [];
  arrange().forEach((lefts, node) => {
    if (!range.intersects(node)) return;
    const from = node === startContainer ? startOffset : 0;
    const to = node === endContainer ? endOffset : lefts.length - 1;
    const [left, right] = [lefts[from], lefts[to]];
    // 併掉的空白沒有位置；字的後面（什麼都沒選）是沒有寬度的一點
    if (right > left || from === to) rects.push(rect(left, right));
  });
  return rects;
};

beforeEach(() => {
  origin = 0;
  Range.prototype.getClientRects = function () {
    return rangeRects({
      startContainer: this.startContainer,
      startOffset: this.startOffset,
      endContainer: this.endContainer,
      endOffset: this.endOffset,
      intersects: (node) => this.intersectsNode(node),
    });
  };
  Range.prototype.getBoundingClientRect = function () {
    return unionOf(this.getClientRects());
  };
  jest
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function () {
      if (this.dataset.contents !== undefined) return NOWHERE; // display: contents
      const own = arrange().get(this); // 圖片、換行，可能沒有寬度
      if (own) return rect(...own);
      const rects = [];
      arrange().forEach((lefts, node) => {
        if (this.contains(node)) {
          rects.push(rect(lefts[0], lefts[lefts.length - 1]));
        }
      });
      return unionOf(rects.filter(({ width }) => width));
    });
});

afterEach(() => {
  delete Range.prototype.getClientRects;
  delete Range.prototype.getBoundingClientRect;
  jest.restoreAllMocks();
});

const setBody = (html) => {
  document.body.innerHTML = html;
};
const find = (selector) => document.querySelector(selector);
const textIn = (selector) => find(selector).firstChild;
const words = (start, length) =>
  Array.from({ length }, (_, i) =>
    String.fromCharCode(97 + ((start + i) % 26))
  ).join("");

describe("findFirstShown", () => {
  const firstOn = (page, from) => findFirstShown(document, page * PAGE, from);

  test("照文件順序，右緣過了這一頁左緣的第一段文字", () => {
    setBody(
      `<p id="a">${words(0, 8)}</p><p id="b">${words(8, 14)}</p><p id="c">${words(22, 5)}</p>`
    );
    expect(firstOn(0)).toBe(textIn("#a"));
    expect(firstOn(1)).toBe(textIn("#b")); // 從前一頁接過來的
    expect(firstOn(2)).toBe(textIn("#b"));
    expect(firstOn(3)).toBeNull(); // 空白的一頁
  });

  test("剛好排到這一頁左緣為止的不算；量到的位置有小數，差不到一個像素也不算", () => {
    setBody(`<p id="a">${words(0, 10)}</p><p id="b">${words(10, 10)}</p>`);
    expect(firstOn(1)).toBe(textIn("#b"));
    origin = 0.4; // 第一段的右緣是 100.4
    expect(firstOn(1)).toBe(textIn("#b"));
    origin = 1;
    expect(firstOn(1)).toBe(textIn("#a"));

    // 同一段裡的前半也一樣
    setBody(`<p id="a">${words(0, 10)}<b>${words(10, 5)}</b></p>`);
    origin = 0.4;
    expect(firstOn(1)).toBe(textIn("#a b"));
  });

  test("只有空白、沒有排出來的文字不算", () => {
    setBody(
      `<p id="a">${words(0, 10)}</p>  \n <p data-none>收起來</p><p id="b">${GAP}</p><p id="c">${words(0, 3)}</p>`
    );
    expect(firstOn(1)).toBe(textIn("#c"));
  });

  test.each(["img", "svg", "br"])(
    "圖片、換行（%s）也算，沒有大小的不算",
    (name) => {
      const end = name === "svg" ? "</svg>" : "";
      const tag = (width) => `<${name} data-width="${width}">${end}`;
      setBody(`<p>${words(0, 10)}</p><p>${tag(5)}</p><p>${words(0, 3)}</p>`);
      expect(firstOn(1)).toBe(find(name));

      // 段落之間的空白把它往後推了一點，不是貼著這一頁的左緣
      setBody(
        `<p>${words(0, 10)}</p> <p>${tag(0)}</p><p id="c">${words(0, 3)}</p>`
      );
      expect(firstOn(1)).toBe(textIn("#c"));
    }
  );

  test("XML 章節的標籤名稱有大小寫，一樣認得", () => {
    setBody(`<p>${words(0, 10)}</p><p id="b"></p><p>${words(0, 3)}</p>`);
    const image = document.createElementNS("urn:test", "IMG");
    image.dataset = { width: 5 };
    image.getBoundingClientRect = () => rect(PAGE, PAGE + 5);
    find("#b").append(image);
    expect(firstOn(1)).toBe(image);
  });

  // display: contents 的元素自己沒有位置，裡面的字照樣排出來
  test("外層元素沒有位置：看它裡面的字", () => {
    setBody(
      `<p>${words(0, 10)}</p><div data-contents><p id="b">${words(0, 3)}</p></div>`
    );
    expect(firstOn(1)).toBe(textIn("#b"));
  });

  test("整個排在前面幾頁的元素，裡面不用一個一個量", () => {
    setBody(
      `<div id="a">${`<p>${words(0, 5)}</p>`.repeat(6)}</div><p id="b">${words(0, 3)}</p>`
    );
    const measured = jest.spyOn(Range.prototype, "getBoundingClientRect");
    expect(firstOn(3)).toBe(textIn("#b"));
    expect(measured).toHaveBeenCalledTimes(1);
  });

  // 書的樣式把外層固定成一頁高（height: 100%）時，它自己的框只在第一頁
  test("外層的框排在前面，但內容比框長：還是要看裡面的字", () => {
    document.body.innerHTML = `<div id="d"><p id="p1">${"a".repeat(10)}</p><p id="p2">bbb</p></div>`;
    const div = document.getElementById("d");
    div.getBoundingClientRect = () => rect(0, PAGE);
    expect(firstOn(1)).toBeNull();
    Object.defineProperty(div, "clientHeight", { value: 640 });
    Object.defineProperty(div, "scrollHeight", { value: 1200 });
    expect(firstOn(1)).toBe(document.getElementById("p2").firstChild);
  });

  test("一頁一頁往後找：從前一頁找到的開始，和從頭找的一樣", () => {
    setBody(
      `<p id="a">${words(0, 25)}</p><p id="b">${words(0, 3)}</p><p id="c">${words(0, 9)}</p>`
    );
    expect(firstOn(1, textIn("#a"))).toBe(textIn("#a"));
    expect(firstOn(2, textIn("#a"))).toBe(textIn("#a"));
    expect(firstOn(3, textIn("#a"))).toBe(textIn("#c"));
    expect(firstOn(3, textIn("#c"))).toBe(textIn("#c"));
    expect(firstOn(4, textIn("#c"))).toBeNull();

    // 前面的不用再量一次：整章一頁一頁算的時候差很多
    const { mock } = Element.prototype.getBoundingClientRect;
    mock.instances.length = 0;
    firstOn(4, textIn("#c"));
    expect(mock.instances).not.toContain(find("#a"));
    firstOn(4);
    expect(mock.instances).toContain(find("#a"));
  });
});

describe("countBefore", () => {
  test("元素裡有幾個字排在這一頁之前；從這一頁開始的是 0", () => {
    origin = 0.5;
    setBody(
      `<p id="a">${words(0, 4)}<b>${words(4, 9)}</b>${words(13, 20)}</p>`
    );
    const a = find("#a");
    expect([0, 1, 2, 3].map((page) => countBefore(a, page * PAGE))).toEqual([
      0, 10, 20, 30,
    ]);
    expect(countBefore(textIn("#a b"), PAGE)).toBe(6);
    expect(countBefore(a, 4 * PAGE)).toBe(33); // 整段都在前面
  });

  // 閱讀器找的是左邊超過這一頁左緣的第一個字
  test("剛好貼著左緣的那個字也算前面", () => {
    setBody(`<p id="a">${words(0, 20)}</p>`);
    expect(countBefore(textIn("#a"), PAGE)).toBe(11);
    origin = 0.5;
    expect(countBefore(textIn("#a"), PAGE)).toBe(10);
  });

  test("併掉的空白沒有位置：看它後面的字", () => {
    setBody(`<p id="a">${words(0, 9)}${GAP.repeat(4)}${words(9, 9)}</p>`);
    origin = 0.5;
    // 前 9 個字和 4 個空白、再一個字在第一頁
    expect(countBefore(textIn("#a"), PAGE)).toBe(14);
    origin = 10.5; // 空白剛好在換頁的地方：算在後面那一頁
    expect(countBefore(textIn("#a"), PAGE)).toBe(9);
  });
});

describe("rectAt", () => {
  const leftAt = (selector, offset) => rectAt(find(selector), offset)?.left;

  test("元素裡的第幾個字，跨過裡面的元素也照順序數", () => {
    setBody(`<p id="a">${words(0, 4)}<b>${words(4, 3)}</b>${words(7, 5)}</p>`);
    expect(leftAt("#a", 0)).toBe(0);
    expect(leftAt("#a", 3)).toBe(30);
    expect(leftAt("#a", 5)).toBe(50);
    expect(leftAt("#a", 9)).toBe(90);
  });

  test("沒有那麼多字：找不到；剛好是全部的字數：最後一個字的後面", () => {
    setBody(`<p id="a">${words(0, 4)}<b>${words(4, 3)}</b></p>`);
    expect(leftAt("#a", 7)).toBe(70);
    expect(rectAt(find("#a"), 8)).toBeNull();
  });

  test("剛好在兩段文字的交界：後面那一段的開頭", () => {
    setBody(
      `<p id="a"><i>${words(0, 4)}</i><b>${GAP}${words(4, 3)}</b></p><p id="b">x</p>`
    );
    const range = jest.spyOn(Range.prototype, "setStart");
    expect(leftAt("#a", 4)).toBe(40);
    expect(range).toHaveBeenLastCalledWith(textIn("#a b"), 0);
  });

  // 閱讀器的規則：緊接著的是沒有文字的元素時，用前面那一段的最後
  test.each(['<img data-width="70">', '<br data-width="70">'])(
    "交界的地方緊接著 %s：前面那一段的最後，不是它後面的字",
    (graphic) => {
      setBody(
        `<p id="a"><i>${words(0, 4)}</i>${graphic}<b>${words(4, 3)}</b></p>`
      );
      expect(leftAt("#a", 4)).toBe(40);
      expect(leftAt("#a", 5)).toBe(120);
    }
  );

  test("沒有文字的元素（圖片）：第 0 個字就是它自己", () => {
    setBody(`<p>${words(0, 4)}</p><p id="a"><img></p>`);
    expect(leftAt("#a", 0)).toBe(40);
    expect(rectAt(find("#a"), 1)).toBeNull();
  });

  test("那個字沒有排出來：看元素裡它後面的字；整個元素都沒有就找不到", () => {
    setBody(
      `<p id="a">${words(0, 4)}${GAP}<b>${words(4, 3)}</b></p><p id="b" data-none>收起來</p>`
    );
    expect(leftAt("#a", 4)).toBe(40);
    expect(rectAt(find("#b"), 1)).toBeNull();
  });
});

describe("一段文字", () => {
  const textsOf = (selector, isWanted) => listTexts(find(selector), isWanted);

  test("listTexts：照順序，跳過空的和不要的", () => {
    setBody(`<p id="a">一二<b class="skip">三四</b><i>五</i></p>`);
    find("#a").append(document.createTextNode(""));
    expect(textsOf("#a").map(({ nodeValue }) => nodeValue)).toEqual([
      "一二",
      "三四",
      "五",
    ]);
    const wanted = textsOf(
      "#a",
      ({ parentElement }) => parentElement.className !== "skip"
    );
    expect(lengthOf(wanted)).toBe(3);
  });

  test("countTo 和 spotIn 是一來一回", () => {
    setBody(`<p id="a">一二<b>三四五</b>六</p>`);
    const texts = textsOf("#a");
    for (let i = 0; i < 6; i += 1) {
      const spot = spotIn(texts, i);
      expect(spot.node.nodeValue[spot.index]).toBe("一二三四五六"[i]);
      expect(countTo(texts, spot)).toBe(i);
    }
    expect(countTo(texts, { node: find("#a b") })).toBe(2);
  });

  test("spotIn：沒有那麼多字時是最後一個；一個字都沒有時是 null", () => {
    setBody(`<p id="a">一二<b>三</b></p>`);
    expect(spotIn(textsOf("#a"), 99)).toEqual({
      node: textIn("#a b"),
      index: 0,
    });
    expect(spotIn([], 0)).toBeNull();
  });

  test("spotAtShare：排到幾成的那個字，排完了是最後一個", () => {
    setBody(`<p id="a">一二三四<b>五六七八</b></p>`);
    const charAt = (share) => {
      const { node, index } = spotAtShare(textsOf("#a"), share);
      return node.nodeValue[index];
    };
    expect([0, 0.3, 0.5, 0.99, 1].map(charAt)).toEqual([
      "一",
      "三",
      "五",
      "八",
      "八",
    ]);
  });
});

describe("rectOf、heightBetween", () => {
  test("一個字的位置；沒有排出來時是 null", () => {
    setBody(`<p id="a">${words(0, 6)}</p><p id="b" data-none>收起來</p>`);
    expect(rectOf({ node: textIn("#a"), index: 4 }).left).toBe(40);
    expect(rectOf({ node: textIn("#b"), index: 0 })).toBeNull();
  });

  test("到另一個字之前一共幾行高；另一個字開頭的那個點不算", () => {
    setBody(`<p id="a">${words(0, 6)}</p>`);
    const line = (top, width) => ({ top, bottom: top + 20, width });
    const from = { node: textIn("#a"), index: 0 };
    const to = { node: textIn("#a"), index: 5 };
    Range.prototype.getClientRects = () => [
      line(560, 100),
      line(580, 60),
      line(0, 0), // 下一欄的最上面
    ];
    expect(heightBetween(from, to)).toBe(40);
    Range.prototype.getClientRects = () => [line(0, 0)];
    expect(heightBetween(from, to)).toBe(0);
  });
});

describe("splitWord", () => {
  const split = (html, index) => {
    setBody(`<p id="a">${html}</p>`);
    splitWord({ node: textIn("#a"), index });
    return [...find("#a").childNodes].map(({ nodeValue }) => nodeValue);
  };

  test("切在那個詞的後面，連按兩下選詞時不會只選到半個", () => {
    expect(split("one two three", 4)).toEqual(["one two", " three"]);
    const [first, second] = split("我們一起讀書", 2);
    expect(first.length).toBeGreaterThan(2);
    expect(first + second).toBe("我們一起讀書");
  });

  test("已經是最後一個詞、不是文字：不切", () => {
    expect(split("one two", 4)).toEqual(["one two"]);
    expect(split("one two", 7)).toEqual(["one two"]);
    setBody(`<p id="a"><img></p>`);
    splitWord({ node: find("img"), index: 0 });
    expect(find("#a").childNodes).toHaveLength(1);
  });

  test("沒有切詞功能的瀏覽器：切在那個字後面", () => {
    const { Segmenter } = Intl;
    Intl.Segmenter = undefined;
    try {
      expect(split("我們一起讀書", 2)).toEqual(["我們一", "起讀書"]);
    } finally {
      Intl.Segmenter = Segmenter;
    }
  });
});
