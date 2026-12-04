import { act } from "react";
import { createRoot } from "react-dom/client";
import CopyBtn, { COPY_FAILED_MS, COPY_FEEDBACK_MS } from "./CopyBtn";
import { copyText } from "../../libs/clipboard";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/clipboard", () => ({
  copyText: jest.fn(),
  shadowRootOf: () => undefined,
}));

jest.mock("../../hooks/I18n", () => {
  const { I18N } = jest.requireActual("../../config/i18n");
  return {
    useI18n:
      () =>
      (key, defaultText = "") =>
        I18N[key]?.zh_TW ?? defaultText,
  };
});

const render = (props = {}) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<CopyBtn text="hello" {...props} />);
  });
  return { container, root, button: () => container.querySelector("button") };
};

const click = async (button) => {
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

describe("CopyBtn", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("平常顯示「複製」，不再用半透明", () => {
    const { button, root } = render({ title: "複製" });
    expect(button().getAttribute("aria-label")).toBe("複製");
    expect(button().getAttribute("data-copy-status")).toBe("idle");
    expect(button().getAttribute("style") || "").not.toContain("opacity");
    act(() => root.unmount());
  });

  it("複製成功：打勾並顯示「已複製」1.5 秒後恢復", async () => {
    copyText.mockResolvedValue(true);
    const { button, root } = render();

    await click(button());
    expect(copyText).toHaveBeenCalledWith("hello", { container: undefined });
    expect(button().getAttribute("aria-label")).toBe("已複製");
    expect(button().className).toContain("MuiIconButton-colorSuccess");

    act(() => {
      jest.advanceTimersByTime(COPY_FEEDBACK_MS - 1);
    });
    expect(button().getAttribute("data-copy-status")).toBe("copied");

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(button().getAttribute("aria-label")).toBe("複製");
    act(() => root.unmount());
  });

  it("複製失敗：顯示錯誤圖示與手動複製的提示，3 秒後恢復", async () => {
    copyText.mockResolvedValue(false);
    const { button, root } = render();

    await click(button());
    expect(button().getAttribute("aria-label")).toBe(
      "複製失敗，請手動選取文字複製"
    );
    expect(button().className).toContain("MuiIconButton-colorError");

    act(() => {
      jest.advanceTimersByTime(COPY_FAILED_MS);
    });
    expect(button().getAttribute("data-copy-status")).toBe("idle");
    act(() => root.unmount());
  });

  it("點擊不會冒泡到外層（避免觸發框框的拖曳或關閉）", async () => {
    copyText.mockResolvedValue(true);
    const { button, root } = render();
    // React 的事件掛在 root 容器上，要從容器外面一層看有沒有冒泡出去
    const outer = jest.fn();
    document.body.addEventListener("click", outer);

    await click(button());
    expect(outer).not.toHaveBeenCalled();
    document.body.removeEventListener("click", outer);
    act(() => root.unmount());
  });

  it("卸載後計時器不再更新狀態", async () => {
    copyText.mockResolvedValue(true);
    const { button, root } = render();
    await click(button());
    act(() => root.unmount());
    expect(() => jest.runOnlyPendingTimers()).not.toThrow();
  });
});
