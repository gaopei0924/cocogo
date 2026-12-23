/**
 * 劃詞翻譯框打開時的五件事：
 * 1. 用滑鼠選字開的框不搶鍵盤焦點（方向鍵留給網頁，例如 Kobo 翻頁），從鍵盤開的才把焦點移進去。
 * 2. 選取的文字與 AI 字典的上下文不帶 Cocogo 自己插進網頁的譯文（雙語對照）。
 * 3. 閱讀器章節（Kobo 的多欄分頁）裡，框的位置與寬度收在選取文字所在的那一頁。
 * 4. 🔒 快速鍵開框時，選取不是使用者自己選的（網頁用程式選的）或看不到：字先填進欄位、不翻譯。
 * 5. 框不蓋住剛選的字：章節裡放在字的下面或上面；一般網頁固定位置的框蓋到了才暫時挪開，
 *    使用者放的位置與大小（會存起來）都不變。怎麼挪由 libs/tranboxPosition.js 計算（另有測試）。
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

// rects：選取範圍分成好幾塊時（跨行、跨頁）各塊的位置；不給就是一塊。
// 範圍的起訖照文字在段落裡的位置（比對「是不是使用者選的那一段」用，見 libs/userSelection.js）
function makeSelection(text, container, rect = rectOf(10, 30), rects = [rect]) {
  const node = container?.firstChild || container;
  const start = Math.max(0, (node?.textContent || "").indexOf(text.trim()));
  const range = {
    startContainer: node,
    startOffset: start,
    endContainer: node,
    endOffset: start + text.trim().length,
    collapsed: !text,
    commonAncestorContainer: node,
    getBoundingClientRect: () => rect,
    getClientRects: () => rects,
    cloneRange() {
      return { ...this };
    },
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
  boxOffsetY = 0,
  boxSize = { w: 320, h: 240 },
  setBoxSize,
  getPreferredBoxSize,
  boxPosition = { x: 0, y: 0 },
  setBoxPosition,
  isOwnPlace = true,
  boxPlacement = null,
  setBoxPlacement,
  tranboxSetting,
}) {
  const state = useSelectionController({
    tranboxSetting: {
      triggerMode,
      hideTranBtn: false,
      btnPositionMode: "fixed",
      btnOffsetX: 0,
      btnOffsetY: 0,
      tranboxInteractMode: "-",
      ...tranboxSetting,
    },
    followSelection,
    boxOffsetX: 0,
    boxOffsetY,
    boxSize,
    setBoxSize,
    getPreferredBoxSize,
    boxPosition,
    setBoxPosition,
    isOwnPlace,
    boxPlacement,
    setBoxPlacement,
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
  const setBoxPlacement = jest.fn();
  let currentState;

  act(() => {
    root.render(
      <TestController
        onState={(state) => (currentState = state)}
        setBoxPosition={setBoxPosition}
        setBoxSize={setBoxSize}
        setBoxPlacement={setBoxPlacement}
        {...props}
      />
    );
  });

  return {
    setBoxPosition,
    setBoxSize,
    setBoxPlacement,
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

// 使用者按下滑鼠（還沒放開）
function pressMouse() {
  act(() => {
    const event = new MouseEvent("mousedown", { bubbles: true, button: 0 });
    event.mockTrusted = true;
    window.dispatchEvent(event);
  });
}

// 使用者用鍵盤選字（預設按住 Shift + →）。trusted 為 false 是網頁派送的假事件
async function pressSelectionKey(
  init = { key: "ArrowRight", shiftKey: true },
  trusted = true
) {
  await act(async () => {
    const event = new KeyboardEvent("keydown", { bubbles: true, ...init });
    event.mockTrusted = trusted;
    window.dispatchEvent(event);
    jest.advanceTimersByTime(0);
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

    test("快速鍵開的框（有選取文字）把焦點移進原文欄位", async () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await releaseMouse();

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
    test("還沒開過框：使用者選了字就算新的", async () => {
      const controller = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await releaseMouse();

      expect(controller.state.hasNewSelection()).toBe(true);
      controller.unmount();
    });

    // 🔒 不然網頁換掉選取，使用者再按一次快速鍵想關框，反而把網頁選的字送去翻譯
    test("網頁用程式換的選取不算：快速鍵照樣是關框", async () => {
      const view = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection("library", paragraph);
      await releaseMouse();
      expect(view.state.showBox).toBe(true);

      currentSelection = makeSelection("open", paragraph);
      expect(view.state.hasNewSelection()).toBe(false);
      view.unmount();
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

      // 使用者用鍵盤改選（劃詞即翻譯模式下用滑鼠選會直接翻，就不用快速鍵了）
      currentSelection = makeSelection("open", paragraph);
      await pressSelectionKey();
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

    // 用滑鼠開的框不搶焦點，網頁上的選取還在；整頁翻譯這時才載入完，譯文插進選取範圍中間。
    // 字沒有變，再按一次快速鍵是關框，不能把同一段再送一次
    test.each([
      ["一般的段落", (text) => text],
      // Chrome 給的選取文字是畫面上的樣子，濾掉譯文時從網頁裡讀到的是原本的寫法
      ["用 text-transform 顯示成大寫的段落", (text) => text.toUpperCase()],
    ])(
      "框開著的時候譯文才插進選取範圍（%s）：仍算同一段",
      async (_name, shown) => {
        const view = renderController({ triggerMode: "select" });
        const first = createParagraph("The library is open.");
        const second = createParagraph("It closes at nine.");
        realSelection.setBaseAndExtent(
          first.firstChild,
          4,
          second.firstChild,
          9
        );
        currentSelection = {
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => realSelection.getRangeAt(0),
          toString: () => shown(String(realSelection)),
        };
        await releaseMouse();
        const opened = view.state.text;
        expect(opened).toBe(shown("library is open.It closes"));

        appendTranslation(first, "譯：圖書館開著。");
        expect(String(currentSelection)).toContain("譯：圖書館開著。");
        expect(view.state.hasNewSelection()).toBe(false);

        // 框開著、又把同一段重新選一次（這次夾著譯文）：也是同一段
        await pressSelectionKey();
        expect(view.state.hasNewSelection()).toBe(false);

        // 再多選幾個字就是新的一段
        realSelection.extend(second.firstChild, 17);
        await pressSelectionKey();
        expect(view.state.hasNewSelection()).toBe(true);
        view.unmount();
      }
    );

    // 大小寫不同的兩個字是不同的字（例如德文的 Sie 與 sie）：沒有夾譯文時照樣分得出來
    test("只有大小寫不同的另一個字：算新的", async () => {
      const view = renderController({ triggerMode: "select" });
      const paragraph = createParagraph("Polish your Polish, polish it.");
      currentSelection = makeSelection("Polish", paragraph);
      await releaseMouse();
      expect(view.state.text).toBe("Polish");

      currentSelection = makeSelection("polish", paragraph);
      await pressSelectionKey();
      expect(view.state.hasNewSelection()).toBe(true);
      view.unmount();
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

  // 🔒 網頁能用程式選好任意文字（包括看不到的）再等使用者按快速鍵（見 libs/userSelection.js）
  describe("shortcut with a selection the user did not make", () => {
    test("網頁用程式選的字：開框、字填進原文欄位，不翻譯也不帶上下文", () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.showBox).toBe(true);
      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("library");
      expect(view.state.textContext).toBe("");
      expect(view.state.boxAutoFocus).toBe(true);
      view.unmount();
    });

    test("使用者用滑鼠選的、看得到：照舊一開框就翻", async () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await releaseMouse();

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("library");
      expect(view.state.draftText).toBe("");
      expect(view.state.textContext).toBe("The library is open.");
      view.unmount();
    });

    test.each([
      ["Shift + →", { key: "ArrowRight", shiftKey: true }],
      ["Shift + End", { key: "End", shiftKey: true }],
      ["Ctrl + A", { key: "a", ctrlKey: true }],
      ["⌘ + A", { key: "a", metaKey: true }],
    ])("使用者用鍵盤選的（%s）：一開框就翻", async (_name, init) => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await pressSelectionKey(init);

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("library");
      expect(view.state.draftText).toBe("");
      view.unmount();
    });

    test("點一下沒有改到選取（例如點按鈕、連結）：網頁事先選好的字不算使用者選的", async () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      pressMouse();
      await releaseMouse();

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("library");
      view.unmount();
    });

    test("按下之後選取變了（拖曳、連按兩下）：算使用者選的", async () => {
      const view = renderController();
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection("library", paragraph);
      pressMouse();
      currentSelection = makeSelection("open", paragraph);
      await releaseMouse();

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("open");
      expect(view.state.draftText).toBe("");
      view.unmount();
    });

    test("網頁在放開滑鼠後讀取選取的 200 毫秒裡換掉選取：快速鍵開框時不送出", async () => {
      const view = renderController();
      const paragraph = createParagraph("The library is open.");
      pressMouse();
      currentSelection = makeSelection("library", paragraph);
      await act(async () => {
        const event = new MouseEvent("mouseup", { bubbles: true, button: 0 });
        event.mockTrusted = true;
        window.dispatchEvent(event);
        currentSelection = makeSelection("open", paragraph);
        jest.advanceTimersByTime(200);
        await Promise.resolve();
      });

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("open");
      view.unmount();
    });

    test("按了選取鍵馬上按快速鍵（還沒輪到記錄）：一樣算使用者選的", () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      act(() => {
        const event = new KeyboardEvent("keydown", {
          bubbles: true,
          key: "ArrowRight",
          shiftKey: true,
        });
        event.mockTrusted = true;
        window.dispatchEvent(event);
      });

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("library");
      view.unmount();
    });

    test("網頁偽造的選取鍵不算", async () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await pressSelectionKey({ key: "ArrowRight", shiftKey: true }, false);

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("library");
      view.unmount();
    });

    // 單按方向鍵、PageDown 只是捲動，選取沒變：網頁事先選好的字不會因此變成使用者選的
    test.each([
      ["↓", { key: "ArrowDown" }],
      ["PageDown", { key: "PageDown" }],
      ["空白鍵", { key: " " }],
    ])("按 %s 捲動網頁不算選字", async (_name, init) => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await pressSelectionKey(init);

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.draftText).toBe("library");
      view.unmount();
    });

    test("使用者選完之後網頁換了選取：不送出", async () => {
      const view = renderController();
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection("library", paragraph);
      await releaseMouse();

      currentSelection = makeSelection("open", paragraph);
      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("open");
      view.unmount();
    });

    test("網頁沒動範圍、只換掉裡面的字：不送出", async () => {
      const view = renderController();
      const paragraph = createParagraph("The library is open.");
      const userSelection = makeSelection("library", paragraph);
      currentSelection = userSelection;
      await releaseMouse();

      currentSelection = { ...userSelection, toString: () => "secret" };
      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("secret");
      view.unmount();
    });

    test.each([
      ["捲到畫面下方之外", rectOf(10, 30, 900, 920)],
      ["捲到畫面上方之外", rectOf(10, 30, -60, -40)],
      ["沒有大小（例如字級 0）", rectOf(10, 10, 100, 100)],
    ])("使用者選的字%s：字先填進欄位、不送出", async (_name, movedRect) => {
      const view = renderController();
      const userSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      currentSelection = userSelection;
      await releaseMouse();

      const range = userSelection.getRangeAt(0);
      range.getClientRects = () => [movedRect];
      range.getBoundingClientRect = () => movedRect;
      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("library");
      view.unmount();
    });

    // 框裡已經是這份選取了（填在欄位裡、還沒翻）：再按一次要關得掉，不是重新填一次
    test("捲到畫面外的字填進欄位之後，再按一次快速鍵是關框", async () => {
      const view = renderController();
      const userSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      currentSelection = userSelection;
      await releaseMouse();
      const movedRect = rectOf(10, 30, 900, 920);
      userSelection.getRangeAt(0).getClientRects = () => [movedRect];
      expect(view.state.hasNewSelection()).toBe(true);

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.draftText).toBe("library");
      expect(view.state.hasNewSelection()).toBe(false);
      view.unmount();
    });

    // 草稿還沒翻過：使用者看到欄位裡的字之後，自己到網頁上選同一個字再按快速鍵，要翻，不是關框
    test("框裡是草稿，使用者自己選了同一個字：快速鍵直接翻", async () => {
      const view = renderController();
      const first = createParagraph("The library is open.");
      const second = createParagraph("We met at the library today.");
      currentSelection = makeSelection("library", first); // 網頁用程式選的
      act(() => {
        view.state.handleToggleTranbox();
      });
      expect(view.state.draftText).toBe("library");
      expect(view.state.hasNewSelection()).toBe(false);

      pressMouse();
      currentSelection = makeSelection("library", second);
      await releaseMouse();
      expect(view.state.hasNewSelection()).toBe(true);

      act(() => {
        view.state.handleToggleTranbox();
      });
      expect(view.state.text).toBe("library");
      expect(view.state.draftText).toBe("");
      // 翻好之後再按一次是關框
      expect(view.state.hasNewSelection()).toBe(false);
      view.unmount();
    });

    describe("網頁自己處理 mouseup", () => {
      // 使用者在 target 上放開滑鼠；onMouseUp 是網頁自己的處理
      const releaseOn = async (target, onMouseUp) => {
        target.addEventListener("mouseup", onMouseUp);
        await act(async () => {
          const event = new MouseEvent("mouseup", { bubbles: true, button: 0 });
          event.mockTrusted = true;
          target.dispatchEvent(event);
          jest.advanceTimersByTime(200);
          await Promise.resolve();
        });
      };

      // 有些網頁的對話框、編輯器不讓 mouseup 往外傳
      test("攔下來（停止冒泡）：使用者選的字照樣一開框就翻", async () => {
        const view = renderController();
        const paragraph = createParagraph("The library is open.");
        pressMouse();
        currentSelection = makeSelection("library", paragraph);
        await releaseOn(paragraph, (event) => event.stopPropagation());

        act(() => {
          view.state.handleToggleTranbox();
        });

        expect(view.state.text).toBe("library");
        expect(view.state.draftText).toBe("");
        view.unmount();
      });

      test("攔下來、而且這一下沒有改到選取：網頁事先選好的字還是不算", async () => {
        const view = renderController();
        const paragraph = createParagraph("The library is open.");
        currentSelection = makeSelection("library", paragraph);
        pressMouse();
        await releaseOn(paragraph, (event) => event.stopPropagation());

        act(() => {
          view.state.handleToggleTranbox();
        });

        expect(view.state.text).toBe("");
        expect(view.state.draftText).toBe("library");
        view.unmount();
      });

      test("把選取補齊成整個字：照補齊後的翻", async () => {
        const view = renderController();
        const paragraph = createParagraph("The library is open.");
        pressMouse();
        currentSelection = makeSelection("libr", paragraph);
        await releaseOn(paragraph, () => {
          currentSelection = makeSelection("library", paragraph);
        });

        act(() => {
          view.state.handleToggleTranbox();
        });

        expect(view.state.text).toBe("library");
        expect(view.state.draftText).toBe("");
        view.unmount();
      });
    });

    // Chrome 在網頁的 shadow DOM 裡選字時，範圍收合在宿主外面、量不到位置：看放開滑鼠的地方
    test("網頁元件（shadow DOM）裡用滑鼠選的字：放開滑鼠的地方在畫面上就照舊翻譯", async () => {
      const view = renderController();
      const host = document.createElement("div");
      document.body.appendChild(host);
      const zero = rectOf(0, 0, 0, 0);
      const collapsedRange = {
        startContainer: document.body,
        startOffset: 0,
        endContainer: document.body,
        endOffset: 0,
        collapsed: true,
        commonAncestorContainer: document.body,
        getBoundingClientRect: () => zero,
        getClientRects: () => [],
        cloneRange() {
          return { ...this };
        },
      };
      currentSelection = {
        isCollapsed: true,
        rangeCount: 1,
        anchorNode: document.body,
        focusNode: document.body,
        toString: () => "library",
        getRangeAt: () => collapsedRange,
      };
      await releaseMouse(100);

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("library");
      view.unmount();
    });

    test("選取已經不在了：照舊用最後一次用滑鼠選的字", async () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await releaseMouse();
      currentSelection = null;

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("library");
      expect(view.state.draftText).toBe("");
      view.unmount();
    });

    test("選取已經不在了：網頁事先選好、使用者只是點了一下的字，也先填進欄位", async () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      pressMouse();
      await releaseMouse();
      currentSelection = null;

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("library");
      view.unmount();
    });

    test("選取已經不在了：網頁在放開滑鼠後的 200 毫秒裡換掉、之後再清掉的選取，也先填進欄位", async () => {
      const view = renderController();
      const paragraph = createParagraph("The library is open.");
      pressMouse();
      currentSelection = makeSelection("library", paragraph);
      await act(async () => {
        const event = new MouseEvent("mouseup", { bubbles: true, button: 0 });
        event.mockTrusted = true;
        window.dispatchEvent(event);
        currentSelection = makeSelection("open", paragraph);
        jest.advanceTimersByTime(200);
        await Promise.resolve();
      });
      currentSelection = null;

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("open");
      view.unmount();
    });

    test("選取已經不在了：記下時就看不到的字（在畫面外），也先填進欄位", async () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(10, 30, 900, 920)
      );
      await releaseMouse();
      currentSelection = null;

      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.text).toBe("");
      expect(view.state.draftText).toBe("library");
      view.unmount();
    });

    test("選取已經不在了：已經送去翻譯過的字，照舊直接翻", async () => {
      const view = renderController();
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      await pressSelectionKey();
      act(() => {
        view.state.handleToggleTranbox();
      });
      expect(view.state.text).toBe("library");
      act(() => {
        view.state.setShowBox(false);
      });

      currentSelection = null;
      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.showBox).toBe(true);
      expect(view.state.text).toBe("library");
      expect(view.state.draftText).toBe("");
      view.unmount();
    });

    test("草稿送出（翻譯框的 setText）之後就是一般的翻譯；之後選字開框不會留著舊草稿", async () => {
      const view = renderController();
      const paragraph = createParagraph("The library is open.");
      currentSelection = makeSelection("library", paragraph);
      act(() => {
        view.state.handleToggleTranbox();
      });
      expect(view.state.draftText).toBe("library");

      act(() => {
        view.state.setText("library");
      });
      expect(view.state.text).toBe("library");
      expect(view.state.draftText).toBe("");

      // 再開一次草稿，接著用滑鼠選字按翻譯按鈕：草稿清掉
      act(() => {
        view.state.setShowBox(false);
      });
      currentSelection = makeSelection("open", paragraph);
      act(() => {
        view.state.handleToggleTranbox();
      });
      expect(view.state.draftText).toBe("open");
      await releaseMouse();
      act(() => {
        view.state.handleOpenTranbox();
      });
      expect(view.state.text).toBe("open");
      expect(view.state.draftText).toBe("");
      view.unmount();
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

    // 框的高度只在這一次收小（boxPlacement）：寫回 boxSize 的話，每查一個字就矮一截
    test("連續查五個字：每一次都從使用者要的高度重新算，不會越查越矮", async () => {
      const view = renderController({
        triggerMode: "select",
        boxOffsetY: 10,
        boxSize: { w: 320, h: 600 },
      });
      const paragraph = createParagraph("one two three four five");
      const lookup = async (word, top) => {
        currentSelection = makeSelection(
          word,
          paragraph,
          rectOf(1300, 1360, top, top + 20)
        );
        await releaseMouse(1330);
        return view.setBoxPlacement.mock.lastCall[0];
      };

      // 視窗高 768。靠上面的字：放下面，用下面剩下的高度
      const first = await lookup("one", 100);
      expect(first).toEqual({ auto: true, y: 122, maxHeight: 594 });
      // 靠下面的字：放上面，固定住底邊
      const second = await lookup("two", 640);
      expect(second).toEqual({
        auto: true,
        y: 638,
        above: true,
        maxHeight: 586,
      });
      // 之後同樣高度的字，結果和第一次一模一樣
      expect(await lookup("three", 100)).toEqual(first);
      expect(await lookup("four", 640)).toEqual(second);
      expect(await lookup("five", 100)).toEqual(first);
      expect(view.setBoxSize).not.toHaveBeenCalled();
      view.unmount();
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

    test("用滑鼠選完、譯文才插進選取範圍，再按快速鍵：還是放開滑鼠的那一頁", async () => {
      const controller = renderController();
      const first = createParagraph("A long paragraph.");
      const second = createParagraph("Another one.");
      realSelection.setBaseAndExtent(first.firstChild, 0, second.firstChild, 7);
      const range = realSelection.getRangeAt(0);
      range.getBoundingClientRect = () => union;
      range.getClientRects = () => [...onThirdPage, ...onFourthPage];
      currentSelection = realSelection;
      await releaseMouse(1900);

      appendTranslation(first, "譯：很長的一段。");
      expect(String(realSelection)).toContain("譯：很長的一段。");
      act(() => {
        controller.state.handleToggleTranbox();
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

  // 固定位置（標題列的「釘住」，預設）：框停在使用者放的地方，真的蓋到剛選的字才挪開。
  // jsdom 的視窗是 1024x768；框的內容 600x400，外框 616x452
  describe("on an ordinary page with the box pinned in place", () => {
    const PINNED = {
      triggerMode: "select",
      boxSize: { w: 600, h: 400 },
      boxPosition: { x: 200, y: 150 },
    };
    const selectWordAt = async (left, top) => {
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(left, left + 60, top, top + 20)
      );
      await releaseMouse(left + 30);
    };
    // 選左邊的字（80～140）查一次，回傳框這一次的擺法
    const lookupAtLeft = async (options) => {
      const view = renderController({ ...PINNED, ...options });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(80, 140, 200, 220)
      );
      await releaseMouse(110);
      const placement = view.setBoxPlacement.mock.lastCall[0];
      view.unmount();
      return placement;
    };
    // jsdom 量不到文字：假裝那一段的每一行字在這些地方
    const showTextLines = (...lines) => {
      Range.prototype.getClientRects = () => lines;
    };
    afterEach(() => {
      delete Range.prototype.getClientRects;
    });

    test("蓋到選取的字：只有這一次挪開，使用者放的位置與大小不變", async () => {
      const view = renderController(PINNED);
      // 右邊、左邊、下面、上面都放不下完整的框：放到比較空的上面，高度收小
      await selectWordAt(480, 400);

      expect(view.state.showBox).toBe(true);
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({
        auto: true,
        x: 200,
        y: 400,
        above: true,
        maxHeight: 348,
      });
      expect(view.setBoxPosition).not.toHaveBeenCalled();
      expect(view.setBoxSize).not.toHaveBeenCalled();
      view.unmount();
    });

    test("字的右邊放得下框，但會蓋住同一行後面的字：改放在這一行的下面", async () => {
      const view = renderController(PINNED);
      // 這一行的字從 40 排到 980；選的字在左邊，右邊還有 1024 - 260 = 764
      showTextLines(rectOf(40, 980, 200, 220), rectOf(40, 980, 230, 250));
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(200, 260, 200, 220)
      );
      await releaseMouse(230);

      // 下面有 768 - 220 = 548：放得下完整的 452
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({
        auto: true,
        x: 200,
        y: 220,
        maxHeight: 400,
      });
      view.unmount();
    });

    test("沒蓋到那個字、只蓋到同一行後面的字：框在預設的位置才讓開，使用者自己放的不動", async () => {
      // 這一行的字從 40 排到 980；選的字在最左邊，框在 200～816
      showTextLines(rectOf(40, 980, 200, 220));

      expect(await lookupAtLeft({ isOwnPlace: false })).toEqual({
        auto: true,
        x: 200,
        y: 220,
        maxHeight: 400,
      });
      expect(await lookupAtLeft({ isOwnPlace: true })).toEqual({ auto: true });
    });

    // 段落、清單項目的外框和欄位一樣寬，不管那一行實際有幾個字：照外框量的話，
    // 查單字清單、短標題、段落最後一行的字，框每次都白白挪開、縮矮
    test("那一行的字很短、右邊是空的：框不動", async () => {
      // 上一行排到 980，選的那一行只到 190。行距很小，兩行的字上下重疊 3px
      showTextLines(rectOf(40, 980, 181, 203), rectOf(40, 190, 200, 220));

      expect(await lookupAtLeft({ isOwnPlace: false })).toEqual({ auto: true });
    });

    // 內容少的框可以拖到視窗最下面，下一次的內容不一定那麼少
    test("使用者放得很低：查字、開空白的框時往上移到看得到內容，他放的位置不變", async () => {
      // 視窗高 768：內容區 240 高的框（外框 292）最低放在 476
      const low = { ...PINNED, boxPosition: { x: 200, y: 700 } };
      const view = renderController(low);
      await selectWordAt(480, 60);
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({
        auto: true,
        y: 476,
      });
      expect(view.setBoxPosition).not.toHaveBeenCalled();
      view.unmount();

      currentSelection = makeSelection("", null);
      const empty = renderController(low);
      act(() => {
        empty.state.handleToggleTranbox();
      });
      expect(empty.setBoxPlacement).toHaveBeenLastCalledWith({ y: 476 });
      empty.unmount();
    });

    // 標題列用它擋掉連點的第二下（見 Selection/TranBox.js）
    test("框開著時換查下一個字：記下重新擺框的時間", async () => {
      const view = renderController(PINNED);
      const now = jest.spyOn(Date, "now");
      now.mockReturnValue(5000);
      await selectWordAt(480, 60);
      expect(view.state.openedAt).toBe(5000);

      now.mockReturnValue(9000);
      await selectWordAt(300, 60);
      expect(view.state.showBox).toBe(true);
      expect(view.state.openedAt).toBe(9000);
      now.mockRestore();
      view.unmount();
    });

    test("下一次沒蓋到：回到使用者放的位置", async () => {
      const view = renderController(PINNED);
      await selectWordAt(480, 400);
      await selectWordAt(480, 60);

      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({ auto: true });
      expect(view.setBoxPosition).not.toHaveBeenCalled();
      view.unmount();
    });

    test("選完字之後網頁捲動過才按翻譯按鈕：照字現在的位置判斷", async () => {
      const view = renderController({ ...PINNED, triggerMode: "click" });
      const paragraph = createParagraph("The library is open.");
      let rect = rectOf(480, 540, 60, 80);
      const selection = makeSelection("library", paragraph);
      const range = selection.getRangeAt(0);
      range.getBoundingClientRect = () => rect;
      range.getClientRects = () => [rect];
      currentSelection = selection;
      await releaseMouse(500);

      // 捲動之後，字跑到框的底下
      rect = rectOf(480, 540, 400, 420);
      act(() => {
        view.state.handleOpenTranbox();
      });

      expect(view.setBoxPlacement).toHaveBeenLastCalledWith(
        expect.objectContaining({ y: 400, above: true })
      );
      view.unmount();
    });

    test("右鍵選單的文字沒有位置資料：不挪", () => {
      const view = renderController(PINNED);
      act(() => {
        view.state.handleOpenTranbox("library");
      });

      expect(view.state.showBox).toBe(true);
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({ auto: true });
      expect(view.setBoxPosition).not.toHaveBeenCalled();
      view.unmount();
    });

    test("快速鍵開空白的框：沒有要避開的字，停在使用者放的位置", async () => {
      const view = renderController(PINNED);
      act(() => {
        view.state.handleToggleTranbox();
      });

      expect(view.state.showBox).toBe(true);
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith(null);
      view.unmount();
    });
  });

  // 翻譯按鈕要整顆看得到、按得到。jsdom 的視窗是 1024x768，按鈕 24x24
  describe("translate button near the edges", () => {
    const selectWord = (rect) => {
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rect
      );
    };

    test("畫面最後一行的字：按鈕放到字的上面。座標先扣掉偏移，按鈕自己會加回去", async () => {
      const view = renderController({
        tranboxSetting: { btnOffsetX: 4, btnOffsetY: 6 },
      });
      selectWord(rectOf(300, 360, 740, 760));
      await releaseMouse();

      // 畫出來在 (364, 710)：下緣 734，離字的上緣 6px
      expect(view.state.position).toEqual({ x: 360, y: 704 });
      view.unmount();
    });

    test.each([
      ["固定位置", "fixed", { x: 1776, y: 120 }],
      // 滑鼠在 (1790, 60)，右邊放不下就放到滑鼠的左邊
      ["滑鼠位置", "mouse", { x: 1754, y: 72 }],
    ])(
      "閱讀器章節、頁面最右邊的字（%s）：按鈕不跨到下一頁",
      async (_name, btnPositionMode, expected) => {
        getReaderPageBounds.mockReturnValue(PAGE);
        const view = renderController({ tranboxSetting: { btnPositionMode } });
        selectWord(rectOf(1740, 1790));
        await releaseMouse(1790);

        expect(view.state.position).toEqual(expected);
        view.unmount();
      }
    );
  });

  describe("window resized while the box is open", () => {
    const resizeTo = (width, height) => {
      act(() => {
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          writable: true,
          value: width,
        });
        Object.defineProperty(window, "innerHeight", {
          configurable: true,
          writable: true,
          value: height,
        });
        window.dispatchEvent(new Event("resize"));
        jest.advanceTimersByTime(100);
      });
    };
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;

    afterEach(() => {
      resizeTo(originalInnerWidth, originalInnerHeight);
    });

    const openBox = async (props) => {
      const view = renderController({
        triggerMode: "select",
        boxSize: { w: 320, h: 600 },
        boxPlacement: { auto: true },
        ...props,
      });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        rectOf(1300, 1360, 300, 320)
      );
      await releaseMouse(1330);
      view.setBoxPlacement.mockClear();
      view.setBoxPosition.mockClear();
      return view;
    };

    test("章節變矮：照同一個字、新的高度重新擺", async () => {
      getReaderPageBounds.mockReturnValue(PAGE);
      const view = await openBox();

      resizeTo(3000, 500);

      // 下面只剩 180，改放上面
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({
        auto: true,
        y: 300,
        above: true,
        maxHeight: 248,
      });
      view.unmount();
    });

    test("使用者自己拖過、或框已經關掉：不重新擺", async () => {
      getReaderPageBounds.mockReturnValue(PAGE);
      const moved = await openBox({ boxPlacement: { maxHeight: 300 } });
      resizeTo(3000, 500);
      expect(moved.setBoxPlacement).not.toHaveBeenCalled();
      moved.unmount();

      const closed = await openBox();
      act(() => {
        closed.state.setShowBox(false);
      });
      resizeTo(3000, 600);
      expect(closed.setBoxPlacement).not.toHaveBeenCalled();
      closed.unmount();
    });

    // 章節不知道閱讀器露出哪一頁：跟著字跑到別頁，框可能整個不見
    test("重新分頁後那個字換了一頁：框不跟過去", async () => {
      getReaderPageBounds.mockReturnValue(PAGE);
      const view = await openBox({ boxPosition: { x: 1330, y: 0 } });
      // 頁寬變成 500：字在 1000～1500 那一頁，框的中心在 1500～2000 那一頁
      getReaderPageBounds.mockImplementation((x) => ({
        left: x < 1450 ? 1000 : 1500,
        width: 500,
      }));

      resizeTo(2500, 700);

      expect(view.setBoxPlacement).not.toHaveBeenCalled();
      expect(view.setBoxPosition).not.toHaveBeenCalled();
      view.unmount();
    });

    test("那個字已經捲到畫面外：框留在原地", async () => {
      const view = renderController({
        triggerMode: "select",
        followSelection: true,
        boxPlacement: { auto: true },
      });
      const selection = makeSelection(
        "library",
        createParagraph("The library is open.")
      );
      const range = selection.getRangeAt(0);
      let rect = rectOf(300, 360, 100, 120);
      range.getBoundingClientRect = () => rect;
      range.getClientRects = () => [rect];
      currentSelection = selection;
      await releaseMouse(330);
      view.setBoxPosition.mockClear();

      rect = rectOf(300, 360, -500, -480);
      resizeTo(1024, 700);

      expect(view.setBoxPosition).not.toHaveBeenCalled();
      view.unmount();
    });

    // 把網頁放大也是視窗變小（CSS 像素變少）：關閉、釘選那排按鈕會跟著框跑到畫面外
    describe("自動挪開的框，那個字已經捲到畫面外", () => {
      const openAwayFromWord = async (boxPlacement) => {
        resizeTo(1440, 900);
        const view = renderController({
          triggerMode: "select",
          boxSize: { w: 800, h: 600 },
          boxPosition: { x: 100, y: 40 },
          boxPlacement,
        });
        const selection = makeSelection(
          "library",
          createParagraph("The library is open.")
        );
        const range = selection.getRangeAt(0);
        let rect = rectOf(300, 360, 100, 120);
        range.getBoundingClientRect = () => rect;
        range.getClientRects = () => [rect];
        currentSelection = selection;
        await releaseMouse(330);
        view.setBoxPlacement.mockClear();
        rect = rectOf(300, 360, -500, -480);
        return view;
      };

      test.each([
        ["視窗變窄，右邊放不下", { x: 459, y: 124, maxHeight: 600 }, 900, 900],
        ["視窗變矮，下面放不下", { x: 100, y: 390, maxHeight: 400 }, 1440, 520],
        [
          "視窗變矮，固定住的底邊在畫面外",
          { x: 100, y: 560, above: true, maxHeight: 400 },
          1440,
          500,
        ],
      ])("%s：回到使用者放的位置", async (_name, spot, width, height) => {
        const view = await openAwayFromWord({ auto: true, ...spot });

        resizeTo(width, height);

        expect(view.setBoxPlacement).toHaveBeenLastCalledWith({ auto: true });
        view.unmount();
      });

      test("還整個放得下：留在原地", async () => {
        const view = await openAwayFromWord({
          auto: true,
          x: 459,
          y: 124,
          maxHeight: 600,
        });

        resizeTo(1300, 800);

        expect(view.setBoxPlacement).not.toHaveBeenCalled();
        view.unmount();
      });
    });

    test("閱讀器重新分頁後那個字換了一頁，框又放不下了：回到上次的位置", async () => {
      getReaderPageBounds.mockReturnValue(PAGE);
      const view = await openBox({
        boxPosition: { x: 1330, y: 0 },
        boxPlacement: { auto: true, y: 330, maxHeight: 300 },
      });
      getReaderPageBounds.mockImplementation((x) => ({
        left: x < 1450 ? 1000 : 1500,
        width: 500,
      }));

      resizeTo(2500, 420);

      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({ auto: true });
      expect(view.setBoxPosition).not.toHaveBeenCalled();
      view.unmount();
    });
  });
});
