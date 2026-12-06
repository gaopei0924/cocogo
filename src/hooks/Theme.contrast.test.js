/**
 * 實心按鈕滑過時、以及實心提示條（filled Alert，Popup 的結果提示用的就是它）的底色是色板的 dark，
 * 上面壓的字是 contrastText／getContrastText(main)。暗色模式下主色與錯誤色的 dark 以前太暗，
 * 深色字只有 3.65:1 與 3.70:1，不到 WCAG AA 的 4.5:1：紅色錯誤提示偏偏是最需要看清楚的。
 * 這裡照 MUI 實際取色的方式逐色檢查，亮色色板也一起守住。
 */
import {
  createTheme,
  decomposeColor,
  getContrastRatio,
} from "@mui/material/styles";
import { DARK_PALETTE, LIGHT_PALETTE, buildThemeOptions } from "./Theme";
import { THEME_DARK } from "../config";

// 只測色板本身，不牽動設定儲存（webextension-polyfill 在 jsdom 無法載入）
jest.mock("./ColorMode", () => ({
  useDarkMode: () => ({ darkMode: "light", toggleDarkMode: jest.fn() }),
}));

// WCAG AA：一般文字 4.5:1
const AA_TEXT = 4.5;
const COLORS = ["primary", "secondary", "info", "success", "warning", "error"];

// MUI 的深色字是 rgba(0, 0, 0, 0.87)：先疊到底色上，才是眼睛實際看到的顏色
const blend = (foreground, background) => {
  const fg = decomposeColor(foreground);
  const bg = decomposeColor(background);
  const alpha = fg.values[3] === undefined ? 1 : fg.values[3];
  const mixed = [0, 1, 2].map((i) =>
    Math.round(fg.values[i] * alpha + bg.values[i] * (1 - alpha))
  );
  return `rgb(${mixed.join(", ")})`;
};

const contrastOn = (text, background) =>
  getContrastRatio(blend(text, background), background);

describe.each([
  ["暗色", DARK_PALETTE],
  ["亮色", LIGHT_PALETTE],
])("%s色板：實心按鈕與實心提示條的文字對比", (_, palette) => {
  const theme = createTheme(buildThemeOptions(palette, 16));
  const isDark = palette.mode === THEME_DARK;

  test.each(COLORS)("%s 實心按鈕滑過時（dark 底）文字達 AA", (color) => {
    const { dark, contrastText } = theme.palette[color];

    expect(contrastOn(contrastText, dark)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  test.each(COLORS)("%s 實心按鈕平常（main 底）文字達 AA", (color) => {
    const { main, contrastText } = theme.palette[color];

    expect(contrastOn(contrastText, main)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  test.each(COLORS)("%s 實心提示條文字達 AA", (color) => {
    const { main, dark } = theme.palette[color];
    // 與 MUI Alert 的 filled 樣式相同：暗色模式用 dark 當底，亮色用 main；字色一律依 main 決定
    const background = isDark ? dark : main;
    const text = theme.palette.getContrastText(main);

    expect(contrastOn(text, background)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("暗色色板的 dark", () => {
  test("主色、次要色與錯誤色都明確指定，不靠 MUI 自動調暗", () => {
    ["primary", "secondary", "error"].forEach((color) => {
      expect([color, typeof DARK_PALETTE[color].dark]).toEqual([
        color,
        "string",
      ]);
    });
  });

  test("dark 仍然比 main 暗，滑過時看得出變化", () => {
    const theme = createTheme(buildThemeOptions(DARK_PALETTE, 16));
    const white = "#FFFFFF";
    ["primary", "secondary", "error"].forEach((color) => {
      const { main, dark } = theme.palette[color];
      // 對白色的對比越高代表越暗
      expect(getContrastRatio(white, dark)).toBeGreaterThan(
        getContrastRatio(white, main)
      );
    });
  });
});
