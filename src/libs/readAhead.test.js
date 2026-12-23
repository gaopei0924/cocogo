/**
 * 閱讀器章節先翻好畫面後面的段落：照文件順序往後取差不多一個畫面份量的原文，
 * 已經翻過的段落也算進份量，所以不會一路翻到章節結尾。
 */
import {
  findContinued,
  pickReadAhead,
  READ_AHEAD_MAX_CHARS,
  READ_AHEAD_MIN_CHARS,
} from "./readAhead";

const paragraphs = (lengths) => {
  document.body.innerHTML = lengths
    .map((length, i) => `<p id="p${i}">${"a".repeat(length)}</p>`)
    .join("");
  return [...document.querySelectorAll("p")];
};

const ids = (nodes) => nodes.map((node) => node.id);

const pick = (visible, overrides = {}) =>
  pickReadAhead({
    visible,
    root: document,
    isUnit: (el) => el.localName === "p",
    isDone: () => false,
    textLength: (el) => el.textContent.length,
    ...overrides,
  });

describe("pickReadAhead", () => {
  test("picks the paragraphs after the screen, about as much text as is on it", () => {
    const p = paragraphs(Array(10).fill(1000));

    expect(ids(pick(new Set([p[0], p[1]])))).toEqual(["p2", "p3"]);
  });

  test("starts after the last paragraph on screen in document order, whatever order they were reported in", () => {
    const p = paragraphs(Array(10).fill(1000));

    expect(ids(pick(new Set([p[3], p[1]])))).toEqual(["p4", "p5"]);
  });

  test("counts paragraphs already translated or in flight, so it does not keep going", () => {
    const p = paragraphs(Array(10).fill(1000));
    const done = new Set([p[0], p[1], p[2], p[3]]);

    expect(
      pick(new Set([p[0], p[1]]), { isDone: (el) => done.has(el) })
    ).toEqual([]);

    done.delete(p[3]);
    expect(
      ids(pick(new Set([p[0], p[1]]), { isDone: (el) => done.has(el) }))
    ).toEqual(["p3"]);
  });

  test("reads ahead at least READ_AHEAD_MIN_CHARS when the screen has little text", () => {
    const p = paragraphs([10, ...Array(10).fill(200)]);

    const picked = pick(new Set([p[0]]));
    expect(picked).toHaveLength(Math.ceil(READ_AHEAD_MIN_CHARS / 200));
    expect(picked[0].id).toBe("p1");
  });

  test("reads ahead at most READ_AHEAD_MAX_CHARS when the screen has a lot of text", () => {
    const p = paragraphs(Array(30).fill(1000));
    const visible = new Set(p.slice(0, 10));

    const picked = pick(visible);
    expect(picked).toHaveLength(READ_AHEAD_MAX_CHARS / 1000);
    expect(picked[0].id).toBe("p10");
  });

  test("stops at the end of the chapter", () => {
    // 畫面上 1000 字，後面只剩 200 字：剩下的全部先翻，到章節結尾就停
    const p = paragraphs([1000, 100, 100]);

    expect(ids(pick(new Set([p[0]])))).toEqual(["p1", "p2"]);
    expect(pick(new Set([p[2]]))).toEqual([]);
  });

  test("skips translation containers, units inside them included", () => {
    document.body.innerHTML =
      '<p id="a">first</p>' +
      '<x-trans><p id="inside">not a paragraph of the book</p></x-trans>' +
      '<p id="b">second</p>';
    const first = document.getElementById("a");

    const picked = pick(new Set([first]), {
      skip: (el) => el.localName === "x-trans",
    });
    expect(ids(picked)).toEqual(["b"]);
  });

  test("ignores elements that are not translation units", () => {
    document.body.innerHTML =
      '<p id="a">first</p><div><span>caption</span><p id="b">second</p></div>';

    expect(ids(pick(new Set([document.getElementById("a")])))).toEqual(["b"]);
  });

  test("returns nothing when no paragraph on screen is in this document", () => {
    const p = paragraphs([1000, 1000]);
    const detached = document.createElement("p");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadowParagraph = document.createElement("p");
    host.attachShadow({ mode: "open" }).appendChild(shadowParagraph);

    expect(pick(new Set())).toEqual([]);
    expect(pick(new Set([detached]))).toEqual([]);
    expect(pick(new Set([shadowParagraph]))).toEqual([]);
    expect(pick(new Set([p[0]]), { root: null })).toEqual([]);
  });
});

