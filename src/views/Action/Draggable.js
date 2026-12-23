import { useLayoutEffect, useMemo, useState, useRef, useCallback } from "react";
import { limitNumber } from "../../libs/utils";
import { measureFrame } from "../../libs/fixedFrame";
import { isMobile } from "../../libs/mobile";
import { getEdgePosition, getNearestEdge } from "./fabPosition";
import { PANEL_MARGIN, clampPanelPosition } from "./panelPosition";
import PanelMoveContext from "./panelMove";
import Paper from "@mui/material/Paper";

// 鍵盤聚焦時離視窗邊的距離：懸浮球的焦點環畫在按鈕外 4px（見 hooks/Theme.js），再留 2px
const KEYBOARD_FOCUS_INSET = 6;
// 按住之後移動超過這麼多（px）才算拖曳，沒超過就是點一下。真的滑鼠按下去手會抖個幾 px，
// 手指按下去位移更大；移動 1px 就算拖曳的話，按懸浮球常常沒有反應
const DRAG_THRESHOLD_MOUSE = 5;
const DRAG_THRESHOLD_TOUCH = 10;

// 判斷這次聚焦是不是鍵盤造成的。:focus-visible 是瀏覽器內建的判斷，
// 舊瀏覽器不支援這個選擇器時會丟例外，那時寧可當成鍵盤聚焦，讓懸浮球完整顯示。
const isFocusVisible = (el) => {
  try {
    return el.matches(":focus-visible");
  } catch (err) {
    return true;
  }
};

// 面板放大的倍率：平常是 1，網頁自己用 CSS zoom 或 transform 放大時才不是（見 libs/fixedFrame.js）
const SCALE_VAR = "--cocogo-panel-scale";

// 在畫面上實際多大
const measure = (el, { scale }) => ({
  width: el.offsetWidth * scale,
  height: el.offsetHeight * scale,
});

// 面板的外框：標題列在上面，下面是可以捲動的內容與固定的頁尾（見 Popup/PopupPane.js）。
// 最高只到視窗高度，上下各留 8px，再矮的視窗也看得到最下面的「設定」。
// 有 dvh 就用它：手機瀏覽器的網址列收合時，vh 是收起來之後的高度，會比看得到的範圍高。
// 視窗比面板還窄（網頁放得很大時）就跟著縮，右上角的「關閉」才不會被切掉
const fitViewport = (length) =>
  `calc((${length} - ${PANEL_MARGIN * 2}px) / var(${SCALE_VAR}, 1))`;
const PANEL_SHELL_SX = {
  display: "flex",
  flexDirection: "column",
  maxWidth: fitViewport("100vw"),
  maxHeight: fitViewport("100vh"),
  "@supports (height: 100dvh)": {
    maxHeight: fitViewport("100dvh"),
  },
};

// 拖拽容器的包装器组件，支持通过 usePaper 配置决定是否使用 Material UI 的 Paper 阴影卡片背景
function DraggableWrapper({ children, usePaper, ...props }) {
  if (usePaper) {
    return (
      <Paper {...props} elevation={4} sx={PANEL_SHELL_SX}>
        {children}
      </Paper>
    );
  }
  return <div {...props}>{children}</div>;
}

/**
 * 拖拽交互容器组件，支持非移动端 Pointer 事件和移动端 Touch 事件。有兩種用法：
 *
 * - 懸浮球（snapEdge）：放開後貼到最近的一邊，平常收起一半，用 transform 移動。
 * - 面板（不傳 snapEdge）：放在哪裡就留在哪裡，用 left／top 移動。
 *   面板的外框不能有 transform，也不能有 will-change: transform：那會讓裡面 position: fixed 的東西
 *   （下拉選單，和它蓋住整個畫面、接住「點外面」的透明底）改成以面板為起點，面板一離開左上角，
 *   選單就開到別的地方去，點選單外面還會連面板一起關掉。
 *
 * @param {Object} props
 * @param {boolean} [props.snapEdge] 是不是貼邊的懸浮球
 * @param {{ w: number, h: number }} [props.windowSize] 懸浮球：視窗大小
 * @param {number} [props.width] 懸浮球：寬
 * @param {number} [props.height] 懸浮球：高
 * @param {number} [props.left] 懸浮球：一開始的位置（px）
 * @param {number} [props.top] 懸浮球：一開始的位置（px）
 * @param {string} [props.edge] 懸浮球：一開始貼在哪一邊；不傳就找最近的一邊
 * @param {(size: { width: number, height: number }) => { x: number, y: number }} [props.getPosition]
 *   面板：一開始放在哪裡。畫出來、量到實際大小之後才問，第一個畫面就已經在那裡。
 *   不要每次 render 都換一個新的函式，換了就會重新放一次
 * @param {Function} [props.onDragEnd] 使用者真的拖動、放開之後呼叫一次。
 *   懸浮球是 { x, y, rx, ry }（收起時的座標與佔視窗的比例），面板是 { x, y }
 */
