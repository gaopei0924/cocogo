import { act } from "react";
import { createRoot } from "react-dom/client";
import TranBtn from "./TranBtn";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function renderBtn(props = {}) {
  const onTrigger = jest.fn();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <TranBtn
        position={{ x: 10, y: 20 }}
        btnOffsetX={4}
        btnOffsetY={6}
        btnEvent="onMouseUp"
        onTrigger={onTrigger}
        uiLang="zh_TW"
        {...props}
      />
    );
  });
  // 按鈕以 portal 掛在 document.body
  const button = document.body.querySelector(".KT-tranbtn");
  return { button, onTrigger, root };
}

const key = (el, k) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });

describe("劃詞翻譯按鈕", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("有 button 角色、繁中可讀名稱，且可用 Tab 聚焦", () => {
    const { button, root } = renderBtn();
    expect(button.getAttribute("role")).toBe("button");
    expect(button.getAttribute("aria-label")).toBe("翻譯選取文字");
    expect(button.getAttribute("tabindex")).toBe("0");
    act(() => root.unmount());
  });

  test("桌面尺寸改為 24px", () => {
    const { button, root } = renderBtn();
    const svg = button.querySelector("svg");
    expect(svg.getAttribute("width")).toBe("24");
    expect(svg.getAttribute("height")).toBe("24");
    // 用行內樣式鎖住尺寸，避免宿主網頁的 svg { width: … } 撐大或壓扁
    expect(svg.style.width).toBe("24px");
    expect(svg.style.height).toBe("24px");
    act(() => root.unmount());
  });

  test("Enter 與空白鍵都能觸發翻譯", () => {
    const { button, onTrigger, root } = renderBtn();
    key(button, "Enter");
    key(button, " ");
    key(button, "a");
    expect(onTrigger).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });

  test("滑鼠事件仍沿用原本設定的觸發方式", () => {
    const { button, onTrigger, root } = renderBtn();
    act(() => {
      button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  test("其他介面語言也有對應名稱", () => {
    const { button, root } = renderBtn({ uiLang: "en" });
    expect(button.getAttribute("aria-label")).toBe("Translate Selected Text");
    act(() => root.unmount());
  });
});