describe("findContinued", () => {
  const column = (page) => ({
    left: page * 600 + 20,
    right: page * 600 + 580,
    width: 560,
    top: 0,
    bottom: 100,
  });
  // 每一頁 600px 寬，段落在第幾頁就排在第幾欄；跨頁的段落一頁一塊
  const lay = (node, ...pages) => {
    node.getClientRects = () => pages.map(column);
  };
  // 眼前露出第 from 到第 to 頁（雙頁並排是兩頁）
  const showing = (from, to = from) => ({
    left: from * 600,
    right: (to + 1) * 600,
    top: 0,
    bottom: 640,
  });
  const find = (first, area, options = {}) =>
    findContinued({
      first,
      area,
      root: document,
      isUnit: (el) => el.localName === "p",
      ...options,
    });

  test("finds the paragraph that continues onto the page from the one before", () => {
    const p = paragraphs(Array(6).fill(10));
    lay(p[0], 0);
    lay(p[1], 1);
    lay(p[2], 1, 2);
    lay(p[3], 2);
    lay(p[4], 2, 3);

    expect(find(p[3], showing(2))).toBe(p[2]);
  });

  test("a paragraph that ended on an earlier page is not on this one", () => {
    const p = paragraphs(Array(4).fill(10));
    lay(p[0], 0);
    lay(p[1], 0, 1);
    lay(p[2], 2);

    // 緊接在前面的那一段結束在上一頁
    expect(find(p[2], showing(2))).toBeNull();
  });

  test("skips translations, elements that are not paragraphs, and paragraphs without a layout", () => {
    document.body.innerHTML =
      '<p id="before">a</p>' +
      '<p id="continued">b<x-trans><p id="inside">c</p></x-trans></p>' +
      '<p id="hidden">d</p><figure><span>e</span></figure><p id="first">f</p>';
    // HTML 解析器會把巢狀的 <p> 拆開，照閱讀器裡真正的樣子搬回去
    const byId = (id) => document.getElementById(id);
    byId("continued").append(
      Object.assign(document.createElement("x-trans"), { id: "trans" })
    );
    byId("trans").append(byId("inside"));
    lay(byId("before"), 1);
    lay(byId("continued"), 1, 2);
    lay(byId("inside"), 2);
    lay(byId("first"), 2);

    expect(
      find(byId("first"), showing(2), {
        skip: (el) => el.localName === "x-trans",
      })?.id
    ).toBe("continued");
  });

  // 只有一句話的段落觀察的是行內元素，延續到的那一頁也會回報，所以它就是這一頁的第一段
  test("第一段自己就是延續過來的：它前面那一段已經結束在上一頁", () => {
    const p = paragraphs(Array(4).fill(10));
    lay(p[0], 0);
    lay(p[1], 0, 1);
    lay(p[2], 1, 2);
    lay(p[3], 2);

    expect(find(p[2], showing(2))).toBeNull();
    // 停在它開頭的那一頁時，前一段的結尾也在這一頁
    expect(find(p[2], showing(1))).toBe(p[1]);
  });

  test("雙頁並排，左頁整頁是同一段、右頁才開始下一段：找得到左頁那一段", () => {
    const p = paragraphs(Array(5).fill(10));
    lay(p[0], 0);
    lay(p[1], 1, 2);
    lay(p[2], 3);
    lay(p[3], 3);

    expect(find(p[2], showing(2, 3))).toBe(p[1]);
    // 前一段結束在更前面：左頁是空白或圖片
    lay(p[1], 0, 1);
    expect(find(p[2], showing(2, 3))).toBeNull();
  });

  // 翻頁有動畫時，觀察者在段落剛露出一條邊就回報，量到的眼前還是上一頁
  test("翻頁動畫剛開始：看正要翻到的那一頁，不是眼前還沒離開的那一頁", () => {
    const p = paragraphs(Array(6).fill(10));
    lay(p[0], 0);
    lay(p[1], 0, 1);
    lay(p[2], 1);
    lay(p[3], 1, 2);
    lay(p[4], 2);
    const moving = (at) => ({
      ...showing(0),
      left: at * 600,
      right: at * 600 + 600,
    });

    // 往回翻：第 1 頁的右邊剛從左側露出來
    expect(find(p[2], moving(1.9))).toBe(p[1]);
    // 往後翻：前一頁還在畫面上，照文件順序最前面的是它的段落
    expect(find(p[2], moving(1.6))).toBe(p[1]);
    expect(find(p[4], moving(1.1))).toBe(p[3]);
    // 一條邊都沒有露出來：回報之後又翻走了
    expect(find(p[2], moving(3))).toBeNull();
  });

  // 一句短短的對話只有幾個字寬，前一段的中心不在那個範圍裡：要看它在的那一整頁
  test("翻頁動畫剛開始，最先露出來的是一句短短的對話：還是找得到延續過來的那一段", () => {
    const p = paragraphs(Array(4).fill(10));
    lay(p[0], 0);
    lay(p[1], 0, 1);
    p[2].getClientRects = () => [
      { ...column(1), left: 620, right: 760, width: 140 },
    ];
    lay(p[3], 1);
    const area = { ...showing(0), left: 30, right: 630 };
    const pageAt = jest.fn((x) => ({
      left: Math.floor(x / 600) * 600,
      width: 600,
    }));

    expect(find(p[2], area, { pageAt })).toBe(p[1]);
    expect(pageAt).toHaveBeenCalledWith(690);
    // 前一段結束在上一頁的話，還是不算
    lay(p[1], 0);
    expect(find(p[2], area, { pageAt })).toBeNull();
  });

  test("這一頁沒有段落開頭：找到佔滿這一頁的那一段，不是前後頁的", () => {
    const p = paragraphs(Array(5).fill(10));
    lay(p[0], 0);
    lay(p[1], 0, 1);
    lay(p[2], 1, 2, 3, 4);
    lay(p[3], 4, 5);
    lay(p[4], 5);

    expect(find(null, showing(2))).toBe(p[2]);
    expect(find(null, showing(3))).toBe(p[2]);
    expect(find(null, showing(2, 3))).toBe(p[2]);
    // 章節的最後一頁只剩一段的結尾
    expect(find(null, showing(5))).toBe(p[3]);
  });

  test("開頭就在這一頁的段落不算延續：觀察者自己會回報", () => {
    const p = paragraphs(Array(3).fill(10));
    lay(p[0], 0, 1);
    lay(p[1], 1);
    lay(p[2], 1, 2);

    expect(find(null, showing(1))).toBe(p[0]);
    lay(p[0], 0);
    expect(find(null, showing(1))).toBeNull();
  });

  // 整章是一欄：上面捲過去的段落左右位置和眼前的一樣，要看上下
  test("直向捲動的章節：上面捲過去的段落不算延續", () => {
    const p = paragraphs(Array(4).fill(10));
    p.forEach((node, i) => {
      const box = { ...column(0), top: i * 200, bottom: i * 200 + 200 };
      node.getClientRects = () => [box];
    });
    const area = { left: 0, right: 600, top: 300, bottom: 940 };

    // 第 2 段只看得到下半，觀察者一樣會回報
    expect(find(p[1], area)).toBeNull();
    expect(find(p[2], area)).toBeNull();
    expect(find(null, area)).toBeNull();
  });

  test("沒有字的一頁、整章都不在畫面上、或沒有版面可看時，什麼都不回傳", () => {
    const p = paragraphs(Array(4).fill(10));
    const detached = document.createElement("p");
    // jsdom 不排版：沒有任何一塊位置
    expect(find(p[2], showing(2))).toBeNull();
    expect(find(null, showing(2))).toBeNull();

    lay(p[0], 0, 1);
    lay(p[1], 1, 2);
    lay(p[2], 2);
    lay(p[3], 4);
    expect(find(null, showing(3))).toBeNull();
    expect(find(null, null)).toBeNull();
    expect(find(p[2], null)).toBeNull();
    expect(find(detached, showing(2))).toBeNull();
    expect(find(p[2], showing(2), { root: null })).toBeNull();
    // 章節的第一段，前面沒有段落
    expect(find(p[0], showing(0))).toBeNull();
  });
});
