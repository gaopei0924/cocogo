import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { TranBoxHeader } from "./TranBox";
import { sendBgMsg } from "../../libs/msg.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/Setting", () => ({
  SettingProvider: ({ children }) => children,
}));

jest.mock("../../hooks/Theme", () => ({
  __esModule: true,
  default: ({ children }) => children,
}));

jest.mock("./DraggableResizable", () => {
  const React = require("react");

  return {
    __esModule: true,
    default: ({ header, children }) =>
      React.createElement("div", null, header, children),
  };
});

jest.mock("./TranForm.js", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

jest.mock("../../hooks/ColorMode", () => ({
  useDarkMode: () => ({ darkMode: "light", toggleDarkMode: jest.fn() }),
}));

jest.mock("../../libs/msg.js", () => ({
  sendBgMsg: jest.fn(),
}));

jest.mock("../../libs/client.js", () => ({
  isExt: true,
}));

jest.mock("../../libs/utils", () => ({
  isValidWord: () => false,
}));

jest.mock("../../components/Logo", () => {
  const React = require("react");

  return {
    __esModule: true,
    default: ({ alt }) =>
      React.createElement("span", { "data-testid": "logo", "data-alt": alt }),
  };
});

// 與 hooks/Theme.js 相同的主色組合：success.light 由 MUI 算出 rgb() 字串，
// 舊寫法 `success.light + "20"` 在這個主題下會變成無效 CSS。
const theme = createTheme({
  palette: {
    primary: { main: "#0E7490" },
    success: { main: "#22C55E" },
    text: { primary: "#0F172A", secondary: "#475569" },
  },
});

/**
 * 渲染劃詞翻譯框標頭，回傳容器與各個 setter 的 mock。
 *
 * @param {Object} [props] 覆寫預設狀態。
 * @returns {{container: HTMLElement, root: Object, setters: Object}} 渲染結果。
 */
function renderHeader(props = {}) {
  const setters = {
    setShowBox: jest.fn(),
    setSimpleStyle: jest.fn(),
    setHideClickAway: jest.fn(),
    setFollowSelection: jest.fn(),
  };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <ThemeProvider theme={theme}>
        <TranBoxHeader
          simpleStyle={false}
          hideClickAway={false}
          followSelection={false}
          {...setters}
          {...props}
        />
      </ThemeProvider>
    );
  });

  return { container, root, setters };
}

/**
 * 依 aria-label 取得按鈕。
 *
 * @param {HTMLElement} container 渲染容器。
 * @param {string} label aria-label（測試中即 i18n key）。
 * @returns {HTMLButtonElement|null} 對應按鈕。
 */
const getButton = (container, label) =>
  container.querySelector(`button[aria-label="${label}"]`);

/**
 * 取得 emotion 目前注入的所有樣式文字。emotion 可能用 insertRule 寫入，
 * 這時 <style> 的 textContent 是空的，所以兩種來源都讀。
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
 * 把 hex 色碼轉成 jsdom 計算樣式使用的 rgb() 字串。
 *
 * @param {string} hex 例如 #0E7490。
 * @returns {string} 例如 rgb(14, 116, 144)。
 */
const hexToRgb = (hex) => {
  const value = parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
};

