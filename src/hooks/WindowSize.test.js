import { act } from "react";
import { createRoot } from "react-dom/client";
import useWindowSize from "./WindowSize";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const define = (target, name, value) =>
  Object.defineProperty(target, name, { configurable: true, value });

const setViewport = ({ clientWidth, clientHeight, innerHeight, quirks }) => {
  define(document.documentElement, "clientWidth", clientWidth);
  define(document.documentElement, "clientHeight", clientHeight);
  define(window, "innerHeight", innerHeight ?? clientHeight);
  define(document, "compatMode", quirks ? "BackCompat" : "CSS1Compat");
};

const originalInnerHeight = window.innerHeight;

const render = () => {
  const sizes = [];
  function Probe() {
    sizes.push(useWindowSize());
    return null;
  }
  const root = createRoot(document.createElement("div"));
  // 用的是 react-dom 的 render，不是 Testing Library，要自己包 act
  // eslint-disable-next-line testing-library/no-unnecessary-act
  act(() => {
    root.render(<Probe />);
  });
  return { sizes, root };
};

const resize = () =>
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });

describe("useWindowSize", () => {
  afterEach(() => {
    delete document.documentElement.clientWidth;
    delete document.documentElement.clientHeight;
    delete document.compatMode;
    delete window.ResizeObserver;
    define(window, "innerHeight", originalInnerHeight);
  });

  test("視窗大小變了馬上跟著變", () => {
    setViewport({ clientWidth: 1000, clientHeight: 800 });
    const { sizes, root } = render();
    expect(sizes[sizes.length - 1]).toEqual({ w: 1000, h: 800 });

    setViewport({ clientWidth: 500, clientHeight: 300 });
    resize();
    expect(sizes[sizes.length - 1]).toEqual({ w: 500, h: 300 });
    act(() => root.unmount());
  });

  test("收到 resize 但大小沒變（Kobo 翻譯後會有）：不重新 render", () => {
    setViewport({ clientWidth: 1000, clientHeight: 800 });
    const { sizes, root } = render();
    const count = sizes.length;
    resize();
    resize();
    expect(sizes).toHaveLength(count);
    act(() => root.unmount());
  });

  // 內容晚一點才變長的網頁：捲軸出現時沒有 resize 事件
  test("捲軸出現，看得到的範圍變窄：跟著變", () => {
    const observed = [];
    window.ResizeObserver = class {
      constructor(notify) {
        this.notify = notify;
      }
      observe(el) {
        observed.push({ el, notify: this.notify });
      }
      disconnect() {
        observed.length = 0;
      }
    };
    setViewport({ clientWidth: 1000, clientHeight: 800 });
    const { sizes, root } = render();
    expect(observed.map(({ el }) => el)).toEqual([document.documentElement]);

    setViewport({ clientWidth: 985, clientHeight: 800 });
    act(() => observed[0].notify());
    expect(sizes[sizes.length - 1]).toEqual({ w: 985, h: 800 });

    // 網頁一直變長（往下捲就載入更多）：寬度沒變，不重新 render
    const count = sizes.length;
    act(() => observed[0].notify());
    expect(sizes).toHaveLength(count);

    act(() => root.unmount());
    expect(observed).toEqual([]);
  });

  test("沒有 ResizeObserver 的瀏覽器：過一下再量一次", () => {
    jest.useFakeTimers();
    setViewport({ clientWidth: 1000, clientHeight: 800 });
    const { sizes, root } = render();

    setViewport({ clientWidth: 985, clientHeight: 800 });
    act(() => jest.advanceTimersByTime(200));

    expect(sizes[sizes.length - 1]).toEqual({ w: 985, h: 800 });
    act(() => root.unmount());
    jest.useRealTimers();
  });

  test("沒有 doctype 的舊網頁：高度用視窗的，不是整份文件的", () => {
    setViewport({
      clientWidth: 1000,
      clientHeight: 4568,
      innerHeight: 800,
      quirks: true,
    });
    const { sizes, root } = render();
    expect(sizes[sizes.length - 1]).toEqual({ w: 1000, h: 800 });
    act(() => root.unmount());
  });
});
