import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import DraggableResizable from "./DraggableResizable";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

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

describe("DraggableResizable", () => {
  test("深色模式的捲軸軌道沿用主題底板色，不再另用 #1f1f23", () => {
    const theme = createTheme({
      palette: { mode: "dark", background: { paper: "#1E293B" } },
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <ThemeProvider theme={theme}>
          <DraggableResizable header={<span>header</span>}>
            <p>content</p>
          </DraggableResizable>
        </ThemeProvider>
      );
    });

    const css = getInjectedCss().toLowerCase();
    expect(css).toContain("::-webkit-scrollbar-track");
    expect(css).not.toContain("#1f1f23");
    expect(css).not.toContain("rgb(31, 31, 35)");

    act(() => {
      root.unmount();
    });
  });
});