describe("TranBoxHeader", () => {
  let rendered;

  afterEach(() => {
    act(() => {
      rendered?.root.unmount();
    });
    rendered = null;
    document.body.innerHTML = "";
    sendBgMsg.mockReset();
  });

  test("標頭不再顯示版本號", () => {
    rendered = renderHeader();

    expect(rendered.container.textContent).not.toMatch(/v\d+\.\d+/);
    if (process.env.REACT_APP_VERSION) {
      expect(rendered.container.textContent).not.toContain(
        process.env.REACT_APP_VERSION
      );
    }
  });

  test("每顆按鈕都有可讀名稱", () => {
    rendered = renderHeader();
    const buttons = Array.from(rendered.container.querySelectorAll("button"));

    expect(buttons.length).toBe(6);
    buttons.forEach((button) => {
      expect(button.getAttribute("aria-label")).toBeTruthy();
    });
  });

  test.each([
    // hideClickAway=false 代表點外面不會關閉，也就是「已鎖定」
    [false, "true"],
    [true, "false"],
  ])(
    "hideClickAway=%s 時鎖定鈕的 aria-pressed 為 %s",
    (hideClickAway, pressed) => {
      rendered = renderHeader({ hideClickAway });

      expect(
        getButton(rendered.container, "tranbox_lock").getAttribute(
          "aria-pressed"
        )
      ).toBe(pressed);
    }
  );

  test.each([
    // followSelection=false 代表翻譯框停在原地，也就是「已釘住」
    [false, "true"],
    [true, "false"],
  ])(
    "followSelection=%s 時釘選鈕的 aria-pressed 為 %s",
    (followSelection, pressed) => {
      rendered = renderHeader({ followSelection });

      expect(
        getButton(rendered.container, "tranbox_pin").getAttribute(
          "aria-pressed"
        )
      ).toBe(pressed);
    }
  );

  test.each([
    [true, "true"],
    [false, "false"],
  ])("simpleStyle=%s 時精簡鈕的 aria-pressed 為 %s", (simpleStyle, pressed) => {
    rendered = renderHeader({ simpleStyle });

    expect(
      getButton(rendered.container, "tranbox_compact").getAttribute(
        "aria-pressed"
      )
    ).toBe(pressed);
  });

  test("點擊切換鈕會反轉對應狀態", () => {
    rendered = renderHeader();
    const { container, setters } = rendered;

    act(() => {
      getButton(container, "tranbox_lock").click();
      getButton(container, "tranbox_pin").click();
      getButton(container, "tranbox_compact").click();
    });

    const [lockUpdater] = setters.setHideClickAway.mock.calls[0];
    const [pinUpdater] = setters.setFollowSelection.mock.calls[0];
    const [compactUpdater] = setters.setSimpleStyle.mock.calls[0];
    expect(lockUpdater(false)).toBe(true);
    expect(pinUpdater(false)).toBe(true);
    expect(compactUpdater(true)).toBe(false);
  });

  test("關閉鈕與獨立視窗鈕維持原本行為", () => {
    rendered = renderHeader();
    const { container, setters } = rendered;

    act(() => {
      getButton(container, "open_separate_window").click();
      getButton(container, "close").click();
    });

    expect(sendBgMsg).toHaveBeenCalledTimes(1);
    expect(setters.setShowBox).toHaveBeenCalledWith(false);
  });

  test("只有啟用中的切換鈕才用主色，未啟用維持次要文字色", () => {
    rendered = renderHeader({
      hideClickAway: false,
      followSelection: true,
      simpleStyle: false,
    });
    const { container } = rendered;

    expect(
      window.getComputedStyle(getButton(container, "tranbox_lock")).color
    ).toBe(hexToRgb("#0E7490"));
    expect(
      window.getComputedStyle(getButton(container, "tranbox_pin")).color
    ).toBe(hexToRgb("#475569"));
    expect(
      window.getComputedStyle(getButton(container, "tranbox_compact")).color
    ).toBe(hexToRgb("#475569"));
  });

  test("hover 底色都是有效的 CSS 顏色，不再字串拼接透明度", () => {
    rendered = renderHeader();
    const css = getInjectedCss();

    expect(css).toContain(":hover");
    // 例如 "rgb(78, 208, 126)20" 這種拼接結果，瀏覽器會整條丟掉
    expect(css).not.toMatch(/rgba?\([^)]*\)[0-9a-fA-F]{2}/);
  });

  test("Logo 不可點，因此沒有 hover 效果", () => {
    rendered = renderHeader();
    const logoWrapper =
      rendered.container.querySelector('[data-testid="logo"]').parentElement;
    const css = getInjectedCss();

    Array.from(logoWrapper.classList).forEach((className) => {
      expect(css).not.toContain(`.${className}:hover`);
    });
  });

  test("Logo 旁邊已經寫出品牌名，圖片設為裝飾，螢幕閱讀器不會念兩次", () => {
    rendered = renderHeader();
    const logo = rendered.container.querySelector('[data-testid="logo"]');

    expect(logo.getAttribute("data-alt")).toBe("");
  });
});
