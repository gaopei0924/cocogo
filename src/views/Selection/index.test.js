/**
 * 劃詞翻譯入口：翻譯按鈕被按下時，怎麼告訴控制器要不要把鍵盤焦點移進翻譯框。
 * 用滑鼠（或懸停、觸控）按的不搶焦點，方向鍵留給網頁；
 * 用鍵盤按的（Tab 到按鈕再按 Enter 或空白鍵）要把焦點移進去，
 * 不然按鈕收起來之後焦點掉回網頁，鍵盤使用者找不到剛開的框。
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import Selection from "./index";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mockHandleOpenTranbox = jest.fn();
let mockTranBtnProps;

jest.mock("./TranBox", () => () => null);
jest.mock("./TranBtn", () => (props) => {
  mockTranBtnProps = props;
  return null;
});
jest.mock("../../hooks/useTranBoxState", () => () => ({
  boxSize: { w: 400, h: 200 },
  boxPosition: { x: 0, y: 0 },
  shownBox: {
    position: { x: 0, y: 0, above: false },
    maxHeight: 200,
    tight: false,
  },
}));
jest.mock("../../hooks/useSelectionController", () => () => ({
  showBox: false,
  showBtn: true,
  position: { x: 10, y: 20 },
  handleOpenTranbox: mockHandleOpenTranbox,
  btnEvent: "onMouseUp",
}));
jest.mock("../../hooks/useTranboxShortcuts", () => jest.fn());

function renderSelection() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<Selection tranboxSetting={{}} uiLang="zh_TW" />);
  });
  return () => act(() => root.unmount());
}

describe("Selection translate button trigger", () => {
  beforeEach(() => {
    mockHandleOpenTranbox.mockClear();
    mockTranBtnProps = null;
  });

  test.each([
    ["keydown", true],
    ["mouseup", false],
    ["mouseover", false],
    ["touchend", false],
  ])("按鈕由 %s 觸發：focus 是 %s", (type, focus) => {
    const unmount = renderSelection();
    const event = { type, stopPropagation: jest.fn() };

    mockTranBtnProps.onTrigger(event);

    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(mockHandleOpenTranbox).toHaveBeenCalledWith(undefined, { focus });
    unmount();
  });
});
