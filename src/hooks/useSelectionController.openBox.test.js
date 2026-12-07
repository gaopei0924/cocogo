/**
 * 劃詞翻譯框打開時的三件事：
 * 1. 用滑鼠選字開的框不搶鍵盤焦點（方向鍵留給網頁，例如 Kobo 翻頁），從鍵盤開的才把焦點移進去。
 * 2. 選取的文字與 AI 字典的上下文不帶 Cocogo 自己插進網頁的譯文（雙語對照）。
 * 3. 閱讀器章節（Kobo 的多欄分頁）裡，框的位置與寬度收在選取文字所在的那一頁。
 *
 * 是不是閱讀器章節、選取文字在哪一頁由 libs/readerPage.js 判斷（另有測試），這裡換成假的。
 */
import { useEffect } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import useSelectionController from "./useSelectionController";
import { getReaderPageBounds } from "../libs/readerPage";
import { INJECTED_WRAPPER_CLASS } from "../libs/selectionText";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../libs/mobile", () => ({
  isMobile: false,
}));
jest.mock("../libs/readerPage", () => ({ getReaderPageBounds: jest.fn() }));
// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為使用者真實操作
jest.mock("../libs/trustedEvent", () => {
  const actual = jest.requireActual("../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

// 章節的第三頁：左緣 1200、頁寬 600（頁寬 = column-width 560 + column-gap 40）
const PAGE = { left: 1200, width: 600 };

const rectOf = (left, right, top = 100, bottom = 120) => ({
  left,
  right,
  top,
  bottom,
  width: right - left,
  height: bottom - top,
});

// rects：選取範圍分成好幾塊時（跨行、跨頁）各塊的位置；不給就是一塊
function makeSelection(text, container, rect = rectOf(10, 30), rects = [rect]) {
  const node = container?.firstChild || container;
  const range = {
    commonAncestorContainer: node,
    getBoundingClientRect: () => rect,
    getClientRects: () => rects,
  };

  return {
    isCollapsed: !text,
    rangeCount: text ? 1 : 0,
    anchorNode: text ? node : null,
    focusNode: text ? node : null,
    toString: () => text,
    getRangeAt: () => range,
  };
}

function createParagraph(text, parent = document.body) {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  parent.appendChild(paragraph);
  return paragraph;
}

// 照 libs/translator.js 的樣子，在段落最後插入雙語對照的譯文
function appendTranslation(paragraph, translation) {
  const wrapper = document.createElement("cocogo-t");
  wrapper.className = `${INJECTED_WRAPPER_CLASS} notranslate`;
  wrapper.appendChild(document.createElement("br"));
  const inner = document.createElement("font");
  inner.textContent = translation;
  wrapper.appendChild(inner);
  paragraph.appendChild(wrapper);
  return wrapper;
}

function TestController({
  onState,
  triggerMode = "click",
  followSelection = false,
  boxSize = { w: 320, h: 240 },
  setBoxSize,
  getPreferredBoxSize,
  setBoxPosition,
}) {
  const state = useSelectionController({
    tranboxSetting: {
      triggerMode,
      hideTranBtn: false,
      btnPositionMode: "fixed",
      btnOffsetX: 0,
      btnOffsetY: 0,
      tranboxInteractMode: "-",
    },
    followSelection,
    boxOffsetX: 0,
    boxOffsetY: 0,
    boxSize,
    setBoxSize,
    getPreferredBoxSize,
    setBoxPosition,
    hideClickAway: false,
  });

  useEffect(() => {
    onState(state);
  });

  return null;
}

function renderController(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const setBoxPosition = jest.fn();
  const setBoxSize = jest.fn();
  let currentState;

  act(() => {
    root.render(
      <TestController
        onState={(state) => (currentState = state)}
        setBoxPosition={setBoxPosition}
        setBoxSize={setBoxSize}
        {...props}
      />
    );
  });

  return {
    setBoxPosition,
    setBoxSize,
    get state() {
      return currentState;
    },
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
}

// 使用者放開滑鼠，等劃詞的 200ms 延遲。pageX 是放開滑鼠的橫向位置
async function releaseMouse(pageX) {
  await act(async () => {
    const event = new MouseEvent("mouseup", { bubbles: true, button: 0 });
    event.mockTrusted = true;
    if (pageX !== undefined) {
      Object.defineProperty(event, "pageX", { value: pageX });
      Object.defineProperty(event, "pageY", { value: 60 });
    }
    window.dispatchEvent(event);
    jest.advanceTimersByTime(200);
    await Promise.resolve();
  });
}

describe("useSelectionController opening the box", () => {
  let currentSelection;
  let realSelection;
  let windowGetSelectionSpy;
  let documentGetSelectionSpy;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = "";
    getReaderPageBounds.mockReturnValue(null);
    realSelection = window.getSelection();
    realSelection.removeAllRanges();
    currentSelection = null;
    windowGetSelectionSpy = jest
      .spyOn(window, "getSelection")
      .mockImplementation(() => currentSelection);
    documentGetSelectionSpy = jest
      .spyOn(document, "getSelection")
      .mockImplementation(() => currentSelection);
  });

  afterEach(() => {
    windowGetSelectionSpy.mockRestore();
    documentGetSelectionSpy.mockRestore();
    jest.useRealTimers();
  });

  describe("keyboard focus", () => {
    test("按翻譯按鈕開的框不搶焦點", async () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await releaseMouse();

      act(() => {
        controller.state.handleOpenTranbox();
      });

      expect(controller.state.showBox).toBe(true);
      expect(controller.state.boxAutoFocus).toBe(false);
      controller.unmount();
    });

    test("劃詞即翻譯開的框不搶焦點", async () => {
      const controller = renderController({ triggerMode: "select" });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await releaseMouse();

      expect(controller.state.showBox).toBe(true);
      expect(controller.state.text).toBe("library");
      expect(controller.state.boxAutoFocus).toBe(false);
      controller.unmount();
    });

    test("右鍵選單「翻譯所選文字」開的框不搶焦點", () => {
      const controller = renderController();

      act(() => {
        controller.state.handleOpenTranbox("library");
      });

      expect(controller.state.showBox).toBe(true);
      expect(controller.state.text).toBe("library");
      expect(controller.state.boxAutoFocus).toBe(false);
      controller.unmount();
    });

    test("快速鍵開的框（有選取文字）把焦點移進原文欄位", () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );

      act(() => {
        controller.state.handleToggleTranbox();
      });

      expect(controller.state.showBox).toBe(true);
      expect(controller.state.text).toBe("library");
      expect(controller.state.boxAutoFocus).toBe(true);
      controller.unmount();
    });

    test("快速鍵開的空白框把焦點移進原文欄位", () => {
      const controller = renderController();

      act(() => {
        controller.state.handleToggleTranbox();
      });

      expect(controller.state.showBox).toBe(true);
      expect(controller.state.text).toBe("");
      expect(controller.state.boxAutoFocus).toBe(true);
      controller.unmount();
    });

    // 翻譯按鈕收起來之後焦點會掉回網頁；鍵盤使用者按完找不到剛開的框
    test("用鍵盤按翻譯按鈕（Tab 再按 Enter）開的框把焦點移進原文欄位", async () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await releaseMouse();

      act(() => {
        controller.state.handleOpenTranbox(undefined, { focus: true });
      });

      expect(controller.state.showBox).toBe(true);
      expect(controller.state.text).toBe("library");
      expect(controller.state.boxAutoFocus).toBe(true);
      controller.unmount();
    });

    test("用快速鍵開過之後，再用滑鼠選字開的框一樣不搶焦點", async () => {
      const controller = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection("library", paragraph);
      act(() => {
        controller.state.handleToggleTranbox();
      });
      expect(controller.state.boxAutoFocus).toBe(true);
      act(() => {
        controller.state.setShowBox(false);
      });

      currentSelection = makeSelection("open", paragraph);
      await releaseMouse();

      expect(controller.state.showBox).toBe(true);
      expect(controller.state.text).toBe("open");
      expect(controller.state.boxAutoFocus).toBe(false);
      controller.unmount();
    });
  });

  describe("text and context without Cocogo's own translations", () => {
    test("連按三下選整段：送去翻譯的只有原文", async () => {
      const controller = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The library is open.");
      appendTranslation(paragraph, "譯：The library is open.");
      realSelection.selectAllChildren(paragraph);
      currentSelection = realSelection;
      // 瀏覽器給的選取文字夾著譯文
      expect(realSelection.toString()).toContain("譯：");

      await releaseMouse();

      expect(controller.state.showBox).toBe(true);
      expect(controller.state.text).toBe("The library is open.");
      expect(controller.state.selectedText).toBe("The library is open.");
      expect(controller.state.textContext).toBe("The library is open.");
      controller.unmount();
    });

    test("選一個字查 AI 字典：上下文是那一段的原文，不夾譯文", async () => {
      const controller = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The library is open.");
      appendTranslation(paragraph, "譯：The library is open.");
      currentSelection = makeSelection("library", paragraph);

      await releaseMouse();

      expect(controller.state.text).toBe("library");
      expect(controller.state.textContext).toBe("The library is open.");
      controller.unmount();
    });

    test("網頁上沒有 Cocogo 的譯文：上下文和原本一樣（整理過空白的段落文字）", async () => {
      const controller = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The  library\n is   open.");
      currentSelection = makeSelection("library", paragraph);

      await releaseMouse();

      expect(controller.state.textContext).toBe("The library is open.");
      controller.unmount();
    });
  });

  /**
   * AI 字典附帶送出的上下文：每一條路都只放選取文字所在那一段裡、畫面上看得到的原文。
   * 2.3.0 有幾條路沒有過濾：段落裡沒有譯文時直接用 textContent；找不到段落時改用放開滑鼠處
   * 那個元素的 textContent（放開在網頁空白處就是整個網頁的開頭）。
   */
  describe("AI 字典的上下文只放畫面上看得到的原文", () => {
    let getComputedStyleSpy = null;

    afterEach(() => {
      getComputedStyleSpy?.mockRestore();
      getComputedStyleSpy = null;
    });

    // 在 target 上放開滑鼠（事件目標就是它），等劃詞的 200ms 延遲
    async function releaseMouseOn(target) {
      await act(async () => {
        const event = new MouseEvent("mouseup", {
          bubbles: true,
          composed: true,
          button: 0,
        });
        event.mockTrusted = true;
        target.dispatchEvent(event);
        jest.advanceTimersByTime(200);
        await Promise.resolve();
      });
    }

    // Chrome 在網頁的 shadow DOM 裡選字：文字是對的，範圍卻收合在宿主外面（宿主的父元素）
    function makeRetargetedSelection(text, hostParent) {
      const rect = rectOf(10, 30);
      const range = {
        collapsed: true,
        commonAncestorContainer: hostParent,
        getBoundingClientRect: () => rect,
        getClientRects: () => [rect],
      };
      return {
        isCollapsed: true,
        rangeCount: 1,
        anchorNode: hostParent,
        focusNode: hostParent,
        toString: () => text,
        getRangeAt: () => range,
      };
    }

    test("段落裡沒有 Cocogo 的譯文：藏起來的文字、<script>、<style> 不放進上下文", async () => {
      const view = renderController({ triggerMode: "select" });
      const paragraph = document.createElement("p");
      paragraph.innerHTML =
        'The library<span style="display:none"> door code 4821</span>' +
        " is open." +
        '<script>track("reader@example.com")</script>' +
        "<style>.ad{color:red}</style>";
      document.body.appendChild(paragraph);
      currentSelection = makeSelection("library", paragraph);

      await releaseMouse();

      expect(view.state.text).toBe("library");
      expect(view.state.textContext).toBe("The library is open.");
      view.unmount();
    });

    test("文字不在段落、清單或 div 裡（直接放在 <body> 的標題）：上下文是那個標題，不帶 Cocogo 的譯文", async () => {
      const view = renderController({ triggerMode: "select" });
      const heading = document.createElement("h1");
      heading.textContent = "Library Rules";
      document.body.appendChild(heading);
      appendTranslation(heading, "譯：圖書館規則");
      currentSelection = makeSelection("Rules", heading);

      await releaseMouseOn(heading);

      expect(view.state.text).toBe("Rules");
      expect(view.state.textContext).toBe("Library Rules");
      view.unmount();
    });

    test.each([
      ["<body>", () => document.body],
      ["<html>", () => document.documentElement],
    ])(
      "選取不在任何區塊裡、在網頁空白處（%s）放開滑鼠：不送上下文，不退回整個網頁的開頭",
      async (_, getTarget) => {
        const view = renderController({ triggerMode: "select" });
        const word = document.createElement("b");
        word.textContent = "library";
        document.body.append("Signed in as reader@example.com ", word, " card");
        currentSelection = makeSelection("library", word);

        await releaseMouseOn(getTarget());

        expect(view.state.text).toBe("library");
        expect(view.state.textContext).toBe("");
        view.unmount();
      }
    );

    test("選取所在的地方找不到一段時，不改用放開滑鼠處的另一段", async () => {
      const view = renderController({ triggerMode: "select" });
      const word = document.createElement("b");
      word.textContent = "library";
      document.body.append(word);
      const other = createParagraph("Members can borrow from the library.");
      currentSelection = makeSelection("library", word);

      await releaseMouseOn(other);

      expect(view.state.text).toBe("library");
      expect(view.state.textContext).toBe("");
      view.unmount();
    });

    test("「隱藏原文」加「滑鼠停留時顯示原文」：在暫時放回來的原文裡選字，上下文不帶藏起來的譯文", async () => {
      const view = renderController({ triggerMode: "select" });
      // 照 libs/translator.js 的 #showOriginalTemporarily：原文放回段落，
      // 分隔的 <br> 加上 hidden、譯文 display: none
      const paragraph = createParagraph("The library is open.");
      const wrapper = appendTranslation(paragraph, "譯：The library is open.");
      wrapper.querySelector("br").setAttribute("hidden", "");
      wrapper.querySelector("font").style.display = "none";
      currentSelection = makeSelection("library", paragraph);

      await releaseMouseOn(paragraph);

      expect(view.state.text).toBe("library");
      expect(view.state.textContext).toBe("The library is open.");
      view.unmount();
    });

    test("content-visibility: hidden 的內容不放進上下文", async () => {
      // jsdom 不支援 content-visibility（解析樣式時直接丟掉），照 Chrome 算出來的值補上
      const realGetComputedStyle = window.getComputedStyle.bind(window);
      getComputedStyleSpy = jest
        .spyOn(window, "getComputedStyle")
        .mockImplementation((element, pseudo) => {
          const style = realGetComputedStyle(element, pseudo);
          if (!element?.hasAttribute?.("data-content-hidden")) return style;
          return {
            display: style.display,
            visibility: style.visibility,
            userSelect: style.userSelect,
            webkitUserSelect: style.webkitUserSelect,
            contentVisibility: "hidden",
            getPropertyValue: (name) =>
              name === "content-visibility"
                ? "hidden"
                : style.getPropertyValue(name),
          };
        });
      const view = renderController({ triggerMode: "select" });
      const paragraph = document.createElement("p");
      paragraph.innerHTML =
        "The library is open." +
        '<span data-content-hidden style="display:inline-block">' +
        " Staff only: door code 4821.</span>";
      document.body.appendChild(paragraph);
      currentSelection = makeSelection("library", paragraph);

      await releaseMouse();

      expect(view.state.textContext).toBe("The library is open.");
      view.unmount();
    });

    test("網頁元件（shadow DOM）裡選字：範圍收在宿主外面時改用放開滑鼠處那一段，一樣只留看得到的原文", async () => {
      const view = renderController({ triggerMode: "select" });
      const host = document.createElement("div");
      document.body.appendChild(host);
      const shadow = host.attachShadow({ mode: "open" });
      const paragraph = document.createElement("p");
      paragraph.innerHTML =
        'The library <span style="display:none">door code 4821 </span>is open.';
      shadow.appendChild(paragraph);
      currentSelection = makeRetargetedSelection("library", document.body);

      await releaseMouseOn(paragraph);

      expect(view.state.text).toBe("library");
      expect(view.state.textContext).toBe("The library is open.");
      view.unmount();
    });
  });

  describe("context menu text", () => {
    // 瀏覽器給右鍵選單的文字，空白與換行和 selection.toString() 不一定相同
    test("和這個 frame 現在的選取是同一段：用選取的快照（上下文、位置都在）", () => {
      const controller = renderController();
      const paragraph = createParagraph("He said: Hello\n  world, again.");
      currentSelection = makeSelection("Hello\n  world", paragraph);

      act(() => {
        controller.state.handleOpenTranbox("Hello world");
      });

      expect(controller.state.text).toBe("Hello\n  world");
      expect(controller.state.textContext).toBe("He said: Hello world, again.");
      controller.unmount();
    });

    test("雙語對照時瀏覽器給的文字夾著譯文：改用濾掉譯文的選取文字", () => {
      const controller = renderController();
      const paragraph = createParagraph("The library is open.");
      appendTranslation(paragraph, "譯：The library is open.");
      realSelection.selectAllChildren(paragraph);
      currentSelection = realSelection;

      act(() => {
        controller.state.handleOpenTranbox(
          "The library is open. 譯：The library is open."
        );
      });

      expect(controller.state.text).toBe("The library is open.");
      expect(controller.state.textContext).toBe("The library is open.");
      controller.unmount();
    });

    test("和選取對不上（例如選取已經變了）：照右鍵選單給的文字，不帶上下文", () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );

      act(() => {
        controller.state.handleOpenTranbox("something else");
      });

      expect(controller.state.text).toBe("something else");
      expect(controller.state.textContext).toBe("");
      controller.unmount();
    });

    test("這個 frame 沒有選取：照右鍵選單給的文字", () => {
      const controller = renderController();

      act(() => {
        controller.state.handleOpenTranbox("hello");
      });

      expect(controller.state.text).toBe("hello");
      expect(controller.state.showBox).toBe(true);
      controller.unmount();
    });
  });

  // 用滑鼠開的框不搶焦點，讀者會開著框繼續看、再選別的字按快速鍵
  describe("box already open: is the selection on the page a different one?", () => {
    test("還沒開過框：有選取文字就算新的", () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );

      expect(controller.state.hasNewSelection()).toBe(true);
      controller.unmount();
    });

    test("選取的還是框裡正在翻的那一段：不算（再按一次快速鍵是關框）", async () => {
      const controller = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection("library", paragraph);
      await releaseMouse();
      expect(controller.state.showBox).toBe(true);

      expect(controller.state.hasNewSelection()).toBe(false);
      // 空白與換行不同不算換了一段
      currentSelection = makeSelection(" library\n", paragraph);
      expect(controller.state.hasNewSelection()).toBe(false);
      controller.unmount();
    });

    test("選了另一段文字：算新的，快速鍵改翻這一段", async () => {
      const controller = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection("library", paragraph);
      await releaseMouse();

      currentSelection = makeSelection("open", paragraph);
      expect(controller.state.hasNewSelection()).toBe(true);

      act(() => {
        controller.state.handleToggleTranbox();
      });
      expect(controller.state.showBox).toBe(true);
      expect(controller.state.text).toBe("open");
      expect(controller.state.hasNewSelection()).toBe(false);
      controller.unmount();
    });

    test("雙語對照：瀏覽器的選取文字夾著譯文，和框裡濾過的原文仍算同一段", async () => {
      const controller = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The library is open.");
      appendTranslation(paragraph, "譯：The library is open.");
      realSelection.selectAllChildren(paragraph);
      currentSelection = realSelection;
      await releaseMouse();
      expect(controller.state.text).toBe("The library is open.");

      expect(controller.state.hasNewSelection()).toBe(false);
      controller.unmount();
    });

    test("沒有選取文字、或選取在翻譯框自己裡面（瀏覽器回報 isCollapsed）：不算", async () => {
      const controller = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection("library", paragraph);
      await releaseMouse();

      currentSelection = null;
      expect(controller.state.hasNewSelection()).toBe(false);
      currentSelection = makeSelection("", paragraph);
      expect(controller.state.hasNewSelection()).toBe(false);
      currentSelection = {
        ...makeSelection("translated text", paragraph),
        isCollapsed: true,
      };
      expect(controller.state.hasNewSelection()).toBe(false);
      controller.unmount();
    });
  });

  describe("inside a reader chapter (paged columns)", () => {
    beforeEach(() => {
      getReaderPageBounds.mockReturnValue(PAGE);
    });

    test("沒有釘在選取文字旁邊時，照樣開在選取文字所在的那一頁", async () => {
      const controller = renderController({ followSelection: false });
      // 第三頁上的一個字
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1300, 1360)
      );
      await releaseMouse();
      // 還沒開框：不動上次的位置
      expect(controller.setBoxPosition).not.toHaveBeenCalled();

      act(() => {
        controller.state.handleOpenTranbox();
      });

      // 用選取文字的左緣（往右一點）判斷在哪一頁
      expect(getReaderPageBounds).toHaveBeenCalledWith(1301);
      // 框的左上角在選取文字正下方，整個框都在第三頁（1200 到 1800）裡
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1330,
        y: 120,
      });
      expect(controller.setBoxSize).not.toHaveBeenCalled();
      controller.unmount();
    });

    test("選取文字靠近頁面右緣：框往左收，不跨到下一頁", async () => {
      const controller = renderController({ triggerMode: "select" });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1700, 1780)
      );

      await releaseMouse();

      // 1200 + 600 - (320 + 左右拉伸區 16)
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1464,
        y: 120,
      });
      controller.unmount();
    });

    test("釘在選取文字旁邊時也只在那一頁裡（不是照整章的寬度）", async () => {
      const controller = renderController({ followSelection: true });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1700, 1780)
      );

      await releaseMouse();

      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1464,
        y: 120,
      });
      controller.unmount();
    });

    test("框比頁面寬：寬度縮到一頁以內，貼齊那一頁的左緣", async () => {
      const controller = renderController({
        triggerMode: "select",
        boxSize: { w: 900, h: 240 },
      });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1300, 1360)
      );

      await releaseMouse();

      // 600 - 左右拉伸區 16
      expect(controller.setBoxSize).toHaveBeenCalledWith({ w: 584, h: 240 });
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1200,
        y: 120,
      });
      controller.unmount();
    });

    // 章節 iframe 是先建好空的、閱讀器之後才定大小：掛載時算出來的大小可能小到不能用
    test("這個 frame 第一次開框時重新算大小，之後沿用目前的大小", async () => {
      const getPreferredBoxSize = jest.fn(() => ({ w: 500, h: 300 }));
      const controller = renderController({
        triggerMode: "select",
        boxSize: { w: 284, h: 98 },
        getPreferredBoxSize,
      });
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection(
        "library",
        paragraph,
        rectOf(1300, 1360)
      );

      await releaseMouse();

      expect(getPreferredBoxSize).toHaveBeenCalledWith(PAGE);
      expect(controller.setBoxSize).toHaveBeenCalledWith({ w: 500, h: 300 });
      // 位置照新的大小算：1200 + 600 - (500 + 16) = 1284
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1284,
        y: 120,
      });

      // 框開著再選別的字：不再重新算（使用者可能自己拉過大小）
      controller.setBoxSize.mockClear();
      currentSelection = makeSelection("open", paragraph, rectOf(1300, 1340));
      await releaseMouse();

      expect(getPreferredBoxSize).toHaveBeenCalledTimes(1);
      expect(controller.setBoxSize).not.toHaveBeenCalled();
      controller.unmount();
    });

    test("重新算出來的大小也不超出那一頁", async () => {
      const controller = renderController({
        triggerMode: "select",
        boxSize: { w: 284, h: 98 },
        getPreferredBoxSize: () => ({ w: 800, h: 5000 }),
      });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1300, 1360)
      );

      await releaseMouse();

      // 寬 600 - 16；高是視窗高度（jsdom 預設 768）- 52
      expect(controller.setBoxSize).toHaveBeenCalledWith({ w: 584, h: 716 });
      controller.unmount();
    });

    test("快速鍵開的框也開在選取文字所在的那一頁", () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1300, 1360)
      );

      act(() => {
        controller.state.handleToggleTranbox();
      });

      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1330,
        y: 120,
      });
      controller.unmount();
    });

    test("右鍵選單的文字和選取對不上時，至少開在目前選取的那一頁", () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1300, 1360)
      );

      act(() => {
        controller.state.handleOpenTranbox("something else");
      });

      expect(controller.state.text).toBe("something else");
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1330,
        y: 120,
      });
      controller.unmount();
    });
  });

  // 連按三下選整段，這一段是從上一頁接過來的（或接到下一頁）：選取範圍的外框橫跨兩頁。
  // 章節不知道閱讀器露出哪一頁，但放開滑鼠的位置一定在看得到的那一頁
  describe("selection spanning two pages of a reader chapter", () => {
    // 頁寬 600：第三頁 1200～1800、第四頁 1800～2400
    const pageOf = (x) => ({ left: Math.floor(x / 600) * 600, width: 600 });
    // 段落的前半在第三頁的最下面兩行，後半在第四頁的最上面兩行
    const onThirdPage = [
      rectOf(1240, 1760, 340, 360),
      rectOf(1220, 1760, 360, 380),
    ];
    const onFourthPage = [
      rectOf(1820, 2360, 20, 40),
      rectOf(1820, 2100, 40, 60),
    ];
    const union = rectOf(1220, 2360, 20, 380);
    const spanning = (paragraph) =>
      makeSelection("A long paragraph.", paragraph, union, [
        ...onThirdPage,
        ...onFourthPage,
      ]);

    beforeEach(() => {
      getReaderPageBounds.mockImplementation(pageOf);
    });

    test("使用者在第四頁（段落的後半）：框開在第四頁，放在後半段的下方", async () => {
      const controller = renderController();
      currentSelection = spanning(createParagraph("A long paragraph."));
      await releaseMouse(1900);

      // 翻譯按鈕放在看得到的那一頁、後半段的最後一行後面
      expect(controller.state.showBtn).toBe(true);
      expect(controller.state.position).toEqual({ x: 2100, y: 60 });

      act(() => {
        controller.state.handleOpenTranbox();
      });

      // 後半段是 1820～2360：中心 2090，但框（320 + 16）不能超出第四頁右緣 2400
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 2064,
        y: 60,
      });
      controller.unmount();
    });

    test("使用者在第三頁（段落的前半）：框開在第三頁，按鈕也在第三頁", async () => {
      const controller = renderController();
      currentSelection = spanning(createParagraph("A long paragraph."));
      await releaseMouse(1500);

      expect(controller.state.position).toEqual({ x: 1760, y: 380 });

      act(() => {
        controller.state.handleOpenTranbox();
      });

      // 前半段是 1220～1760：中心 1490，框不能超出第三頁右緣 1800；放在前半段的下方
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1464,
        y: 380,
      });
      controller.unmount();
    });

    test("用滑鼠選完再按快速鍵或右鍵選單：沿用放開滑鼠的那一頁", async () => {
      const controller = renderController();
      const paragraph = createParagraph("A long paragraph.");
      currentSelection = spanning(paragraph);
      await releaseMouse(1900);

      act(() => {
        controller.state.handleToggleTranbox();
      });
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 2064,
        y: 60,
      });

      // 關掉再用右鍵選單開，一樣在第四頁
      act(() => {
        controller.state.setShowBox(false);
      });
      controller.setBoxPosition.mockClear();
      act(() => {
        controller.state.handleOpenTranbox("A long paragraph.");
      });
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 2064,
        y: 60,
      });
      controller.unmount();
    });

    test("沒有滑鼠位置可用（用鍵盤選的）：照選取範圍開頭的那一頁", () => {
      const controller = renderController();
      currentSelection = spanning(createParagraph("A long paragraph."));

      act(() => {
        controller.state.handleToggleTranbox();
      });

      // 外框 1220～2360 的中心 1790，收進第三頁（1200～1800）：1800 - 336
      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1464,
        y: 380,
      });
      controller.unmount();
    });

    test("滑鼠那一頁沒有選到東西（選完之後重新分頁了）：照選取範圍自己的位置", async () => {
      const controller = renderController({ triggerMode: "select" });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1300, 1360)
      );
      // 放開滑鼠的位置在第六頁，選到的字在第三頁
      await releaseMouse(3100);

      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 1330,
        y: 120,
      });
      controller.unmount();
    });
  });

  describe("on an ordinary page", () => {
    // 一般網頁不分頁：選取範圍跨了好幾行也照整個外框放，和原本一樣
    test("釘在選取文字旁邊：跨行的選取照整個範圍的外框放", async () => {
      const controller = renderController({ followSelection: true });
      currentSelection = makeSelection(
        "two lines",
        createParagraph("two lines"),
        rectOf(100, 700, 100, 140),
        [rectOf(400, 700, 100, 120), rectOf(100, 300, 120, 140)]
      );
      await releaseMouse(250);

      expect(controller.setBoxPosition).toHaveBeenLastCalledWith({
        x: 400,
        y: 140,
      });
      expect(controller.state.position).toEqual({ x: 300, y: 140 });
      controller.unmount();
    });

    test("沒有釘在選取文字旁邊時，開框不動位置與大小（和原本一樣）", async () => {
      const controller = renderController({ triggerMode: "select" });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(300, 360)
      );

      await releaseMouse();

      expect(controller.state.showBox).toBe(true);
      expect(controller.setBoxPosition).not.toHaveBeenCalled();
      expect(controller.setBoxSize).not.toHaveBeenCalled();
      controller.unmount();
    });
  });
});
