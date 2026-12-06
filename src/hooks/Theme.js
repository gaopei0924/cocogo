import { useEffect, useMemo, useState } from "react";
import { ThemeProvider, createTheme, alpha } from "@mui/material/styles";
import { CssBaseline, GlobalStyles } from "@mui/material";
import { useDarkMode } from "./ColorMode";
import { THEME_DARK, THEME_LIGHT } from "../config";
import { BRAND_COLOR, BRAND_COLOR_STRONG } from "../config/brand";

// --- 设计令牌 (Design Tokens)：全套品牌视觉系统 ---
// 风格：Flat / 极简，青蓝主色，柔和阴影，10px 圆角，150-250ms 微交互
// 字型堆疊：Inter 只負責拉丁字母（打包的子集，見 buildBrandFontFaces）；
// 中文交給系統字型。Roboto、Helvetica Neue、Arial 不含中文又會搶在中文字型前面，已移除。
// macOS 的 -apple-system 會依頁面 lang 決定中文用 PingFang TC 或 SC，所以頁面 lang 要設成 zh-Hant。
export const BRAND_FONT_FAMILY = [
  "Inter",
  "-apple-system",
  "BlinkMacSystemFont",
  '"Segoe UI"',
  '"PingFang TC"',
  '"Noto Sans TC"',
  '"Microsoft JhengHei"',
  "sans-serif",
].join(",");

// 打包在 public/ 底下的 Inter 可變字型（wght 400–700、Latin 子集，約 32 KB，SIL OFL 1.1）。
// 授權全文放在同一資料夾的 Inter-OFL.txt。
export const BRAND_FONT_FILE = "fonts/InterVariable-latin.woff2";

// 與字型子集相同的 Latin 字元範圍；其他字元（含中文）會自動退回下一個字型
const BRAND_FONT_UNICODE_RANGE = [
  "U+0000-00FF",
  "U+0131",
  "U+0152-0153",
  "U+02BB-02BC",
  "U+02C6",
  "U+02DA",
  "U+02DC",
  "U+0304",
  "U+0308",
  "U+0329",
  "U+2000-206F",
  "U+20AC",
  "U+2122",
  "U+2191",
  "U+2193",
  "U+2212",
  "U+2215",
  "U+FEFF",
  "U+FFFD",
].join(", ");

// 只有擴充功能自己的頁面（設定頁、Popup）才宣告 @font-face：
// - 不用 Google Fonts 等遠端 CDN：每開一次設定頁就連外一次，有隱私疑慮，離線也會失效；
// - 網頁內的懸浮球、劃詞框在宿主網頁的 shadow root 裡，Chrome 不套用 shadow root 內的 @font-face，
//   而且相對網址會變成向宿主網站要字型檔，所以一律不宣告。
const EXTENSION_PAGE_PROTOCOL = /^(chrome|moz|safari-web)-extension:$/;

/**
 * 依頁面協定產生品牌字型的 @font-face 全域樣式
 * @param {string} [protocol] window.location.protocol
 * @returns {object} 可直接放進 GlobalStyles 的樣式物件；非擴充功能頁回傳空物件
 */
export const buildBrandFontFaces = (protocol) => {
  if (!EXTENSION_PAGE_PROTOCOL.test(protocol || "")) {
    return {};
  }
  return {
    "@font-face": {
      fontFamily: "Inter",
      fontStyle: "normal",
      fontWeight: "400 700",
      fontDisplay: "swap",
      src: `url("/${BRAND_FONT_FILE}") format("woff2")`,
      unicodeRange: BRAND_FONT_UNICODE_RANGE,
    },
  };
};

// 讀取目前頁面協定；拿不到時當成一般網頁，不宣告字型
const getPageProtocol = () => {
  try {
    return window.location.protocol;
  } catch (err) {
    return "";
  }
};

// 懸浮球漸層：品牌色到深一階。白色圖示在兩端分別是 3.68:1 與 5.36:1（非文字需 3:1）
const FAB_GRADIENT = `linear-gradient(135deg, ${BRAND_COLOR} 0%, ${BRAND_COLOR_STRONG} 100%)`;
const FAB_SHADOW = `0 4px 14px ${alpha(BRAND_COLOR, 0.4)}`;

