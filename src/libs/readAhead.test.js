/**
 * 閱讀器章節先翻好畫面後面的段落：照文件順序往後取差不多一個畫面份量的原文，
 * 已經翻過的段落也算進份量，所以不會一路翻到章節結尾。
 */
import {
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
