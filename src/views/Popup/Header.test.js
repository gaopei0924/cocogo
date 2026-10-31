import { act } from "react";
import { createRoot } from "react-dom/client";
import Header from "./Header";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

function render(ui) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(ui));
  return {
    container,
    rerender: (next) => act(() => root.render(next)),
    buttons: () => [...container.querySelectorAll("button")],
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("Popup Header", () => {
  test("every icon button has an accessible name", () => {
    const view = render(
      <Header toggleTab={jest.fn()} openSeparateWindow={jest.fn()} />
    );

    const labels = view.buttons().map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual([
      "popup_open_homepage",
      "popup_text_translate",
      "open_separate_window",
    ]);
    view.unmount();
  });

  test("the text-translate toggle exposes its pressed state", () => {
    const toggleTab = jest.fn();
    const props = { toggleTab, openSeparateWindow: jest.fn() };
    const view = render(<Header {...props} trantabActive={false} />);
    const toggle = () =>
      view.container.querySelector("[aria-label='popup_text_translate']");

    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    act(() => toggle().click());
    expect(toggleTab).toHaveBeenCalledTimes(1);

    view.rerender(<Header {...props} trantabActive />);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    view.unmount();
  });

  test("the homepage button shows the Cocogo mark instead of a generic icon", () => {
    const view = render(
      <Header toggleTab={jest.fn()} openSeparateWindow={jest.fn()} />
    );

    const home = view.container.querySelector(
      "[aria-label='popup_open_homepage']"
    );
    expect(home.querySelector("img")).not.toBe(null);
    // 按鈕已經有 aria-label，圖片設成裝飾，避免念兩次
    expect(home.querySelector("img").getAttribute("alt")).toBe("");
    view.unmount();
  });

  test("the in-page panel variant only offers a labelled close button", () => {
    const onClose = jest.fn();
    const view = render(<Header onClose={onClose} />);

    const labels = view.buttons().map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual(["popup_open_homepage", "close"]);
    act(() => view.container.querySelector("[aria-label='close']").click());
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
