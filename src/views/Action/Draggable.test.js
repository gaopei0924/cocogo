import { act, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import Draggable from "./Draggable";
import { putFab } from "../../libs/storage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/storage", () => ({
  putFab: jest.fn(),
}));

const WINDOW = { w: 1000, h: 800 };

// wrap 可在 Draggable 外面再包一層元件；其餘 props 會蓋過預設值
function renderDraggable({
  left = -44,
  top = 400,
  wrap = (el) => el,
  ...props
} = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      wrap(
        <Draggable
          snapEdge
          windowSize={WINDOW}
          width={44}
          height={44}
          left={left}
          top={top}
          handler={<button type="button">fab</button>}
          {...props}
        />
      )
    );
  });
  const wrapper = container.firstChild;
  const button = container.querySelector("button");
  return { wrapper, button, root };
}

const fire = (el, type) =>
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  });

describe("Draggable 吸邊時的鍵盤聚焦", () => {
  beforeAll(() => {
    // jsdom 沒有實作 pointer capture
    HTMLElement.prototype.setPointerCapture = jest.fn();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("沒有聚焦時維持半隱藏", () => {
    const { wrapper, root } = renderDraggable();
    expect(wrapper.style.opacity).toBe("0.2");
    act(() => root.unmount());
  });

  test("用鍵盤（Tab）聚焦時完整顯示並移回畫面內，失焦後恢復", () => {
    const { wrapper, button, root } = renderDraggable();

    act(() => {
      button.focus();
    });
    expect(wrapper.style.opacity).toBe("1");
    // 吸在左邊：鍵盤聚焦時離邊 6px（留給 4px 焦點環），半隱藏時 x = -22
    expect(wrapper.style.transform).toMatch(/^translate\(6px,/);

    act(() => {
      button.blur();
    });
    expect(wrapper.style.opacity).toBe("0.2");
    expect(wrapper.style.transform).toMatch(/^translate\(-22px,/);
    act(() => root.unmount());
  });

  test("吸在右邊時，鍵盤聚焦也離右邊 6px，焦點環四邊都看得到", () => {
    // 半隱藏在右邊：x = 1000 - 22
    const { wrapper, button, root } = renderDraggable({ left: 978 });

    act(() => {
      button.focus();
    });
    // 1000 - 44 - 6
    expect(wrapper.style.transform).toMatch(/^translate\(950px,/);
    act(() => root.unmount());
  });

  test("拖到角落（貼著上緣）時，另一軸也往內收，不會被視窗上緣切掉", () => {
    const { wrapper, button, root } = renderDraggable({ left: -44, top: 0 });

    act(() => {
      button.focus();
    });
    expect(wrapper.style.transform).toBe("translate(6px, 6px)");
    act(() => root.unmount());
  });

  test("滑鼠移入的展開維持貼齊視窗邊（不受鍵盤內縮影響）", () => {
    const { wrapper, button, root } = renderDraggable();

    fire(button, "mouseover");
    expect(wrapper.style.opacity).toBe("1");
    expect(wrapper.style.transform).toMatch(/^translate\(0px,/);
    act(() => root.unmount());
  });

  test("滑鼠點擊造成的聚焦不會讓它一直保持展開", () => {
    const { wrapper, button, root } = renderDraggable();

    fire(button, "pointerdown");
    act(() => {
      button.focus();
    });
    fire(button, "pointerup");

    expect(wrapper.style.opacity).toBe("0.2");
    act(() => root.unmount());
  });
});

describe("Draggable 吸邊位置的第一個畫面與儲存", () => {
  // 存 storage 有 500ms 防抖，等超過這段時間再檢查
  const flushSave = () =>
    act(() => {
      jest.advanceTimersByTime(600);
    });

  const pointer = (el, type, init = {}) =>
    act(() => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
    });

  beforeAll(() => {
    HTMLElement.prototype.setPointerCapture = jest.fn();
  });

  beforeEach(() => {
    jest.useFakeTimers();
    putFab.mockClear();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    document.body.innerHTML = "";
  });

  test("瀏覽器畫第一個畫面之前就已移到吸邊位置，不會先閃在左上角", () => {
    let transformBeforePaint;
    // 父元件的 layout effect 在子元件的 layout effect 之後、瀏覽器繪製之前執行
    function BeforePaint({ children }) {
      const ref = useRef(null);
      useLayoutEffect(() => {
        transformBeforePaint = ref.current.firstChild.style.transform;
      }, []);
      return <div ref={ref}>{children}</div>;
    }

    const { root } = renderDraggable({
      left: -22,
      top: 400,
      wrap: (el) => <BeforePaint>{el}</BeforePaint>,
    });

    expect(transformBeforePaint).toBe("translate(-22px, 400px)");
    act(() => root.unmount());
  });

  test("載入時已在吸邊位置就不寫 storage", () => {
    const { root } = renderDraggable({ left: -22, top: 400 });
    flushSave();

    expect(putFab).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("第一次載入（還沒吸邊的預設位置）寫入一次收起後的位置", () => {
    const { root } = renderDraggable({ left: -44, top: 400 });
    flushSave();

    expect(putFab).toHaveBeenCalledTimes(1);
    expect(putFab).toHaveBeenCalledWith({ x: -22, y: 400 });
    act(() => root.unmount());
  });

  test("滑鼠移入移出、鍵盤聚焦只改畫面，不寫 storage", () => {
    const { wrapper, button, root } = renderDraggable({ left: -22, top: 400 });
    flushSave();
    putFab.mockClear();

    pointer(button, "mouseover");
    expect(wrapper.style.transform).toMatch(/^translate\(0px,/);
    flushSave();
    pointer(button, "mouseout", { relatedTarget: document.body });
    expect(wrapper.style.transform).toMatch(/^translate\(-22px,/);
    flushSave();
    act(() => {
      button.focus();
    });
    act(() => {
      button.blur();
    });
    flushSave();

    expect(putFab).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("拖到另一邊放開，只寫一次收起後的新位置", () => {
    const { wrapper, button, root } = renderDraggable({ left: -22, top: 400 });

    // 拖曳時滑鼠一直在懸浮球上，所以是展開狀態
    pointer(button, "mouseover");
    pointer(button, "pointerdown", { clientX: 0, clientY: 0 });
    pointer(button, "pointermove", { clientX: 990, clientY: 300 });
    pointer(button, "pointerup", { clientX: 990, clientY: 300 });
    // 展開時貼齊右邊：1000 - 44
    expect(wrapper.style.transform).toBe("translate(956px, 300px)");
    flushSave();
    pointer(button, "mouseout", { relatedTarget: document.body });
    flushSave();

    expect(putFab).toHaveBeenCalledTimes(1);
    // 存的是收起（半隱藏）時的位置：1000 - 22
    expect(putFab).toHaveBeenCalledWith({ x: 978, y: 300 });
    act(() => root.unmount());
  });

  test("不吸邊的面板維持原樣：不加位移、不寫 storage", () => {
    const { wrapper, root } = renderDraggable({
      snapEdge: false,
      width: 360,
      height: 442,
      left: 320,
      top: 179,
    });
    flushSave();

    expect(wrapper.style.transform).toBe("");
    expect(putFab).not.toHaveBeenCalled();
    act(() => root.unmount());
  });
});

describe("Draggable 的對話框語意", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("沒有 dialogLabel 時不加 role，懸浮球維持原樣", () => {
    const { wrapper, root } = renderDraggable();

    expect(wrapper.hasAttribute("role")).toBe(false);
    expect(wrapper.hasAttribute("aria-label")).toBe(false);
    act(() => root.unmount());
  });

  test("有 dialogLabel 時外框是具名對話框，但不是強制回應（頁面照樣能用）", () => {
    const { wrapper, root } = renderDraggable({
      snapEdge: false,
      usePaper: true,
      width: 360,
      height: 442,
      left: 320,
      top: 179,
      dialogLabel: "Cocogo 面板",
    });

    expect(wrapper.getAttribute("role")).toBe("dialog");
    expect(wrapper.getAttribute("aria-label")).toBe("Cocogo 面板");
    expect(wrapper.hasAttribute("aria-modal")).toBe(false);
    act(() => root.unmount());
  });
});