// 懸浮球的焦點環：懸浮球疊在任意網頁上，背景深淺無法預期，也不跟著網頁的深淺色走，
// 所以不用色板的 primary，改用固定的白＋深青雙色環（WCAG 技術 C40）：兩色彼此 13.46:1（≥ 9:1），
// 任何背景都至少有一色達 3:1；內圈白環貼著漸層，對漸層兩端也有 3.68:1 以上。
// 環畫在按鈕外 0–4px，Draggable 鍵盤聚焦時會離視窗邊 6px，吸邊那一側才不會被切掉。
export const FAB_FOCUS_RING_LIGHT = "#FFFFFF";
export const FAB_FOCUS_RING_DARK = "#083344";
const FAB_FOCUS_RING = `0 0 0 2px ${FAB_FOCUS_RING_LIGHT}, 0 0 0 4px ${FAB_FOCUS_RING_DARK}`;

// 亮色模式色板：白底 + 石板灰文字 + 青藍主色。
// primary 用 #0E7490：當文字在白底 5.36:1、白字在它上面也是 5.36:1，達 WCAG AA。
// 品牌色 #0891B2 在白底只有 3.68:1，不能當文字色，只放在 light 給圖示、漸層、邊框這類非文字用途。
// 狀態色同樣挑過，當文字在白底都 ≥ 5:1（數值見 Theme.test.js）。
export const LIGHT_PALETTE = {
  mode: THEME_LIGHT,
  primary: {
    main: BRAND_COLOR_STRONG,
    light: BRAND_COLOR,
    dark: "#155E75",
    contrastText: "#FFFFFF",
  },
  secondary: {
    main: "#0369A1",
    contrastText: "#FFFFFF",
  },
  info: { main: "#0369A1" },
  success: { main: "#15803D" },
  warning: { main: "#B45309" },
  error: { main: "#B91C1C" },
  background: {
    default: "#F7FAFC",
    paper: "#FFFFFF",
  },
  text: {
    primary: "#0F172A",
    secondary: "#475569",
  },
  divider: "#E2E8F0",
};

// 暗色模式色板：石板深藍基底（避免死黑），主色與狀態色都提亮，在 paper #1E293B 上 ≥ 5:1
// 各色的 dark 是實心按鈕滑過時、以及實心提示條（filled Alert）的底色，上面壓的是深色字：
// 所以 dark 不能太暗。主色原本用品牌色（深色字只有 3.65:1）、錯誤色用 MUI 自動算的暗紅（3.70:1），
// 都不到 AA 的 4.5:1，這裡明確指定較亮的顏色（主色 5.68:1、次要色 4.99:1、錯誤色 5.07:1）。
// info、success、warning 用 MUI 自動算的就夠（4.55、5.34、5.54）
export const DARK_PALETTE = {
  mode: THEME_DARK,
  primary: {
    main: "#22D3EE",
    light: "#67E8F9",
    dark: "#14B8D6",
    contrastText: "#083344",
  },
  secondary: {
    main: "#38BDF8",
    dark: "#0EA5E9",
    contrastText: "#082F49",
  },
  info: { main: "#38BDF8" },
  success: { main: "#4ADE80" },
  warning: { main: "#FBBF24" },
  error: { main: "#F87171", dark: "#EF4444" },
  background: {
    default: "#0F172A",
    paper: "#1E293B",
  },
  text: {
    primary: "#F1F5F9",
    secondary: "#94A3B8",
  },
  divider: "rgba(148, 163, 184, 0.16)",
};

// 佔滿整列寬度的元件（分頁、選單項目、清單、摺疊標題）外面常被 overflow 裁切，焦點環改畫在內側
const INSET_FOCUS_RING = { "&.Mui-focusVisible": { outlineOffset: -2 } };
const INSET_FOCUS_COMPONENTS = ["MuiTab", "MuiMenuItem", "MuiAccordionSummary"];

/**
 * 鍵盤焦點環。MUI ButtonBase 預設 outline:0，只剩很淡的 ripple，
 * 全域 :focus-visible 又會被它蓋掉，所以直接在 ButtonBase 的 Mui-focusVisible 狀態畫外框。
 * 所有以 ButtonBase 為底的元件（Button、IconButton、Fab、Switch、Tab、Chip…）都會套到。
 * MuiListItemButton 另有自己的覆寫，在 buildThemeOptions 裡直接併入 INSET_FOCUS_RING。
 * @param {object} palette 亮色或暗色色板
 */
const buildFocusRingOverrides = (palette) => {
  const insetOverrides = Object.fromEntries(
    INSET_FOCUS_COMPONENTS.map((name) => [
      name,
      { styleOverrides: { root: INSET_FOCUS_RING } },
    ])
  );
  return {
    MuiButtonBase: {
      styleOverrides: {
        root: {
          "&.Mui-focusVisible": {
            outline: `2px solid ${palette.primary.main}`,
            outlineOffset: 2,
          },
        },
      },
    },
    ...insetOverrides,
  };
};

/**
 * 基于色板生成完整 MUI 主题配置（含组件级样式覆写）
 * @param {object} palette 亮色或暗色色板
 * @param {number} htmlFontSize 根元素字号
 */
