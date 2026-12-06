import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  useCallback,
} from "react";
import { limitNumber } from "../../libs/utils";
import { isMobile } from "../../libs/mobile";
import { putFab } from "../../libs/storage";
import { debounce } from "../../libs/utils";
import { runDetached } from "../../libs/extContext";
import Paper from "@mui/material/Paper";

// 鍵盤聚焦時離視窗邊的距離：懸浮球的焦點環畫在按鈕外 4px（見 hooks/Theme.js），再留 2px
const KEYBOARD_FOCUS_INSET = 6;
// 吸邊位置差不到這麼多（px）就當成沒變，不重寫 storage（百分比換算回 px 會有小數誤差）
const SAVED_POSITION_EPSILON = 0.5;

// 兩個 px 位置是否相同；有一邊不是有效數字時當成不同，照舊寫入 storage
const isSamePosition = (a, b) =>
  Math.abs(a.x - b.x) <= SAVED_POSITION_EPSILON &&
  Math.abs(a.y - b.y) <= SAVED_POSITION_EPSILON;

// 计算吸附到最近视口边缘的 X 或 Y 坐标
const getEdgePosition = ({
  x: left,
  y: top,
  width,
  height,
  windowWidth,
  windowHeight,
  hover, // 鼠标悬浮时展开显示，移开时吸附并隐藏一半以减少视觉打扰
  inset = 0, // 展開時離視窗邊的距離（鍵盤聚焦時用，讓焦點環不被切掉）
}) => {
  const right = windowWidth - left - width;
  const bottom = windowHeight - top - height;
  // 找出当前距离上下左右哪个边缘最近
  const min = Math.min(left, top, right, bottom);
  switch (min) {
    case right:
      left = hover ? windowWidth - width - inset : windowWidth - width / 2;
      break;
    case left:
      left = hover ? inset : -width / 2;
      break;
    case bottom:
      top = hover ? windowHeight - height - inset : windowHeight - height / 2;
      break;
    default:
      top = hover ? inset : -height / 2;
  }
  if (hover && inset > 0) {
    // 拖到角落時另一軸也可能貼著視窗邊，一併往內收
    return {
      x: Math.min(Math.max(left, inset), windowWidth - width - inset),
      y: Math.min(Math.max(top, inset), windowHeight - height - inset),
    };
  }
  return { x: left, y: top };
};

// 判斷這次聚焦是不是鍵盤造成的。:focus-visible 是瀏覽器內建的判斷，
// 舊瀏覽器不支援這個選擇器時會丟例外，那時寧可當成鍵盤聚焦，讓懸浮球完整顯示。
const isFocusVisible = (el) => {
  try {
    return el.matches(":focus-visible");
  } catch (err) {
    return true;
  }
};

// 拖拽容器的包装器组件，支持通过 usePaper 配置决定是否使用 Material UI 的 Paper 阴影卡片背景
function DraggableWrapper({ children, usePaper, ...props }) {
  if (usePaper) {
    return (
      <Paper {...props} elevation={4}>
        {children}
      </Paper>
    );
  }
  return <div {...props}>{children}</div>;
}

/**
 * 拖拽交互容器组件，支持非移动端 Pointer 事件和移动端 Touch 事件
 * 同时支持贴边自动吸附及鼠标悬浮半展开效果
 */
