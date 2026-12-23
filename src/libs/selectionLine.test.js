import { getSelectionLine } from "./selectionLine";

jest.mock("./iframe", () => ({ isIframe: false }));

// jsdom 不排版：每一塊字、每一個元素在哪裡都由測試指定。視窗是 1024x768
const boxOf = (left, right, top = 200, bottom = 220) => ({
  left,
  right,
  top,
  bottom,
  width: right - left,
  height: bottom - top,
});

const ROW = { top: 200, bottom: 220 };

describe("選取文字那一行的字左右佔到哪裡", () => {
  let lines;

  beforeEach(() => {
    document.body.innerHTML = "";
    lines = new Map();
    Range.prototype.getClientRects = function () {
      return lines.get(this.startContainer) || [];
    };
  });

  afterEach(() => {
    delete Range.prototype.getClientRects;
    delete Element.prototype.checkVisibility;
  });

  // 文字節點排在哪裡：可以給好幾行
  const layText = (text, ...boxes) => {
    const node = document.createTextNode(text);
    lines.set(node, boxes);
    return node;
  };
  const build = (tag, style, children, box) => {
    const element = document.createElement(tag);
    element.style.cssText = style;
    element.append(...children);
    if (box) element.getBoundingClientRect = () => box;
    return element;
  };
  // word 是使用者選的那個字所在的文字節點
  const measure = (element, word, rect = ROW) => {
    document.body.append(element);
    const range = document.createRange();
    range.selectNodeContents(word);
    return getSelectionLine(range, rect);
  };

  test("同一行的字都算，連結、粗體裡的也算；上一行、下一行不算", () => {
    const word = layText("The harbor ", boxOf(40, 120));
    const link = layText("bridge", boxOf(120, 180));
    const rest = layText(
      " would remain closed until engineers finish.",
      boxOf(180, 640),
      boxOf(40, 980, 230, 250)
    );
    const before = layText("Above.", boxOf(10, 900, 170, 190));

    expect(
      measure(
        build("p", "", [before, word, build("a", "", [link]), rest]),
        word
      )
    ).toEqual({ left: 40, right: 640 });
  });

  // 行距很小時，上下兩行的字會重疊幾像素
  test("只重疊一點點的隔壁行不算", () => {
    const word = layText("orchard", boxOf(40, 190));
    const above = layText("A long line above it", boxOf(40, 980, 181, 203));

    expect(measure(build("p", "", [above, word]), word)).toEqual({
      left: 40,
      right: 190,
    });
  });

  describe("畫面上看不到的字不算", () => {
    // 看得到 16～256，沒裁切時一路排到 1301
    const COLUMN = boxOf(16, 256, 195, 225);

    test("標題太長截成「…」", () => {
      const word = layText("orchard and a long headline", boxOf(16, 1301));
      const title = build("span", "overflow: hidden", [word], COLUMN);

      expect(measure(build("div", "", [title]), word)).toEqual({
        left: 16,
        right: 256,
      });
    });

    test("外面好幾層都會裁切：都看得到的部分才算", () => {
      const word = layText("orchard", boxOf(16, 1301));
      const inner = build("pre", "overflow: auto", [word], boxOf(16, 600));
      const outer = build("div", "overflow: clip", [inner], boxOf(16, 400));

      expect(measure(outer, word)).toEqual({ left: 16, right: 400 });
    });

    test("一段之外的欄位也會裁切", () => {
      const word = layText("orchard", boxOf(16, 1301));
      const paragraph = build("p", "", [word]);
      const aside = build("aside", "overflow: hidden", [paragraph], COLUMN);

      expect(measure(aside, word)).toEqual({ left: 16, right: 256 });
    });

    test("還沒打開的子選單", () => {
      Element.prototype.checkVisibility = function () {
        return getComputedStyle(this).visibility === "visible";
      };
      const word = layText("orchard", boxOf(16, 80));
      const hidden = layText("hidden entry", boxOf(236, 536));

      expect(
        measure(
          build("li", "", [
            word,
            build("ul", "visibility: hidden", [build("li", "", [hidden])]),
          ]),
          word
        )
      ).toEqual({ left: 16, right: 80 });
    });

    test("收到剩 1px、或收成 0 高的字", () => {
      const word = layText("here", boxOf(16, 60));
      const forReader = layText("(opens in a new tab)", boxOf(60, 420));
      const folded = layText("folded", boxOf(420, 700));

      expect(
        measure(
          build("p", "", [
            word,
            build("span", "overflow: hidden", [forReader], boxOf(60, 61)),
            build(
              "span",
              "overflow: hidden",
              [folded],
              boxOf(420, 700, 200, 200)
            ),
          ]),
          word
        )
      ).toEqual({ left: 16, right: 60 });
    });

    test("排到視窗外面的字", () => {
      const word = layText("orchard", boxOf(16, 80));
      const outside = layText("skip to content", boxOf(-9999, -9800));
      const wide = layText("a very wide table row", boxOf(80, 3000));

      expect(measure(build("p", "", [outside, word, wide]), word)).toEqual({
        left: 16,
        right: 1024,
      });
    });

    // html、body 設成高度 100% 的網頁往下捲之後，body 自己的框在畫面上方看不到的地方
    test("<body> 的 overflow 管的是整個視窗，不拿它的框來裁", () => {
      document.body.style.overflow = "hidden auto";
      document.body.getBoundingClientRect = () => boxOf(0, 1024, -2000, -1232);
      const word = layText("orchard", boxOf(40, 640));

      expect(measure(build("p", "", [word]), word)).toEqual({
        left: 40,
        right: 640,
      });
      document.body.style.overflow = "";
      delete document.body.getBoundingClientRect;
    });
  });

  test("不在段落裡、範圍不見了、這一行量不到字：null，只避開選取的字", () => {
    const loose = layText("orchard", boxOf(40, 190));
    document.body.append(loose);
    const range = document.createRange();
    range.selectNodeContents(loose);
    expect(getSelectionLine(range, ROW)).toBe(null);
    expect(getSelectionLine(null, ROW)).toBe(null);

    const word = layText("orchard", boxOf(40, 190, 400, 420));
    expect(measure(build("p", "", [word]), word)).toBe(null);
  });
});
