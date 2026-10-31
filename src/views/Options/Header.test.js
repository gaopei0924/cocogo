import { act } from "react";
import { createRoot } from "react-dom/client";
import Header from "./Header";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

jest.mock("./DarkModeButton", () => function MockDarkModeButton() {
  return null;
});

describe("Options Header", () => {
  test("the drawer button is labelled through i18n", () => {
    const onDrawerToggle = jest.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(<Header onDrawerToggle={onDrawerToggle} />));

    const menu = container.querySelector("button");
    expect(menu.getAttribute("aria-label")).toBe("options_open_navigation");
    act(() => menu.click());
    expect(onDrawerToggle).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
  });
});
