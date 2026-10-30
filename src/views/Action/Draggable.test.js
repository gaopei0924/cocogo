import { act } from "react";
import { createRoot } from "react-dom/client";
import Draggable from "./Draggable";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/storage", () => ({
  putFab: jest.fn(),
}));

const WINDOW = { w: 1000, h: 800 };

function renderDraggable() {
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
        left={-44}
        top={400}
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
    // 吸在左邊：完整顯示時 x = 0，半隱藏時 x = -22
    expect(wrapper.style.transform).toMatch(/^translate\(0px,/);

    act(() => {
      button.blur();
    });
    expect(wrapper.style.opacity).toBe("0.2");
    expect(wrapper.style.transform).toMatch(/^translate\(-22px,/);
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
