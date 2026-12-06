/**
 * 閱讀器章節（Kobo 的多欄分頁）重新排版時，章節的視窗也會收到 resize。
 * 章節有好幾頁寬，照整個視窗收的話翻譯框可能橫跨兩頁（一半看不到）；
 * 要照翻譯框所在的那一頁收。是不是閱讀器章節由 libs/readerPage.js 判斷，這裡換成假的。
 */
import { useEffect } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import useTranBoxState from "./useTranBoxState";
import { getTranBox } from "../libs/storage";
import { getReaderPageBounds } from "../libs/readerPage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../libs/mobile", () => ({
  isMobile: false,
}));

jest.mock("../libs/iframe", () => ({
  isIframe: true,
}));

jest.mock("../libs/storage", () => ({
  getTranBox: jest.fn(),
  debouncePutTranBox: jest.fn(),
}));

jest.mock("../libs/readerPage", () => ({ getReaderPageBounds: jest.fn() }));

function TestTranBoxState({ onState }) {
  const state = useTranBoxState({});

  useEffect(() => {
    onState(state);
  });

  return null;
}

async function renderOpenBox(size, position) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let currentState;

  act(() => {
    root.render(
      <TestTranBoxState onState={(state) => (currentState = state)} />
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    currentState.setBoxSize(size);
    currentState.setBoxPosition(position);
    await Promise.resolve();
  });

  return {
    root,
    get state() {
      return currentState;
    },
  };
}

async function resizeWindow() {
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
    await Promise.resolve();
  });
}

describe("useTranBoxState inside a reader chapter", () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    getTranBox.mockResolvedValue(undefined);
    // 章節 iframe 有五頁寬
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 3000,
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

  test("重新排版後頁寬變窄：框收回它所在的那一頁，不橫跨兩頁", async () => {
    const controller = await renderOpenBox(
      { w: 320, h: 240 },
      { x: 1330, y: 100 }
    );
    // 頁寬從 600 變成 500：框的中心落在 1000 到 1500 那一頁
    getReaderPageBounds.mockReturnValue({ left: 1000, width: 500 });

    await resizeWindow();

    // 用框的中心點找頁面：1330 + (320 + 左右拉伸區 16) / 2
    expect(getReaderPageBounds).toHaveBeenCalledWith(1498);
    expect(controller.state.boxSize).toEqual({ w: 320, h: 240 });
    // 1000 + 500 - 336
    expect(controller.state.boxPosition).toEqual({ x: 1164, y: 100 });

    act(() => {
      controller.root.unmount();
    });
  });

  test("頁面比框還窄：寬度縮到一頁以內，貼齊那一頁的左緣", async () => {
    const controller = await renderOpenBox(
      { w: 320, h: 240 },
      { x: 1330, y: 100 }
    );
    getReaderPageBounds.mockReturnValue({ left: 1200, width: 300 });

    await resizeWindow();

    expect(controller.state.boxSize).toEqual({ w: 284, h: 240 });
    expect(controller.state.boxPosition).toEqual({ x: 1200, y: 100 });

    act(() => {
      controller.root.unmount();
    });
  });

  test("一般網頁（沒有頁面範圍）照整個視窗收，和原本一樣", async () => {
    const controller = await renderOpenBox(
      { w: 320, h: 240 },
      { x: 2900, y: 100 }
    );
    getReaderPageBounds.mockReturnValue(null);

    await resizeWindow();

    // 3000 - 336
    expect(controller.state.boxPosition).toEqual({ x: 2664, y: 100 });

    act(() => {
      controller.root.unmount();
    });
  });
});

// 章節 iframe 是先建好空的、閱讀器之後才定大小：掛載時照當時的視窗算出來的大小可能小到不能用，
// 章節裡第一次開框時改用 getPreferredBoxSize 重新算（見 hooks/useSelectionController.js）
describe("useTranBoxState preferred size", () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;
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

  const mountInTinyFrame = async () => {
    // 還沒定大小的 iframe：瀏覽器預設 300x150
    setViewport(300, 150);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    let currentState;
    act(() => {
      root.render(
        <TestTranBoxState onState={(state) => (currentState = state)} />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    return {
      root,
      get state() {
        return currentState;
      },
    };
  };

  afterEach(() => {
    setViewport(originalInnerWidth, originalInnerHeight);
  });

  test("掛載時視窗很小：之後照現在的頁面重新算得出能用的大小", async () => {
    getTranBox.mockResolvedValue(undefined);
    const controller = await mountInTinyFrame();
    // 掛載時算出來的大小小到不能用
    expect(controller.state.boxSize).toEqual({ w: 284, h: 98 });

    // 閱讀器把章節定成四頁寬、400 高
    setViewport(2400, 400);

    expect(controller.state.getPreferredBoxSize(PAGE)).toEqual({
      w: 584,
      h: 348,
    });
    // 沒給頁面範圍時照整個視窗算（一般網頁）
    expect(controller.state.getPreferredBoxSize()).toEqual({ w: 800, h: 348 });

    act(() => {
      controller.root.unmount();
    });
  });

  test("使用者存過大小：想要的大小就是存的那個，不是掛載時被收小的", async () => {
    getTranBox.mockResolvedValue({ w: 500, h: 300, x: 40, y: 40 });
    const controller = await mountInTinyFrame();
    expect(controller.state.boxSize).toEqual({ w: 284, h: 98 });

    setViewport(2400, 400);

    expect(controller.state.getPreferredBoxSize(PAGE)).toEqual({
      w: 500,
      h: 300,
    });

    act(() => {
      controller.root.unmount();
    });
  });
});
