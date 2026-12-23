import { act } from "react";
import { createRoot } from "react-dom/client";
import Header from "./Header";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

// 搜尋框要讀設定；真的 hooks/Setting 會載入只能在擴充功能裡跑的程式
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: {} }),
}));

jest.mock(
  "./DarkModeButton",
  () =>
    function MockDarkModeButton() {
      return null;
    }
);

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

  test("標題和按鈕中間有搜尋設定", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(<Header onDrawerToggle={jest.fn()} />));

    const title = container.querySelector("a");
    const search = container.querySelector('[role="search"] input');
    expect(search.getAttribute("aria-label")).toBe("settings_search");
    expect(
      title.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    act(() => root.unmount());
  });

  describe("標題顯示建置識別（日期 + commit）", () => {
    const originalBuildId = process.env.REACT_APP_BUILD_ID;

    afterEach(() => {
      if (originalBuildId === undefined) {
        delete process.env.REACT_APP_BUILD_ID;
      } else {
        process.env.REACT_APP_BUILD_ID = originalBuildId;
      }
    });

    function titleText() {
      const container = document.createElement("div");
      const root = createRoot(container);
      const mount = () => root.render(<Header onDrawerToggle={jest.fn()} />);
      act(mount);
      const text = container.querySelector("a").textContent;
      act(() => root.unmount());
      return text;
    }

    test("有 REACT_APP_BUILD_ID 時接在版本號後面", () => {
      process.env.REACT_APP_BUILD_ID = "2026-11-17 8b55d32";

      expect(titleText()).toBe(
        `app_name v${process.env.REACT_APP_VERSION} · 2026-11-17 8b55d32`
      );
    });

    test("沒有 REACT_APP_BUILD_ID 時維持原本的「名稱 v版本」", () => {
      delete process.env.REACT_APP_BUILD_ID;

      expect(titleText()).toBe(`app_name v${process.env.REACT_APP_VERSION}`);
    });
  });
});
