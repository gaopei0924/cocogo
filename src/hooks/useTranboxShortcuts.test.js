import React, { act } from "react";
import { createRoot } from "react-dom/client";
import useTranboxShortcuts, { useEscapeToClose } from "./useTranboxShortcuts";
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

// 目前的頁面是不是閱讀器（Kobo）自己的網站；jsdom 不能換網域，由測試直接指定
let mockReaderShell = false;
jest.mock("../libs/readerPage", () => ({
  isReaderSite: () => mockReaderShell,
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

  // 以前兩個各自監聽、不知道對方也開著：為了收起面板按一次 Esc，剛查的字也跟著不見
  describe("with the Cocogo panel open too", () => {
    const addHost = (id) => {
      const host = document.createElement("div");
      host.id = id;
      document.body.appendChild(host);
      const field = document.createElement("button");
      host.attachShadow({ mode: "open" }).appendChild(field);
      return field;
    };

    /** 翻譯框與面板，各有自己的 React 根；關了就真的關掉（不再監聽） */
    const renderBoth = (order) => {
      const open = [];
      const mount = (name, Component) => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        // eslint-disable-next-line testing-library/no-unnecessary-act
        act(() => root.render(React.createElement(Component)));
        return () => act(() => root.unmount());
      };
      const layers = {
        box: function Box() {
          const [showBox, setShowBox] = React.useState(true);
          open.includes("box") || open.push("box");
          if (!showBox) open.splice(open.indexOf("box"), 1);
          useTranboxShortcuts({
            contextMenuType: 0,
            uiLang: "en",
            showBox,
            setShowBox,
          });
          return null;
        },
        panel: function Panel() {
          const [show, setShow] = React.useState(true);
          open.includes("panel") || open.push("panel");
          if (!show) open.splice(open.indexOf("panel"), 1);
          // 每次 render 都換一個新的函式：順序不能因此改變
          useEscapeToClose(show, () => setShow(false), "cocogo-popup");
          return null;
        },
      };
      const unmounts = order.map((name) => mount(name, layers[name]));
      return { open, unmount: () => unmounts.forEach((fn) => fn()) };
    };

    test.each([
      [["box", "panel"], "box"],
      [["panel", "box"], "panel"],
    ])("one Esc closes only the last one opened: %j", (order, left) => {
      const view = renderBoth(order);

      pressEscape();
      expect(view.open).toEqual([left]);

      pressEscape();
      expect(view.open).toEqual([]);
      view.unmount();
    });

    test.each([
      ["cocogo-box", "panel"],
      ["cocogo-popup", "box"],
    ])(
      "an Esc pressed inside %s closes that one, whichever was opened last",
      (hostId, left) => {
        [
          ["box", "panel"],
          ["panel", "box"],
        ].forEach((order) => {
          const field = addHost(hostId);
          const view = renderBoth(order);

          pressEscape({ target: field });

          expect(view.open).toEqual([left]);
          view.unmount();
          document.body.innerHTML = "";
        });
      }
    );
  });

  // Kobo 閱讀器（v1.17.1）的外殼：<html> 的冒泡監聽對每一次 Esc 都停止冒泡、preventDefault，
  // 只放過輸入欄位。document 收不到這個 Esc，面板以前就關不掉
  describe("on a page that swallows every Esc", () => {
    let stopSwallowing;

    beforeEach(() => {
      mockReaderShell = false;
      const swallow = (e) => {
        if (e.key !== "Escape") return;
        if (/^(input|textarea)$/i.test(e.target.nodeName)) return;
        e.stopPropagation();
        e.preventDefault();
      };
      document.documentElement.addEventListener("keydown", swallow);
      stopSwallowing = () =>
        document.documentElement.removeEventListener("keydown", swallow);
    });

    afterEach(() => stopSwallowing());

    // Cocogo 自己的介面：body 底下的 shadow host，裡面有一個可以有焦點的按鈕
    const addOwnHost = (id) => {
      const host = document.createElement("div");
      host.id = id;
      document.body.appendChild(host);
      const button = document.createElement("button");
      host.attachShadow({ mode: "open" }).appendChild(button);
      return { host, button };
    };
    const addPageElement = (tagName) => {
      const element = document.createElement(tagName);
      document.body.appendChild(element);
      return element;
    };

    test.each([["cocogo-fab"], ["cocogo-popup"], ["cocogo-box"]])(
      "an Esc pressed inside Cocogo's own %s closes the box once",
      (id) => {
        const { setShowBox, view } = renderOpenBox();
        const { button } = addOwnHost(id);

        const event = pressEscape({ target: button });

        expect(setShowBox).toHaveBeenCalledTimes(1);
        expect(setShowBox).toHaveBeenCalledWith(false);
        // 網頁照樣收到了（這裡的 preventDefault 是網頁叫的）
        expect(event.defaultPrevented).toBe(true);
        view.unmount();
      }
    );

    test("an Esc pressed while nothing on the page has the focus closes the box", () => {
      const { setShowBox, view } = renderOpenBox();

      pressEscape({ target: document.body });

      expect(setShowBox).toHaveBeenCalledTimes(1);
      view.unmount();
    });

    test("an Esc pressed on a page control the page uses leaves the box open", () => {
      const { setShowBox, view } = renderOpenBox();

      pressEscape({ target: addPageElement("button") });

      expect(setShowBox).not.toHaveBeenCalled();
      view.unmount();
    });

    // 點過閱讀區之後，焦點在閱讀器的容器上；用快速鍵打開面板時焦點不會移動
    test("on a reader's own site, an Esc pressed outside its text fields closes the box", () => {
      mockReaderShell = true;
      const { setShowBox, view } = renderOpenBox();

      pressEscape({ target: addPageElement("div") });

      expect(setShowBox).toHaveBeenCalledTimes(1);
      view.unmount();
    });

    test("on a reader's own site, an Esc its text field uses leaves the box open", () => {
      mockReaderShell = true;
      const { setShowBox, view } = renderOpenBox();
      const field = addPageElement("input");
      field.addEventListener("keydown", (e) => e.preventDefault());

      pressEscape({ target: field });

      expect(setShowBox).not.toHaveBeenCalled();
      view.unmount();
    });

    test("an Esc a menu inside Cocogo uses only closes the menu; the next one closes the box", () => {
      const { setShowBox, view } = renderOpenBox();
      const { button } = addOwnHost("cocogo-popup");
      const closeMenu = (e) => e.stopPropagation();
      button.addEventListener("keydown", closeMenu);

      pressEscape({ target: button });
      expect(setShowBox).not.toHaveBeenCalled();

      button.removeEventListener("keydown", closeMenu);
      pressEscape({ target: button });
      expect(setShowBox).toHaveBeenCalledTimes(1);
      view.unmount();
    });

    // 網頁開著對話框時，在 document 的捕獲階段就把 Esc 拿走（Kobo 的對話框也是這樣）
    test.each([
      ["inside Cocogo's own UI", () => addOwnHost("cocogo-fab").button],
      ["while nothing has the focus", () => document.body],
    ])("a page dialog takes an Esc pressed %s first", (_, getTarget) => {
      const { setShowBox, view } = renderOpenBox();
      const takeEscape = (e) => {
        e.preventDefault();
        e.stopPropagation();
      };
      document.addEventListener("keydown", takeEscape, true);

      pressEscape({ target: getTarget() });
      document.removeEventListener("keydown", takeEscape, true);

      expect(setShowBox).not.toHaveBeenCalled();
      view.unmount();
    });

    test("a page-forged Esc inside Cocogo's own UI does nothing", () => {
      const { setShowBox, view } = renderOpenBox();

      pressEscape({ trusted: false, target: addOwnHost("cocogo-fab").button });

      expect(setShowBox).not.toHaveBeenCalled();
      view.unmount();
    });

    test("Cocogo's own UI is no longer watched after the box closed", () => {
      const { setShowBox, view } = renderOpenBox();
      const { host, button } = addOwnHost("cocogo-fab");
      const removed = jest.spyOn(host, "removeEventListener");
      pressEscape({ target: button });
      expect(setShowBox).toHaveBeenCalledTimes(1);

      view.unmount();
      pressEscape({ target: button });

      expect(setShowBox).toHaveBeenCalledTimes(1);
      expect(removed).toHaveBeenCalledWith("keydown", expect.any(Function));
    });
  });
});
