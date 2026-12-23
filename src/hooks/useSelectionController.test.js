import { useEffect } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { APP_CONSTS } from "../config";
import { TRANBOX_RESULT_ATTR } from "../libs/tranboxResult";
import useSelectionController from "./useSelectionController";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../libs/mobile", () => ({
  isMobile: false,
}));
// 🔒 劃詞只認使用者真實的放開滑鼠；jsdom 無法把事件設成 isTrusted，
// 帶 mockTrusted 標記的事件視為真實操作
jest.mock("../libs/trustedEvent", () => {
  const actual = jest.requireActual("../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

function makeSelection(text, container, rectOverride) {
  const rect = rectOverride || {
    left: 10,
    right: 30,
    bottom: 40,
  };
  const node = container?.firstChild || container;
  const range = {
    commonAncestorContainer: node,
    getBoundingClientRect: () => rect,
    getClientRects: () => [rect],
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

/**
 * 在面板裡建立一個標成譯文閱讀區塊的元素（對應 TranCont 的譯文 Typography）。
 */
function createResultBlock(text, parent) {
  const block = document.createElement("div");
  block.setAttribute(TRANBOX_RESULT_ATTR, "");
  block.textContent = text;
  parent.appendChild(block);
  return block;
}

function createParagraph(text, parent = document.body) {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  parent.appendChild(paragraph);
  return paragraph;
}

function createPanelTarget() {
  const host = document.createElement("div");
  host.id = APP_CONSTS.boxID;
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });
  const wrapper = document.createElement("div");
  wrapper.className = `${APP_CONSTS.boxID}_wrapper`;
  shadow.appendChild(wrapper);

  return { host, shadow, wrapper };
}

function TestController({
  onState,
  triggerMode = "click",
  tranboxInteractMode = "-",
  followSelection = false,
  boxOffsetY = 0,
  boxSize = { w: 320, h: 240 },
  setBoxPosition = jest.fn(),
  setBoxPlacement = jest.fn(),
}) {
  const state = useSelectionController({
    tranboxSetting: {
      triggerMode,
      hideTranBtn: false,
      btnPositionMode: "fixed",
      btnOffsetX: 0,
      btnOffsetY: 0,
      tranboxInteractMode,
    },
    followSelection,
    boxOffsetX: 0,
    boxOffsetY,
    boxSize,
    boxPosition: { x: 0, y: 0 },
    setBoxPosition,
    boxPlacement: null,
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
  const setBoxPosition = props.setBoxPosition || jest.fn();
  const setBoxPlacement = jest.fn();
  let currentState;

  act(() => {
    root.render(
      <TestController
        onState={(state) => (currentState = state)}
        setBoxPosition={setBoxPosition}
        setBoxPlacement={setBoxPlacement}
        {...props}
      />
    );
  });

  return {
    root,
    setBoxPosition,
    setBoxPlacement,
    get state() {
      return currentState;
    },
  };
}

async function dispatchWindowMouseup(delay = 200, { trusted = true } = {}) {
  await act(async () => {
    const event = new MouseEvent("mouseup", { bubbles: true, button: 0 });
    if (trusted) event.mockTrusted = true;
    window.dispatchEvent(event);
    jest.advanceTimersByTime(delay);
    await Promise.resolve();
  });
}

async function dispatchPanelMouseup(
  target,
  composedPath,
  { trusted = true } = {}
) {
  await act(async () => {
    const event = new MouseEvent("mouseup", {
      bubbles: true,
      composed: true,
      button: 0,
    });
    if (trusted) event.mockTrusted = true;
    Object.defineProperty(event, "pageX", { value: 120 });
    Object.defineProperty(event, "pageY", { value: 160 });
    Object.defineProperty(event, "composedPath", {
      value: () => composedPath,
    });

    target.dispatchEvent(event);
    jest.runOnlyPendingTimers();
    await Promise.resolve();
  });
}

describe("useSelectionController", () => {
  let currentSelection;
  let windowGetSelectionSpy;
  let documentGetSelectionSpy;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = "";
    currentSelection = null;
    windowGetSelectionSpy = jest
      .spyOn(window, "getSelection")
      .mockImplementation(() => currentSelection);
    documentGetSelectionSpy = jest
      .spyOn(document, "getSelection")
      .mockImplementation(() => currentSelection);
  });

  afterEach(() => {
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
    windowGetSelectionSpy.mockRestore();
    documentGetSelectionSpy.mockRestore();
    jest.useRealTimers();
  });

  test("keeps page selections pending until the trigger button in click mode", async () => {
    const controller = renderController();
    const pageParagraph = createParagraph("The library is open.");

    currentSelection = makeSelection("library", pageParagraph);
    await dispatchWindowMouseup();

    expect(controller.state.selectedText).toBe("library");
    expect(controller.state.text).toBe("");
    expect(controller.state.textContext).toBe("");
    expect(controller.state.showBtn).toBe(true);
    expect(controller.state.showBox).toBe(false);

    act(() => {
      controller.state.handleOpenTranbox();
    });

    expect(controller.state.text).toBe("library");
    expect(controller.state.textContext).toBe("The library is open.");
    expect(controller.state.showBox).toBe(true);

    act(() => {
      controller.root.unmount();
    });
  });

  test("keeps existing context when a later page mouseup has an empty selection", async () => {
    const controller = renderController();
    const pageParagraph = createParagraph("The library is open.");

    currentSelection = makeSelection("library", pageParagraph);
    await dispatchWindowMouseup();

    act(() => {
      controller.state.handleOpenTranbox();
    });

    expect(controller.state.textContext).toBe("The library is open.");
    expect(controller.state.showBox).toBe(true);

    currentSelection = makeSelection("", null);
    await dispatchWindowMouseup();

    expect(controller.state.text).toBe("library");
    expect(controller.state.textContext).toBe("The library is open.");

    act(() => {
      controller.root.unmount();
    });
  });

  test("ignores panel control clicks when preserving the current selection context", async () => {
    const controller = renderController();
    const pageParagraph = createParagraph("The library is open.");
    const { host, shadow, wrapper } = createPanelTarget();
    const tab = document.createElement("button");

    tab.setAttribute("role", "tab");
    wrapper.appendChild(tab);
    Object.defineProperty(shadow, "getSelection", {
      configurable: true,
      value: () => currentSelection,
    });

    currentSelection = makeSelection("library", pageParagraph);
    await dispatchWindowMouseup();

    act(() => {
      controller.state.handleOpenTranbox();
    });

    currentSelection = makeSelection(
      "Other",
      createParagraph("Other panel text.", wrapper)
    );
    await dispatchPanelMouseup(tab, [
      tab,
      wrapper,
      shadow,
      host,
      document.body,
      document,
      window,
    ]);

    expect(controller.state.text).toBe("library");
    expect(controller.state.selectedText).toBe("library");
    expect(controller.state.textContext).toBe("The library is open.");

    act(() => {
      controller.root.unmount();
    });
  });

  test("keeps panel text selections pending until the trigger button in click mode", async () => {
    const controller = renderController();
    const pageParagraph = createParagraph("The library is open.");
    const { host, shadow, wrapper } = createPanelTarget();
    const panelParagraph = createParagraph(
      "Panel selected word context.",
      wrapper
    );

    Object.defineProperty(shadow, "getSelection", {
      configurable: true,
      value: () => currentSelection,
    });

    currentSelection = makeSelection("library", pageParagraph);
    await dispatchWindowMouseup();

    act(() => {
      controller.state.handleOpenTranbox();
    });

    currentSelection = makeSelection("selected", panelParagraph);
    await dispatchPanelMouseup(panelParagraph, [
      panelParagraph,
      wrapper,
      shadow,
      host,
      document.body,
      document,
      window,
    ]);

    expect(controller.state.text).toBe("library");
    expect(controller.state.selectedText).toBe("selected");
    expect(controller.state.textContext).toBe("The library is open.");
    expect(controller.state.showBtn).toBe(true);

    act(() => {
      controller.state.handleOpenTranbox();
    });

    expect(controller.state.text).toBe("selected");
    expect(controller.state.textContext).toBe("Panel selected word context.");

    act(() => {
      controller.root.unmount();
    });
  });

  test("opens panel selections directly in panel interact click mode", async () => {
    const controller = renderController({ tranboxInteractMode: "click" });
    const pageParagraph = createParagraph("The library is open.");
    const { host, shadow, wrapper } = createPanelTarget();
    const panelParagraph = createParagraph(
      "Panel selected word context.",
      wrapper
    );

    Object.defineProperty(shadow, "getSelection", {
      configurable: true,
      value: () => currentSelection,
    });

    currentSelection = makeSelection("library", pageParagraph);
    await dispatchWindowMouseup();

    act(() => {
      controller.state.handleOpenTranbox();
    });

    currentSelection = makeSelection("selected", panelParagraph);
    await dispatchPanelMouseup(panelParagraph, [
      panelParagraph,
      wrapper,
      shadow,
      host,
      document.body,
      document,
      window,
    ]);

    expect(controller.state.text).toBe("selected");
    expect(controller.state.textContext).toBe("Panel selected word context.");
    expect(controller.state.showBtn).toBe(false);

    act(() => {
      controller.root.unmount();
    });
  });

  test("uses the pointer position when a panel selection has an empty rect", async () => {
    const controller = renderController();
    const { host, shadow, wrapper } = createPanelTarget();
    const panelParagraph = createParagraph(
      "Panel selected word context.",
      wrapper
    );

    Object.defineProperty(shadow, "getSelection", {
      configurable: true,
      value: () => currentSelection,
    });

    currentSelection = makeSelection("selected", panelParagraph, {
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
      width: 0,
      height: 0,
    });
    await dispatchPanelMouseup(panelParagraph, [
      panelParagraph,
      wrapper,
      shadow,
      host,
      document.body,
      document,
      window,
    ]);

    expect(controller.state.showBtn).toBe(true);
    expect(controller.state.position.x).toBeGreaterThan(0);
    expect(controller.state.position.y).toBeGreaterThan(0);

    act(() => {
      controller.root.unmount();
    });
  });

  test("updates text immediately for page and panel selections in select mode", async () => {
    const controller = renderController({ triggerMode: "select" });
    const pageParagraph = createParagraph("The library is open.");
    const { host, shadow, wrapper } = createPanelTarget();
    const panelParagraph = createParagraph(
      "Panel selected word context.",
      wrapper
    );

    Object.defineProperty(shadow, "getSelection", {
      configurable: true,
      value: () => currentSelection,
    });

    currentSelection = makeSelection("library", pageParagraph);
    await dispatchWindowMouseup();

    expect(controller.state.text).toBe("library");
    expect(controller.state.textContext).toBe("The library is open.");
    expect(controller.state.showBox).toBe(true);

    currentSelection = makeSelection("selected", panelParagraph);
    await dispatchPanelMouseup(panelParagraph, [
      panelParagraph,
      wrapper,
      shadow,
      host,
      document.body,
      document,
      window,
    ]);

    expect(controller.state.text).toBe("selected");
    expect(controller.state.textContext).toBe("Panel selected word context.");

    act(() => {
      controller.root.unmount();
    });
  });

  // 按鈕正好出現在滑鼠底下的話，原地再點一下（平常是取消選取）就會把文字送出去
  test("選到畫面最下面一行、放開滑鼠：翻譯按鈕不在滑鼠底下", async () => {
    window.innerHeight = 500;
    const originalScrollY = window.scrollY;
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      writable: true,
      value: 1000,
    });
    const controller = renderController();
    const rectOf = (left, top, right, bottom) => ({
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    });
    const lastLine = rectOf(20, 470, 300, 495);
    currentSelection = makeSelection(
      "Several lines of text",
      createParagraph("Several lines of text"),
      rectOf(20, 400, 600, 495)
    );
    currentSelection.getRangeAt().getClientRects = () => [
      rectOf(20, 400, 600, 425),
      lastLine,
    ];

    await act(async () => {
      const event = new MouseEvent("mouseup", { bubbles: true, button: 0 });
      event.mockTrusted = true;
      // 整份文件的座標：視窗往下捲了 1000
      Object.defineProperty(event, "pageX", { value: 301 });
      Object.defineProperty(event, "pageY", { value: 1482 });
      window.dispatchEvent(event);
      jest.advanceTimersByTime(200);
      await Promise.resolve();
    });

    expect(controller.state.showBtn).toBe(true);
    // 在最後一行的右邊，離滑鼠 12px
    expect(controller.state.position).toEqual({ x: 313, y: 1470.5 });
    act(() => controller.root.unmount());
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      writable: true,
      value: originalScrollY,
    });
  });

  describe("🔒 網頁偽造的放開滑鼠", () => {
    test("不會拿網頁自己選好的文字劃詞（點擊按鈕模式不冒出按鈕）", async () => {
      const view = renderController();
      const pageParagraph = createParagraph("Text chosen by the page.");

      currentSelection = makeSelection("chosen", pageParagraph);
      await dispatchWindowMouseup(200, { trusted: false });

      expect(view.state.selectedText).toBe("");
      expect(view.state.showBtn).toBe(false);

      act(() => {
        view.root.unmount();
      });
    });

    test("劃詞即翻譯模式下也不會開框翻譯", async () => {
      const view = renderController({ triggerMode: "select" });
      const pageParagraph = createParagraph("Text chosen by the page.");

      currentSelection = makeSelection("chosen", pageParagraph);
      await dispatchWindowMouseup(200, { trusted: false });

      expect(view.state.text).toBe("");
      expect(view.state.showBox).toBe(false);

      act(() => {
        view.root.unmount();
      });
    });

    test("翻譯框內單擊翻譯模式下，框內偽造的放開滑鼠不會重新翻譯", async () => {
      const view = renderController({ tranboxInteractMode: "click" });
      const pageParagraph = createParagraph("The library is open.");
      const { host, shadow, wrapper } = createPanelTarget();
      const panelParagraph = createParagraph(
        "Panel selected word context.",
        wrapper
      );
      Object.defineProperty(shadow, "getSelection", {
        configurable: true,
        value: () => currentSelection,
      });

      currentSelection = makeSelection("library", pageParagraph);
      await dispatchWindowMouseup();
      act(() => {
        view.state.handleOpenTranbox();
      });
      expect(view.state.text).toBe("library");

      currentSelection = makeSelection("selected", panelParagraph);
      await dispatchPanelMouseup(
        panelParagraph,
        [
          panelParagraph,
          wrapper,
          shadow,
          host,
          document.body,
          document,
          window,
        ],
        { trusted: false }
      );

      expect(view.state.text).toBe("library");

      act(() => {
        view.root.unmount();
      });
    });
  });

  describe("跟隨選取：框放在選取文字的下面或上面，不蓋住它", () => {
    // 視窗高 500，選取文字在 top～bottom，使用者要的內容區高 h、縱向偏移 10
    async function selectWithFollow({ top, bottom, h }) {
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        writable: true,
        value: 500,
      });
      const view = renderController({
        followSelection: true,
        boxOffsetY: 10,
        boxSize: { w: 320, h },
      });
      currentSelection = makeSelection(
        "library",
        createParagraph("The library is open."),
        { left: 10, right: 30, top, bottom, width: 20, height: bottom - top }
      );
      await dispatchWindowMouseup();
      return view;
    }

    test("下面放得下：貼著選取文字的下緣，高度收在剩下的空間", async () => {
      const view = await selectWithFollow({ top: 100, bottom: 120, h: 480 });

      // 看得到的框離文字 10px：外圍的拉伸區佔 8px，外框再往下 2px
      expect(view.setBoxPosition).toHaveBeenLastCalledWith({ x: 20, y: 122 });
      // 500 - 122 - 標題列與上下拉伸區 52
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({
        auto: true,
        y: 122,
        maxHeight: 326,
      });
      act(() => view.root.unmount());
    });

    test("靠近視窗底部：放到上面，固定住底邊往上長", async () => {
      const view = await selectWithFollow({ top: 420, bottom: 440, h: 200 });

      // 底邊在 420 - 2；最高時的頂邊 418 - (200 + 52)
      expect(view.setBoxPosition).toHaveBeenLastCalledWith({ x: 20, y: 166 });
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({
        auto: true,
        y: 418,
        above: true,
        maxHeight: 200,
      });
      act(() => view.root.unmount());
    });

    test("框比視窗還高：高度收到上面剩下的空間，不蓋住選取文字", async () => {
      const view = await selectWithFollow({ top: 420, bottom: 440, h: 600 });

      expect(view.setBoxPosition).toHaveBeenLastCalledWith({ x: 20, y: 0 });
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({
        auto: true,
        y: 418,
        above: true,
        maxHeight: 366,
      });
      act(() => view.root.unmount());
    });

    test("選了整個畫面、上下都沒地方：貼著頂端用完整的高度", async () => {
      const view = await selectWithFollow({ top: 10, bottom: 490, h: 200 });

      expect(view.setBoxPosition).toHaveBeenLastCalledWith({ x: 20, y: 0 });
      expect(view.setBoxPlacement).toHaveBeenLastCalledWith({
        auto: true,
        y: 0,
      });
      act(() => view.root.unmount());
    });
  });

  describe("譯文閱讀區塊裡的選字（為了閱讀或複製）不當成新的劃詞", () => {
    /**
     * 先劃一段網頁文字並開啟翻譯框，再在框裡建立一個譯文閱讀區塊。
     */
    async function openBoxWithResult(controller) {
      const pageParagraph = createParagraph("The library is open.");
      const panel = createPanelTarget();
      const result = createResultBlock("圖書館開著。", panel.wrapper);

      Object.defineProperty(panel.shadow, "getSelection", {
        configurable: true,
        value: () => currentSelection,
      });

      currentSelection = makeSelection("library", pageParagraph);
      await dispatchWindowMouseup();
      act(() => {
        controller.state.handleOpenTranbox();
      });

      return { ...panel, result };
    }

    const panelPath = ({ wrapper, shadow, host }, ...inner) => [
      ...inner,
      wrapper,
      shadow,
      host,
      document.body,
      document,
      window,
    ];

    test("劃詞即翻譯模式下選取部分譯文，不會改掉正在翻譯的文字", async () => {
      const controller = renderController({ triggerMode: "select" });
      const panel = await openBoxWithResult(controller);
      expect(controller.state.text).toBe("library");

      currentSelection = makeSelection("圖書館", panel.result);
      await dispatchPanelMouseup(panel.result, panelPath(panel, panel.result));

      expect(controller.state.text).toBe("library");
      expect(controller.state.textContext).toBe("The library is open.");
      expect(controller.state.showBox).toBe(true);

      act(() => {
        controller.root.unmount();
      });
    });

    test("拖曳選字超出譯文區塊才放開滑鼠，一樣不會改掉正在翻譯的文字", async () => {
      const controller = renderController({ triggerMode: "select" });
      const panel = await openBoxWithResult(controller);

      // 選區起點在譯文裡，放開滑鼠的位置落在區塊下方的留白
      currentSelection = makeSelection("圖書館開著。", panel.result);
      await dispatchPanelMouseup(panel.wrapper, panelPath(panel));

      expect(controller.state.text).toBe("library");

      act(() => {
        controller.root.unmount();
      });
    });

    test("翻譯框跟著選區移動時，選取譯文不會讓框跳走", async () => {
      const controller = renderController({ followSelection: true });
      const panel = await openBoxWithResult(controller);
      controller.setBoxPosition.mockClear();

      currentSelection = makeSelection("圖書館", panel.result);
      await dispatchPanelMouseup(panel.result, panelPath(panel, panel.result));

      expect(controller.setBoxPosition).not.toHaveBeenCalled();

      act(() => {
        controller.root.unmount();
      });
    });

    test("點擊翻譯按鈕模式下選取譯文，不會冒出翻譯按鈕", async () => {
      const controller = renderController();
      const panel = await openBoxWithResult(controller);

      currentSelection = makeSelection("圖書館", panel.result);
      await dispatchPanelMouseup(panel.result, panelPath(panel, panel.result));

      expect(controller.state.showBtn).toBe(false);
      expect(controller.state.selectedText).toBe("library");

      act(() => {
        controller.root.unmount();
      });
    });

    test("另外開啟「翻譯框內單擊翻譯」時，選取譯文仍會觸發翻譯", async () => {
      const controller = renderController({ tranboxInteractMode: "click" });
      const panel = await openBoxWithResult(controller);

      currentSelection = makeSelection("圖書館", panel.result);
      await dispatchPanelMouseup(panel.result, panelPath(panel, panel.result));

      expect(controller.state.text).toBe("圖書館");
      expect(controller.state.textContext).toBe("圖書館開著。");

      act(() => {
        controller.root.unmount();
      });
    });
  });
});