export default function Draggable({
  windowSize: { w: windowWidth, h: windowHeight },
  width,
  height,
  left,
  top,
  show = true,
  snapEdge,
  onStart,
  onMove,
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
  const containerRef = useRef(null);
  // 指標按下到放開之間發生的聚焦是滑鼠或觸控造成的，不算鍵盤聚焦
  const pointerActiveRef = useRef(false);
  // 展開狀態：滑鼠移入或鍵盤聚焦
  const expanded = hover || keyboardFocus;

  // 用百分比的形式保存位置，以便在视口大小 resize 时等比例缩放位置
  // REVIEW: 这里的 left / windowWidth 和 top / windowHeight 在首帧 windowWidth/Height 为 0 的异常场景下，
  // 会产生值为 NaN 或 Infinity 的致命错误。推荐使用 (windowWidth || 1) 对除数进行安全拦截。
  const latestPosition = useRef({
    x: left / windowWidth,
    y: top / windowHeight,
  });
  const [position, setPosition] = useState({
    x: left / windowWidth,
    y: top / windowHeight,
  });
  // 缓存防抖的 putFab，用于将最新的拖拽坐标写入本地 storage 持久化。
  // 沒有人等結果：擴充功能更新後舊分頁寫不進去時安靜略過（見 libs/extContext.js 的 runDetached）
  const setFabPosition = useMemo(
    () => debounce((obj) => runDetached(() => putFab(obj)), 500),
    []
  );
  // 最後一次存進 storage 的吸邊位置（收起時的 px 座標）；一開始就是傳進來的已存位置
  const savedPositionRef = useRef({ x: left, y: top });

  // 执行 transform 移动的 DOM 操作
  const applyTransform = useCallback((x, y) => {
    if (containerRef.current) {
      containerRef.current.style.transform = `translate(${x}px, ${y}px)`;
    }
  }, []);

  // 同步最新位置的 Ref
  useEffect(() => {
    latestPosition.current = position;
  }, [position]);

  // 监听 resize 事件，自适应保持拖拽组件在屏幕中的相对比例坐标
  useEffect(() => {
    const onResize = () => {
      if (!containerRef.current) return;
      const { x: px, y: py } = latestPosition.current;
      const newX = px * window.innerWidth;
      const newY = py * window.innerHeight;
      applyTransform(newX, newY);
    };

    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyTransform]);

  // 贴边自动吸附效果逻辑
  // 用 layout effect：容器一開始在 top:0; left:0，要在瀏覽器畫出第一個畫面前就移到吸邊位置，
  // 否則載入頁面時懸浮球會先在左上角閃一下。只有吸邊的懸浮球走這裡，不吸邊的面板不受影響
  useLayoutEffect(() => {
    if (!snapEdge || !!origin) {
      return;
    }

    const currentPosition = {
      x: position.x * windowWidth,
      y: position.y * windowHeight,
    };
    const edgeArgs = {
      x: currentPosition.x,
      y: currentPosition.y,
      width,
      height,
      windowWidth,
      windowHeight,
    };

    const edgePosition = getEdgePosition({
      ...edgeArgs,
      hover: expanded,
      inset: keyboardFocus ? KEYBOARD_FOCUS_INSET : 0,
    });

    applyTransform(edgePosition.x, edgePosition.y);

    const percentageEdge = {
      x: edgePosition.x / windowWidth,
      y: edgePosition.y / windowHeight,
    };
    setPosition(percentageEdge);

    // 只存收起時的吸邊位置，而且有變才存。滑鼠移入、鍵盤聚焦只是畫面上展開；
    // 每次載入頁面、每次移入移出都寫一次 storage，會跟設定頁搶著改同一份懸浮球設定
    const collapsedPosition = getEdgePosition({
      ...edgeArgs,
      hover: false,
      inset: 0,
    });
    if (!isSamePosition(collapsedPosition, savedPositionRef.current)) {
      savedPositionRef.current = collapsedPosition;
      setFabPosition(collapsedPosition);
    }
  }, [
    origin,
    expanded,
    keyboardFocus,
    width,
    height,
    windowWidth,
    windowHeight,
    snapEdge,
    setFabPosition,
    position.x,
    position.y,
    applyTransform,
  ]);

  // 鼠标/手指按下，标记拖拽开始并记录起始坐标
  const handlePointerDown = (e) => {
    !isMobile && e.target.setPointerCapture(e.pointerId); // 捕获指针事件，使得移出当前元素时仍能响应 move
    onStart && onStart();
    const rect = containerRef.current?.getBoundingClientRect();
    const currentX = rect ? rect.left : position.x * windowWidth;
    const currentY = rect ? rect.top : position.y * windowHeight;
    const { clientX, clientY } = isMobile ? e.targetTouches[0] : e;
    setOrigin({ x: currentX, y: currentY, clientX, clientY });
  };

  // 鼠标/手指拖动，计算当前位移偏差并移动 DOM
  const handlePointerMove = (e) => {
    onMove && onMove();
    if (!origin) return;
    const { clientX, clientY } = isMobile ? e.targetTouches[0] : e;
    const dx = clientX - origin.clientX;
    const dy = clientY - origin.clientY;
    let x = origin.x + dx;
    let y = origin.y + dy;

    // 对拖动范围做视口越界拦截保护
    x = limitNumber(x, -width / 2, windowWidth - width / 2);
    y = limitNumber(y, 0, windowHeight - height / 2);

    applyTransform(x, y);
    const relativePosition = {
      x: x / windowWidth,
      y: y / windowHeight,
    };
    setPosition(relativePosition);
    latestPosition.current = relativePosition;
  };

  // 鼠标松开/手指抬起，清除拖拽 origin，并阻止事件冒泡防止底层元素误触
  const handlePointerUp = (e) => {
    e.stopPropagation();
    setOrigin(null);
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

  // 根据拖拽状态及贴边设定，动态计算当前的半透明度 (非 hover、非鍵盤聚焦或没被拖拽时呈透明隐藏状态)
  const opacity = useMemo(() => {
    if (snapEdge) {
      return expanded || origin ? 1 : 0.2;
    }
    return origin ? 0.8 : 1;
  }, [origin, snapEdge, expanded]);

  // 根据移动端/PC端不同绑定不同的触摸/指针监听属性
  const touchProps = isMobile
    ? {
        onTouchStart: handlePointerDown,
        onTouchMove: handlePointerMove,
        onTouchEnd: handlePointerUp,
      }
    : {
        onPointerDown: handlePointerDown,
        onPointerMove: handlePointerMove,
        onPointerUp: handlePointerUp,
      };

  return (
    <div
      ref={containerRef}
      role={dialogLabel ? "dialog" : undefined}
      aria-label={dialogLabel || undefined}
      style={{
        opacity,
        position: "fixed",
        top: 0,
        left: 0,
        zIndex: 2147483647,
        display: show ? "block" : "none",
        willChange: "transform",
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerUpCapture={handlePointerUpCapture}
      onPointerCancelCapture={handlePointerUpCapture}
      onFocus={handleFocus}
      onBlur={handleBlur}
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
        <div>{children}</div>
      </DraggableWrapper>
    </div>
  );
}
