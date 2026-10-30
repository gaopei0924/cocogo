import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { SubtitleStylePreview, SUBTITLE_PREVIEW_BACKDROP } from "./Subtitle";
import { DEFAULT_SUBTITLE_SETTING } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

jest.mock("../../hooks/Subtitle", () => ({
  useSubtitle: jest.fn(),
}));

jest.mock("../../hooks/Api", () => ({
  useApiList: jest.fn(),
}));

jest.mock("../../hooks/Prompt", () => ({
  usePromptList: jest.fn(),
}));

jest.mock("../../hooks/ValidationInput", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("./CodeField", () => ({
  __esModule: true,
  default: () => null,
}));

/**
 * 取得 emotion 注入的所有樣式文字（textContent 與 insertRule 兩種來源）。
 *
 * @returns {string} 樣式表內容。
 */
const getInjectedCss = () =>
  Array.from(document.querySelectorAll("style"))
    .map((style) => {
      const rules = Array.from(style.sheet?.cssRules || []).map(
        (rule) => rule.cssText
      );
      return [style.textContent, ...rules].join("\n");
    })
    .join("\n");

/**
 * 取得某個元素所有 class 對應的 CSS 規則文字。
 *
 * @param {HTMLElement} element 目標元素。
 * @returns {string} 該元素的樣式規則。
 */
const getRulesFor = (element) => {
  const css = getInjectedCss();
  return Array.from(element.classList)
    .flatMap((className) =>
      css.split("\n").filter((rule) => rule.includes(`.${className}`))
    )
    .join("\n");
};

describe.each(["light", "dark"])("字幕樣式預覽（%s 模式）", (mode) => {
  let root;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = "";
  });

  test("預覽框改用模擬影片畫面的深色背景，不再是固定白底", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root.render(
        <ThemeProvider theme={createTheme({ palette: { mode } })}>
          <SubtitleStylePreview
            windowStyle={DEFAULT_SUBTITLE_SETTING.windowStyle}
            originStyle={DEFAULT_SUBTITLE_SETTING.originStyle}
            translationStyle={DEFAULT_SUBTITLE_SETTING.translationStyle}
            displayOrder="original-first"
          />
        </ThemeProvider>
      );
    });

    const frame = container.querySelector(
      '[data-testid="subtitle-preview-frame"]'
    );
    const rules = getRulesFor(frame).toLowerCase();

    expect(SUBTITLE_PREVIEW_BACKDROP).toMatch(/^linear-gradient\(/);
    expect(rules).toContain("linear-gradient");
    expect(rules).not.toMatch(/background-color:\s*(#ffffff|#fff\b|white)/);
    expect(frame.textContent).toContain("This is an example subtitle");
  });
});
