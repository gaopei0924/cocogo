/**
 * 頁面內 Popup 面板：只聽內部通道的開關指令，網頁在 document 上派送的同名事件不起作用。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import Action from "./index";
import { publishInnerAction } from "../../libs/innerChannel";
import { MSG_POPUP_TOGGLE } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 面板內容與主題、設定都換成最小替身，只留下顯示與否的狀態。
// jest.mock 的工廠會被提升到 import 之前，裡面不能用 JSX（會參照尚未載入的 JSX runtime）
jest.mock("../../hooks/Setting", () => ({
  SettingProvider: ({ children }) => children,
}));
jest.mock(
  "../../hooks/Theme",
  () =>
    ({ children }) =>
      children
);
jest.mock("../../hooks/WindowSize", () => () => ({ w: 1024, h: 768 }));
jest.mock("../Popup/Header", () => () => null);
jest.mock("../Popup/PopupCont", () => () => null);
// 外面包一層 data-testid 方便找到面板；裡面用真正的 Draggable，才看得到它放上的 role 與 aria-label
jest.mock("./Draggable", () => {
  const React = require("react");
  const ActualDraggable = jest.requireActual("./Draggable").default;
  return (props) =>
    React.createElement(
      "div",
      { "data-testid": "popup-panel" },
      React.createElement(ActualDraggable, props)
    );
});
jest.mock("../../libs/storage", () => ({ putFab: jest.fn() }));
jest.mock("../../libs/msg", () => ({ sendBgMsg: jest.fn() }));
// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為使用者真實操作
jest.mock("../../libs/trustedEvent", () => {
  const actual = jest.requireActual("../../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

let container;
let root;
let translator;

const panel = () => container.querySelector('[data-testid="popup-panel"]');

beforeEach(() => {
  translator = { rule: {}, setting: {} };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<Action translator={translator} processActions={jest.fn()} />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("content popup panel", () => {
  test("the inner toggle action hides and shows the panel", () => {
    expect(panel()).not.toBeNull();

    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    expect(panel()).toBeNull();

    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    expect(panel()).not.toBeNull();
  });

  test("a page-dispatched cocogo_inner event does not toggle the panel", () => {
    const detail = { action: MSG_POPUP_TOGGLE };

    act(() => {
      document.dispatchEvent(new CustomEvent("cocogo_inner", { detail }));
      window.dispatchEvent(new CustomEvent("cocogo_inner", { detail }));
    });

    expect(panel()).not.toBeNull();
  });
});

describe("content popup panel Esc", () => {
  const pressEscape = ({ trusted = true, ...init } = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    if (trusted) event.mockTrusted = true;
    act(() => {
      document.body.dispatchEvent(event);
    });
    return event;
  };

  test("a real Esc hides the panel and still reaches the page", () => {
    expect(panel()).not.toBeNull();

    const event = pressEscape();

    expect(panel()).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  test.each([
    ["a page-forged Esc", { trusted: false }],
    ["an Esc that ends an IME composition", { isComposing: true }],
    // Safari 先送 compositionend 再送 keydown，結束選字的 Esc 只看得出 keyCode 229
    [
      "a Safari Esc that ends an IME composition",
      { isComposing: false, keyCode: 229 },
    ],
  ])("%s keeps the panel open", (_, init) => {
    pressEscape(init);

    expect(panel()).not.toBeNull();
  });

  test("the panel opens again after Esc closed it", () => {
    pressEscape();
    expect(panel()).toBeNull();

    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    expect(panel()).not.toBeNull();
  });
});

describe("content popup panel as a dialog", () => {
  const dialog = () => container.querySelector('[role="dialog"]');

  test("the open panel is a named dialog that leaves the page usable", () => {
    expect(dialog()).not.toBeNull();
    expect(panel().contains(dialog())).toBe(true);
    // 沒有設定介面語言時落到繁體中文
    expect(dialog().getAttribute("aria-label")).toBe("Cocogo 面板");
    // 不是強制回應對話框：不加 aria-modal，網頁照樣能操作
    expect(dialog().hasAttribute("aria-modal")).toBe(false);
  });

  test("the panel name follows the UI language", () => {
    translator.setting = { uiLang: "en" };
    // 面板重新打開時才會讀取最新的設定
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));

    expect(dialog().getAttribute("aria-label")).toBe("Cocogo panel");
  });

  test("a closed panel leaves no dialog behind", () => {
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));

    expect(dialog()).toBeNull();
  });
});
