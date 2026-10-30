import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import Navigator, { NAV_GROUPS } from "./Navigator";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true };

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

function render(path = "/") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]} future={ROUTER_FUTURE}>
        <Navigator variant="permanent" open />
      </MemoryRouter>
    )
  );
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("Options Navigator", () => {
  test("groups the 13 pages under five labelled sections", () => {
    const view = render();

    const headers = [...view.container.querySelectorAll("li.MuiListSubheader-root")]
      .map((el) => el.textContent);
    expect(headers).toEqual([
      "nav_group_start",
      "nav_group_webpage",
      "nav_group_other_modes",
      "nav_group_data",
      "nav_group_more",
    ]);

    const urls = [...view.container.querySelectorAll("a")].map((a) =>
      a.getAttribute("href")
    );
    expect(urls).toHaveLength(13);
    expect(new Set(urls).size).toBe(13);
    view.unmount();
  });

  test("keeps valid list markup: every child of a <ul> is an <li>", () => {
    const view = render();

    const lists = [...view.container.querySelectorAll("nav ul")];
    expect(lists).toHaveLength(NAV_GROUPS.length);
    lists.forEach((list) => {
      const tags = [...list.children].map((child) => child.tagName);
      expect(tags.every((tag) => tag === "LI")).toBe(true);
      // 小標加上每個連結各一個 <li>
      expect(list.querySelectorAll(":scope > li a")).toHaveLength(
        tags.length - 1
      );
      const labelId = list.getAttribute("aria-labelledby");
      expect(list.querySelector(`#${labelId}`)).not.toBe(null);
    });
    view.unmount();
  });

  test("puts the API settings right after the basic settings", () => {
    const [start] = NAV_GROUPS;
    expect(start.items.map((item) => item.url)).toEqual([
      "/",
      "/apis",
      "/prompts",
    ]);
  });

  test("labels every entry through i18n (no hard-coded English)", () => {
    const view = render();

    const labels = [...view.container.querySelectorAll("a")].map((a) =>
      a.textContent.trim()
    );
    expect(labels).toContain("nav_playground");
    expect(labels).not.toContain("Playground");
    expect(
      view.container.querySelector("nav").getAttribute("aria-label")
    ).toBe("nav_aria_label");
    view.unmount();
  });

  test("marks the current page", () => {
    const view = render("/apis");

    const current = view.container.querySelector("a[aria-current='page']");
    expect(current.getAttribute("href")).toBe("/apis");
    view.unmount();
  });
});