export const buildThemeOptions = (palette, htmlFontSize) => {
  const isDark = palette.mode === THEME_DARK;
  const headerBg = alpha(palette.background.paper, isDark ? 0.72 : 0.8);

  return {
    palette,
    shape: { borderRadius: 10 },
    typography: {
      htmlFontSize,
      fontFamily: BRAND_FONT_FAMILY,
      h5: { fontWeight: 700 },
      h6: { fontWeight: 600 },
      subtitle1: { fontWeight: 600 },
      subtitle2: { fontWeight: 600 },
      body1: { lineHeight: 1.6 },
      body2: { lineHeight: 1.6 },
      button: { textTransform: "none", fontWeight: 600 },
    },
    components: {
      ...buildFocusRingOverrides(palette),
      // 對話框按鈕列：和內文一樣留 24px 左右邊距、底部 16px，按鈕不會貼著邊框
      MuiDialogActions: {
        styleOverrides: {
          root: { padding: "8px 24px 16px" },
        },
      },
      // 按钮：去大写、无重阴影、200ms 平滑过渡
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: {
            borderRadius: 8,
            transition:
              "background-color .2s ease, box-shadow .2s ease, border-color .2s ease, color .2s ease",
          },
          containedPrimary: {
            "&:hover": {
              boxShadow: `0 4px 12px ${alpha(palette.primary.main, 0.35)}`,
            },
          },
        },
      },
      // 懸浮球：品牌漸層 + 柔和陰影。hover 稍微壓暗而不是提亮：提亮會讓白色圖示掉到 3:1 以下
      MuiFab: {
        styleOverrides: {
          primary: {
            backgroundImage: FAB_GRADIENT,
            color: "#FFFFFF",
            boxShadow: FAB_SHADOW,
            transition: "box-shadow .2s ease, filter .2s ease",
            "&:hover": {
              backgroundImage: FAB_GRADIENT,
              filter: "brightness(0.94)",
              boxShadow: `0 6px 20px ${alpha(BRAND_COLOR, 0.5)}`,
            },
            // 要寫在 &:hover 後面：兩者權重相同，滑鼠同時移上去時才不會被 hover 陰影蓋掉。
            // outline 改透明：平常看不到，Windows 高對比模式拿掉 box-shadow 時仍會畫出來
            "&.Mui-focusVisible": {
              outline: "2px solid transparent",
              outlineOffset: 2,
              boxShadow: `${FAB_FOCUS_RING}, ${FAB_SHADOW}`,
            },
          },
        },
      },
      // 输入框：8px 圆角、hover 描边主色化
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 8,
            "&:hover:not(.Mui-disabled):not(.Mui-focused) .MuiOutlinedInput-notchedOutline":
              {
                borderColor: palette.primary.main,
              },
          },
          notchedOutline: {
            transition: "border-color .2s ease",
          },
        },
      },
      // 卡片/面板：暗色模式去除默认叠加渐变，统一 12px 圆角
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: "none" },
          rounded: { borderRadius: 12 },
        },
      },
      // 设置页顶栏：毛玻璃 + 细分隔线（取代整条实心蓝）
      MuiAppBar: {
        styleOverrides: {
          colorPrimary: {
            backgroundColor: headerBg,
            color: palette.text.primary,
            backdropFilter: "saturate(180%) blur(12px)",
            WebkitBackdropFilter: "saturate(180%) blur(12px)",
            boxShadow: "none",
            borderBottom: `1px solid ${palette.divider}`,
          },
        },
      },
      // 侧边导航：圆角选中态 + 主色 tint 高亮 + 150ms 过渡
      MuiListItemButton: {
        styleOverrides: {
          root: {
            ...INSET_FOCUS_RING,
            borderRadius: 8,
            marginLeft: 8,
            marginRight: 8,
            marginTop: 2,
            marginBottom: 2,
            transition: "background-color .15s ease, color .15s ease",
            "&.Mui-selected": {
              backgroundColor: alpha(palette.primary.main, isDark ? 0.18 : 0.1),
              color: isDark ? palette.primary.light : palette.primary.dark,
              "& .MuiListItemIcon-root": {
                color: isDark ? palette.primary.light : palette.primary.dark,
              },
              "&:hover": {
                backgroundColor: alpha(
                  palette.primary.main,
                  isDark ? 0.24 : 0.16
                ),
              },
            },
          },
        },
      },
      MuiListItemIcon: {
        styleOverrides: {
          root: { minWidth: 40, color: palette.text.secondary },
        },
      },
      // 侧边栏抽屉：细分隔边
      MuiDrawer: {
        styleOverrides: {
          paper: {
            borderRight: `1px solid ${palette.divider}`,
          },
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: { borderRadius: 6, fontSize: 12 },
        },
      },
      MuiAlert: {
        styleOverrides: {
          root: { borderRadius: 10 },
        },
      },
    },
  };
};

