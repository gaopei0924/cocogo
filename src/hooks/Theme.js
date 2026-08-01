import { useEffect, useMemo, useState } from "react";
import { ThemeProvider, createTheme, alpha } from "@mui/material/styles";
import { CssBaseline, GlobalStyles } from "@mui/material";
import { useDarkMode } from "./ColorMode";
import { THEME_DARK, THEME_LIGHT } from "../config";

// --- 设计令牌 (Design Tokens)：全套品牌视觉系统 ---
// 风格：Flat / 极简，青蓝主色，柔和阴影，10px 圆角，150-250ms 微交互
const BRAND_FONT_FAMILY = [
  "Inter",
  "-apple-system",
  "BlinkMacSystemFont",
  '"Segoe UI"',
  "Roboto",
  '"Noto Sans TC"',
  '"PingFang TC"',
  '"Microsoft JhengHei"',
  '"Helvetica Neue"',
  "Arial",
  "sans-serif",
].join(",");

// 亮色模式色板：白底 + 石板灰文字 + 青蓝主色（对比度 ≥ 4.5:1）
const LIGHT_PALETTE = {
  mode: THEME_LIGHT,
  primary: {
    main: "#0891B2",
    light: "#22D3EE",
    dark: "#0E7490",
    contrastText: "#FFFFFF",
  },
  secondary: {
    main: "#0EA5E9",
    contrastText: "#FFFFFF",
  },
  success: { main: "#22C55E" },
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

// 暗色模式色板：石板深蓝基底（避免死黑），提亮主色保证对比
const DARK_PALETTE = {
  mode: THEME_DARK,
  primary: {
    main: "#22D3EE",
    light: "#67E8F9",
    dark: "#0891B2",
    contrastText: "#083344",
  },
  secondary: {
    main: "#38BDF8",
    contrastText: "#082F49",
  },
  success: { main: "#4ADE80" },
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

/**
 * 基于色板生成完整 MUI 主题配置（含组件级样式覆写）
 * @param {object} palette 亮色或暗色色板
 * @param {number} htmlFontSize 根元素字号
 */
const buildThemeOptions = (palette, htmlFontSize) => {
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
      // 悬浮球：品牌渐层 + 柔和阴影，hover 仅提升阴影（不位移布局）
      MuiFab: {
        styleOverrides: {
          primary: {
            backgroundImage: "linear-gradient(135deg, #06B6D4 0%, #0284C7 100%)",
            color: "#FFFFFF",
            boxShadow: `0 4px 14px ${alpha("#0891B2", 0.4)}`,
            transition: "box-shadow .2s ease, filter .2s ease",
            "&:hover": {
              backgroundImage:
                "linear-gradient(135deg, #06B6D4 0%, #0284C7 100%)",
              filter: "brightness(1.08)",
              boxShadow: `0 6px 20px ${alpha("#0891B2", 0.5)}`,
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
 */
const buildBaseGlobalStyles = (theme) => ({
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

  // 基础全局样式随主题（亮/暗）联动
  const baseGlobalStyles = useMemo(() => buildBaseGlobalStyles(theme), [theme]);

  return (
    <ThemeProvider theme={theme}>
      {/* CssBaseline 提供 Material UI 精简统一的基础样式重置 */}
      <CssBaseline />
      {/* 品牌基础全局样式：滚动条 / 选取色 / 焦点环 / 减少动态偏好 */}
      <GlobalStyles styles={baseGlobalStyles} />
      {/* 允许传入全局样式 Styles */}
      <GlobalStyles styles={styles} />
      {children}
    </ThemeProvider>
  );
}
