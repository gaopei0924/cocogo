import { useEffect } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import useTranBoxState from "./useTranBoxState";
import { debouncePutTranBox, getTranBox } from "../libs/storage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../libs/mobile", () => ({
  isMobile: false,
}));

jest.mock("../libs/iframe", () => ({
  isIframe: false,
}));

jest.mock("../libs/storage", () => ({
  getTranBox: jest.fn(),
  debouncePutTranBox: jest.fn(),
}));

function TestTranBoxState({ onState }) {
  const state = useTranBoxState({});

  useEffect(() => {
    onState(state);
  });

  return null;
}

function renderTranBoxState() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let currentState;

  act(() => {
    root.render(
      <TestTranBoxState onState={(state) => (currentState = state)} />
    );
  });

  return {
    root,
    get state() {
      return currentState;
    },
  };
}

describe("useTranBoxState", () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    getTranBox.mockReset();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 800,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 500,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
  });

  test("clamps restored fixed-position boxes inside the viewport", async () => {
    getTranBox.mockResolvedValue({ w: 320, h: 240, x: 790, y: 480 });
    const controller = renderTranBoxState();

    await act(async () => {
      await Promise.resolve();
    });

    expect(controller.state.boxPosition).toEqual({
      x: 464,
      y: 208,
    });

    act(() => {
      controller.root.unmount();
    });
  });

  test("restores oversized fixed-position boxes inside the viewport", async () => {
    getTranBox.mockResolvedValue({ w: 900, h: 700, x: 40, y: 480 });
    const controller = renderTranBoxState();

    await act(async () => {
      await Promise.resolve();
    });

    expect(controller.state.boxSize.w).toBe(784);
    expect(controller.state.boxSize.h).toBe(448);
    expect(controller.state.boxPosition).toEqual({
      x: 0,
      y: 0,
    });

    act(() => {
      controller.root.unmount();
    });
  });

  test("clamps open boxes after viewport resize", async () => {
    getTranBox.mockResolvedValue(undefined);
    const controller = renderTranBoxState();

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      controller.state.setBoxSize({ w: 700, h: 400 });
      controller.state.setBoxPosition({ x: 600, y: 400 });
      await Promise.resolve();
    });

    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 500,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 350,
    });

    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await Promise.resolve();
    });

    expect(controller.state.boxSize).toEqual({
      w: 484,
      h: 298,
    });
    expect(controller.state.boxPosition).toEqual({
      x: 0,
      y: 0,
    });

    act(() => {
      controller.root.unmount();
    });
  });

  // 視窗 800x500。使用者放在 (100, 40)、要 400x360，外框 416x412
  describe("這一次的暫時擺法（為了避開選取的字）", () => {
    const STORED = { w: 400, h: 360, x: 100, y: 40 };
    const setViewport = (width, height) => {
      Object.assign(window, { innerWidth: width, innerHeight: height });
    };
    const mount = async (stored = STORED) => {
      getTranBox.mockResolvedValue(stored);
      const view = renderTranBoxState();
      await act(async () => {
        await Promise.resolve();
      });
      debouncePutTranBox.mockClear();
      return view;
    };
    const resizeTo = (width, height) =>
      act(() => {
        setViewport(width, height);
        window.dispatchEvent(new Event("resize"));
      });

    test("只改畫面上的框：使用者放的位置與大小不變、也不寫進儲存", async () => {
      const view = await mount();
      act(() => {
        view.state.setBoxPlacement({
          auto: true,
          x: 300,
          y: 260,
          above: true,
          maxHeight: 208,
        });
      });

      expect(view.state.shownBox).toEqual({
        position: { x: 300, y: 260, above: true },
        maxHeight: 208,
        tight: true,
      });
      expect(view.state.boxPosition).toEqual({ x: 100, y: 40 });
      expect(view.state.boxSize).toEqual({ w: 400, h: 360 });
      expect(debouncePutTranBox).not.toHaveBeenCalled();

      // 下一次不用避開：回到使用者放的位置、完整的高度
      act(() => {
        view.state.setBoxPlacement({ auto: true });
      });
      expect(view.state.shownBox).toEqual({
        position: { x: 100, y: 40, above: false },
        maxHeight: 360,
        tight: false,
      });
      act(() => view.root.unmount());
    });

    test("使用者拖曳：記住他放的位置，框維持現在的高度與樣子", async () => {
      const view = await mount();
      act(() => {
        view.state.setBoxPlacement({ auto: true, y: 240, maxHeight: 208 });
      });
      act(() => {
        view.state.moveBox({ x: 60, y: 200 });
      });

      expect(view.state.shownBox).toEqual({
        position: { x: 60, y: 200, above: false },
        maxHeight: 208,
        tight: true,
      });
      // 大小沒有動到：不寫（寫進儲存時是合併的），見 libs/storage.js 的 putTranBox
      expect(debouncePutTranBox.mock.lastCall[0]).toStrictEqual({
        x: 60,
        y: 200,
        vh: 500,
        own: true,
      });
      act(() => view.root.unmount());
    });

    // 譯文還在載入時框只有一小條，拖得到很下面；譯文出來之後那裡放不下，往上拖要看得到全部
    test("拖到很下面再拖回來：高度跟著下面剩多少變，不會留在一小條", async () => {
      const view = await mount();
      const heightAt = (y) => {
        act(() => view.state.moveBox({ x: 100, y }));
        return view.state.shownBox.maxHeight;
      };

      // 視窗高 500、標題列與上下拉伸區 52，使用者要 360
      expect(heightAt(300)).toBe(148);
      expect(heightAt(100)).toBe(348);
      expect(heightAt(40)).toBe(360);
      act(() => view.root.unmount());
    });

    test("為了避開字縮矮的框：拖到哪裡都維持那個高度，下一次才恢復", async () => {
      const view = await mount();
      act(() => {
        view.state.setBoxPlacement({ auto: true, y: 240, maxHeight: 208 });
      });
      act(() => view.state.moveBox({ x: 100, y: 200 }));
      act(() => view.state.moveBox({ x: 100, y: 40 }));
      expect(view.state.shownBox.maxHeight).toBe(208);

      act(() => {
        view.state.setBoxPlacement({ auto: true });
      });
      expect(view.state.shownBox.maxHeight).toBe(360);
      act(() => view.root.unmount());
    });

    test("使用者拉高度：以他拉的為準，拉的時候不換樣子", async () => {
      const view = await mount();
      act(() => {
        view.state.setBoxPlacement({ auto: true, y: 48, maxHeight: 208 });
      });
      expect(view.state.shownBox.tight).toBe(true);

      // 內容滿出來：看到的高度跟著滑鼠走，不會一下子跳到完整的高度
      act(() => {
        view.state.resizeBox({ x: 100, w: 400, y: 48, h: 360, maxHeight: 240 });
      });
      expect(view.state.shownBox.maxHeight).toBe(240);
      expect(view.state.boxSize).toEqual({ w: 400, h: 360 });

      // 內容不多、看不出變化時沒有給這一次的高度：不再照縮矮的高度
      act(() => {
        view.state.resizeBox({ x: 100, w: 400, y: 48, h: 400 });
      });
      expect(view.state.shownBox).toEqual({
        position: { x: 100, y: 48, above: false },
        maxHeight: 400,
        tight: true,
      });
      act(() => view.root.unmount());
    });

    // 以前拉一下大小，框這一次暫時擺的地方就變成「使用者放的位置」，之後都從那裡開
    describe("框為了避開字挪走的時候拉大小：只記大小，使用者放的位置不變", () => {
      const nextLookup = (view) =>
        act(() => {
          view.state.setBoxPlacement({ auto: true });
        });

      test("只拉寬：這一次的上下位置、高度、固定住底邊都照舊", async () => {
        const view = await mount();
        act(() => {
          view.state.setBoxPlacement({
            auto: true,
            x: 100,
            y: 400,
            above: true,
            maxHeight: 208,
          });
        });
        act(() => {
          view.state.resizeBox({ x: 100, w: 440 });
        });

        expect(view.state.shownBox).toEqual({
          position: { x: 100, y: 400, above: true },
          maxHeight: 208,
          tight: true,
        });
        expect(view.state.boxPosition).toEqual({ x: 100, y: 40 });
        // 位置沒有動到：不寫，才不會蓋掉存著的（寫進儲存時是合併的）
        expect(debouncePutTranBox.mock.lastCall[0]).toStrictEqual({
          w: 440,
          h: 360,
          own: true,
        });

        nextLookup(view);
        expect(view.state.shownBox).toEqual({
          position: { x: 100, y: 40, above: false },
          maxHeight: 360,
          tight: false,
        });
        act(() => view.root.unmount());
      });

      // 只往下讓開時左右還在他放的地方：拉左邊之後，下次右邊要停在同一個地方
      test("從左邊、上面拉：只有沒挪走的那個方向跟著改", async () => {
        const pullTopLeft = async (placement) => {
          const view = await mount();
          act(() => {
            view.state.setBoxPlacement({ auto: true, ...placement });
          });
          act(() => {
            view.state.resizeBox({
              x: placement.x - 30,
              w: 430,
              y: placement.y - 20,
              h: 360,
              maxHeight: 200,
            });
          });
          const { boxPosition, isOwnPlace } = view.state;
          act(() => view.root.unmount());
          return { ...boxPosition, isOwnPlace };
        };

        // 使用者放在 (100, 40)
        expect(await pullTopLeft({ x: 100, y: 240 })).toEqual({
          x: 70,
          y: 40,
          isOwnPlace: true,
        });
        expect(await pullTopLeft({ x: 340, y: 40 })).toEqual({
          x: 100,
          y: 20,
          isOwnPlace: true,
        });
        expect(await pullTopLeft({ x: 340, y: 240 })).toEqual({
          x: 100,
          y: 40,
          isOwnPlace: true,
        });
      });

      test("拉高度：這一次跟著滑鼠，下一次回到使用者放的位置、新的大小", async () => {
        const view = await mount();
        act(() => {
          view.state.setBoxPlacement({ auto: true, y: 240, maxHeight: 208 });
        });
        act(() => {
          view.state.resizeBox({
            x: 100,
            w: 400,
            y: 240,
            h: 160,
            maxHeight: 160,
          });
        });
        expect(view.state.shownBox.position).toMatchObject({ x: 100, y: 240 });
        expect(view.state.shownBox.maxHeight).toBe(160);

        nextLookup(view);
        expect(view.state.shownBox).toMatchObject({
          position: { x: 100, y: 40 },
          maxHeight: 160,
        });
        act(() => view.root.unmount());
      });

      test("拉寬之後原本的位置放不下：往左收到放得下", async () => {
        const view = await mount({ ...STORED, x: 300 });
        act(() => {
          view.state.setBoxPlacement({ auto: true, x: 0, y: 40 });
        });
        act(() => {
          view.state.resizeBox({ x: 0, w: 600 });
        });

        // 800 - (600 + 16)
        expect(view.state.boxPosition).toEqual({ x: 184, y: 40 });
        act(() => view.root.unmount());
      });

      // 使用者動過之後，查字的那段程式就不再重新擺它：標題列那排按鈕要留在視窗裡
      test("之後視窗縮小：這一次擺的地方也收進視窗", async () => {
        const view = await mount();
        act(() => {
          view.state.setBoxPlacement({
            auto: true,
            x: 384,
            y: 240,
            maxHeight: 208,
          });
        });
        act(() => {
          view.state.resizeBox({ x: 384, w: 380 });
        });
        resizeTo(600, 400);

        // 600 - (380 + 16)、400 - (208 + 52)
        expect(view.state.shownBox).toMatchObject({
          position: { x: 204, y: 140 },
          maxHeight: 208,
        });
        act(() => view.root.unmount());
      });
    });

    test("框在使用者放的位置上，從左邊或上面拉：位置跟著變，也記住", async () => {
      const view = await mount();
      act(() => {
        view.state.resizeBox({ x: 60, w: 440, y: 20, h: 380, maxHeight: 380 });
      });

      expect(view.state.shownBox).toMatchObject({
        position: { x: 60, y: 20 },
        maxHeight: 380,
      });
      expect(debouncePutTranBox).toHaveBeenLastCalledWith({
        w: 440,
        h: 380,
        x: 60,
        y: 20,
        vh: 500,
        own: true,
      });
      act(() => view.root.unmount());
    });

    // 同時開著好幾個分頁時，這一頁記著的另一樣可能是舊的：使用者後來在別頁調過
    test("先拖再拉大小、再拖：每次只寫動過的那一樣", async () => {
      const view = await mount(null);
      const saved = () => debouncePutTranBox.mock.lastCall[0];
      act(() => view.state.moveBox({ x: 20, y: 30 }));
      expect(saved()).toStrictEqual({ x: 20, y: 30, vh: 500, own: true });

      act(() => view.state.resizeBox({ x: 20, w: 500 }));
      expect(saved()).toStrictEqual({ w: 500, h: 448, own: true });

      act(() => view.state.moveBox({ x: 40, y: 30 }));
      expect(saved()).toStrictEqual({ x: 40, y: 30, vh: 500, own: true });
      expect(debouncePutTranBox).toHaveBeenCalledTimes(3);
      act(() => view.root.unmount());
    });

    // 從來沒拉過大小、只拖過位置的紀錄
    test("紀錄只有位置、沒有大小：用預設的大小，開在他放的地方", async () => {
      Object.assign(window, { innerWidth: 1440, innerHeight: 790 });
      const view = await mount({ x: 500, y: 30, vh: 790, own: true });
      expect(view.state.boxSize).toEqual({ w: 800, h: 600 });
      expect(view.state.boxPosition).toEqual({ x: 500, y: 30 });
      expect(view.state.isOwnPlace).toBe(true);
      act(() => view.root.unmount());
    });

    // 框縮矮著的時候可以拖到比較下面，完整的高度放不下的地方
    test("把縮矮的框放在比較低的地方：重新整理之後還在那裡，高度用剩下的", async () => {
      const view = await mount({ ...STORED, y: 200, vh: 500 });

      expect(view.state.boxPosition).toEqual({ x: 100, y: 200 });
      expect(view.state.shownBox.maxHeight).toBe(248);
      act(() => view.root.unmount());
    });

    // 沒搬過框、只拉過大小：紀錄裡沒有位置，從預設的地方開。以前沒有照拉過的大小收，
    // 換到比較窄的視窗、把網頁放大之後，右邊那排按鈕在畫面外，每次打開都關不掉
    describe("紀錄只有大小、沒有位置", () => {
      const openAt = async (width, height, stored) => {
        setViewport(width, height);
        const view = await mount({ own: false, ...stored });
        const { shownBox, boxSize } = view.state;
        act(() => view.root.unmount());
        return {
          x: shownBox.position.x,
          y: shownBox.position.y,
          w: boxSize.w,
          right: shownBox.position.x + boxSize.w + 16,
          maxHeight: shownBox.maxHeight,
        };
      };

      test("拉寬過：同一個視窗裡停在拉的時候的地方；比較窄的視窗往左收到放得下", async () => {
        const wide = { w: 1000, h: 600 };
        // 預設寬 800：(1440 - 816) / 2
        expect(await openAt(1440, 790, wide)).toMatchObject({ x: 312 });
        expect(await openAt(1200, 790, wide)).toMatchObject({ right: 1200 });
        expect(await openAt(1024, 790, wide)).toMatchObject({ right: 1024 });
        expect(await openAt(900, 790, wide)).toMatchObject({
          x: 0,
          w: 884,
          right: 900,
        });
      });

      test("拉高過：頂邊停在原來的地方，高度用到視窗底邊", async () => {
        // 預設高 600：(790 - 652) / 2
        expect(await openAt(1440, 790, { w: 800, h: 738 })).toMatchObject({
          y: 69,
          maxHeight: 669,
        });
      });

      test("視窗縮小再放回來：一樣回到原來的地方", async () => {
        setViewport(1440, 790);
        const view = await mount({ w: 1000, h: 600, own: false });
        resizeTo(1024, 790);
        expect(view.state.boxPosition).toEqual({ x: 8, y: 69 });
        resizeTo(1440, 790);
        expect(view.state.boxPosition).toEqual({ x: 312, y: 69 });
        act(() => view.root.unmount());
      });
    });

    test("壞掉的大小（0）：用預設的大小，不會只剩一條", async () => {
      const view = await mount({ w: 0, h: 0, x: 100, y: 40 });
      expect(view.state.boxSize).toEqual({ w: 784, h: 448 });
      expect(view.state.boxPosition).toEqual({ x: 0, y: 0 });
      act(() => view.root.unmount());
    });

    test("位置是在比較高的視窗存的（例如外接螢幕）：照舊往上移，完整的高度放得下", async () => {
      const view = await mount({ ...STORED, y: 200, vh: 900 });

      // 500 - (360 + 52)
      expect(view.state.boxPosition).toEqual({ x: 100, y: 88 });
      expect(view.state.shownBox.maxHeight).toBe(360);
      act(() => view.root.unmount());
    });

    test("視窗變矮：放得比較低的框跟著往上移，維持現在的高度；一般的框照舊", async () => {
      const low = await mount({ ...STORED, y: 200, vh: 500 });
      resizeTo(800, 450);
      expect(low.state.boxPosition).toEqual({ x: 100, y: 150 });
      act(() => low.root.unmount());

      setViewport(800, 500);
      const normal = await mount({ ...STORED, y: 88 });
      resizeTo(800, 450);
      expect(normal.state.boxPosition).toEqual({ x: 100, y: 38 });
      expect(normal.state.shownBox.maxHeight).toBe(360);
      act(() => normal.root.unmount());
    });

    test("自動挪開的時候視窗變矮：使用者放的位置只照它自己需要的收", async () => {
      const view = await mount({ ...STORED, y: 88 });
      act(() => {
        view.state.setBoxPlacement({ auto: true, y: 240, maxHeight: 208 });
      });
      resizeTo(800, 480);

      // 480 - (360 + 52)，不是照暫時縮過的 208 算
      expect(view.state.boxPosition).toEqual({ x: 100, y: 68 });
      act(() => view.root.unmount());
    });

    // 以前視窗縮小一次（分割畫面、開開發人員工具），框就一直是縮過的大小，要重新整理或自己拉回來
    describe("視窗縮小再放回來：框回到原來的大小與位置", () => {
      test("沒動過、使用者存過的都一樣", async () => {
        const view = await mount(null);
        const { boxSize, boxPosition } = view.state;
        expect(boxSize).toEqual({ w: 784, h: 448 });
        resizeTo(500, 250);
        expect(view.state.boxSize).toEqual({ w: 484, h: 198 });
        resizeTo(800, 500);
        expect(view.state.boxSize).toEqual(boxSize);
        expect(view.state.boxPosition).toEqual(boxPosition);
        act(() => view.root.unmount());

        const stored = await mount({ ...STORED, vh: 500 });
        // 拉視窗時一路上會收到很多次
        resizeTo(700, 400);
        resizeTo(420, 200);
        resizeTo(300, 150);
        resizeTo(600, 300);
        resizeTo(800, 500);
        expect(stored.state.boxSize).toEqual({ w: 400, h: 360 });
        expect(stored.state.boxPosition).toEqual({ x: 100, y: 40 });
        expect(debouncePutTranBox).not.toHaveBeenCalled();
        act(() => stored.root.unmount());
      });

      test("放得比較低、高度縮矮著的框：回到原來的地方", async () => {
        const view = await mount({ ...STORED, y: 200, vh: 500 });
        resizeTo(800, 420);
        expect(view.state.boxPosition).toEqual({ x: 100, y: 120 });
        resizeTo(800, 300);
        expect(view.state.boxPosition).toEqual({ x: 100, y: 0 });
        resizeTo(800, 500);
        expect(view.state.boxPosition).toEqual({ x: 100, y: 200 });
        expect(view.state.shownBox.maxHeight).toBe(248);
        act(() => view.root.unmount());
      });

      test("網頁在小視窗打開，之後才放大：用存好的大小與位置", async () => {
        setViewport(420, 300);
        const view = await mount({ ...STORED, vh: 500 });
        expect(view.state.boxSize).toEqual({ w: 400, h: 248 });
        expect(view.state.boxPosition).toEqual({ x: 4, y: 0 });

        resizeTo(800, 500);
        expect(view.state.boxSize).toEqual({ w: 400, h: 360 });
        expect(view.state.boxPosition).toEqual({ x: 100, y: 40 });
        act(() => view.root.unmount());
      });

      test("縮小的時候使用者動過框：之後以他動過的為準", async () => {
        const view = await mount({ ...STORED, vh: 500 });
        resizeTo(500, 300);
        act(() => view.state.moveBox({ x: 20, y: 30 }));
        resizeTo(800, 500);
        expect(view.state.boxPosition).toEqual({ x: 20, y: 30 });
        // 只移動過位置：大小還是他原本要的
        expect(view.state.boxSize).toEqual({ w: 400, h: 360 });

        resizeTo(500, 300);
        act(() => view.state.resizeBox({ x: 20, w: 360, y: 30, h: 200 }));
        resizeTo(800, 500);
        expect(view.state.boxSize).toEqual({ w: 360, h: 200 });
        act(() => view.root.unmount());
      });

      test("跟著選取擺過：從新擺的地方收，大小照樣放得回來", async () => {
        const view = await mount({ ...STORED, vh: 500 });
        resizeTo(420, 300);
        act(() => view.state.setBoxPosition({ x: 2, y: 10 }));
        resizeTo(800, 500);
        expect(view.state.boxPosition).toEqual({ x: 2, y: 10 });
        expect(view.state.boxSize).toEqual({ w: 400, h: 360 });
        act(() => view.root.unmount());
      });
    });

    // 查字時要不要連同一行的字都讓開，看使用者有沒有自己放過位置（見 useSelectionController 的 placeBox）
    describe("知不知道這是使用者自己放的位置", () => {
      // 視窗 800x500 的預設：784x448，放在正中間 (0, 0)
      const isOwn = async (stored) => {
        const view = await mount(stored);
        const { isOwnPlace } = view.state;
        act(() => view.root.unmount());
        return isOwnPlace;
      };

      test("沒存過：不算；這一版存的照它寫的", async () => {
        expect(await isOwn(null)).toBe(false);
        expect(await isOwn({ ...STORED, own: false })).toBe(false);
        expect(await isOwn({ w: 500, h: 300, own: false })).toBe(false);
        expect(await isOwn({ ...STORED, own: true })).toBe(true);
      });

      // 舊版不管使用者有沒有動過都會存。全部當成沒放過的話，升級之後他放好的框
      // 每查一個字就讓開一次
      test("舊版存的：大小和位置都還是預設的才不算", async () => {
        expect(await isOwn({ w: 784, h: 448, x: 0, y: 0 })).toBe(false);
        // 按標題列的按鈕時手抖、視窗差一條書籤列
        expect(await isOwn({ w: 784, h: 448, x: 2, y: 20 })).toBe(false);
        // 放在別的地方、拉過大小
        expect(await isOwn({ w: 784, h: 448, x: 0, y: 60 })).toBe(true);
        expect(await isOwn(STORED)).toBe(true);
        expect(await isOwn({ ...STORED, x: 0, y: 0, vh: 500 })).toBe(true);
      });

      test("拖過、按過「固定位置」：算", async () => {
        const moved = await mount(null);
        act(() => moved.state.moveBox({ x: 20, y: 30 }));
        expect(moved.state.isOwnPlace).toBe(true);
        act(() => moved.root.unmount());

        const pinned = await mount(null);
        act(() => pinned.state.setFollowSelection(() => true));
        act(() => pinned.state.setBoxPosition({ x: 40, y: 50 }));
        expect(pinned.state.isOwnPlace).toBe(false);
        act(() => pinned.state.setFollowSelection((pre) => !pre));
        expect(pinned.state.isOwnPlace).toBe(true);
        act(() => pinned.root.unmount());
      });

      // 只是想要大一點，框還在預設的地方：一樣可以多讓開一點
      test("只拉大小：不算，下次打開網頁也一樣", async () => {
        const view = await mount(null);
        act(() => view.state.resizeBox({ x: 0, w: 500, y: 0, h: 300 }));
        expect(view.state.isOwnPlace).toBe(false);
        expect(debouncePutTranBox.mock.lastCall[0]).toStrictEqual({
          w: 500,
          h: 300,
          own: false,
        });
        act(() => view.root.unmount());
      });

      test("視窗改變大小不算", async () => {
        const view = await mount(null);
        resizeTo(500, 300);
        resizeTo(800, 500);
        expect(view.state.isOwnPlace).toBe(false);
        act(() => view.root.unmount());
      });
    });

    // 以前只是在比較小的視窗打開網頁，存好的位置就被改掉，回到大視窗也回不去
    describe("只有使用者自己動過框才記住", () => {
      const mountWithoutClearing = async (stored) => {
        getTranBox.mockResolvedValue(stored);
        debouncePutTranBox.mockClear();
        const view = renderTranBoxState();
        await act(async () => {
          await Promise.resolve();
        });
        return view;
      };

      test("在比較小的視窗打開網頁、改變視窗大小、跟著選取移動：都不寫進儲存", async () => {
        // 在 1280x800 的視窗存的，這個視窗（800x500）放不下
        const view = await mountWithoutClearing({
          w: 800,
          h: 600,
          x: 432,
          y: 148,
          vh: 800,
        });
        expect(view.state.boxSize).toEqual({ w: 784, h: 448 });
        expect(view.state.boxPosition).toEqual({ x: 0, y: 0 });

        resizeTo(700, 450);
        act(() => {
          view.state.setBoxPosition({ x: 5, y: 6 });
        });

        expect(debouncePutTranBox).not.toHaveBeenCalled();
        act(() => view.root.unmount());
      });

      test("使用者在小視窗拖動框：只記新的位置，存著的大小還是他原本要的", async () => {
        const view = await mountWithoutClearing({
          w: 800,
          h: 600,
          x: 432,
          y: 148,
          vh: 800,
        });
        act(() => {
          view.state.moveBox({ x: 0, y: 30 });
        });

        expect(debouncePutTranBox).toHaveBeenCalledTimes(1);
        expect(debouncePutTranBox.mock.lastCall[0]).toStrictEqual({
          x: 0,
          y: 30,
          vh: 500,
          own: true,
        });

        // 之後視窗又變了：不是使用者動的，不再寫
        resizeTo(700, 450);
        expect(debouncePutTranBox).toHaveBeenCalledTimes(1);
        act(() => view.root.unmount());
      });

      test("使用者在小視窗只拉寬：高度記的是他原本要的，不是這個視窗收過的", async () => {
        const view = await mountWithoutClearing({
          w: 500,
          h: 600,
          x: 0,
          y: 0,
          vh: 800,
        });
        act(() => {
          view.state.resizeBox({ x: 0, w: 540 });
        });

        expect(debouncePutTranBox).toHaveBeenLastCalledWith(
          expect.objectContaining({ w: 540, h: 600 })
        );
        act(() => view.root.unmount());
      });

      test("跟著選取移動時按下「固定位置」：記住現在這個地方", async () => {
        getTranBox.mockResolvedValue(undefined);
        const view = await mountWithoutClearing(undefined);
        act(() => view.state.setFollowSelection(() => true));
        act(() => view.state.setBoxPosition({ x: 40, y: 50 }));
        expect(debouncePutTranBox).not.toHaveBeenCalled();

        act(() => view.state.setFollowSelection((pre) => !pre));

        expect(view.state.followSelection).toBe(false);
        expect(debouncePutTranBox).toHaveBeenLastCalledWith(
          expect.objectContaining({ x: 40, y: 50, vh: 500 })
        );
        act(() => view.root.unmount());
      });

      // 拉過左邊之後看到的框和跟著選取擺的地方不同：記住看到的
      test("按下「固定位置」：記住的是看得到的框在哪裡；放在字上面的框記頂邊", async () => {
        const pinAfter = async (placement) => {
          const view = await mountWithoutClearing({ ...STORED, own: true });
          act(() => view.state.setFollowSelection(() => true));
          act(() => {
            view.state.setBoxPosition({ x: 40, y: 50 });
            view.state.setBoxPlacement(placement);
          });
          act(() => view.state.setFollowSelection((pre) => !pre));
          const { x, y } = debouncePutTranBox.mock.lastCall[0];
          act(() => view.root.unmount());
          return { x, y };
        };

        expect(await pinAfter({ x: 20, y: 60 })).toEqual({ x: 20, y: 60 });
        expect(
          await pinAfter({ auto: true, y: 310, above: true, maxHeight: 208 })
        ).toEqual({ x: 40, y: 50 });
      });
    });
  });
});
