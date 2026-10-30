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
jest.mock(
  "./Draggable",
  () =>
    ({ children }) =>
      require("react").createElement(
        "div",
        { "data-testid": "popup-panel" },
        children
      )
);
jest.mock("../../libs/msg", () => ({ sendBgMsg: jest.fn() }));

let container;
let root;

const panel = () => container.querySelector('[data-testid="popup-panel"]');

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <Action
        translator={{ rule: {}, setting: {} }}
        processActions={jest.fn()}
      />
    );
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