export default function Draggable({
  snapEdge,
  windowSize: { w: windowWidth = 0, h: windowHeight = 0 } = {},
  width = 0,
  height = 0,
  left = 0,
  top = 0,
  edge,
  getPosition,
  onDragEnd,
  show = true,
  handler, // 点击并开始拖拽的触发区域
  children, // 容器内部的主体渲染元素
  usePaper,
  // 有值時外框是具名的 role="dialog"，螢幕閱讀器才念得出這是哪個面板；
  // 不加 aria-modal、不鎖焦點，網頁照樣能用。懸浮球不傳，維持原樣
  dialogLabel,
}) {
  const [hover, setHover] = useState(false);
  // 鍵盤聚焦中：吸邊時也要完整顯示，否則用 Tab 走到懸浮球只看得到 20% 透明的半顆
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [origin, setOrigin] = useState(null); // 拖动起始的参考原点坐标和 client 坐标
  // 正在拖（已經超過門檻，之後拖回起點附近仍然算）。事件處理讀 ref，畫面的透明度看 state
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  // 剛放開的那一次是拖曳：瀏覽器接著送的 click 不算按按鈕（見 handleClickCapture）
  const draggedRef = useRef(false);
  const containerRef = useRef(null);
  // 指標按下到放開之間發生的聚焦是滑鼠或觸控造成的，不算鍵盤聚焦
  const pointerActiveRef = useRef(false);
  // 展開狀態：滑鼠移入或鍵盤聚焦
  const expanded = hover || keyboardFocus;
  // 目前畫面上的座標（px）
  const positionRef = useRef({ x: left, y: top });
  // 面板：網頁有沒有把它放大、從哪裡算起（見 libs/fixedFrame.js）
  const frameRef = useRef({ scale: 1, x: 0, y: 0 });

  // 懸浮球停靠的地方：貼在哪一邊，以及座標佔視窗的比例。只有使用者拖動、放開之後才會改。
  // 視窗變大變小、滑鼠移入移出、鍵盤聚焦，都只是照它重新算畫面上的座標，不會回頭改它：
  // 所以貼著的那一邊不會變，視窗縮小再放大也會回到原來的地方
  const [dock, setDock] = useState(() => ({
    x: left / (windowWidth || 1),
    y: top / (windowHeight || 1),
    edge:
      edge ??
      getNearestEdge({
        x: left,
        y: top,
        width,
        height,
        windowWidth,
        windowHeight,
      }),
  }));

  // 移到指定的座標：懸浮球用 transform，面板用 left／top（原因見上面的說明）。
  // 直接改樣式、不經過 render，拖曳時才跟得上滑鼠
  const moveTo = useCallback(
    ({ x, y }) => {
      positionRef.current = { x, y };
      const el = containerRef.current;
      if (!el) return;
      if (snapEdge) {
        el.style.transform = `translate(${x}px, ${y}px)`;
      } else {
        const frame = frameRef.current;
        el.style.left = `${(x - frame.x) / frame.scale}px`;
        el.style.top = `${(y - frame.y) / frame.scale}px`;
      }
    },
    [snapEdge]
  );

  // 面板：量出現在實際多大，順便看網頁有沒有把它放大
  const measurePanel = useCallback(() => {
    const el = containerRef.current;
    const frame = measureFrame(el);
    frameRef.current = frame;
    // 先告訴外框倍率，最高高度才會跟著縮，再量大小
    if (frame.scale === 1) {
      el.style.removeProperty(SCALE_VAR);
    } else {
      el.style.setProperty(SCALE_VAR, frame.scale);
    }
    return measure(el, frame);
  }, []);

  // 面板裡的內容可以知道、也可以改面板的位置（見 panelMove.js）
  const panelMove = useMemo(
    () =>
      snapEdge ? null : { getPosition: () => positionRef.current, moveTo },
    [snapEdge, moveTo]
  );

  // 贴边自动吸附效果逻辑
  // 用 layout effect：容器一開始在 top:0; left:0，要在瀏覽器畫出第一個畫面前就移到吸邊位置，
  // 否則載入頁面時懸浮球會先在左上角閃一下
  useLayoutEffect(() => {
    if (!snapEdge || !!origin) {
      return;
    }

    moveTo(
      getEdgePosition({
        edge: dock.edge,
        // 比例換算回來常有小數，取整數圖示才不會糊
        x: Math.round(dock.x * windowWidth),
        y: Math.round(dock.y * windowHeight),
        width,
        height,
        windowWidth,
        windowHeight,
        expanded,
        inset: keyboardFocus ? KEYBOARD_FOCUS_INSET : 0,
      })
    );
  }, [
    origin,
    dock,
    expanded,
    keyboardFocus,
    width,
    height,
    windowWidth,
    windowHeight,
    snapEdge,
    moveTo,
  ]);

  // 面板：第一個畫面就放在定位；之後除了使用者拖它，只有快要超出畫面時才移動，而且只移剛好的距離
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (snapEdge || !el) {
      return undefined;
    }

    const keepInView = (position) =>
      moveTo(clampPanelPosition(position, measurePanel()));

    // 沒有寫 left／top 時，面板會在它原本該排到的地方，量不出從哪裡算起
    el.style.left = el.style.left || "0px";
    el.style.top = el.style.top || "0px";
    keepInView(getPosition?.(measurePanel()) ?? positionRef.current);

    // 視窗大小沒變就完全不動：譯文寫完後，Kobo 的外殼會收到一次大小沒變的 resize
    // （見 libs/hostRelayout.js），那時移動的話，使用者正要按的開關就跑掉了
    let lastWidth = window.innerWidth;
    let lastHeight = window.innerHeight;
    const handleResize = () => {
      if (
        window.innerWidth === lastWidth &&
        window.innerHeight === lastHeight
      ) {
        return;
      }
      lastWidth = window.innerWidth;
      lastHeight = window.innerHeight;
      keepInView(positionRef.current);
    };
    window.addEventListener("resize", handleResize);

    // 內容變高（「隱藏原文」打開會多一列、出現確認訊息）：下面超出畫面才往上移
    let observer = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => {
        if (!draggingRef.current) keepInView(positionRef.current);
      });
      observer.observe(el);
    }

    return () => {
      window.removeEventListener("resize", handleResize);
      observer?.disconnect();
    };
  }, [snapEdge, getPosition, moveTo, measurePanel]);

  // 鼠标/手指按下，标记拖拽开始并记录起始坐标
  const handlePointerDown = (e) => {
    draggingRef.current = false;
    draggedRef.current = false;
    // 右鍵（Mac 按住 Control 再點也是）會打開瀏覽器的選單，放開的事件收不到：
    // 當成拖曳的開始，選單關掉之後就會一直黏著滑鼠
    if (e.button > 0 || e.ctrlKey) return;
    !isMobile && e.target.setPointerCapture(e.pointerId); // 捕获指针事件，使得移出当前元素时仍能响应 move
    const { clientX, clientY } = isMobile ? e.targetTouches[0] : e;
    if (snapEdge) {
      setOrigin({ ...positionRef.current, clientX, clientY });
      return;
    }
    const size = measurePanel(); // 按下時量一次，拖曳中不重量
    // 從現在真的在哪裡算起：<body> 有 transform 的網頁一捲動，面板會跟著跑，和記住的位置就不一樣了
    const { scale, x, y } = frameRef.current;
    const { left: styledX, top: styledY } = containerRef.current.style;
    setOrigin({
      x: x + parseFloat(styledX) * scale,
      y: y + parseFloat(styledY) * scale,
      clientX,
      clientY,
      size,
    });
  };

  // 鼠标/手指拖动，计算当前位移偏差并移动 DOM
  const handlePointerMove = (e) => {
    if (!origin) return;
    const { clientX, clientY } = isMobile ? e.targetTouches[0] : e;
    const dx = clientX - origin.clientX;
    const dy = clientY - origin.clientY;
    if (!draggingRef.current) {
      const threshold =
        isMobile || e.pointerType === "touch"
          ? DRAG_THRESHOLD_TOUCH
          : DRAG_THRESHOLD_MOUSE;
      if (Math.hypot(dx, dy) <= threshold) return;
      draggingRef.current = true;
      setDragging(true);
    }
    const x = origin.x + dx;
    const y = origin.y + dy;

    if (!snapEdge) {
      moveTo(clampPanelPosition({ x, y }, origin.size));
      return;
    }
    // 对拖动范围做视口越界拦截保护
    moveTo({
      x: limitNumber(x, -width / 2, windowWidth - width / 2),
      y: limitNumber(y, 0, windowHeight - height / 2),
    });
  };

  // 懸浮球放開之後貼到最近的一邊。存的是收起時的座標：x、y 是 px，給舊版讀；
  // rx、ry 是佔視窗的比例，下次用不同大小的視窗打開時照它換算（見 fabPosition.js）
  const dockToEdge = (dropped) => {
    const box = { ...dropped, width, height, windowWidth, windowHeight };
    const nearestEdge = getNearestEdge(box);
    const { x, y } = getEdgePosition({ ...box, edge: nearestEdge });
    const rx = x / (windowWidth || 1);
    const ry = y / (windowHeight || 1);
    setDock({ x: rx, y: ry, edge: nearestEdge });
    return { x, y, rx, ry };
  };

  // 鼠标松开/手指抬起，清除拖拽 origin，并阻止事件冒泡防止底层元素误触。
  // 被瀏覽器取消（pointercancel、touchcancel）時也走這裡：不清掉的話，之後滑鼠一經過就又跟著跑
  const handlePointerUp = (e) => {
    e.stopPropagation();
    const dragged = draggingRef.current;
    draggedRef.current = dragged;
    draggingRef.current = false;
    setOrigin(null);
    if (!dragged) return;
    setDragging(false);
    const dropped = snapEdge
      ? dockToEdge(positionRef.current)
      : positionRef.current;
    onDragEnd?.(dropped);
  };

  // 拖過之後放開，瀏覽器還會對按住的那顆按鈕送一次 click：那是搬位置，不是按按鈕
  // （抓著面板右上角的「關閉」拖曳，放開時面板也不能跟著關掉）。
  // 鍵盤（Enter、空白鍵）按的 detail 是 0，不受前一次拖曳影響
  const handleClickCapture = (e) => {
    if (!draggedRef.current || e.detail === 0) return;
    draggedRef.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  const handleClick = (e) => {
    e.stopPropagation();
  };

  const handleMouseEnter = (e) => {
    e.stopPropagation();
    setHover(true);
  };

  const handleMouseLeave = (e) => {
    e.stopPropagation();
    setHover(false);
  };

  const handlePointerDownCapture = () => {
    pointerActiveRef.current = true;
    // 拖曳之後瀏覽器不一定會送 click：又按了一次（不管按在拖曳區還是面板內容），就不再等它
    draggedRef.current = false;
  };

  const handlePointerUpCapture = () => {
    pointerActiveRef.current = false;
  };

  const handleFocus = (e) => {
    if (pointerActiveRef.current || !isFocusVisible(e.target)) {
      return;
    }
    setKeyboardFocus(true);
  };

  // 焦點移到容器外才收起；在容器內的元件之間移動不算失焦
  const handleBlur = (e) => {
    if (containerRef.current?.contains(e.relatedTarget)) {
      return;
    }
    setKeyboardFocus(false);
  };

  // 根据拖拽状态及贴边设定，动态计算当前的半透明度 (非 hover、非鍵盤聚焦或没被拖拽时呈透明隐藏状态)。
  // 面板只有真的在拖的時候才半透明：只是按一下標題列（例如按「關閉」）不會閃一下
  const opacity = useMemo(() => {
    if (snapEdge) {
      return expanded || origin ? 1 : 0.2;
    }
    return dragging ? 0.8 : 1;
  }, [origin, dragging, snapEdge, expanded]);

  // 根据移动端/PC端不同绑定不同的触摸/指针监听属性
  const touchProps = isMobile
    ? {
        onTouchStart: handlePointerDown,
        onTouchMove: handlePointerMove,
        onTouchEnd: handlePointerUp,
        onTouchCancel: handlePointerUp,
      }
    : {
        onPointerDown: handlePointerDown,
        onPointerMove: handlePointerMove,
        onPointerUp: handlePointerUp,
        onPointerCancel: handlePointerUp,
      };

  return (
    <div
      ref={containerRef}
      role={dialogLabel ? "dialog" : undefined}
      aria-label={dialogLabel || undefined}
      style={{
        opacity,
        position: "fixed",
        zIndex: 2147483647,
        display: show ? "block" : "none",
        ...(snapEdge ? { top: 0, left: 0, willChange: "transform" } : {}),
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerUpCapture={handlePointerUpCapture}
      onPointerCancelCapture={handlePointerUpCapture}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onClickCapture={handleClickCapture}
      onClick={handleClick}
    >
      <DraggableWrapper usePaper={usePaper}>
        <div
          style={{
            touchAction: "none", // 阻止浏览器默认的手势滑页行为，以便拖拽正常工作
          }}
          {...touchProps}
        >
          {handler}
        </div>
        <PanelMoveContext.Provider value={panelMove}>
          {children}
        </PanelMoveContext.Provider>
      </DraggableWrapper>
    </div>
  );
}
