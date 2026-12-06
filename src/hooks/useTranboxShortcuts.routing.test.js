/**
 * 「打開翻譯框」的指令分頁裡每個 frame 都收得到，但只該有一個 frame 動作。
 * 這裡測劃詞翻譯框收到指令時有沒有接手、有沒有回報（publishInnerAction 的回傳值）：
 * 背景頁靠回報決定要不要再請頂層開空白框。判斷規則本身在 libs/tranboxRouting.test.js。
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import useTranboxShortcuts from "./useTranboxShortcuts";
import { MSG_OPEN_TRANBOX } from "../config";
import { APP_CONSTS } from "../config/app";
import { publishInnerAction } from "../libs/innerChannel";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 每個測試自己決定這個 frame 是頂層還是子 frame
let mockIsIframe = false;
jest.mock("../libs/iframe", () => ({
  get isIframe() {
    return mockIsIframe;
  },
}));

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

function TestShortcuts(props) {
  useTranboxShortcuts({
    contextMenuType: 0,
    uiLang: "en",
    ...props,
  });
  return null;
}

function renderShortcuts(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const handlers = {
    showBox: false,
    setShowBox: jest.fn(),
    handleOpenTranbox: jest.fn(),
    handleToggleTranbox: jest.fn(),
    ...props,
  };

  act(() => {
    root.render(React.createElement(TestShortcuts, handlers));
  });

  return {
    ...handlers,
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

// 背景頁送來的指令（經 translatorManager 轉進模組內的通道）；回傳這個 frame 有沒有接手
function openTranbox(args) {
  let handled;
  act(() => {
    handled = publishInnerAction({ action: MSG_OPEN_TRANBOX, args });
  });
  return handled;
}

function addChildFrame() {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  return iframe.contentWindow;
}

// 子 frame 裡使用者剛選了字：有選取文字、焦點在它身上、掛著 Cocogo 的翻譯框
function addFocusedChildWithSelection(text) {
  const child = addChildFrame();
  child.getSelection = () => ({ toString: () => text });
  child.document.hasFocus = () => true;
  const host = child.document.createElement("div");
  host.id = APP_CONSTS.boxID;
  child.document.body.appendChild(host);
  return child;
}

describe("useTranboxShortcuts frame routing", () => {
  let selectedText;
  let getSelectionSpy;

  beforeEach(() => {
    document.body.innerHTML = "";
    mockIsIframe = false;
    selectedText = "";
    getSelectionSpy = jest
      .spyOn(window, "getSelection")
      .mockImplementation(() => ({ toString: () => selectedText }));
  });

  afterEach(() => {
    getSelectionSpy.mockRestore();
  });

  describe("in a child frame", () => {
    beforeEach(() => {
      mockIsIframe = true;
    });

    // 以前每個章節 iframe、每個內嵌框架都各開一個空白框
    test("沒有選取文字、框也沒開：不開框，也不回報接手", () => {
      const view = renderShortcuts();

      expect(openTranbox()).toBe(false);

      expect(view.handleToggleTranbox).not.toHaveBeenCalled();
      expect(view.setShowBox).not.toHaveBeenCalled();
      view.unmount();
    });

    test("現在有選取文字：開框並回報接手", () => {
      selectedText = "library";
      const view = renderShortcuts();

      expect(openTranbox()).toBe(true);

      expect(view.handleToggleTranbox).toHaveBeenCalledTimes(1);
      view.unmount();
    });

    test("自己的框開著：關掉並回報接手", () => {
      const view = renderShortcuts({ showBox: true });

      expect(openTranbox()).toBe(true);

      expect(view.setShowBox).toHaveBeenCalledWith(false);
      expect(view.handleToggleTranbox).not.toHaveBeenCalled();
      view.unmount();
    });

    // 用滑鼠開的框不搶焦點，讀者會開著框翻頁、再選別的字按快速鍵
    test("自己的框開著、網頁上選了另一段文字：改翻新選的字，不關框", () => {
      selectedText = "harbor";
      const view = renderShortcuts({
        showBox: true,
        hasNewSelection: () => true,
      });

      expect(openTranbox()).toBe(true);

      expect(view.handleToggleTranbox).toHaveBeenCalledTimes(1);
      expect(view.setShowBox).not.toHaveBeenCalled();
      view.unmount();
    });

    test("自己的框開著、選取的還是框裡那一段：照舊關掉", () => {
      selectedText = "library";
      const view = renderShortcuts({
        showBox: true,
        hasNewSelection: () => false,
      });

      expect(openTranbox()).toBe(true);

      expect(view.setShowBox).toHaveBeenCalledWith(false);
      expect(view.handleToggleTranbox).not.toHaveBeenCalled();
      view.unmount();
    });

    test("背景頁請頂層開空白框（force）時，子 frame 不跟著開", () => {
      const view = renderShortcuts();

      expect(openTranbox({ force: true })).toBe(false);

      expect(view.handleToggleTranbox).not.toHaveBeenCalled();
      view.unmount();
    });

    test("右鍵選單帶來的文字：收到的 frame 就翻譯並回報接手", () => {
      const view = renderShortcuts();

      expect(openTranbox({ text: " hello " })).toBe(true);

      expect(view.handleOpenTranbox).toHaveBeenCalledWith("hello");
      expect(view.handleToggleTranbox).not.toHaveBeenCalled();
      view.unmount();
    });

    // 背景頁找不到頂層 frame 時的廣播（topOnly）：內嵌框架不開框，也不拿選取的文字去翻
    test("只給頂層的右鍵選單文字（topOnly）：子 frame 不開框、不回報接手", () => {
      const view = renderShortcuts();

      expect(openTranbox({ text: "hello", topOnly: true })).toBe(false);

      expect(view.handleOpenTranbox).not.toHaveBeenCalled();
      expect(view.handleToggleTranbox).not.toHaveBeenCalled();
      view.unmount();
    });
  });

  describe("in the top frame", () => {
    test("只給頂層的右鍵選單文字（topOnly）：頂層照樣翻譯並回報接手", () => {
      const view = renderShortcuts();

      expect(openTranbox({ text: " hello ", topOnly: true })).toBe(true);

      expect(view.handleOpenTranbox).toHaveBeenCalledWith("hello");
      view.unmount();
    });

    test("一般網頁：照常開框並回報接手", () => {
      const view = renderShortcuts();

      expect(openTranbox()).toBe(true);

      expect(view.handleToggleTranbox).toHaveBeenCalledTimes(1);
      view.unmount();
    });

    test("同源的子 frame 裡有選取文字（Kobo 的章節）：讓給它，頂層不開空白框", () => {
      const child = addChildFrame();
      child.getSelection = () => ({ toString: () => "library" });
      const view = renderShortcuts();

      expect(openTranbox()).toBe(false);

      expect(view.handleToggleTranbox).not.toHaveBeenCalled();
      view.unmount();
    });

    test("子 frame 沒有選取文字：頂層照常開空白框", () => {
      addChildFrame();
      const view = renderShortcuts();

      expect(openTranbox()).toBe(true);

      expect(view.handleToggleTranbox).toHaveBeenCalledTimes(1);
      view.unmount();
    });

    test("頂層自己有選取文字：自己處理，不管子 frame", () => {
      const child = addChildFrame();
      child.getSelection = () => ({ toString: () => "other" });
      selectedText = "library";
      const view = renderShortcuts();

      expect(openTranbox()).toBe(true);

      expect(view.handleToggleTranbox).toHaveBeenCalledTimes(1);
      view.unmount();
    });

    // 每個 iframe 的文件各有各的選取：頂層先前選的字還留著，使用者已經到子 frame 裡選了別的字
    describe("頂層留著先前的選取文字，焦點在剛選了字的子 frame 裡", () => {
      let hasFocusSpy;
      let activeElementSpy;

      beforeEach(() => {
        selectedText = "menu";
        addFocusedChildWithSelection("library");
        // 焦點在子 frame 裡時，頂層文件的 hasFocus() 也是 true、activeElement 是那個 iframe
        hasFocusSpy = jest.spyOn(document, "hasFocus").mockReturnValue(true);
        activeElementSpy = jest
          .spyOn(document, "activeElement", "get")
          .mockReturnValue(document.querySelector("iframe"));
      });

      afterEach(() => {
        hasFocusSpy.mockRestore();
        activeElementSpy.mockRestore();
      });

      test("讓給子 frame，頂層不另外開一個框", () => {
        const view = renderShortcuts();

        expect(openTranbox()).toBe(false);

        expect(view.handleToggleTranbox).not.toHaveBeenCalled();
        view.unmount();
      });

      test("背景頁確認沒有 frame 接手（force）：頂層照自己的選取文字開", () => {
        const view = renderShortcuts();

        expect(openTranbox({ force: true })).toBe(true);

        expect(view.handleToggleTranbox).toHaveBeenCalledTimes(1);
        view.unmount();
      });

      test("頂層的框開著：照樣接手（要能關掉）", () => {
        const view = renderShortcuts({ showBox: true });

        expect(openTranbox()).toBe(true);

        expect(view.setShowBox).toHaveBeenCalledWith(false);
        view.unmount();
      });
    });

    test("頂層的框開著：關掉並回報接手", () => {
      const child = addChildFrame();
      child.getSelection = () => ({ toString: () => "library" });
      const view = renderShortcuts({ showBox: true });

      expect(openTranbox()).toBe(true);

      expect(view.setShowBox).toHaveBeenCalledWith(false);
      view.unmount();
    });

    test("背景頁確認沒有 frame 接手（force）：開空白框", () => {
      const child = addChildFrame();
      child.getSelection = () => ({ toString: () => "library" });
      const view = renderShortcuts();

      expect(openTranbox({ force: true })).toBe(true);

      expect(view.handleToggleTranbox).toHaveBeenCalledTimes(1);
      view.unmount();
    });
  });

  test("別的指令不算接手", () => {
    const view = renderShortcuts();
    let handled;

    act(() => {
      handled = publishInnerAction({ action: "popup_toggle" });
    });

    expect(handled).toBe(false);
    expect(view.handleToggleTranbox).not.toHaveBeenCalled();
    view.unmount();
  });
});
