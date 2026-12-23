import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import DraggableResizable from "./DraggableResizable";
import { getReaderPageBounds } from "../../libs/readerPage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 是不是閱讀器章節、框在哪一頁由 libs/readerPage.js 判斷（另有測試），這裡換成假的；
// 沒有設定回傳值時就是一般網頁（沒有頁面範圍）
jest.mock("../../libs/readerPage", () => ({ getReaderPageBounds: jest.fn() }));

/**
 * 取得 emotion 注入的所有樣式文字（textContent 與 insertRule 兩種來源）。
 *
 * @returns {string} 樣式表內容。
 */
const getInjectedCss = () =>
  Array.from(document.querySelectorAll("style"))
    .map((style) => {
      const rules = Array.from(style.sheet?.cssRules || []).map(
        (rule) => rule.cssText
      );
      return [style.textContent, ...rules].join("\n");
    })
    .join("\n");

describe("DraggableResizable", () => {
  test("深色模式的捲軸軌道沿用主題底板色，不再另用 #1f1f23", () => {
    const theme = createTheme({
      palette: { mode: "dark", background: { paper: "#1E293B" } },
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <ThemeProvider theme={theme}>
          <DraggableResizable header={<span>header</span>}>
            <p>content</p>
          </DraggableResizable>
        </ThemeProvider>
      );
    });

    const css = getInjectedCss().toLowerCase();
    expect(css).toContain("::-webkit-scrollbar-track");
    expect(css).not.toContain("#1f1f23");
    expect(css).not.toContain("rgb(31, 31, 35)");

    act(() => {
      root.unmount();
    });
  });
});

// 閱讀器章節（Kobo 的多欄分頁）有好幾頁寬，外殼一次只露出一頁：
// 拖曳或拉伸時左右只能在翻譯框所在的那一頁裡，拖出去就看不到了
describe("DraggableResizable 在閱讀器章節裡", () => {
  // 章節的第三頁：左緣 1200、頁寬 600
  const PAGE = { left: 1200, width: 600 };
  const originalInnerWidth = window.innerWidth;
  const originalSetPointerCapture = Element.prototype.setPointerCapture;

  beforeEach(() => {
    document.body.innerHTML = "";
    // 章節 iframe 有五頁寬
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 3000,
    });
    // jsdom 沒有 setPointerCapture
    Element.prototype.setPointerCapture = () => {};
  });

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    Element.prototype.setPointerCapture = originalSetPointerCapture;
  });

  const renderBox = () => {
    const onMove = jest.fn();
    const onResize = jest.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <ThemeProvider theme={createTheme()}>
          <DraggableResizable
            header={<span>header</span>}
            position={{ x: 1330, y: 40 }}
            size={{ w: 320, h: 240 }}
            onMove={onMove}
            onResize={onResize}
          >
            <p>content</p>
          </DraggableResizable>
        </ThemeProvider>
      );
    });

    const box = container.querySelector(".KT-draggable");
    // 內容頂到上限（標題列與上下拉伸區共 52）
    box.getBoundingClientRect = () => ({ top: 40, height: 240 + 52 });
    return {
      root,
      onMove,
      onResize,
      header: box.querySelector(".KT-draggable-header"),
      // 外框的子元素依序是四個拉伸點、內容卡片、再四個拉伸點；卡片後面第一個是右邊
      rightGrip: box.children[5],
    };
  };

  // 按住 target 往右拖 dx（jsdom 沒有 PointerEvent，React 只看事件名稱）
  const drag = (target, dx) => {
    const fire = (type, clientX) =>
      act(() => {
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, clientX, clientY: 50 })
        );
      });
    fire("pointerdown", 1400);
    fire("pointermove", 1400 + dx);
    fire("pointerup", 1400 + dx);
  };

  test("往右拖不會超出那一頁的右緣", () => {
    getReaderPageBounds.mockReturnValue(PAGE);
    const { root, header, onMove } = renderBox();

    drag(header, 1000);

    // 1200 + 600 - (320 + 左右拉伸區 16)
    expect(onMove).toHaveBeenLastCalledWith({ x: 1464, y: 40 });
    act(() => root.unmount());
  });

  test("往左拖不會超出那一頁的左緣", () => {
    getReaderPageBounds.mockReturnValue(PAGE);
    const { root, header, onMove } = renderBox();

    drag(header, -1000);

    expect(onMove).toHaveBeenLastCalledWith({ x: 1200, y: 40 });
    act(() => root.unmount());
  });

  test("拉寬最多到一頁的寬度", () => {
    getReaderPageBounds.mockReturnValue(PAGE);
    const { root, rightGrip, onResize, onMove } = renderBox();

    drag(rightGrip, 500);

    // 600 - 左右拉伸區 16
    expect(onResize).toHaveBeenLastCalledWith({ x: 1200, w: 584 });
    expect(onMove).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("一般網頁（沒有頁面範圍）照整個視窗限制，和原本一樣", () => {
    getReaderPageBounds.mockReturnValue(null);
    const { root, header, onMove } = renderBox();

    drag(header, 1000);
    expect(onMove).toHaveBeenLastCalledWith({ x: 2330, y: 40 });

    drag(header, -2000);
    expect(onMove).toHaveBeenLastCalledWith({ x: 0, y: 40 });
    act(() => root.unmount());
  });
});