/**
 * 基础全局样式：细滚动条、选取色、键盘焦点环、prefers-reduced-motion 尊重
 * @param {object} theme 当前 MUI 主题实例
 * @param {object} [fontFaces] 品牌字型的 @font-face（只在擴充功能頁有內容）
 */
export const buildBaseGlobalStyles = (theme, fontFaces = {}) => ({
  ...fontFaces,
  "*::-webkit-scrollbar": { width: 10, height: 10 },
  "*::-webkit-scrollbar-track": { background: "transparent" },
  "*::-webkit-scrollbar-thumb": {
    backgroundColor: alpha(
      theme.palette.mode === THEME_DARK ? "#94A3B8" : "#64748B",
      0.35
    ),
    borderRadius: 8,
    border: "2px solid transparent",
    backgroundClip: "content-box",
  },
  "*::-webkit-scrollbar-thumb:hover": {
    backgroundColor: alpha(
      theme.palette.mode === THEME_DARK ? "#94A3B8" : "#64748B",
      0.55
    ),
  },
  "::selection": {
    backgroundColor: alpha(theme.palette.primary.main, 0.25),
  },
  ":focus-visible": {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: 2,
  },
  "@media (prefers-reduced-motion: reduce)": {
    "*, *::before, *::after": {
      animationDuration: ".01ms !important",
      transitionDuration: ".01ms !important",
      scrollBehavior: "auto !important",
    },
  },
});

/**
 * MUI 主题包装器 React 组件
 * 用于监听系统及用户配置的暗黑模式，并全局提供 Material-UI 主题上下文和基础全局样式
 * @param {object} props { children, options, styles }
 */
export default function Theme({ children, options = {}, styles = {} }) {
  // 获取当前用户设置的深色模式：'light', 'dark' 或是 'auto'
  const { darkMode } = useDarkMode();
  // 保存系统级别的暗黑模式状态，默认为浅色 (light)
  const [systemMode, setSystemMode] = useState(THEME_LIGHT);

  // 监听浏览器系统级的 prefers-color-scheme 暗黑/浅色模式变化，并自动同步状态
  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      return;
    }
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => {
      setSystemMode(mediaQuery.matches ? THEME_DARK : THEME_LIGHT);
    };
    handleChange(); // 设置初始系统色彩模式
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  // 根据用户全局 darkMode 设定和当前的系统色彩模式，动态计算出最终的 MUI 主题配置
  const theme = useMemo(() => {
    let htmlFontSize = 16;
    try {
      // 动态获取当前网页根元素的 font-size（应对用户在浏览器里调大了默认字号的场景，使 rem 布局更自然对齐）
      const s = window.getComputedStyle(document.documentElement).fontSize;
      htmlFontSize = parseInt(s.replace("px", ""));
    } catch (err) {
      // 容错：若解析失败则回退默认的 16px
    }

    // 判断当前最终是否应该呈现暗黑模式
    const isDarkMode =
      darkMode === "dark" || (darkMode === "auto" && systemMode === THEME_DARK);

    return createTheme({
      ...buildThemeOptions(
        isDarkMode ? DARK_PALETTE : LIGHT_PALETTE,
        htmlFontSize
      ),
      ...options,
    });
  }, [darkMode, options, systemMode]);

  // 品牌字型只在擴充功能頁載入；頁面協定在生命週期內不會變
  const fontFaces = useMemo(() => buildBrandFontFaces(getPageProtocol()), []);

  // 基础全局样式随主题（亮/暗）联动
  const baseGlobalStyles = useMemo(
    () => buildBaseGlobalStyles(theme, fontFaces),
    [theme, fontFaces]
  );

  return (
    <ThemeProvider theme={theme}>
      {/* CssBaseline 提供 Material UI 精简统一的基础样式重置；
          enableColorScheme 讓 Popup 與設定頁的原生捲軸、下拉選單、日期欄位跟著深淺色走。
          網頁裡的面板都掛在 Shadow DOM，html 選擇器碰不到網頁本身。 */}
      <CssBaseline enableColorScheme />
      {/* 品牌基础全局样式：字型 / 滚动条 / 选取色 / 焦点环 / 减少动态偏好 */}
      <GlobalStyles styles={baseGlobalStyles} />
      {/* 允许传入全局样式 Styles */}
      <GlobalStyles styles={styles} />
      {children}
    </ThemeProvider>
  );
}
