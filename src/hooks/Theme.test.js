import crypto from "crypto";
import fs from "fs";
import path from "path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import Button from "@mui/material/Button";
import Fab from "@mui/material/Fab";
import { createTheme, getContrastRatio } from "@mui/material/styles";
import ThemeProvider, {
  BRAND_FONT_FAMILY,
  BRAND_FONT_FILE,
  DARK_PALETTE,
  FAB_FOCUS_RING_DARK,
  FAB_FOCUS_RING_LIGHT,
  LIGHT_PALETTE,
  buildBrandFontFaces,
  buildThemeOptions,
} from "./Theme";
import { BRAND_COLOR, BRAND_COLOR_STRONG } from "../config/brand";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 只測主題本身，不牽動設定儲存（webextension-polyfill 在 jsdom 無法載入）
jest.mock("./ColorMode", () => ({
  useDarkMode: () => ({ darkMode: "light", toggleDarkMode: jest.fn() }),
}));

// WCAG AA：一般文字 4.5:1；非文字元件（焦點環、圖示）3:1
const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;
const STATUS_COLORS = [
  "primary",
  "secondary",
  "info",
  "success",
  "warning",
  "error",
];

describe("亮色色板對比", () => {
  test("primary 文字色改用 BRAND_COLOR_STRONG，品牌主色退為 light", () => {
    expect(LIGHT_PALETTE.primary.main).toBe(BRAND_COLOR_STRONG);
    expect(LIGHT_PALETTE.primary.light).toBe(BRAND_COLOR);
  });

  test.each(STATUS_COLORS)("%s.main 當文字在白底與頁面底色都達 AA", (key) => {
    const { main } = LIGHT_PALETTE[key];
    expect(getContrastRatio(main, LIGHT_PALETTE.background.paper)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(getContrastRatio(main, LIGHT_PALETTE.background.default)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  test("contained 按鈕的白字在 primary 底達 AA", () => {
    const { main, contrastText } = LIGHT_PALETTE.primary;
    expect(getContrastRatio(contrastText, main)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("暗色色板對比", () => {
  test.each(STATUS_COLORS)("%s.main 當文字在 paper 與 default 底都達 AA", (key) => {
    const { main } = DARK_PALETTE[key];
    expect(getContrastRatio(main, DARK_PALETTE.background.paper)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(getContrastRatio(main, DARK_PALETTE.background.default)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  test("primary 上的 contrastText 達 AA", () => {
    const { main, contrastText } = DARK_PALETTE.primary;
    expect(getContrastRatio(contrastText, main)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("鍵盤焦點環", () => {
  test.each([
    ["亮色", LIGHT_PALETTE],
    ["暗色", DARK_PALETTE],
  ])("%s主題的 MuiButtonBase 在 Mui-focusVisible 時畫出主色外框", (_, palette) => {
    const theme = createTheme(buildThemeOptions(palette, 16));
    const root = theme.components.MuiButtonBase.styleOverrides.root;
    expect(root["&.Mui-focusVisible"]).toEqual(
      expect.objectContaining({
        outline: `2px solid ${palette.primary.main}`,
        outlineOffset: 2,
      })
    );
    // 焦點環屬於非文字元件，對背景需 3:1
    expect(
      getContrastRatio(palette.primary.main, palette.background.paper)
    ).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  test.each(["MuiTab", "MuiMenuItem", "MuiListItemButton", "MuiAccordionSummary"])(
    "%s 佔滿整列，焦點環改畫在內側以免被 overflow 裁掉",
    (name) => {
      const theme = createTheme(buildThemeOptions(LIGHT_PALETTE, 16));
      const root = theme.components[name].styleOverrides.root;
      expect(root["&.Mui-focusVisible"]).toEqual({ outlineOffset: -2 });
    }
  );

  test("實際渲染：鍵盤聚焦的按鈕會套上外框，不被 ButtonBase 的 outline:0 蓋掉", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <ThemeProvider>
          <Button>focus me</Button>
        </ThemeProvider>
      );
    });

    const button = container.querySelector("button");
    act(() => {
      button.focus();
    });

    expect(button.classList.contains("Mui-focusVisible")).toBe(true);
    const style = window.getComputedStyle(button);
    expect(style.outlineStyle || style.outline).toMatch(/solid/);
    expect(style.outlineColor || style.outline).toMatch(
      /rgb\(14, 116, 144\)|#0e7490/i
    );

    act(() => root.unmount());
    container.remove();
  });
});

describe("懸浮球", () => {
  const fab = createTheme(buildThemeOptions(LIGHT_PALETTE, 16)).components
    .MuiFab.styleOverrides.primary;

  test("漸層改為品牌色 #0891B2 → #0E7490", () => {
    expect(fab.backgroundImage).toBe(
      `linear-gradient(135deg, ${BRAND_COLOR} 0%, ${BRAND_COLOR_STRONG} 100%)`
    );
  });

  test("白色圖示在漸層兩端都達非文字 3:1", () => {
    expect(getContrastRatio("#FFFFFF", BRAND_COLOR)).toBeGreaterThanOrEqual(AA_NON_TEXT);
    expect(getContrastRatio("#FFFFFF", BRAND_COLOR_STRONG)).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  test("hover 不再提亮（提亮會讓白色圖示對比下降）", () => {
    expect(fab["&:hover"].filter).not.toMatch(/brightness\(1\.\d+\)/);
  });
});

describe("懸浮球的鍵盤焦點環", () => {
  const fabOf = (palette) =>
    createTheme(buildThemeOptions(palette, 16)).components.MuiFab.styleOverrides
      .primary;
  // 懸浮球疊在任意網頁上：白底、GitHub 淺灰、石板深藍、GitHub dimmed、#333、中灰、純黑，以及品牌色本身
  const HOST_BACKGROUNDS = [
    "#FFFFFF",
    "#F6F8FA",
    "#1E293B",
    "#22272E",
    "#333333",
    "#777777",
    "#999999",
    "#000000",
    BRAND_COLOR,
  ];

  test.each([
    ["亮色", LIGHT_PALETTE],
    ["暗色", DARK_PALETTE],
  ])("%s主題都用同一組白＋深青雙色環，不跟著色板走", (_, palette) => {
    const focus = fabOf(palette)["&.Mui-focusVisible"];
    expect(focus.boxShadow).toMatch(
      new RegExp(
        `^0 0 0 2px ${FAB_FOCUS_RING_LIGHT}, 0 0 0 4px ${FAB_FOCUS_RING_DARK}`
      )
    );
    // 透明 outline 留給 Windows 高對比模式（強制色彩會拿掉 box-shadow，但會把 outline 畫出來）
    expect(focus.outline).toBe("2px solid transparent");
  });

  test("兩色彼此 ≥ 9:1（WCAG C40 雙色焦點環），任何背景都至少一色達 3:1", () => {
    expect(
      getContrastRatio(FAB_FOCUS_RING_LIGHT, FAB_FOCUS_RING_DARK)
    ).toBeGreaterThanOrEqual(9);
    HOST_BACKGROUNDS.forEach((bg) => {
      const best = Math.max(
        getContrastRatio(bg, FAB_FOCUS_RING_LIGHT),
        getContrastRatio(bg, FAB_FOCUS_RING_DARK)
      );
      expect([bg, best >= AA_NON_TEXT]).toEqual([bg, true]);
    });
  });

  test("內圈白環貼著漸層，對漸層兩端都達 3:1", () => {
    expect(getContrastRatio(FAB_FOCUS_RING_LIGHT, BRAND_COLOR)).toBeGreaterThanOrEqual(AA_NON_TEXT);
    expect(getContrastRatio(FAB_FOCUS_RING_LIGHT, BRAND_COLOR_STRONG)).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  test("焦點樣式寫在 hover 後面，滑鼠同時移上去也不會被 hover 陰影蓋掉", () => {
    const keys = Object.keys(fabOf(LIGHT_PALETTE));
    expect(keys.indexOf("&.Mui-focusVisible")).toBeGreaterThan(
      keys.indexOf("&:hover")
    );
  });

  test("實際渲染：鍵盤聚焦的懸浮球套上雙色環", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <ThemeProvider>
          <Fab color="primary" aria-label="fab">
            x
          </Fab>
        </ThemeProvider>
      );
    });

    const fabButton = container.querySelector("button");
    act(() => {
      fabButton.focus();
    });

    expect(fabButton.classList.contains("Mui-focusVisible")).toBe(true);
    // 樣式表會去掉逗號後的空白，比對前統一拿掉
    const noSpaceAfterComma = (v) => v.replace(/,\s*/g, ",");
    expect(
      noSpaceAfterComma(window.getComputedStyle(fabButton).boxShadow)
    ).toContain(
      `0 0 0 2px ${FAB_FOCUS_RING_LIGHT},0 0 0 4px ${FAB_FOCUS_RING_DARK}`
    );

    act(() => root.unmount());
    container.remove();
  });
});

describe("品牌字型 Inter", () => {
  test("字型堆疊：Inter 在前，繁中字型在通用字族之前，拿掉不含中文的 Roboto/Arial", () => {
    const fonts = BRAND_FONT_FAMILY.split(",");
    expect(fonts[0]).toBe("Inter");
    expect(fonts).toEqual(
      expect.arrayContaining(['"PingFang TC"', '"Noto Sans TC"', '"Microsoft JhengHei"'])
    );
    expect(fonts[fonts.length - 1]).toBe("sans-serif");
    expect(fonts).not.toContain("Roboto");
    expect(fonts).not.toContain("Arial");
  });

  test.each(["chrome-extension:", "moz-extension:", "safari-web-extension:"])(
    "擴充功能頁 (%s) 宣告打包的 Inter @font-face",
    (protocol) => {
      const styles = buildBrandFontFaces(protocol);
      expect(styles["@font-face"]).toEqual(
        expect.objectContaining({
          fontFamily: "Inter",
          fontDisplay: "swap",
          fontWeight: "400 700",
        })
      );
      expect(styles["@font-face"].src).toContain(`/${BRAND_FONT_FILE}`);
      expect(styles["@font-face"].src).toContain('format("woff2")');
      // 不能指向任何遠端字型 CDN
      expect(styles["@font-face"].src).not.toMatch(/https?:/);
    }
  );

  test.each(["https:", "http:", "file:", undefined])(
    "一般網頁 (%s) 不宣告 @font-face，避免向宿主網站發出字型請求",
    (protocol) => {
      expect(buildBrandFontFaces(protocol)).toEqual({});
    }
  );

  test("字型檔與 OFL 授權一起打包在 public/", () => {
    const publicDir = path.resolve(__dirname, "../../public");
    const fontPath = path.join(publicDir, BRAND_FONT_FILE);
    expect(fs.existsSync(fontPath)).toBe(true);
    // woff2 檔頭魔術字 "wOF2"
    expect(fs.readFileSync(fontPath).subarray(0, 4).toString("latin1")).toBe("wOF2");
    const license = fs.readFileSync(
      path.join(path.dirname(fontPath), "Inter-OFL.txt"),
      "utf8"
    );
    expect(license).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/);
    expect(license).toMatch(/The Inter Project Authors/);
  });
});

describe("Inter 子集的來源可追溯、可重建", () => {
  const repoRoot = path.resolve(__dirname, "../..");
  const fontPath = path.join(repoRoot, "public", BRAND_FONT_FILE);
  const scriptPath = path.join(
    repoRoot,
    "src/scripts/fonts/make_inter_subset.py"
  );
  const sha256 = (file) =>
    crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const pinned = (script, name) =>
    script.match(new RegExp(`^${name} = "([0-9a-f]{64})"$`, "m"))?.[1];

  test("重建腳本放在 repo 裡，記下來源與產物的 SHA-256", () => {
    expect(fs.existsSync(scriptPath)).toBe(true);
    const script = fs.readFileSync(scriptPath, "utf8");
    expect(pinned(script, "SOURCE_SHA256")).toEqual(expect.any(String));
    // 打包的字型必須就是腳本記錄的那份產物；換字型卻沒更新腳本時這裡會失敗
    expect(pinned(script, "OUTPUT_SHA256")).toBe(sha256(fontPath));
    // 子集範圍要跟 @font-face 的 unicode-range 一致
    expect(script).toContain("U+0000-00FF");
    expect(script).toContain("U+FFFD");
  });

  test("第三方授權清單列出 Inter（SIL OFL 1.1）與來源", () => {
    const notices = fs.readFileSync(
      path.join(repoRoot, "public/THIRD-PARTY-LICENSES.txt"),
      "utf8"
    );
    const script = fs.readFileSync(scriptPath, "utf8");
    expect(notices).toContain(BRAND_FONT_FILE);
    expect(notices).toMatch(/SIL Open Font License, Version 1\.1/);
    expect(notices).toContain("The Inter Project Authors");
    expect(notices).toContain("https://github.com/rsms/inter");
    expect(notices).toContain("src/scripts/fonts/make_inter_subset.py");
    expect(notices).toContain(pinned(script, "SOURCE_SHA256"));
  });
});
