/**
 * 閱讀器章節（Kobo 的多欄分頁）裡，某個橫向位置落在哪一頁。
 * 劃詞翻譯框靠它把位置與寬度收在選取文字所在的那一頁（章節的固定座標是整章的座標）。
 *
 * jsdom 沒有排版，用假的章節 window 測：頁寬 600（column-width 560 + column-gap 40），
 * body 左右各留 20（照閱讀器的多欄樣式，與 hostRelayout.test.js 相同）。
 */
import { getReaderPageBounds, isReaderSite } from "./readerPage";

const KOBO = "https://readnow.kobo.com";

describe("isReaderSite", () => {
  test.each([
    ["Kobo 閱讀器", KOBO, true],
    ["Kobo 商店", "https://www.kobo.com", false],
    ["網域長得像的別的網站", "https://readnow.kobo.com.example.com", false],
    ["沒有加密的連線", "http://readnow.kobo.com", false],
  ])("%s", (_, origin, expected) => {
    expect(isReaderSite({ location: { origin } })).toBe(expected);
  });

  test("沒有指定視窗時看目前的頁面", () => {
    expect(isReaderSite()).toBe(false);
  });
});

const fakeChapterWindow = ({
  parentOrigin = KOBO,
  scrolling = "no",
  columnWidth = "560px",
  columnGap = "40px",
  bodyLeft = 20,
} = {}) => {
  const win = {
    parent: { location: { origin: parentOrigin } },
    frameElement: {
      getAttribute: (name) => (name === "scrolling" ? scrolling : null),
    },
    document: {
      body: { getBoundingClientRect: () => ({ left: bodyLeft }) },
    },
    getComputedStyle: () => ({ columnWidth, columnGap }),
  };
  return win;
};

describe("getReaderPageBounds", () => {
  test.each([
    ["第一頁", 300, 0],
    ["第一頁的左緣", 0, 0],
    ["第一頁的最右邊", 599.5, 0],
    ["第二頁的左緣", 600, 600],
    ["第三頁", 1300, 1200],
    ["第十頁", 5999, 5400],
  ])("%s：回傳那一頁的左緣與頁寬", (_, x, left) => {
    expect(getReaderPageBounds(x, fakeChapterWindow())).toEqual({
      left,
      width: 600,
    });
  });

  test("由右往左排的書，各頁在第一頁的左邊（頁碼是負的）", () => {
    const win = fakeChapterWindow();

    expect(getReaderPageBounds(-100, win)).toEqual({ left: -600, width: 600 });
    expect(getReaderPageBounds(-700, win)).toEqual({ left: -1200, width: 600 });
  });

  test("沒有欄距時，頁寬就是欄寬、第一頁從 body 左緣開始", () => {
    const win = fakeChapterWindow({ columnGap: "normal", bodyLeft: 0 });

    expect(getReaderPageBounds(1300, win)).toEqual({ left: 1120, width: 560 });
  });

  test.each([
    ["上層來源不在名單內", { parentOrigin: "https://example.com" }],
    ["不是 scrolling=no 的 iframe", { scrolling: "auto" }],
    ["章節不是多欄分頁（垂直捲動模式）", { columnWidth: "auto" }],
  ])("%s：回傳 null（照一般網頁處理）", (_, options) => {
    expect(getReaderPageBounds(1300, fakeChapterWindow(options))).toBeNull();
  });

  test("一般網頁（頂層視窗）回傳 null", () => {
    expect(getReaderPageBounds(300)).toBeNull();
    expect(getReaderPageBounds(300, window)).toBeNull();
  });

  test("位置不是數字、沒有 body、或量的時候出錯：回傳 null", () => {
    expect(getReaderPageBounds(NaN, fakeChapterWindow())).toBeNull();
    expect(getReaderPageBounds(undefined, fakeChapterWindow())).toBeNull();

    const noBody = fakeChapterWindow();
    noBody.document.body = null;
    expect(getReaderPageBounds(300, noBody)).toBeNull();

    const broken = fakeChapterWindow();
    broken.getComputedStyle = () => {
      throw new Error("detached");
    };
    expect(getReaderPageBounds(300, broken)).toBeNull();
  });
});
