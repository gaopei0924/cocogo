import { act } from "react";
import { createRoot } from "react-dom/client";
import { Menus } from "./Menus";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../config", () => ({
  API_SPE_TYPES: { ai: new Set(["OpenAI"]) },
}));

// 舊 KISS 藍 rgba(32,156,238)，jsdom 會正規化成帶空白的寫法
const OLD_BLUE = /32,\s*156,\s*238/;
// BRAND_COLOR #0891B2
const BRAND_RGB = /8,\s*145,\s*178/;

/**
 * 渲染字幕快捷選單。
 *
 * @param {Object} [formData] 覆寫表單值。
 * @returns {{container: HTMLElement, root: Object}} 渲染結果。
 */
function renderMenus(formData = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <Menus
        i18n={(key) => key}
        formData={{
          segSlug: "openai",
          isBilingual: true,
          skipAd: false,
          ...formData,
        }}
        progressed={100}
        updateSetting={jest.fn()}
        downloadSubtitle={jest.fn()}
        transApis={[{ apiSlug: "openai", apiName: "OpenAI", apiType: "OpenAI" }]}
      />
    );
  });

  return { container, root };
}

describe("字幕快捷選單", () => {
  let rendered;

  afterEach(() => {
    act(() => {
      rendered?.root.unmount();
    });
    rendered = null;
    document.body.innerHTML = "";
  });

  test("開啟中的開關軌道改用品牌色，不再是舊 KISS 藍", () => {
    rendered = renderMenus();
    const html = rendered.container.innerHTML;

    expect(html).not.toMatch(OLD_BLUE);
    expect(html).toMatch(BRAND_RGB);
  });

  test("下拉選單的已選項目用品牌色底，滑出後也恢復品牌色", () => {
    rendered = renderMenus();
    const { container } = rendered;

    // 第一個 Select 是 AI 斷句，點開下拉面板
    const trigger = Array.from(container.querySelectorAll("div")).find(
      (node) =>
        node.textContent === "ai_segmentationOpenAI" &&
        node.style.cursor === "pointer"
    );
    act(() => {
      trigger.click();
    });

    const option = Array.from(container.querySelectorAll("div")).find(
      (node) =>
        node.textContent === "OpenAI" && node.style.padding === "8px 12px"
    );
    expect(option.style.background).toMatch(BRAND_RGB);

    act(() => {
      option.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      option.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(option.style.background).toMatch(BRAND_RGB);
    expect(container.innerHTML).not.toMatch(OLD_BLUE);
  });
});
