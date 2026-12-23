import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import TranBox, { TranBoxHeader } from "./TranBox";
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

  // 和真正的元件一樣，把其餘 props（role、aria-label、事件）放到外框上
  return {
    __esModule: true,
    default: ({
      header,
      children,
      position,
      size,
      setSize,
      setPosition,
      maxHeight,
      onResizeHeight,
      autoHeight,
      ...props
    }) => React.createElement("div", props, header, children),
  };
});

// 記下翻譯框交給原文表單的 props（要不要搶鍵盤焦點由它決定）
const mockTranFormProps = [];
jest.mock("./TranForm.js", () => ({
  __esModule: true,
  default: (props) => {
    mockTranFormProps.push(props);
    return null;
  },
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

const mockToggleDarkMode = jest.fn();
jest.mock("../../hooks/ColorMode", () => ({
  useDarkMode: () => ({
    darkMode: "light",
    toggleDarkMode: mockToggleDarkMode,
  }),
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
 * 在測試主題下渲染元件。
 *
 * @param {React.ReactNode} ui 要渲染的元件。
 * @returns {{container: HTMLElement, root: Object}} 渲染結果。
 */
function mountWithTheme(ui) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(<ThemeProvider theme={theme}>{ui}</ThemeProvider>);
  });

  return { container, root };
}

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
  const { container, root } = mountWithTheme(
    <TranBoxHeader
      simpleStyle={false}
      hideClickAway={false}
      followSelection={false}
      {...setters}
      {...props}
    />
  );

  return { container, root, setters };
}

/**
 * 渲染整個劃詞翻譯框（外框、標頭與內容）。
 *
 * @param {Object} [props] 覆寫預設狀態。
 * @returns {{container: HTMLElement, root: Object}} 渲染結果。
 */
function renderTranBox(props = {}) {
  return mountWithTheme(
    <TranBox
      showBox
      text="hello"
      setText={jest.fn()}
      boxPosition={{ x: 0, y: 0 }}
      boxSize={{ w: 600, h: 400 }}
      setBoxSize={jest.fn()}
      setBoxPosition={jest.fn()}
      tranboxSetting={{ apiSlugs: [], autoHeight: false }}
      setShowBox={jest.fn()}
      simpleStyle={false}
      setSimpleStyle={jest.fn()}
      hideClickAway={false}
      setHideClickAway={jest.fn()}
      followSelection={false}
      setFollowSelection={jest.fn()}
      {...props}
    />
  );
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

  // 算位置用的是 36px（libs/tranboxPosition.js）；網頁沒有設 border-box 時內距會把它撐成 45px，框就超出視窗
  test("標題列的高度不受網頁的 box-sizing 影響", () => {
    rendered = renderHeader();

    expect(
      getComputedStyle(rendered.container.firstElementChild)
    ).toMatchObject({ height: "36px", boxSizing: "border-box" });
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

  // 框開在字的下面時，標題列的按鈕剛好疊在翻譯按鈕原本的位置
  describe("在翻譯按鈕上連點兩下的第二下", () => {
    const press = (button, detail) =>
      act(() => {
        button.dispatchEvent(
          new MouseEvent("click", { bubbles: true, detail })
        );
      });

    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    // 框本來就開著、換查下一個字時，標題列早就在畫面上了：看的是上一次擺框的時間
    test("框剛擺好就落在標題列上：不關框、不改設定、不開獨立視窗", () => {
      jest.setSystemTime(100000);
      rendered = renderHeader({ openedAt: 100000 });
      const { container, setters } = rendered;

      jest.advanceTimersByTime(150);
      container.querySelectorAll("button").forEach((button) => {
        press(button, 2);
      });

      Object.values(setters).forEach((setter) => {
        expect(setter).not.toHaveBeenCalled();
      });
      expect(mockToggleDarkMode).not.toHaveBeenCalled();
      expect(sendBgMsg).not.toHaveBeenCalled();
    });

    test("單擊、鍵盤（detail 是 0）馬上就能用；過一會兒之後連點也照常", () => {
      rendered = renderHeader({ openedAt: Date.now() });
      const { container, setters } = rendered;

      press(getButton(container, "tranbox_lock"), 1);
      press(getButton(container, "tranbox_pin"), 0);
      expect(setters.setHideClickAway).toHaveBeenCalledTimes(1);
      expect(setters.setFollowSelection).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(1000);
      press(getButton(container, "tranbox_compact"), 1);
      press(getButton(container, "tranbox_compact"), 2);
      expect(setters.setSimpleStyle).toHaveBeenCalledTimes(2);
    });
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
    const logoWrapper = rendered.container.querySelector(
      '[data-testid="logo"]'
    ).parentElement;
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

describe("TranBox 的對話框語意", () => {
  let rendered;

  afterEach(() => {
    act(() => {
      rendered?.root.unmount();
    });
    rendered = null;
    document.body.innerHTML = "";
  });

  const getDialog = () => rendered.container.querySelector('[role="dialog"]');

  test("翻譯框是具名的對話框，標頭按鈕都在裡面", () => {
    rendered = renderTranBox();
    const dialog = getDialog();

    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("aria-label")).toBe("tranbox_dialog_label");
    expect(dialog.contains(getButton(rendered.container, "close"))).toBe(true);
    // 頁面照樣可以操作，不是強制回應的對話框
    expect(dialog.hasAttribute("aria-modal")).toBe(false);
  });

  test("框裡的按鍵不傳到網頁（避免觸發網頁自己的快速鍵）", () => {
    rendered = renderTranBox();
    const dialog = getDialog();
    const pageKeyHandler = jest.fn();
    document.addEventListener("keydown", pageKeyHandler);
    document.addEventListener("keyup", pageKeyHandler);

    const inner = getButton(rendered.container, "close");
    act(() => {
      inner.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", bubbles: true })
      );
      inner.dispatchEvent(
        new KeyboardEvent("keyup", { key: "k", bubbles: true })
      );
    });

    expect(dialog.contains(inner)).toBe(true);
    expect(pageKeyHandler).not.toHaveBeenCalled();
    document.removeEventListener("keydown", pageKeyHandler);
    document.removeEventListener("keyup", pageKeyHandler);
  });

  test("Esc 照常傳到 document：按 Esc 關閉翻譯框靠它", () => {
    rendered = renderTranBox();
    const pageKeyHandler = jest.fn();
    document.addEventListener("keydown", pageKeyHandler);

    act(() => {
      getButton(rendered.container, "close").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });

    expect(pageKeyHandler).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", pageKeyHandler);
  });

  test("capture 階段的監聽（Cocogo 自己的快速鍵）仍收得到框裡的按鍵", () => {
    rendered = renderTranBox();
    const captureHandler = jest.fn();
    window.addEventListener("keydown", captureHandler, true);

    act(() => {
      getButton(rendered.container, "close").dispatchEvent(
        new KeyboardEvent("keydown", { key: "i", altKey: true, bubbles: true })
      );
    });

    expect(captureHandler).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", captureHandler, true);
  });

  test("翻譯框關著時不留下對話框", () => {
    rendered = renderTranBox({ showBox: false });

    expect(getDialog()).toBeNull();
  });

  test("DraggableResizable 把 role 與 aria-label 放在最外框", () => {
    const { default: ActualDraggableResizable } = jest.requireActual(
      "./DraggableResizable"
    );
    rendered = mountWithTheme(
      <ActualDraggableResizable
        role="dialog"
        aria-label="tranbox_dialog_label"
        header={<span>header</span>}
        setSize={jest.fn()}
        setPosition={jest.fn()}
      >
        body
      </ActualDraggableResizable>
    );
    const frame = rendered.container.querySelector(".KT-draggable");

    expect(getDialog()).toBe(frame);
    expect(frame.getAttribute("aria-label")).toBe("tranbox_dialog_label");
  });
});

// 焦點在框裡時按鍵不會傳到網頁，所以網頁上的翻譯框預設不搶焦點（Kobo 的方向鍵翻頁才不會失效）；
// 只有 hooks/useSelectionController.js 判斷是從鍵盤開的（boxAutoFocus）才把焦點移進去
describe("TranBox 的鍵盤焦點", () => {
  const lastTranFormProps = () =>
    mockTranFormProps[mockTranFormProps.length - 1];

  beforeEach(() => {
    mockTranFormProps.length = 0;
    document.body.innerHTML = "";
  });

  test("用滑鼠選字開的框（沒有指定 autoFocus）：原文欄位不搶焦點", () => {
    const { root } = renderTranBox();

    expect(lastTranFormProps().autoFocus).toBe(false);

    act(() => root.unmount());
  });

  test("從鍵盤開的框（autoFocus）：原文欄位取得焦點", () => {
    const { root } = renderTranBox({ autoFocus: true });

    expect(lastTranFormProps().autoFocus).toBe(true);

    act(() => root.unmount());
  });
});

// 框為了避開選取的字而暫時縮矮時（hooks/useTranBoxState.js 的 shownBox.tight），
// 上方的選單與原文欄位佔掉大半，字典的解釋要捲動才看得到：先用精簡模式打開
describe("TranBox 縮矮時自動用精簡模式", () => {
  const lastTranFormProps = () =>
    mockTranFormProps[mockTranFormProps.length - 1];
  const pressed = (container) =>
    getButton(container, "tranbox_compact").getAttribute("aria-pressed");

  beforeEach(() => {
    mockTranFormProps.length = 0;
    document.body.innerHTML = "";
  });

  test("矮框用精簡模式，標題列的按鈕也看得出來；放得下時照一般模式", () => {
    const short = renderTranBox({ boxTight: true });
    expect(lastTranFormProps()).toMatchObject({
      simpleStyle: true,
      autoCompact: true,
    });
    expect(pressed(short.container)).toBe("true");
    act(() => short.root.unmount());

    const roomy = renderTranBox({ boxTight: false });
    expect(lastTranFormProps()).toMatchObject({
      simpleStyle: false,
      autoCompact: false,
    });
    expect(pressed(roomy.container)).toBe("false");
    act(() => roomy.root.unmount());
  });

  test("使用者按了精簡模式：展開選單與原文欄位，之後不再自動收起來", () => {
    const setSimpleStyle = jest.fn();
    const { container, root } = renderTranBox({
      boxTight: true,
      setSimpleStyle,
    });

    act(() => {
      getButton(container, "tranbox_compact").click();
    });

    // 看到的是精簡模式，按一下就是關掉它
    expect(setSimpleStyle).toHaveBeenCalledWith(false);
    expect(lastTranFormProps()).toMatchObject({
      simpleStyle: false,
      autoCompact: false,
    });
    act(() => root.unmount());
  });

  test("使用者本來就選精簡模式：不算自動收起來的", () => {
    const { root } = renderTranBox({ boxTight: true, simpleStyle: true });

    expect(lastTranFormProps()).toMatchObject({
      simpleStyle: true,
      autoCompact: false,
    });
    act(() => root.unmount());
  });
});

describe("TranBox 的文字大小", () => {
  beforeEach(() => {
    mockTranFormProps.length = 0;
    document.body.innerHTML = "";
  });

  test("把設定裡的文字大小交給表單", () => {
    const { root } = renderTranBox({
      tranboxSetting: { apiSlugs: [], autoHeight: false, textSize: "xlarge" },
    });

    expect(mockTranFormProps[mockTranFormProps.length - 1].textSize).toBe(
      "xlarge"
    );

    act(() => root.unmount());
  });
});
