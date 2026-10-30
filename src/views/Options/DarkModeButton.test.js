import { act } from "react";
import { createRoot } from "react-dom/client";
import DarkModeButton from "./DarkModeButton";
import { useDarkMode } from "../../hooks/ColorMode";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/ColorMode", () => ({
  useDarkMode: jest.fn(),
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

function renderButton(darkMode) {
  const toggleDarkMode = jest.fn();
  useDarkMode.mockReturnValue({ darkMode, toggleDarkMode });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<DarkModeButton />);
  });
  return { button: container.querySelector("button"), toggleDarkMode, root };
}

describe("深淺色切換按鈕", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test.each([
    ["light", "切換顏色模式（目前：淺色）"],
    ["dark", "切換顏色模式（目前：深色）"],
    ["auto", "切換顏色模式（目前：跟隨系統）"],
  ])("%s 模式時有說明目前狀態的可讀名稱", (mode, label) => {
    const { button, root } = renderButton(mode);
    expect(button.getAttribute("aria-label")).toBe(label);
    act(() => root.unmount());
  });

  test("點擊後切換模式", () => {
    const { button, toggleDarkMode, root } = renderButton("light");
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(toggleDarkMode).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });
});
