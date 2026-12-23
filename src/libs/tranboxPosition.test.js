/**
 * 翻譯框的位置與寬度範圍：一般網頁是整個視窗；閱讀器章節裡給了那一頁的範圍，就只在那一頁裡。
 * 以及框要怎麼避開剛選的字：放在旁邊（閱讀器章節、跟隨選取）、或蓋到了才挪開（固定位置）；
 * 還有翻譯按鈕在書頁最後一行、最右邊時放哪裡。
 */
import {
  getDefaultTranBoxSize,
  getMaxTranBoxContentWidth,
  getMaxTranBoxX,
  getMinTranBoxX,
  getShownTranBox,
  getTranBoxAwayFromSelection,
  getTranBoxBesideSelection,
  getTranBoxPageBounds,
  getTranBoxTop,
  getTranBtnPosition,
  TRANBTN_SIZE,
} from "./tranboxPosition";
import { getReaderPageBounds } from "./readerPage";

jest.mock("./readerPage", () => ({ getReaderPageBounds: jest.fn() }));
let mockIsIframe = false;
jest.mock("./iframe", () => ({
  get isIframe() {
    return mockIsIframe;
  },
}));

// 章節的第三頁：左緣 1200、頁寬 600
const PAGE = { left: 1200, width: 600 };

const setViewport = (width, height) => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: height,
  });
};

describe("tranbox horizontal range", () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    setViewport(800, 500);
  });

  afterEach(() => {
    setViewport(originalInnerWidth, originalInnerHeight);
  });

  test("沒給範圍時照整個視窗算（和原本一樣）", () => {
    expect(getMinTranBoxX()).toBe(0);
    expect(getMinTranBoxX(null)).toBe(0);
    // 800 - (320 + 左右拉伸區 16)
    expect(getMaxTranBoxX(320)).toBe(464);
    expect(getMaxTranBoxX(320, null)).toBe(464);
    expect(getMaxTranBoxContentWidth()).toBe(784);
    // 框比視窗寬時不會算出負的
    expect(getMaxTranBoxX(900)).toBe(0);
  });

  test("給了某一頁的範圍：左右只在那一頁裡", () => {
    expect(getMinTranBoxX(PAGE)).toBe(1200);
    // 1200 + 600 - (320 + 16)
    expect(getMaxTranBoxX(320, PAGE)).toBe(1464);
    expect(getMaxTranBoxContentWidth(PAGE)).toBe(584);
  });

  test("框比那一頁寬時貼齊那一頁的左緣", () => {
    expect(getMaxTranBoxX(900, PAGE)).toBe(1200);
  });

  test("getTranBoxPageBounds 用框的中心點找它所在的那一頁", () => {
    getReaderPageBounds.mockReturnValue(PAGE);

    const bounds = getTranBoxPageBounds({ x: 1250, y: 40 }, { w: 320, h: 240 });

    // 1250 + (320 + 16) / 2
    expect(getReaderPageBounds).toHaveBeenCalledWith(1418);
    expect(bounds).toBe(PAGE);
  });

  test("一般網頁沒有頁面範圍", () => {
    getReaderPageBounds.mockReturnValue(null);

    expect(
      getTranBoxPageBounds({ x: 10, y: 10 }, { w: 320, h: 240 })
    ).toBeNull();
  });

  describe("getDefaultTranBoxSize", () => {
    test("一般樣式：寬高跟著視窗，不超出能放的範圍", () => {
      // 寬 800 - 左右拉伸區 16；高 500 - 標題列與上下拉伸區 52
      expect(getDefaultTranBoxSize(false)).toEqual({ w: 784, h: 448 });

      setViewport(1600, 1000);
      expect(getDefaultTranBoxSize(false)).toEqual({ w: 800, h: 600 });
    });

    test("精簡樣式（或行動裝置）：400x200", () => {
      expect(getDefaultTranBoxSize(true)).toEqual({ w: 400, h: 200 });
    });

    test("視窗很小時縮到放得下", () => {
      setViewport(300, 150);

      expect(getDefaultTranBoxSize(false)).toEqual({ w: 284, h: 98 });
      expect(getDefaultTranBoxSize(true)).toEqual({ w: 284, h: 98 });
    });

    test("閱讀器章節：寬度照那一頁算，不是整章的寬度", () => {
      // 章節 iframe 有五頁寬
      setViewport(3000, 500);

      expect(getDefaultTranBoxSize(false)).toEqual({ w: 800, h: 448 });
      expect(getDefaultTranBoxSize(false, PAGE)).toEqual({ w: 584, h: 448 });
      expect(getDefaultTranBoxSize(true, PAGE)).toEqual({ w: 400, h: 200 });
    });
  });
});

