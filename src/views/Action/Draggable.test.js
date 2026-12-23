import { act, useContext, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import Draggable from "./Draggable";
import PanelMoveContext from "./panelMove";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const WINDOW = { w: 1000, h: 800 };

// wrap 可在 Draggable 外面再包一層元件；其餘 props 會蓋過預設值
function renderDraggable({
  left = -44,
  top = 400,
  wrap = (el) => el,
  ...props
} = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  // 視窗大小變了：同一個元件換上新的 windowSize
  const setWindow = (windowSize) =>
    // eslint-disable-next-line testing-library/no-unnecessary-act
    act(() => {
      root.render(
        wrap(
          <Draggable
            snapEdge
            windowSize={windowSize}
            width={44}
            height={44}
            left={left}
            top={top}
            handler={<button type="button">fab</button>}
            {...props}
          />
        )
      );
    });
  setWindow(WINDOW);
  const wrapper = container.firstChild;
  const button = container.querySelector("button");
  return { wrapper, button, root, setWindow };
}

const fire = (el, type) =>
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  });

describe("Draggable 吸邊時的鍵盤聚焦", () => {
  beforeAll(() => {
    // jsdom 沒有實作 pointer capture
    HTMLElement.prototype.setPointerCapture = jest.fn();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("沒有聚焦時維持半隱藏", () => {
    const { wrapper, root } = renderDraggable();
    expect(wrapper.style.opacity).toBe("0.2");
    act(() => root.unmount());
  });

  test("用鍵盤（Tab）聚焦時完整顯示並移回畫面內，失焦後恢復", () => {
    const { wrapper, button, root } = renderDraggable();

    act(() => {
      button.focus();
    });
    expect(wrapper.style.opacity).toBe("1");
    // 吸在左邊：鍵盤聚焦時離邊 6px（留給 4px 焦點環），半隱藏時 x = -22
    expect(wrapper.style.transform).toMatch(/^translate\(6px,/);

    act(() => {
      button.blur();
    });
    expect(wrapper.style.opacity).toBe("0.2");
    expect(wrapper.style.transform).toMatch(/^translate\(-22px,/);
    act(() => root.unmount());
  });

  test("吸在右邊時，鍵盤聚焦也離右邊 6px，焦點環四邊都看得到", () => {
    // 半隱藏在右邊：x = 1000 - 22
    const { wrapper, button, root } = renderDraggable({ left: 978 });

    act(() => {
      button.focus();
    });
    // 1000 - 44 - 6
    expect(wrapper.style.transform).toMatch(/^translate\(950px,/);
    act(() => root.unmount());
  });

  test("拖到角落（貼著上緣）時，另一軸也往內收，不會被視窗上緣切掉", () => {
    const { wrapper, button, root } = renderDraggable({ left: -44, top: 0 });

    act(() => {
      button.focus();
    });
    expect(wrapper.style.transform).toBe("translate(6px, 6px)");
    act(() => root.unmount());
  });

  test("滑鼠移入的展開維持貼齊視窗邊（不受鍵盤內縮影響）", () => {
    const { wrapper, button, root } = renderDraggable();

    fire(button, "mouseover");
    expect(wrapper.style.opacity).toBe("1");
    expect(wrapper.style.transform).toMatch(/^translate\(0px,/);
    act(() => root.unmount());
  });

  test("滑鼠點擊造成的聚焦不會讓它一直保持展開", () => {
    const { wrapper, button, root } = renderDraggable();

    fire(button, "pointerdown");
    act(() => {
      button.focus();
    });
    fire(button, "pointerup");

    expect(wrapper.style.opacity).toBe("0.2");
    act(() => root.unmount());
  });
});

describe("Draggable 吸邊位置的第一個畫面，以及什麼時候才算換了位置", () => {
  const pointer = (el, type, init = {}) =>
    act(() => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
    });

  // 抓著貼在左邊的懸浮球（左上角在 -22, 400）的左上角，拖到指定的地方放開
  const dragTo = (button, x, y) => {
    pointer(button, "pointerdown", { clientX: -22, clientY: 400 });
    pointer(button, "pointermove", { clientX: x, clientY: y });
    pointer(button, "pointerup", { clientX: x, clientY: y });
  };

  beforeAll(() => {
    HTMLElement.prototype.setPointerCapture = jest.fn();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("瀏覽器畫第一個畫面之前就已移到吸邊位置，不會先閃在左上角", () => {
    let transformBeforePaint;
    // 父元件的 layout effect 在子元件的 layout effect 之後、瀏覽器繪製之前執行
    function BeforePaint({ children }) {
      const ref = useRef(null);
      useLayoutEffect(() => {
        transformBeforePaint = ref.current.firstChild.style.transform;
      }, []);
      return <div ref={ref}>{children}</div>;
    }

    const { root } = renderDraggable({
      left: -22,
      top: 400,
      wrap: (el) => <BeforePaint>{el}</BeforePaint>,
    });

    expect(transformBeforePaint).toBe("translate(-22px, 400px)");
    act(() => root.unmount());
  });

  test("載入、滑鼠移入移出、鍵盤聚焦、只點一下、視窗變小，都不算換了位置", () => {
    const onDragEnd = jest.fn();
    // -44 是還沒貼邊的預設位置：載入時會收成 -22，以前這樣就會寫一次儲存
    const { wrapper, button, root, setWindow } = renderDraggable({
      left: -44,
      top: 400,
      onDragEnd,
    });
    expect(wrapper.style.transform).toBe("translate(-22px, 400px)");

    pointer(button, "mouseover");
    expect(wrapper.style.transform).toBe("translate(0px, 400px)");
    pointer(button, "mouseout", { relatedTarget: document.body });
    expect(wrapper.style.transform).toBe("translate(-22px, 400px)");
    act(() => {
      button.focus();
    });
    act(() => {
      button.blur();
    });
    pointer(button, "pointerdown", { clientX: 0, clientY: 0 });
    pointer(button, "pointermove", { clientX: 2, clientY: 1 });
    pointer(button, "pointerup", { clientX: 2, clientY: 1 });
    setWindow({ w: 500, h: 300 });

    expect(onDragEnd).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("拖到另一邊放開，只回報一次收起後的新位置：px 給舊版讀，比例給不同大小的視窗用", () => {
    const onDragEnd = jest.fn();
    const { wrapper, button, root } = renderDraggable({
      left: -22,
      top: 400,
      onDragEnd,
    });

    // 拖曳時滑鼠一直在懸浮球上，所以是展開狀態
    pointer(button, "mouseover");
    dragTo(button, 990, 300);
    // 展開時貼齊右邊：1000 - 44
    expect(wrapper.style.transform).toBe("translate(956px, 300px)");
    pointer(button, "mouseout", { relatedTarget: document.body });
    expect(wrapper.style.transform).toBe("translate(978px, 300px)");

    expect(onDragEnd).toHaveBeenCalledTimes(1);
    // 存的是收起（半隱藏）時的位置：1000 - 22
    expect(onDragEnd).toHaveBeenCalledWith({
      x: 978,
      y: 300,
      rx: 0.978,
      ry: 0.375,
    });
    act(() => root.unmount());
  });

  test("視窗變小再變回來：貼著的那一邊不變，也回到原來的地方", () => {
    const { wrapper, button, root, setWindow } = renderDraggable();
    // 右邊、靠近下緣：視窗變寬又變矮時，離下緣比離右邊近，照最近的一邊算就會換邊
    dragTo(button, 990, 750);
    expect(wrapper.style.transform).toBe("translate(978px, 750px)");

    setWindow({ w: 1500, h: 400 });
    // 750 / 800 * 400 = 375，再往上收到整顆看得到：400 - 44
    expect(wrapper.style.transform).toBe("translate(1478px, 356px)");
    setWindow({ w: 300, h: 200 });
    expect(wrapper.style.transform).toBe("translate(278px, 156px)");
    setWindow(WINDOW);
    expect(wrapper.style.transform).toBe("translate(978px, 750px)");
    act(() => root.unmount());
  });

  test("指定了一開始貼著的那一邊，就不照距離重新找", () => {
    // 右邊只差 78px、上緣只差 10px，但上次是貼在右邊
    const { wrapper, root } = renderDraggable({
      left: 878,
      top: 10,
      edge: "right",
    });
    expect(wrapper.style.transform).toBe("translate(978px, 10px)");
    act(() => root.unmount());
  });
});

describe("Draggable 不吸邊的面板", () => {
  const PANEL = { width: 360, height: 567 };
  const VIEWPORT = { width: 1280, height: 800 };
  let panelSize;
  let observers;

  const define = (target, name, value) =>
    Object.defineProperty(target, name, { configurable: true, value });

  const setViewport = ({ width, height }) => {
    define(document.documentElement, "clientWidth", width);
    define(window, "innerWidth", width);
    define(window, "innerHeight", height);
  };

  const resizeTo = (viewport) => {
    setViewport(viewport);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
  };

  // 內容變高：面板的大小變了，瀏覽器通知 ResizeObserver
  const growTo = (height) => {
    panelSize = { ...panelSize, height };
    act(() => {
      observers.forEach((notify) => notify());
    });
  };

  const pointer = (el, type, init = {}) =>
    act(() => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
    });

  const renderPanel = ({ x = 60, y = 100, ...props } = {}) => {
    const getPosition = jest.fn(() => ({ x, y }));
    const view = renderDraggable({
      snapEdge: false,
      usePaper: true,
      dialogLabel: "Cocogo 面板",
      getPosition,
      ...props,
    });
    const { style } = view.wrapper;
    return {
      ...view,
      getPosition,
      at: () => [parseFloat(style.left), parseFloat(style.top)],
    };
  };

  const original = {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    ResizeObserver: window.ResizeObserver,
  };

  beforeAll(() => {
    HTMLElement.prototype.setPointerCapture = jest.fn();
    // jsdom 不排版：面板的大小由測試決定
    define(HTMLElement.prototype, "offsetWidth", 0);
    define(HTMLElement.prototype, "offsetHeight", 0);
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get: () => panelSize?.width ?? 0,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => panelSize?.height ?? 0,
    });
  });

  beforeEach(() => {
    panelSize = PANEL;
    observers = new Set();
    window.ResizeObserver = class {
      constructor(notify) {
        this.notify = notify;
      }
      observe() {
        observers.add(this.notify);
      }
      disconnect() {
        observers.delete(this.notify);
      }
    };
    setViewport(VIEWPORT);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    delete document.documentElement.clientWidth;
    define(window, "innerWidth", original.innerWidth);
    define(window, "innerHeight", original.innerHeight);
    window.ResizeObserver = original.ResizeObserver;
  });

  afterAll(() => {
    delete HTMLElement.prototype.offsetWidth;
    delete HTMLElement.prototype.offsetHeight;
  });

  test("用 left／top 定位，外框沒有 transform 與 will-change（裡面的下拉選單才不會跑掉）", () => {
    const { wrapper, button, at, root } = renderPanel();
    expect(at()).toEqual([60, 100]);

    pointer(button, "pointerdown", { clientX: 100, clientY: 110 });
    pointer(button, "pointermove", { clientX: 300, clientY: 60 });
    expect(at()).toEqual([260, 50]);
    pointer(button, "pointerup");

    expect(wrapper.style.position).toBe("fixed");
    expect(wrapper.style.transform).toBe("");
    expect(wrapper.style.willChange).toBe("");
    act(() => root.unmount());
  });

  test("最大只到視窗大小減四邊各 8px，標題列不會被壓縮，太矮時由內容自己捲動", () => {
    const { button, root } = renderPanel();
    const paper = button.closest(".MuiPaper-root");
    const style = getComputedStyle(paper);
    // 網頁沒有把面板放大時，除以 1 就是視窗大小減 16px
    expect(style.maxWidth).toBe(
      "calc((100vw - 16px) / var(--cocogo-panel-scale, 1))"
    );
    expect(style.maxHeight).toBe(
      "calc((100vh - 16px) / var(--cocogo-panel-scale, 1))"
    );
    expect(style.display).toBe("flex");
    expect(style.flexDirection).toBe("column");
    act(() => root.unmount());
  });

  test("懸浮球照舊用 transform", () => {
    const { wrapper, root } = renderDraggable({ left: -22, top: 400 });
    expect(wrapper.style.transform).toBe("translate(-22px, 400px)");
    expect(wrapper.style.willChange).toBe("transform");
    expect(wrapper.style.left).toBe("0px");
    act(() => root.unmount());
  });

  test("第一個畫面之前就在定位，用的是實際量到的大小", () => {
    let beforePaint;
    function BeforePaint({ children }) {
      const ref = useRef(null);
      useLayoutEffect(() => {
        const { left, top } = ref.current.firstChild.style;
        beforePaint = [left, top];
      }, []);
      return <div ref={ref}>{children}</div>;
    }
    const { getPosition, root } = renderPanel({
      wrap: (el) => <BeforePaint>{el}</BeforePaint>,
    });
    expect(getPosition).toHaveBeenCalledWith(PANEL);
    expect(beforePaint).toEqual(["60px", "100px"]);
    act(() => root.unmount());
  });

  test("放不下的位置會收進視窗，四邊各留 8px", () => {
    const { at, root } = renderPanel({ x: 5000, y: 5000 });
    // 1280 - 360 - 8；800 - 567 - 8
    expect(at()).toEqual([912, 225]);
    act(() => root.unmount());
  });

  test("收到 resize 但視窗大小沒變（Kobo 翻譯後會有）：完全不動", () => {
    const { at, root } = renderPanel({ x: 912, y: 225 });
    resizeTo(VIEWPORT);
    expect(at()).toEqual([912, 225]);
    act(() => root.unmount());
  });

  test("視窗真的變小：放得下就不動，放不下才收進來；變大也不動", () => {
    const { at, root } = renderPanel({ x: 500, y: 100 });
    resizeTo({ width: 1000, height: 700 });
    expect(at()).toEqual([500, 100]);
    resizeTo({ width: 700, height: 600 });
    expect(at()).toEqual([332, 25]);
    resizeTo({ width: 1600, height: 1000 });
    expect(at()).toEqual([332, 25]);
    // 視窗比面板窄：貼齊左邊
    resizeTo({ width: 320, height: 1000 });
    expect(at()).toEqual([0, 25]);
    act(() => root.unmount());
  });

  test("內容變高：下面放得下就不動，超出畫面才往上移剛好的距離", () => {
    const { at, root } = renderPanel({ x: 60, y: 200 });
    growTo(590);
    expect(at()).toEqual([60, 200]);
    growTo(618);
    // 800 - 618 - 8
    expect(at()).toEqual([60, 174]);
    growTo(567);
    expect(at()).toEqual([60, 174]);
    act(() => root.unmount());
  });

  // 「更多選項」展開又收起時要放回去（見 Popup/useRepeatPress.js）
  test("裡面的內容讀得到面板現在在哪裡，也能把它放回原來的地方", () => {
    let panelMove;
    function Content() {
      panelMove = useContext(PanelMoveContext);
      return null;
    }
    const { at, root } = renderPanel({ y: 200, children: <Content /> });
    const before = panelMove.getPosition();
    growTo(784);
    expect(at()).toEqual([60, 8]);
    expect(panelMove.getPosition()).toEqual({ x: 60, y: 8 });

    act(() => panelMove.moveTo(before));
    growTo(567);

    expect(at()).toEqual([60, 200]);
    act(() => root.unmount());
  });

  test("懸浮球裡的東西拿不到：球的位置只能由使用者拖", () => {
    let panelMove;
    function Content() {
      panelMove = useContext(PanelMoveContext);
      return null;
    }
    const { root } = renderDraggable({ children: <Content /> });
    expect(panelMove).toBeNull();
    act(() => root.unmount());
  });

  // 實際的版面由 e2e 第 24 組量；這裡看換算對不對
  describe("網頁自己把內容放大（CSS zoom、body 有 transform）", () => {
    let page; // 網頁把面板放大幾倍，以及從視窗的哪裡算起
    let rect;

    beforeEach(() => {
      rect = jest
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockImplementation(function rectOf() {
          const { scale, x, y } = page;
          return {
            left: x + (parseFloat(this.style.left) || 0) * scale,
            top: y + (parseFloat(this.style.top) || 0) * scale,
            width: panelSize.width * scale,
            height: panelSize.height * scale,
          };
        });
    });
    afterEach(() => rect.mockRestore());

    const shownAt = (wrapper) => {
      const { left, top } = wrapper.getBoundingClientRect();
      return [Math.round(left), Math.round(top)];
    };

    test("照畫面上實際的大小與位置放，還是整個在視窗裡", () => {
      page = { scale: 1.25, x: 0, y: 0 };
      panelSize = { width: 360, height: 391 };
      const { wrapper, getPosition, root } = renderPanel({ x: 5000, y: 5000 });

      expect(getPosition).toHaveBeenCalledWith({ width: 450, height: 488.75 });
      // 1280 - 450 - 8；800 - 488.75 - 8
      expect(shownAt(wrapper)).toEqual([822, 303]);
      // 最高高度也要跟著縮，不然展開後會比視窗高
      expect(wrapper.style.getPropertyValue("--cocogo-panel-scale")).toBe(
        "1.25"
      );
      act(() => root.unmount());
    });

    test("拖曳時跟得上滑鼠，不會跑得比較快", () => {
      page = { scale: 1.25, x: 40, y: -300 };
      panelSize = { width: 360, height: 391 };
      const { wrapper, button, root } = renderPanel({ x: 100, y: 100 });
      expect(shownAt(wrapper)).toEqual([100, 100]);

      pointer(button, "pointerdown", { clientX: 200, clientY: 110 });
      pointer(button, "pointermove", { clientX: 300, clientY: 160 });
      expect(shownAt(wrapper)).toEqual([200, 150]);
      act(() => root.unmount());
    });

    test("打開之後網頁捲動過、面板跟著跑了：從現在的地方拖，不會先跳回去", () => {
      page = { scale: 1, x: 0, y: 0 };
      panelSize = { width: 360, height: 391 };
      const { wrapper, button, root } = renderPanel({ x: 100, y: 300 });
      page = { scale: 1, x: 0, y: -200 };
      expect(shownAt(wrapper)).toEqual([100, 100]);

      pointer(button, "pointerdown", { clientX: 200, clientY: 110 });
      pointer(button, "pointermove", { clientX: 230, clientY: 130 });
      expect(shownAt(wrapper)).toEqual([130, 120]);
      act(() => root.unmount());
    });

    test("一般的網頁不換算：寬度的小數不算放大", () => {
      page = { scale: 1.001, x: 0.4, y: 0 };
      const { wrapper, at, root } = renderPanel({ x: 60, y: 100 });

      expect(at()).toEqual([60, 100]);
      expect(wrapper.style.getPropertyValue("--cocogo-panel-scale")).toBe("");
      act(() => root.unmount());
    });
  });

  test("沒有 ResizeObserver 的瀏覽器照樣能開", () => {
    delete window.ResizeObserver;
    const { at, root } = renderPanel();
    expect(at()).toEqual([60, 100]);
    act(() => root.unmount());
  });

  test("拖曳不會拖出畫面；放開之後回報一次位置", () => {
    const onDragEnd = jest.fn();
    const { button, at, root } = renderPanel({ onDragEnd });
    pointer(button, "pointerdown", { clientX: 100, clientY: 110 });
    pointer(button, "pointermove", { clientX: 5000, clientY: 200 });
    expect(at()).toEqual([912, 190]);
    pointer(button, "pointermove", { clientX: 400, clientY: 130 });
    pointer(button, "pointerup");

    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(onDragEnd).toHaveBeenCalledWith({ x: 360, y: 120 });
    act(() => root.unmount());
  });

  test("真的在拖的時候才半透明，只是按一下標題列不會閃", () => {
    const { wrapper, button, root } = renderPanel();
    pointer(button, "pointerdown", { clientX: 100, clientY: 110 });
    pointer(button, "pointermove", { clientX: 102, clientY: 110 });
    expect(wrapper.style.opacity).toBe("1");
    pointer(button, "pointermove", { clientX: 150, clientY: 110 });
    expect(wrapper.style.opacity).toBe("0.8");
    pointer(button, "pointerup");
    expect(wrapper.style.opacity).toBe("1");
    act(() => root.unmount());
  });
});

describe("Draggable 按住移動：超過門檻才算拖曳", () => {
  const pointer = (el, type, init = {}) =>
    act(() => {
      const event = new MouseEvent(type, { bubbles: true, ...init });
      // jsdom 沒有 PointerEvent，指標種類自己補上
      if (init.pointerType) {
        Object.defineProperty(event, "pointerType", {
          value: init.pointerType,
        });
      }
      el.dispatchEvent(event);
    });

  beforeAll(() => {
    HTMLElement.prototype.setPointerCapture = jest.fn();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  const down = (button, init) =>
    pointer(button, "pointerdown", { clientX: 10, clientY: 10, ...init });
  const move = (button, x, y, init) =>
    pointer(button, "pointermove", {
      clientX: 10 + x,
      clientY: 10 + y,
      ...init,
    });

  test("滑鼠移動 5px 以內：位置完全不動", () => {
    const { wrapper, button, root } = renderDraggable({ left: -22, top: 400 });
    down(button);
    const before = wrapper.style.transform;
    move(button, 5, 0);
    move(button, -3, 4);
    expect(wrapper.style.transform).toBe(before);

    // 超過門檻就跟著滑鼠走
    move(button, 0, 6);
    expect(wrapper.style.transform).not.toBe(before);
    act(() => root.unmount());
  });

  test("手指點的時候位移比較大，10px 以內都算點一下", () => {
    const { wrapper, button, root } = renderDraggable({ left: -22, top: 400 });
    const touch = { pointerType: "touch" };
    down(button, touch);
    const before = wrapper.style.transform;
    move(button, 10, 0, touch);
    expect(wrapper.style.transform).toBe(before);

    move(button, 12, 0, touch);
    expect(wrapper.style.transform).not.toBe(before);
    act(() => root.unmount());
  });

  test("拖過門檻之後，拖回起點附近仍然跟著滑鼠走", () => {
    const { wrapper, button, root } = renderDraggable({ left: -22, top: 400 });
    down(button);
    move(button, 0, 50);
    const far = wrapper.style.transform;
    move(button, 0, 2);
    expect(wrapper.style.transform).not.toBe(far);
    act(() => root.unmount());
  });

  test("沒有按住時移動滑鼠，什麼都不做", () => {
    const { wrapper, button, root } = renderDraggable({ left: -22, top: 400 });
    const before = wrapper.style.transform;
    move(button, 200, 200);
    expect(wrapper.style.transform).toBe(before);
    act(() => root.unmount());
  });

  test("拖到一半被瀏覽器取消（pointercancel）就停在原地，不會黏著滑鼠", () => {
    const { wrapper, button, root } = renderDraggable({ left: -22, top: 400 });
    down(button);
    move(button, 0, 100);
    pointer(button, "pointercancel");
    const stopped = wrapper.style.transform;
    move(button, 300, 300);
    expect(wrapper.style.transform).toBe(stopped);
    act(() => root.unmount());
  });

  test("按右鍵不算開始拖曳：瀏覽器的選單關掉之後，不會黏著滑鼠", () => {
    const { wrapper, button, root } = renderDraggable({ left: -22, top: 400 });
    const before = wrapper.style.transform;
    down(button, { button: 2 });
    move(button, 300, 300);
    expect(wrapper.style.transform).toBe(before);

    // Mac 按住 Control 再點一下就是右鍵
    down(button, { ctrlKey: true });
    move(button, 300, 300);
    expect(wrapper.style.transform).toBe(before);
    act(() => root.unmount());
  });

  test("拖過之後放開，那一次 click 不會按到裡面的按鈕；下一次照常", () => {
    const onClick = jest.fn();
    const { button, root } = renderDraggable({
      left: -22,
      top: 400,
      handler: (
        <button type="button" onClick={onClick}>
          fab
        </button>
      ),
    });
    down(button);
    move(button, 0, 100);
    pointer(button, "pointerup");
    pointer(button, "click", { detail: 1 });
    expect(onClick).not.toHaveBeenCalled();

    down(button);
    pointer(button, "pointerup");
    pointer(button, "click", { detail: 1 });
    expect(onClick).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });
});

describe("Draggable 拖曳之後沒有收到 click", () => {
  beforeAll(() => {
    HTMLElement.prototype.setPointerCapture = jest.fn();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("接著點面板內容裡的按鈕，照樣有反應", () => {
    const onClick = jest.fn();
    const { wrapper, button, root } = renderDraggable({
      snapEdge: false,
      children: (
        <button type="button" data-testid="inside" onClick={onClick}>
          inside
        </button>
      ),
    });
    const inside = wrapper.querySelector('[data-testid="inside"]');
    const send = (el, type, init = {}) =>
      act(() => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
      });

    // 拖動標題列，放開之後瀏覽器沒有送 click
    send(button, "pointerdown", { clientX: 10, clientY: 10 });
    send(button, "pointermove", { clientX: 110, clientY: 10 });
    send(button, "pointerup");

    send(inside, "pointerdown");
    send(inside, "pointerup");
    send(inside, "click", { detail: 1 });
    expect(onClick).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });
});

describe("Draggable 的對話框語意", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("沒有 dialogLabel 時不加 role，懸浮球維持原樣", () => {
    const { wrapper, root } = renderDraggable();

    expect(wrapper.hasAttribute("role")).toBe(false);
    expect(wrapper.hasAttribute("aria-label")).toBe(false);
    act(() => root.unmount());
  });

  test("有 dialogLabel 時外框是具名對話框，但不是強制回應（頁面照樣能用）", () => {
    const { wrapper, root } = renderDraggable({
      snapEdge: false,
      usePaper: true,
      width: 360,
      height: 442,
      left: 320,
      top: 179,
      dialogLabel: "Cocogo 面板",
    });

    expect(wrapper.getAttribute("role")).toBe("dialog");
    expect(wrapper.getAttribute("aria-label")).toBe("Cocogo 面板");
    expect(wrapper.hasAttribute("aria-modal")).toBe(false);
    act(() => root.unmount());
  });
});
