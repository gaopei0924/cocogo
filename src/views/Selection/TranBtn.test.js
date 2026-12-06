import { act } from "react";
import { createRoot } from "react-dom/client";
import TranBtn from "./TranBtn";
import { BRAND_MARK } from "../../libs/svg";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 🔒 按鈕掛在網頁 body，只認真實操作；jsdom 無法把事件設成 isTrusted，
// 帶 mockTrusted 標記的事件視為真實操作
jest.mock("../../libs/trustedEvent", () => {
  const actual = jest.requireActual("../../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      (event?.nativeEvent ?? event)?.mockTrusted === true ||
      actual.isTrustedEvent(event),
  };
});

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

const realEvent = (event) => {
  event.mockTrusted = true;
  return event;
};

const key = (el, k, { trusted = true } = {}) => {
  const event = new KeyboardEvent("keydown", {
    key: k,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    el.dispatchEvent(trusted ? realEvent(event) : event);
  });
  return event;
};

// 使用者按 Tab 把焦點移到按鈕：瀏覽器先送出真實的 keydown，再移動焦點
const tabTo = (button) => {
  key(document.body, "Tab");
  act(() => button.focus());
};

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

  test("圖示是白色圓底上的彩色鸚鵡，焦點環跟著圓形", () => {
    const { button, root } = renderBtn();
    const svg = button.querySelector("svg");
    const [badge, eye] = [...svg.querySelectorAll("circle")];
    const paths = [...svg.querySelectorAll("path")];
    // 白色圓底最先畫，在鸚鵡下面
    expect(svg.firstElementChild).toBe(badge);
    expect(badge.getAttribute("fill")).toBe("#FFFFFF");
    expect(paths.map((path) => path.getAttribute("fill"))).toEqual([
      BRAND_MARK.colors.active.head,
      BRAND_MARK.colors.active.face,
      BRAND_MARK.colors.active.beak,
    ]);
    expect(eye.getAttribute("fill")).toBe(BRAND_MARK.colors.active.eye);
    expect(button.style.borderRadius).toBe("12px");
    act(() => root.unmount());
  });

  test("用 Tab 移到按鈕後，Enter 與空白鍵都能觸發翻譯", () => {
    const { button, onTrigger, root } = renderBtn();
    tabTo(button);
    expect(document.activeElement).toBe(button);
    expect(key(button, "Enter").defaultPrevented).toBe(true);
    key(button, " ");
    key(button, "a");
    expect(onTrigger).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });

  // 呼叫端（Selection/index.js）看事件種類決定開框後要不要把焦點移進翻譯框
  test("觸發時把事件交給呼叫端：鍵盤按的是 keydown，滑鼠按的是 mouseup", () => {
    const { button, onTrigger, root } = renderBtn();
    tabTo(button);
    key(button, "Enter");
    act(() => {
      button.dispatchEvent(
        realEvent(new MouseEvent("mouseup", { bubbles: true }))
      );
    });
    expect(onTrigger.mock.calls.map(([event]) => event.type)).toEqual([
      "keydown",
      "mouseup",
    ]);
    act(() => root.unmount());
  });

  test("Shift+Tab 移到按鈕也一樣能觸發", () => {
    const { button, onTrigger, root } = renderBtn();
    key(document.body, "Shift");
    tabTo(button);
    key(button, "Enter");
    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  describe("🔒 網頁用 focus() 把焦點搶到按鈕上", () => {
    test("使用者接著按空白鍵或 Enter 不會觸發，空白鍵照常捲動頁面", () => {
      const { button, onTrigger, root } = renderBtn();
      act(() => button.focus()); // 網頁腳本
      expect(document.activeElement).toBe(button);

      const space = key(button, " ");
      key(button, "Enter");

      expect(onTrigger).not.toHaveBeenCalled();
      expect(space.defaultPrevented).toBe(false);
      act(() => root.unmount());
    });

    test("之前按過 Tab、後來又點了滑鼠，Tab 就不算數", () => {
      const { button, onTrigger, root } = renderBtn();
      key(document.body, "Tab");
      act(() => {
        document.body.dispatchEvent(
          realEvent(new MouseEvent("mousedown", { bubbles: true }))
        );
      });
      act(() => button.focus());

      key(button, "Enter");
      expect(onTrigger).not.toHaveBeenCalled();
      act(() => root.unmount());
    });

    test("之前按過 Tab、後來又按了別的鍵，Tab 就不算數", () => {
      const { button, onTrigger, root } = renderBtn();
      key(document.body, "Tab");
      key(document.body, "ArrowDown");
      act(() => button.focus());

      key(button, "Enter");
      expect(onTrigger).not.toHaveBeenCalled();
      act(() => root.unmount());
    });

    test("網頁偽造的 Tab 不算鍵盤導覽", () => {
      const { button, onTrigger, root } = renderBtn();
      key(document.body, "Tab", { trusted: false });
      act(() => button.focus());

      key(button, "Enter");
      expect(onTrigger).not.toHaveBeenCalled();
      act(() => root.unmount());
    });

    test("用 Tab 聚焦過、失焦後再被程式聚焦，也不算", () => {
      const { button, onTrigger, root } = renderBtn();
      tabTo(button);
      act(() => button.blur());
      act(() => {
        document.body.dispatchEvent(
          realEvent(new MouseEvent("mousedown", { bubbles: true }))
        );
      });
      act(() => button.focus()); // 網頁腳本

      key(button, "Enter");
      expect(onTrigger).not.toHaveBeenCalled();
      act(() => root.unmount());
    });
  });

  test("滑鼠事件仍沿用原本設定的觸發方式", () => {
    const { button, onTrigger, root } = renderBtn();
    act(() => {
      button.dispatchEvent(
        realEvent(new MouseEvent("mouseup", { bubbles: true }))
      );
    });
    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  test.each([
    ["onMouseUp", () => new MouseEvent("mouseup", { bubbles: true })],
    ["onMouseOver", () => new MouseEvent("mouseover", { bubbles: true })],
    ["onTouchEnd", () => new Event("touchend", { bubbles: true })],
  ])("🔒 %s 模式下，網頁偽造的事件不會觸發翻譯", (btnEvent, makeEvent) => {
    const { button, onTrigger, root } = renderBtn({ btnEvent });
    act(() => {
      button.dispatchEvent(makeEvent());
    });
    key(button, "Enter", { trusted: false });
    key(button, " ", { trusted: false });
    expect(onTrigger).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("🔒 真實的觸控仍會觸發", () => {
    const { button, onTrigger, root } = renderBtn({ btnEvent: "onTouchEnd" });
    act(() => {
      button.dispatchEvent(realEvent(new Event("touchend", { bubbles: true })));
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

// 懸停觸發模式：選完字移開滑鼠時常會掃過按鈕，要停留 300ms 才算要翻譯
describe("劃詞翻譯按鈕的懸停觸發", () => {
  const mouse = (el, type, init = {}, { trusted = true } = {}) => {
    const event = new MouseEvent(type, { bubbles: true, ...init });
    act(() => {
      el.dispatchEvent(trusted ? realEvent(event) : event);
    });
  };
  const advance = (ms) =>
    act(() => {
      jest.advanceTimersByTime(ms);
    });
  const renderHoverBtn = () => renderBtn({ btnEvent: "onMouseOver" });

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    document.body.innerHTML = "";
  });

  test("停留滿 300ms 才觸發一次", () => {
    const { button, onTrigger, root } = renderHoverBtn();

    mouse(button, "mouseover");
    advance(299);
    expect(onTrigger).not.toHaveBeenCalled();

    advance(1);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    advance(1000);
    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  test("不到 300ms 就移開不會觸發", () => {
    const { button, onTrigger, root } = renderHoverBtn();

    mouse(button, "mouseover");
    advance(200);
    mouse(button, "mouseout", { relatedTarget: document.body });
    advance(1000);

    expect(onTrigger).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("移到按鈕裡的圖示不算移開，也不會重新計時", () => {
    const { button, onTrigger, root } = renderHoverBtn();
    const svg = button.querySelector("svg");

    mouse(button, "mouseover");
    advance(200);
    mouse(button, "mouseout", { relatedTarget: svg });
    mouse(svg, "mouseover", { relatedTarget: button });
    advance(100);

    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  test("移開後再移回來，從頭計時", () => {
    const { button, onTrigger, root } = renderHoverBtn();

    mouse(button, "mouseover");
    advance(200);
    mouse(button, "mouseout", { relatedTarget: document.body });
    mouse(button, "mouseover", { relatedTarget: document.body });
    advance(299);
    expect(onTrigger).not.toHaveBeenCalled();

    advance(1);
    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  test("🔒 網頁偽造的懸停不會開始計時", () => {
    const { button, onTrigger, root } = renderHoverBtn();

    mouse(button, "mouseover", {}, { trusted: false });
    advance(1000);

    expect(onTrigger).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("等待中按鈕被收起（卸載）就不會觸發", () => {
    const { button, onTrigger, root } = renderHoverBtn();

    mouse(button, "mouseover");
    advance(200);
    act(() => root.unmount());
    advance(1000);

    expect(onTrigger).not.toHaveBeenCalled();
  });

  test("用 Tab 移到按鈕後按 Enter 仍立即觸發", () => {
    const { button, onTrigger, root } = renderHoverBtn();

    tabTo(button);
    key(button, "Enter");

    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  test.each([
    ["onMouseUp", () => new MouseEvent("mouseup", { bubbles: true })],
    ["onTouchEnd", () => new Event("touchend", { bubbles: true })],
  ])("%s 模式仍立即觸發", (btnEvent, makeEvent) => {
    const { button, onTrigger, root } = renderBtn({ btnEvent });

    act(() => {
      button.dispatchEvent(realEvent(makeEvent()));
    });

    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });
});