// 標題列 36 加上下拉伸區 16
const CHROME = 52;

const rectOf = (left, top, right, bottom) => ({ left, top, right, bottom });

// 框最高時佔的上下範圍
const spanOf = (placement) => {
  const top = getTranBoxTop(placement);
  return { top, bottom: top + placement.maxHeight + CHROME };
};

describe("翻譯框怎麼避開選取的字", () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  afterEach(() => {
    setViewport(originalInnerWidth, originalInnerHeight);
  });

  describe("getTranBoxBesideSelection（閱讀器章節、跟隨選取）", () => {
    // 書頁高 700、使用者要 600 高
    beforeEach(() => {
      setViewport(3600, 700);
    });

    test("下面放得下夠看的高度：放下面，上限是下面剩下的空間", () => {
      // 700 - 172 - 52
      expect(getTranBoxBesideSelection({ top: 150, bottom: 172 }, 600)).toEqual(
        { y: 172, maxHeight: 476 }
      );
    });

    test("下面放得下就放下面，就算上面比較空", () => {
      // 上面有 380，下面剩 298：放得下 240 的內容
      expect(getTranBoxBesideSelection({ top: 380, bottom: 402 }, 600)).toEqual(
        { y: 402, maxHeight: 246 }
      );
    });

    test("下面不夠：放上面，固定住底邊、上限是上面剩下的空間", () => {
      expect(getTranBoxBesideSelection({ top: 420, bottom: 442 }, 600)).toEqual(
        { y: 420, above: true, maxHeight: 368 }
      );
    });

    test("使用者要的高度放得下時不縮", () => {
      expect(getTranBoxBesideSelection({ top: 420, bottom: 442 }, 200)).toEqual(
        // 要 200 高，下面剩 258 就放得下
        { y: 442, maxHeight: 200 }
      );
    });

    test("選了一整頁、上下都沒地方：貼著頂端、用完整的高度", () => {
      expect(getTranBoxBesideSelection({ top: 20, bottom: 680 }, 600)).toEqual({
        y: 0,
      });
      // 剛好有一側放得下最矮的框就避開
      expect(getTranBoxBesideSelection({ top: 160, bottom: 690 }, 600)).toEqual(
        { y: 160, above: true, maxHeight: 108 }
      );
    });

    test("選了半頁的一長段：放比較空的那一側", () => {
      expect(getTranBoxBesideSelection({ top: 60, bottom: 480 }, 600)).toEqual({
        y: 480,
        maxHeight: 168,
      });
    });

    test("縱向偏移從看得到的框算起：預設的 10 是離文字 10px，不到 8 的一律 8px", () => {
      const at = (offsetY) =>
        getTranBoxBesideSelection({ top: 150, bottom: 172 }, 600, offsetY).y;
      expect(at(10)).toBe(174);
      expect(at(30)).toBe(194);
      expect(at(8)).toBe(172);
      expect(at(0)).toBe(172);
      expect(at(-40)).toBe(172);

      // 放上面時往反方向移
      expect(
        getTranBoxBesideSelection({ top: 420, bottom: 442 }, 600, 10)
      ).toEqual({ y: 418, above: true, maxHeight: 366 });
    });

    test("座標有小數：往遠離文字的方向取整數，不會壓到一點點", () => {
      expect(
        getTranBoxBesideSelection({ top: 150.4, bottom: 172.2 }, 600).y
      ).toBe(173);
      expect(
        getTranBoxBesideSelection({ top: 420.7, bottom: 442.7 }, 600).y
      ).toBe(420);
    });

    test("選取文字有一部分在畫面外：框還是整個在畫面裡", () => {
      // 往上捲出去一半
      expect(getTranBoxBesideSelection({ top: -300, bottom: 60 }, 600)).toEqual(
        { y: 60, maxHeight: 588 }
      );
      // 往下捲出去一半
      expect(getTranBoxBesideSelection({ top: 640, bottom: 900 }, 600)).toEqual(
        { y: 640, above: true, maxHeight: 588 }
      );
      // 整段都在畫面上方
      expect(
        getTranBoxBesideSelection({ top: -300, bottom: -200 }, 600)
      ).toEqual({ y: 0, maxHeight: 600 });
    });

    test("從書頁的第一行到最後一行：都不蓋住選取、不超出畫面", () => {
      const heights = [];
      for (let top = 20; top <= 660; top += 5) {
        const rect = { top, bottom: top + 22 };
        const placement = getTranBoxBesideSelection(rect, 600, 10);
        const box = spanOf(placement);

        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.bottom).toBeLessThanOrEqual(700);
        expect(box.bottom <= rect.top || box.top >= rect.bottom).toBe(true);
        heights.push(placement.maxHeight);
      }
      // 最擠的時候也有 200 高以上
      expect(Math.min(...heights)).toBeGreaterThan(200);
    });
  });

  describe("getTranBoxAwayFromSelection（固定位置）", () => {
    // 視窗 1280x800、預設的框：內容 800x600，置中時外框 (232, 74)～(1048, 726)
    const HOME = { x: 232, y: 74 };
    const SIZE = { w: 800, h: 600 };
    // 比較小的框：外框 316x252
    const SMALL = { w: 300, h: 200 };

    beforeEach(() => {
      setViewport(1280, 800);
    });

    test("沒有蓋到：不動", () => {
      expect(
        getTranBoxAwayFromSelection(rectOf(100, 300, 160, 320), HOME, SIZE)
      ).toBeNull();
      expect(
        getTranBoxAwayFromSelection(rectOf(300, 30, 360, 74), HOME, SIZE)
      ).toBeNull();
      expect(
        getTranBoxAwayFromSelection(rectOf(300, 726, 360, 748), HOME, SIZE)
      ).toBeNull();
    });

    test("不知道選取在哪裡（右鍵選單）、選了比畫面還高的一整篇：不動", () => {
      expect(getTranBoxAwayFromSelection(null, HOME, SIZE)).toBeNull();
      expect(
        getTranBoxAwayFromSelection(rectOf(300, -400, 900, 1200), HOME, SIZE)
      ).toBeNull();
    });

    test("四邊都放得下：移動最少的那一邊", () => {
      const at = (rect) =>
        getTranBoxAwayFromSelection(rect, { x: 500, y: 300 }, SMALL);

      // 字在框的左緣附近：往右移一點
      expect(at(rectOf(490, 380, 520, 400))).toEqual({
        x: 520,
        y: 300,
        maxHeight: 200,
      });
      // 字在右緣附近：往左
      expect(at(rectOf(800, 380, 830, 400))).toEqual({
        x: 484,
        y: 300,
        maxHeight: 200,
      });
      // 字在上緣附近：往下
      expect(at(rectOf(640, 290, 700, 310))).toEqual({
        x: 500,
        y: 310,
        maxHeight: 200,
      });
      // 字在下緣附近：往上
      expect(at(rectOf(640, 540, 700, 560))).toEqual({
        x: 500,
        y: 288,
        maxHeight: 200,
      });
    });

    test("旁邊放得下就往旁邊讓：高度不用縮", () => {
      // 字靠近畫面左邊：1280 寬的視窗右邊還放得下 816 寬的框
      expect(
        getTranBoxAwayFromSelection(rectOf(300, 400, 360, 422), HOME, SIZE)
      ).toEqual({ x: 360, y: 74, maxHeight: 600 });
    });

    test("最近的那一邊會超出畫面：改用放得下的", () => {
      // 框貼著畫面右緣：往右沒有地方，往左
      expect(
        getTranBoxAwayFromSelection(
          rectOf(970, 380, 1010, 400),
          { x: 964, y: 300 },
          SMALL
        )
      ).toEqual({ x: 964, y: 400, maxHeight: 200 });
    });

    test("四邊都放不下：放到比較空的那一側，高度收在那裡", () => {
      // 下面剩 800 - 222 = 578
      expect(
        getTranBoxAwayFromSelection(rectOf(600, 200, 660, 222), HOME, SIZE)
      ).toEqual({ x: 232, y: 222, maxHeight: 526 });
      // 上面有 480
      expect(
        getTranBoxAwayFromSelection(rectOf(600, 480, 660, 502), HOME, SIZE)
      ).toEqual({ x: 232, y: 480, above: true, maxHeight: 428 });
    });

    test("選了大半個畫面、哪一邊都沒地方：不挪", () => {
      expect(
        getTranBoxAwayFromSelection(rectOf(100, 100, 1200, 700), HOME, SIZE)
      ).toBeNull();
    });

    test("使用者把框放在比較低的地方（高度本來就只剩一點）：挪上去之後也不會變高蓋回來", () => {
      // 從 500 到視窗底邊只剩 300：內容 248 高
      const placement = getTranBoxAwayFromSelection(
        rectOf(600, 600, 660, 622),
        { x: 232, y: 500 },
        SIZE
      );

      expect(placement).toEqual({ x: 232, y: 300, maxHeight: 248 });
      const { maxHeight } = getShownTranBox(
        { x: 232, y: 500 },
        SIZE,
        placement
      );
      expect(placement.y + maxHeight + CHROME).toBeLessThanOrEqual(600);
    });

    // 自動撐高、自己不捲動的內嵌文章：innerHeight 是整個框架的高度，不是看得到的範圍
    test("比螢幕還高的內嵌框架：不知道看得到哪裡，照使用者放的位置；一般的框架照樣挪開", () => {
      const originalScreen = window.screen;
      Object.defineProperty(window, "screen", {
        configurable: true,
        value: { height: 900 },
      });
      const word = rectOf(300, 640, 360, 660);
      mockIsIframe = true;

      setViewport(800, 3000);
      expect(
        getTranBoxAwayFromSelection(word, { x: 0, y: 74 }, { w: 600, h: 600 })
      ).toBeNull();
      setViewport(800, 760);
      expect(
        getTranBoxAwayFromSelection(word, { x: 0, y: 74 }, { w: 600, h: 600 })
      ).not.toBeNull();

      // 不是框架時不看螢幕：網頁縮小顯示時，視窗的 CSS 高度本來就可能比螢幕大
      mockIsIframe = false;
      setViewport(800, 3000);
      expect(
        getTranBoxAwayFromSelection(word, { x: 0, y: 74 }, { w: 600, h: 600 })
      ).not.toBeNull();
      Object.defineProperty(window, "screen", {
        configurable: true,
        value: originalScreen,
      });
    });

    describe("知道那一段有多寬：整行都讓開，讀者可以接著讀那一句", () => {
      // 1280 寬的網頁，內文在正中間 280～1000
      const LINE = { left: 280, right: 1000 };

      test("以前會挪到字的右邊、蓋住後面的字；改放在上面或下面，高度縮到那一側的空間", () => {
        // 字在畫面上半部：下面剩 800 - 272 = 528
        expect(
          getTranBoxAwayFromSelection(
            rectOf(300, 250, 360, 272),
            HOME,
            SIZE,
            LINE
          )
        ).toEqual({ x: 232, y: 272, maxHeight: 476 });
        // 字在下半部：上面有 560
        expect(
          getTranBoxAwayFromSelection(
            rectOf(300, 560, 360, 582),
            HOME,
            SIZE,
            LINE
          )
        ).toEqual({ x: 232, y: 560, above: true, maxHeight: 508 });
      });

      test("比較小的框：不用縮，移到整行的旁邊或上下", () => {
        const at = (rect, line) =>
          getTranBoxAwayFromSelection(rect, { x: 500, y: 300 }, SMALL, line);

        // 字在框的左緣附近：以前往右移 20，那樣還是蓋住同一行；改往下移 100
        expect(at(rectOf(490, 380, 520, 400), LINE)).toEqual({
          x: 500,
          y: 400,
          maxHeight: 200,
        });
        // 窄欄位（例如側邊欄）：旁邊就有地方，照樣往旁邊讓
        expect(
          at(rectOf(490, 380, 520, 400), { left: 460, right: 540 })
        ).toEqual({ x: 540, y: 300, maxHeight: 200 });
      });

      test("字在畫面正中間：上下各有一半，縮矮一點還夠看就放上面或下面", () => {
        // 上面 400、下面 378
        expect(
          getTranBoxAwayFromSelection(
            rectOf(300, 400, 360, 422),
            HOME,
            SIZE,
            LINE
          )
        ).toEqual({ x: 232, y: 400, above: true, maxHeight: 348 });
      });

      test("視窗很矮，上下都不夠看：只讓開那個字，高度不縮", () => {
        // 上面 250、下面 278，內容都不到 240
        setViewport(1280, 550);
        const low = { x: 232, y: 20 };
        const shown = getShownTranBox(low, SIZE).maxHeight;
        expect(
          getTranBoxAwayFromSelection(
            rectOf(300, 250, 360, 272),
            low,
            SIZE,
            LINE
          )
        ).toEqual({ x: 360, y: 20, maxHeight: shown });
        // 旁邊也沒有地方：還是放到比較空的下面
        expect(
          getTranBoxAwayFromSelection(
            rectOf(600, 250, 660, 272),
            low,
            SIZE,
            LINE
          )
        ).toEqual({ x: 232, y: 272, maxHeight: 226 });
      });

      // 文章靠左（80～720）、右邊是側欄的網頁：預設的框在 312～1128，查一行裡靠左的字時
      // 沒有蓋到那個字，但蓋住同一行後面的字和上下好幾行
      describe("沒有蓋到選取的字，只蓋到同一行其他的字", () => {
        const LEFT_LINE = { left: 80, right: 720 };
        const LEFT_HOME = { x: 312, y: 69 };
        const at = (rect, position = LEFT_HOME, keepLineClear = true) =>
          getTranBoxAwayFromSelection(
            rect,
            position,
            SIZE,
            LEFT_LINE,
            keepLineClear
          );

        beforeEach(() => {
          setViewport(1440, 790);
        });

        test("框在預設的位置：和查右邊的字一樣，放到這一行的上面或下面", () => {
          // 下面剩 790 - 241 = 549
          expect(at(rectOf(120, 219, 170, 241))).toEqual({
            x: 312,
            y: 241,
            maxHeight: 497,
          });
          expect(at(rectOf(120, 560, 170, 582))).toEqual({
            x: 312,
            y: 560,
            above: true,
            maxHeight: 508,
          });
          // 左邊的字和右邊的字，框放在同一個地方
          expect(at(rectOf(120, 219, 170, 241))).toEqual(
            at(rectOf(600, 219, 650, 241))
          );
        });

        test("視窗夠寬：移到整行的右邊，高度不用縮", () => {
          setViewport(1600, 790);
          expect(at(rectOf(120, 219, 170, 241))).toEqual({
            x: 720,
            y: 69,
            maxHeight: 600,
          });
        });

        test("使用者自己放的位置：只要沒蓋到選取的字就不動", () => {
          expect(at(rectOf(120, 219, 170, 241), LEFT_HOME, false)).toBeNull();
          expect(at(rectOf(600, 219, 650, 241), LEFT_HOME, false)).toEqual({
            x: 312,
            y: 241,
            maxHeight: 497,
          });
        });

        test("上下都不夠看：留在原位，不為了這個縮成矮矮的一條", () => {
          setViewport(1440, 550);
          expect(at(rectOf(120, 250, 170, 272), { x: 312, y: 0 })).toBeNull();
        });

        test("框不在那一行的高度上、那一段沒有伸到框底下：不動", () => {
          expect(at(rectOf(120, 20, 170, 42))).toBeNull();
          expect(
            getTranBoxAwayFromSelection(
              rectOf(120, 219, 170, 241),
              LEFT_HOME,
              SIZE,
              { left: 80, right: 312 },
              true
            )
          ).toBeNull();
          // 量不到那一段有多寬：只看選取的字
          expect(
            getTranBoxAwayFromSelection(
              rectOf(120, 219, 170, 241),
              LEFT_HOME,
              SIZE,
              null,
              true
            )
          ).toBeNull();
        });
      });

      test("那一段的寬度量錯（比選到的字還窄）：照樣不蓋住選取的字", () => {
        expect(
          getTranBoxAwayFromSelection(
            rectOf(490, 380, 520, 400),
            { x: 500, y: 300 },
            SMALL,
            { left: 495, right: 500 }
          )
        ).toEqual({ x: 520, y: 300, maxHeight: 200 });
      });
    });

    test("畫面上任何地方的字：挪完都不蓋住、不超出畫面", () => {
      const lines = [
        undefined,
        { left: 0, right: 1280 },
        { left: 0, right: 0 },
      ];
      for (let top = 0; top <= 770; top += 10) {
        for (let left = 0; left <= 1200; left += 40) {
          const rect = rectOf(left, top, left + 60, top + 22);
          const placement = getTranBoxAwayFromSelection(
            rect,
            HOME,
            SIZE,
            lines[(top / 10 + left / 40) % lines.length]
          );
          const shown = getShownTranBox(HOME, SIZE, placement);
          const box = {
            left: shown.position.x,
            right: shown.position.x + SIZE.w + 16,
            ...spanOf({ ...shown.position, maxHeight: shown.maxHeight }),
          };

          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeLessThanOrEqual(1280);
          expect(box.top).toBeGreaterThanOrEqual(0);
          expect(box.bottom).toBeLessThanOrEqual(800);
          expect(
            box.right <= rect.left ||
              box.left >= rect.right ||
              box.bottom <= rect.top ||
              box.top >= rect.bottom
          ).toBe(true);
        }
      }
    });
  });

  describe("getShownTranBox", () => {
    const SIZE = { w: 800, h: 600 };

    beforeEach(() => {
      setViewport(1280, 800);
    });

    test("平常就是使用者放的位置與大小", () => {
      expect(getShownTranBox({ x: 232, y: 74 }, SIZE)).toEqual({
        position: { x: 232, y: 74, above: false },
        maxHeight: 600,
        tight: false,
      });
      expect(getShownTranBox({ x: 232, y: 74 }, SIZE, { auto: true })).toEqual(
        getShownTranBox({ x: 232, y: 74 }, SIZE)
      );
    });

    test("這一次的擺法蓋過使用者的位置，高度上限也只看這一次", () => {
      expect(
        getShownTranBox({ x: 232, y: 74 }, SIZE, {
          y: 480,
          above: true,
          maxHeight: 428,
        })
      ).toEqual({
        position: { x: 232, y: 480, above: true },
        maxHeight: 428,
        tight: false,
      });
    });

    test("使用者放得比較低：高度收在視窗裡", () => {
      expect(getShownTranBox({ x: 232, y: 400 }, SIZE)).toEqual({
        position: { x: 232, y: 400, above: false },
        maxHeight: 348,
        tight: true,
      });
    });

    test("視窗剛變小、還沒重新擺：框一樣留在視窗裡", () => {
      setViewport(1280, 400);
      const placement = { y: 480, above: true, maxHeight: 428 };

      expect(getShownTranBox({ x: 232, y: 74 }, SIZE, placement)).toEqual({
        position: { x: 232, y: 400, above: true },
        maxHeight: 348,
        tight: true,
      });
    });

    test("矮到要收起上方的選單才算矮框；使用者自己要的高度就這麼矮時不算", () => {
      const tightAt = (h, maxHeight) =>
        getShownTranBox({ x: 0, y: 0 }, { w: 400, h }, { maxHeight }).tight;

      expect(tightAt(600, 400)).toBe(false);
      expect(tightAt(600, 399)).toBe(true);
      expect(tightAt(200, 200)).toBe(false);
      expect(tightAt(200, 150)).toBe(true);
    });

    test("使用者正在拖曳、拉伸：樣子照按下時的，不看現在的高度", () => {
      const placement = { maxHeight: 200, tight: false };
      expect(getShownTranBox({ x: 0, y: 0 }, SIZE, placement).tight).toBe(
        false
      );
      expect(getShownTranBox({ x: 0, y: 0 }, SIZE, { tight: true }).tight).toBe(
        true
      );
    });
  });

  // 一頁 900x660，按鈕 24x24：左上角最右到 876、最低到 636
  describe("getTranBtnPosition（翻譯按鈕，固定位置）", () => {
    beforeEach(() => {
      setViewport(900, 660);
    });

    const atWord = (left, top, right, bottom, options) => {
      const rect = rectOf(left, top, right, bottom);
      return getTranBtnPosition(rect, rect, options);
    };

    test("放得下：貼著最後一行的右下角，加上使用者設定的偏移，和以前一樣", () => {
      expect(TRANBTN_SIZE).toBe(24);
      expect(atWord(300, 400, 360, 428)).toEqual({ x: 360, y: 428 });
      expect(atWord(300, 400, 360, 428, { offsetX: 4, offsetY: 6 })).toEqual({
        x: 364,
        y: 434,
      });
      expect(atWord(300, 400, 360, 428, { offsetX: -10, offsetY: -5 })).toEqual(
        { x: 350, y: 423 }
      );
      // 剛好放得下也不動
      expect(atWord(800, 608, 876, 636)).toEqual({ x: 876, y: 636 });
    });

    test("書頁最後一行的字：放到它的上面", () => {
      expect(atWord(300, 620, 360, 648)).toEqual({ x: 360, y: 596 });
      expect(atWord(300, 604, 360, 632, { offsetX: 4, offsetY: 6 })).toEqual({
        x: 364,
        y: 574,
      });
    });

    test("貼著右緣的字：往左收，偏移設成負的也不蓋到字上", () => {
      expect(atWord(820, 400, 880, 428)).toEqual({ x: 876, y: 428 });
      expect(atWord(820, 400, 880, 428, { offsetY: -5 })).toEqual({
        x: 876,
        y: 428,
      });
      // 右下角：兩邊都放不下
      expect(atWord(820, 620, 880, 648)).toEqual({ x: 876, y: 596 });
    });

    test("選了好幾行、結尾在最後一行：放在最後一行的右邊，離滑鼠近", () => {
      const rect = rectOf(20, 480, 880, 648);
      expect(getTranBtnPosition(rect, rectOf(20, 620, 400, 648))).toEqual({
        x: 400,
        y: 622,
      });
      // 使用者設的偏移是負的也不蓋到字上
      expect(
        getTranBtnPosition(rect, rectOf(20, 620, 400, 648), { offsetX: -10 })
      ).toEqual({ x: 400, y: 622 });
      // 最後一行一路排到右緣：只剩整段的上面
      expect(getTranBtnPosition(rect, rectOf(20, 620, 880, 648))).toEqual({
        x: 876,
        y: 456,
      });
    });

    // 放開滑鼠時按鈕要是正好出現在滑鼠底下，原地再點一下（平常是取消選取）就會按到它、
    // 把文字送出去；「滑鼠懸停觸發」時連動都不用動就自己打開
    describe("不出現在滑鼠底下", () => {
      const rect = rectOf(20, 480, 880, 648);
      // 差個 1、2px 也算：手稍微動一下就按到了
      const underPointer = ({ x, y }, pointer) =>
        pointer.x > x - 4 &&
        pointer.x < x + TRANBTN_SIZE + 4 &&
        pointer.y > y - 4 &&
        pointer.y < y + TRANBTN_SIZE + 4;

      test("選了好幾行、停在最後一行的結尾：按鈕離滑鼠 12px", () => {
        const lastRect = rectOf(20, 620, 400, 648);
        // 停在最後一個字上、剛好在結尾、超出結尾一點，都一樣
        for (const x of [395, 400, 410]) {
          expect(
            getTranBtnPosition(rect, lastRect, { pointer: { x, y: 634 } })
          ).toEqual({ x: x + 12, y: 622 });
        }
        // 滑鼠不在那一行（從下往上選）：照舊貼著結尾
        expect(
          getTranBtnPosition(rect, lastRect, { pointer: { x: 401, y: 490 } })
        ).toEqual({ x: 400, y: 622 });
      });

      // 拖到視窗最下面時瀏覽器會自己再捲一小段，放開後滑鼠已經在最後一行的下面
      test("滑鼠和按鈕只差一點點，也往旁邊讓開", () => {
        for (const right of [400.2, 394]) {
          expect(
            getTranBtnPosition(rect, rectOf(20, 626, right, 644), {
              pointer: { x: 400, y: 648 },
            })
          ).toEqual({ x: 412, y: 626 });
        }
        expect(
          getTranBtnPosition(rect, rectOf(20, 626, 380, 644), {
            pointer: { x: 378, y: 652 },
          })
        ).toEqual({ x: 390, y: 626 });
      });

      test("最後一行貼著視窗底邊：一樣放在它的右邊，不跑到整段的上面", () => {
        expect(
          getTranBtnPosition(rect, rectOf(20, 640, 400, 658), {
            pointer: { x: 396, y: 650 },
          })
        ).toEqual({ x: 408, y: 636 });
      });

      test("右邊沒有地方讓開：放到整段的上面", () => {
        expect(
          getTranBtnPosition(rect, rectOf(20, 620, 850, 648), {
            pointer: { x: 868, y: 634 },
          })
        ).toEqual({ x: 850, y: 456 });
      });

      test("下面放得下，但滑鼠放開時超出了那一行一點點：往旁邊讓開", () => {
        const word = rectOf(300, 400, 360, 428);
        expect(
          getTranBtnPosition(word, word, { pointer: { x: 366, y: 432 } })
        ).toEqual({ x: 378, y: 428 });
        // 右邊沒地方就往左
        const last = rectOf(800, 400, 870, 428);
        expect(
          getTranBtnPosition(last, last, { pointer: { x: 880, y: 432 } })
        ).toEqual({ x: 844, y: 428 });
        // 滑鼠還在字上（最常見）：和以前一樣貼著右下角
        expect(
          getTranBtnPosition(word, word, { pointer: { x: 355, y: 420 } })
        ).toEqual({ x: 360, y: 428 });
      });

      test("選到畫面任何地方結束：按鈕都不在滑鼠底下，而且整顆看得到", () => {
        for (let top = 0; top + 28 <= 660; top += 7) {
          for (let right = 60; right <= 900; right += 21) {
            const lastRect = rectOf(20, top, right, top + 28);
            const whole = rectOf(20, Math.max(0, top - 84), 880, top + 28);
            for (const dx of [-6, 0, 6, 18]) {
              const pointer = { x: Math.min(899, right + dx), y: top + 18 };
              const spot = getTranBtnPosition(whole, lastRect, { pointer });
              expect(underPointer(spot, pointer)).toBe(false);
              expect(spot.x).toBeGreaterThanOrEqual(0);
              expect(spot.x + TRANBTN_SIZE).toBeLessThanOrEqual(900);
              expect(spot.y + TRANBTN_SIZE).toBeLessThanOrEqual(660);
            }
          }
        }
      });
    });

    test("選了一整頁：至少整顆看得到", () => {
      expect(
        getTranBtnPosition(rectOf(20, 0, 880, 660), rectOf(20, 632, 880, 660))
      ).toEqual({ x: 876, y: 636 });
      // 從下往上選，最後一行在畫面外：上面還有地方就放上面
      expect(
        getTranBtnPosition(rectOf(20, 300, 880, 900), rectOf(20, 872, 400, 900))
      ).toEqual({ x: 400, y: 276 });
    });

    test("閱讀器章節：左右只在那一頁裡，不是整章的寬度", () => {
      setViewport(3600, 660);
      expect(atWord(1740, 400, 1790, 428, { bounds: PAGE })).toEqual({
        x: 1776,
        y: 428,
      });
    });

    test("書頁上任何地方的字：按鈕整顆在頁內，而且不蓋住字", () => {
      for (let top = 0; top + 28 <= 660; top += 9) {
        for (let left = 0; left + 60 <= 900; left += 28) {
          for (const offset of [0, 6, -6]) {
            const { x, y } = atWord(left, top, left + 60, top + 28, {
              offsetX: Math.max(0, offset),
              offsetY: Math.max(0, offset),
            });
            expect(x).toBeGreaterThanOrEqual(0);
            expect(y).toBeGreaterThanOrEqual(0);
            expect(x + TRANBTN_SIZE).toBeLessThanOrEqual(900);
            expect(y + TRANBTN_SIZE).toBeLessThanOrEqual(660);
            const overlaps =
              x < left + 60 &&
              x + TRANBTN_SIZE > left &&
              y < top + 28 &&
              y + TRANBTN_SIZE > top;
            expect(overlaps).toBe(false);
          }
        }
      }
    });
  });
});
