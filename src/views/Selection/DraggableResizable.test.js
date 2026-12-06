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
    const setPosition = jest.fn();
    const setSize = jest.fn();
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
            setPosition={setPosition}
            setSize={setSize}
          >
            <p>content</p>
          </DraggableResizable>
        </ThemeProvider>
      );
    });

    const box = container.querySelector(".KT-draggable");
    return {
      root,
      setPosition,
      setSize,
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
    const { root, header, setPosition } = renderBox();

    drag(header, 1000);

    // 1200 + 600 - (320 + 左右拉伸區 16)
    expect(setPosition).toHaveBeenLastCalledWith({ x: 1464, y: 40 });
    act(() => root.unmount());
  });

  test("往左拖不會超出那一頁的左緣", () => {
    getReaderPageBounds.mockReturnValue(PAGE);
    const { root, header, setPosition } = renderBox();

    drag(header, -1000);

    expect(setPosition).toHaveBeenLastCalledWith({ x: 1200, y: 40 });
    act(() => root.unmount());
  });

  test("拉寬最多到一頁的寬度", () => {
    getReaderPageBounds.mockReturnValue(PAGE);
    const { root, rightGrip, setSize, setPosition } = renderBox();

    drag(rightGrip, 500);

    // 600 - 左右拉伸區 16
    expect(setSize).toHaveBeenLastCalledWith({ w: 584, h: 240 });
    expect(setPosition).toHaveBeenLastCalledWith({ x: 1200, y: 40 });
    act(() => root.unmount());
  });

  test("一般網頁（沒有頁面範圍）照整個視窗限制，和原本一樣", () => {
    getReaderPageBounds.mockReturnValue(null);
    const { root, header, setPosition } = renderBox();

    drag(header, 1000);
    expect(setPosition).toHaveBeenLastCalledWith({ x: 2330, y: 40 });

    drag(header, -2000);
    expect(setPosition).toHaveBeenLastCalledWith({ x: 0, y: 40 });
    act(() => root.unmount());
  });
});
