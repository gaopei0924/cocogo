import { act } from "react";
import { createRoot } from "react-dom/client";
import Draggable from "./Draggable";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/storage", () => ({
  putFab: jest.fn(),
}));

const WINDOW = { w: 1000, h: 800 };

function renderDraggable({ left = -44, top = 400 } = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <Draggable
        snapEdge
        windowSize={WINDOW}
        width={44}
        height={44}
        left={left}
        top={top}
        handler={<button type="button">fab</button>}
      />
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
