import React, { act } from "react";
import { createRoot } from "react-dom/client";
import useTranboxShortcuts from "./useTranboxShortcuts";
import { MSG_OPEN_TRANBOX } from "../config";
import { publishInnerAction } from "../libs/innerChannel";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../libs/client", () => ({
  isGm: false,
}));

jest.mock("../libs/log", () => ({
  kissLog: jest.fn(),
}));

jest.mock("../config", () => ({
  MSG_OPEN_TRANBOX: "open-tranbox",
}));

jest.mock("./I18n", () => ({
  useLangMap: () => (key) => key,
}));

// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為使用者真實操作
jest.mock("../libs/trustedEvent", () => {
  const actual = jest.requireActual("../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

function TestShortcuts(props) {
  useTranboxShortcuts({
    contextMenuType: 0,
    uiLang: "en",
    ...props,
  });
  return null;
}

function renderShortcuts(props) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(React.createElement(TestShortcuts, props));
  });

  return {
    rerender(nextProps) {
      act(() => {
        root.render(React.createElement(TestShortcuts, nextProps));
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function dispatchOpenTranbox(args) {
  act(() => {
    publishInnerAction({ action: MSG_OPEN_TRANBOX, args });
  });
}

// 網頁腳本能做到的事：在 document／window 上派送同名的 DOM 事件
function dispatchForgedPageEvent(args) {
  const detail = { action: MSG_OPEN_TRANBOX, args };
  act(() => {
    ["cocogo_inner", "kiss-inner"].forEach((type) => {
      document.dispatchEvent(new CustomEvent(type, { detail }));
      window.dispatchEvent(new CustomEvent(type, { detail }));
    });
  });
}

describe("useTranboxShortcuts", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  test("opens with provided text without toggling the visible box closed", () => {
    const handleOpenTranbox = jest.fn();
    const handleToggleTranbox = jest.fn();
    const setShowBox = jest.fn();
    const view = renderShortcuts({
      showBox: true,
      setShowBox,
      handleOpenTranbox,
      handleToggleTranbox,
    });

    dispatchOpenTranbox({ text: " hello " });

    expect(handleOpenTranbox).toHaveBeenCalledWith("hello");
    expect(setShowBox).not.toHaveBeenCalled();
    expect(handleToggleTranbox).not.toHaveBeenCalled();

    view.unmount();
  });

  test("keeps no-text open message as the existing toggle behavior", () => {
    const handleOpenTranbox = jest.fn();
    const handleToggleTranbox = jest.fn();
    const setShowBox = jest.fn();
    const view = renderShortcuts({
      showBox: false,
      setShowBox,
      handleOpenTranbox,
      handleToggleTranbox,
    });

    dispatchOpenTranbox();

    expect(handleOpenTranbox).not.toHaveBeenCalled();
    expect(handleToggleTranbox).toHaveBeenCalledTimes(1);
    expect(setShowBox).not.toHaveBeenCalled();

    view.rerender({
      showBox: true,
      setShowBox,
      handleOpenTranbox,
      handleToggleTranbox,
    });

    dispatchOpenTranbox();

    expect(setShowBox).toHaveBeenCalledWith(false);
    view.unmount();
  });

  test("a page-dispatched DOM event cannot open the box or translate text", () => {
    const handleOpenTranbox = jest.fn();
    const handleToggleTranbox = jest.fn();
    const setShowBox = jest.fn();
    const view = renderShortcuts({
      showBox: false,
      setShowBox,
      handleOpenTranbox,
      handleToggleTranbox,
    });

    dispatchForgedPageEvent({ text: "spend the user's API quota" });
    dispatchForgedPageEvent();

    expect(handleOpenTranbox).not.toHaveBeenCalled();
    expect(handleToggleTranbox).not.toHaveBeenCalled();
    expect(setShowBox).not.toHaveBeenCalled();
    view.unmount();
  });

  test("stops listening after unmount", () => {
    const handleOpenTranbox = jest.fn();
    const view = renderShortcuts({
      showBox: false,
      setShowBox: jest.fn(),
      handleOpenTranbox,
      handleToggleTranbox: jest.fn(),
    });

    view.unmount();
    dispatchOpenTranbox({ text: "hello" });

    expect(handleOpenTranbox).not.toHaveBeenCalled();
  });
});

// 使用者按下 Esc：預設從 document.body 送出，可指定其他目標或事件屬性
function pressEscape({ trusted = true, target = document.body, ...init } = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
    composed: true,
    ...init,
  });
  if (trusted) event.mockTrusted = true;
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe("useTranboxShortcuts Esc", () => {
  const renderOpenBox = (props = {}) => {
    const setShowBox = jest.fn();
    const view = renderShortcuts({
      showBox: true,
      setShowBox,
      handleOpenTranbox: jest.fn(),
      handleToggleTranbox: jest.fn(),
      ...props,
    });
    return { setShowBox, view };
  };

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  test("a real Esc closes the open box and still reaches the page", () => {
    const { setShowBox, view } = renderOpenBox();

    const event = pressEscape();

    expect(setShowBox).toHaveBeenCalledTimes(1);
    expect(setShowBox).toHaveBeenCalledWith(false);
    // 不攔下按鍵：網頁（例如 Kobo 閱讀器）照樣收得到 Esc
    expect(event.defaultPrevented).toBe(false);
    view.unmount();
  });

  test("an Esc pressed inside the box's shadow root closes it", () => {
    const { setShowBox, view } = renderOpenBox();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const field = document.createElement("textarea");
    host.attachShadow({ mode: "open" }).appendChild(field);

    pressEscape({ target: field });

    expect(setShowBox).toHaveBeenCalledWith(false);
    view.unmount();
  });

  test.each([
    ["a page-forged Esc", { trusted: false }],
    ["an Esc that ends an IME composition", { isComposing: true }],
    // Safari 先送 compositionend 再送 keydown，結束選字的 Esc 只看得出 keyCode 229
    [
      "a Safari Esc that ends an IME composition",
      { isComposing: false, keyCode: 229 },
    ],
    ["another key", { key: "Enter" }],
  ])("%s does nothing", (_, init) => {
    const { setShowBox, view } = renderOpenBox();

    pressEscape(init);

    expect(setShowBox).not.toHaveBeenCalled();
    view.unmount();
  });

  test("an Esc already handled by the page does nothing", () => {
    const { setShowBox, view } = renderOpenBox();
    const field = document.createElement("input");
    document.body.appendChild(field);
    field.addEventListener("keydown", (e) => e.preventDefault());

    pressEscape({ target: field });

    expect(setShowBox).not.toHaveBeenCalled();
    view.unmount();
  });

  // 框裡的 MUI 下拉選單收到 Esc 會自己關閉並停止冒泡；這時只關選單，不連框一起關
  test("an Esc that closes a menu inside the box leaves the box open", () => {
    const { setShowBox, view } = renderOpenBox();
    const menu = document.createElement("div");
    document.body.appendChild(menu);
    menu.addEventListener("keydown", (e) => e.stopPropagation());

    pressEscape({ target: menu });

    expect(setShowBox).not.toHaveBeenCalled();
    view.unmount();
  });

  test("does nothing while the box is closed", () => {
    const { setShowBox, view } = renderOpenBox({ showBox: false });

    pressEscape();

    expect(setShowBox).not.toHaveBeenCalled();
    view.unmount();
  });

  test("stops listening after unmount", () => {
    const { setShowBox, view } = renderOpenBox();

    view.unmount();
    pressEscape();

    expect(setShowBox).not.toHaveBeenCalled();
  });
});