// 為了避開選取的字，框會暫時縮矮（maxHeight 比 size.h 小），放在字的上面時固定住底邊（position.above）
describe("DraggableResizable 暫時縮矮的框", () => {
  const originalSetPointerCapture = Element.prototype.setPointerCapture;

  beforeEach(() => {
    document.body.innerHTML = "";
    getReaderPageBounds.mockReturnValue(null);
    Element.prototype.setPointerCapture = () => {};
  });

  afterEach(() => {
    Element.prototype.setPointerCapture = originalSetPointerCapture;
  });

  // 畫面上的框：內容區有多高、頂邊在哪裡（上下拉伸區與標題列共 52）
  const showContent = (box, height, top = 400) => {
    box.getBoundingClientRect = () => ({ top, height: height + 52 });
  };

  // 視窗是 jsdom 預設的 1024x768；使用者要的大小是 320x600，這一次最高 150，內容頂到上限
  const renderShortBox = (props = {}) => {
    const handlers = { onMove: jest.fn(), onResize: jest.fn() };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <ThemeProvider theme={createTheme()}>
          <DraggableResizable
            header={<button type="button">關閉</button>}
            position={{ x: 100, y: 400 }}
            size={{ w: 320, h: 600 }}
            maxHeight={150}
            {...handlers}
            {...props}
          >
            <p>content</p>
          </DraggableResizable>
        </ThemeProvider>
      );
    });
    const box = container.querySelector(".KT-draggable");
    showContent(box, props.maxHeight ?? 150);
    // 依序是四個拉伸點、內容卡片、再四個拉伸點
    const [, topGrip, , leftGrip, , rightGrip, , bottomGrip, cornerGrip] =
      box.children;
    return {
      ...handlers,
      box,
      header: box.querySelector(".KT-draggable-header"),
      content: box.querySelector(".KT-draggable-container"),
      topGrip,
      leftGrip,
      rightGrip,
      bottomGrip,
      cornerGrip,
      unmount: () => act(() => root.unmount()),
    };
  };

  const drag = (target, dx, dy) => {
    const fire = (type, clientX, clientY) =>
      act(() => {
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, clientX, clientY })
        );
      });
    fire("pointerdown", 200, 420);
    fire("pointermove", 200 + dx, 420 + dy);
    fire("pointerup", 200 + dx, 420 + dy);
  };

  test.each([
    ["自動高度", true, "maxHeight"],
    ["固定高度", false, "height"],
  ])("內容區照這一次的高度（%s）", (_name, autoHeight, property) => {
    const { content, unmount } = renderShortBox({ autoHeight });

    expect(getComputedStyle(content)[property]).toBe("150px");
    unmount();
  });

  // 高度要不要留著由收到的那邊決定（見 hooks/useTranBoxState.js 的 moveBox）
  test("移動：只提位置，不把縮過的高度當成使用者要的", () => {
    const { header, onMove, onResize, unmount } = renderShortBox();

    drag(header, 30, 40);

    expect(onMove.mock.lastCall[0]).toStrictEqual({ x: 130, y: 440 });

    // 往下最多到整個框（150 + 標題列與上下拉伸區 52）還在視窗裡
    drag(header, 0, 1000);
    expect(onMove).toHaveBeenLastCalledWith({ x: 100, y: 566 });
    expect(onResize).not.toHaveBeenCalled();
    unmount();
  });

  // 以前照最高的高度算：框只有一行譯文、下面還有一大片空白，卻拖不下去
  test("內容不多的框：下面還有空間就拖得下去", () => {
    const { box, header, onMove, unmount } = renderShortBox({ maxHeight: 316 });
    showContent(box, 40);

    drag(header, 0, 1000);

    // 768 - (40 + 52)
    expect(onMove).toHaveBeenLastCalledWith({ x: 100, y: 676 });
    unmount();
  });

  // 只提左右：上下的位置與高度不動，放在字上面的框才會繼續固定住底邊
  test("只拉寬：不提高度與上下的位置", () => {
    const { leftGrip, rightGrip, onResize, onMove, unmount } = renderShortBox();

    drag(rightGrip, 50, 7);
    expect(onResize.mock.lastCall[0]).toStrictEqual({ x: 100, w: 370 });

    // 拉左邊：右邊不動
    drag(leftGrip, -50, 7);
    expect(onResize.mock.lastCall[0]).toStrictEqual({ x: 50, w: 370 });
    drag(leftGrip, 60, 7);
    expect(onResize.mock.lastCall[0]).toStrictEqual({ x: 120, w: 300 });
    expect(onMove).not.toHaveBeenCalled();
    unmount();
  });

  test("內容滿出來的框往外拉：看到的高度跟著滑鼠走，記住的高度不會變小", () => {
    const { topGrip, bottomGrip, onResize, unmount } = renderShortBox();
    const box = { x: 100, w: 320 };

    drag(bottomGrip, 0, 80);
    expect(onResize).toHaveBeenLastCalledWith({
      ...box,
      y: 400,
      h: 600,
      maxHeight: 230,
    });

    drag(topGrip, 0, -30);
    expect(onResize).toHaveBeenLastCalledWith({
      ...box,
      y: 370,
      h: 600,
      maxHeight: 180,
    });
    unmount();
  });

  test("內容滿出來的框拉到比使用者原本要的還高：記住拉完的高度", () => {
    const { box, bottomGrip, onResize, unmount } = renderShortBox({
      position: { x: 100, y: 10 },
      size: { w: 320, h: 300 },
      maxHeight: 300,
    });
    showContent(box, 300, 10);

    drag(bottomGrip, 0, 60);

    expect(onResize).toHaveBeenLastCalledWith({
      x: 100,
      w: 320,
      y: 10,
      h: 360,
      maxHeight: 360,
    });
    unmount();
  });

  // 以前記住的只減掉拉的量：框縮矮著時往內拉 200，下次還是一樣高，要拉好幾次才會變矮
  test("內容滿出來的框往內拉：看到多高就記多高，拉一次就好", () => {
    const { bottomGrip, onResize, unmount } = renderShortBox({
      maxHeight: 300,
      position: { x: 100, y: 60 },
    });

    drag(bottomGrip, 0, -40);

    expect(onResize).toHaveBeenLastCalledWith({
      x: 100,
      w: 320,
      y: 60,
      h: 260,
      maxHeight: 260,
    });
    unmount();
  });

  test("手滑往內拉幾像素：這一次跟著滑鼠走，不把眼前的矮框記成要的高度", () => {
    const { bottomGrip, onResize, unmount } = renderShortBox({
      maxHeight: 300,
      position: { x: 100, y: 60 },
    });

    drag(bottomGrip, 0, -8);

    expect(onResize).toHaveBeenLastCalledWith({
      x: 100,
      w: 320,
      y: 60,
      h: 592,
      maxHeight: 292,
    });
    unmount();
  });

  // 以前拉過視窗底邊之後框會往上長，蓋住剛避開的字
  test("下緣拉到視窗的底邊就停，不往上長", () => {
    const { bottomGrip, onResize, unmount } = renderShortBox({
      maxHeight: 300,
    });

    drag(bottomGrip, 0, 200);

    // 768 - 400 - 52
    expect(onResize).toHaveBeenLastCalledWith({
      x: 100,
      w: 320,
      y: 400,
      h: 600,
      maxHeight: 316,
    });
    unmount();
  });

  // 只選一句話時框裡只有一行譯文，比最高的高度矮很多
  describe("內容只有一點點的框", () => {
    test("下緣往外拉：記住的高度照拉的量變大，框不會往上跳", () => {
      const { box, bottomGrip, onResize, unmount } = renderShortBox({
        maxHeight: 316,
      });
      // 框在字的下面（頂邊 400），視窗高 768，最高 316，內容只有 40
      showContent(box, 40);

      drag(bottomGrip, 0, 60);

      // 沒有這一次的上限：之後內容變多，能多高就多高
      expect(onResize.mock.lastCall[0]).toStrictEqual({
        x: 100,
        w: 320,
        y: 400,
        h: 660,
      });
      unmount();
    });

    // 為了避開字縮矮的（300），和只是被視窗底邊擋住的：後面這種記成上限的話，
    // 內容變多之後把框往上拖，也還是一小條
    test.each([
      ["這一次縮矮著的框，上限照舊", 300, 300],
      ["只是下面剩 316 的框，不會變成有上限", 316, undefined],
    ])("往內拉不動：高度、位置都不變。%s", (_name, maxHeight, heightLimit) => {
      const { box, topGrip, bottomGrip, onResize, unmount } = renderShortBox({
        maxHeight,
        heightLimit,
      });
      showContent(box, 40);
      const same = { x: 100, w: 320, y: 400, h: 600, maxHeight: heightLimit };

      drag(bottomGrip, 0, -100);
      expect(onResize.mock.lastCall[0]).toStrictEqual(same);
      drag(topGrip, 0, 100);
      expect(onResize.mock.lastCall[0]).toStrictEqual(same);
      unmount();
    });

    test("放在字上面的框拉右下角：不會記成很矮，頂邊留在看得到的地方", () => {
      const { box, cornerGrip, onResize, unmount } = renderShortBox({
        position: { x: 100, y: 400, above: true },
        maxHeight: 340,
      });
      showContent(box, 40, 308);

      drag(cornerGrip, 85, 20);

      expect(onResize).toHaveBeenLastCalledWith({
        x: 100,
        w: 405,
        y: 308,
        h: 620,
      });
      unmount();
    });

    test("拉上緣：頂邊跟著滑鼠走", () => {
      const { box, topGrip, onResize, unmount } = renderShortBox({
        maxHeight: 316,
      });
      showContent(box, 40);

      drag(topGrip, 0, -30);

      expect(onResize).toHaveBeenLastCalledWith({
        x: 100,
        w: 320,
        y: 370,
        h: 630,
      });
      unmount();
    });
  });

  test("放在字的上面：y 是底邊，框往上長", () => {
    const { box, unmount } = renderShortBox({
      position: { x: 100, y: 400, above: true },
    });

    expect(box.parentElement.style).toMatchObject({
      position: "fixed",
      left: "100px",
      top: "400px",
      height: "0px",
      alignItems: "flex-end",
    });
    unmount();
  });

  // 內容還少的時候，框比最高時矮很多：照最高的高度算，一拖就會先跳到畫面上方
  test("拖動放在字上面的框：從看得到的頂邊開始移動，不會先跳開", () => {
    const { box, header, onMove, onResize, unmount } = renderShortBox({
      position: { x: 100, y: 700, above: true },
      maxHeight: 600,
    });
    // 內容只有 100 高：外框 152，頂邊在 548
    showContent(box, 100, 548);

    drag(header, 0, -20);

    expect(onMove).toHaveBeenLastCalledWith({ x: 100, y: 528 });
    expect(onResize).not.toHaveBeenCalled();
    unmount();
  });

  test("按標題列的按鈕時手抖一兩像素：不算拖曳，不會記住新位置", () => {
    const { box, onMove, onResize, unmount } = renderShortBox();

    drag(box.querySelector("button"), 1, 2);

    expect(onMove).not.toHaveBeenCalled();
    expect(onResize).not.toHaveBeenCalled();
    unmount();
  });
});
