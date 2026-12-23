import { useState } from "react";
import Paper from "@mui/material/Paper";
import Box from "@mui/material/Box";
import { isMobile } from "../../libs/mobile";
import { useTheme, alpha } from "@mui/material/styles";
import { limitNumber } from "../../libs/utils";
import {
  getMaxTranBoxContentWidth,
  getMaxTranBoxContentHeight,
  getMinTranBoxX,
  getMaxTranBoxX,
  getMaxTranBoxY,
  getTranBoxOuterHeight,
  getTranBoxPageBounds,
} from "../../libs/tranboxPosition";

// 按住滑鼠後移動超過這麼多像素才算拖曳：按標題列的按鈕時手抖一兩像素，
// 不會被當成「使用者自己放了位置」，把自動避開選取文字的位置記下來
const DRAG_THRESHOLD = 3;
// 框暫時縮矮著時，往內拉不到這麼多像素當成手滑：這一次跟著滑鼠走，
// 不把眼前的矮框記成他要的高度，不然之後每次查字都只剩一小塊
const SLIP_DISTANCE = 12;

/**
 * 拉完高度之後，要記住的內容區高度（這一次看到多高是 shown）
 * @param {{wantedHeight: number, shownHeight: number, isFull: boolean}} origin 按下時的樣子（見 handlePointerDown）
 * @param {number} pulled 往外拉了多少，往內拉是負的
 * @param {number} shown 拉完看到多高
 */
function getWantedHeight({ wantedHeight, shownHeight, isFull }, pulled, shown) {
  if (pulled > 0) {
    // 往外拉就是想要更大：框暫時縮矮著時，拉完看到的可能還是比原本要的矮，不能反而記成更矮。
    // 內容沒那麼多時看不出變化，照拉的量加
    return isFull ? Math.max(wantedHeight, shown) : wantedHeight + pulled;
  }
  // 往內拉：看到多高就記多高，拉一次下次就是這樣。拉不動（內容本來就很少）時不變
  const shrunk = shownHeight - shown;
  return shrunk < SLIP_DISTANCE ? wantedHeight - shrunk : shown;
}

/**
 * 拖拽/拉伸触发点（控制八个方向拉伸和顶部拖拽移动）
 *
 * @param {Object} props
 * @param {string} props.direction - 方向标识（例如 "Header", "TopLeft", "Bottom" 等）
 * @param {Object} props.size - 当前容器尺寸 { w, h }
 * @param {Object} props.position - 当前容器位置 { x, y, above }；above 為 true 時 y 是底邊
 * @param {number} props.maxHeight - 內容區現在最高多高（框暫時縮矮時比 size.h 小）
 * @param {number} [props.heightLimit] - 這一次另外設的上限（為了避開字，或使用者剛拉過），沒有就是 undefined。
 *   maxHeight 還會被視窗底邊剩下的空間限制，所以兩個不一定一樣
 * @param {Function} [props.onMove] - 拖了標題列：{ x, y }
 * @param {Function} [props.onResize] - 拉了邊緣：{ x, w }，有拉高度時再加上 { y, h, maxHeight }。
 *   h 是要記住的高度，maxHeight 是這一次的上限（邊緣跟著滑鼠走；不再有上限時是 undefined）
 * @param {Object} props.minSize - 容器最小允许尺寸
 * @param {Object} props.maxSize - 容器最大允许尺寸
 */
function Pointer({
  direction,
  size,
  position,
  maxHeight,
  heightLimit,
  onMove,
  onResize,
  children,
  minSize,
  maxSize,
  ...props
}) {
  // 记录拖动/拉伸开始时的起点物理坐标及初始位置大小
  const [origin, setOrigin] = useState(null);

  // 指针/触控按下事件
  function handlePointerDown(e) {
    // 非移动端环境，对指针捕获进行锁定，防止拖出元素边界时事件丢失
    !isMobile && e.target.setPointerCapture(e.pointerId);

    // 获取初始触点 client 坐标 (兼容移动端 Touch 事件)
    const { clientX, clientY } = isMobile ? e.targetTouches[0] : e;
    // 內容不多時，看得到的框比放得下的最高高度（maxHeight）矮很多，要從畫面上量
    const rect = e.currentTarget
      .closest(".KT-draggable")
      .getBoundingClientRect();
    const shownHeight = rect.height - getTranBoxOuterHeight(0);
    setOrigin({
      x: position.x,
      // 固定住底邊的框，頂邊在哪裡看內容有多少。照最高的高度算的話，
      // 內容還少的時候一拖，框會先跳到放得下最高高度的地方
      y: position.above ? rect.top : position.y,
      w: size.w,
      wantedHeight: size.h,
      shownHeight,
      heightLimit,
      // 內容頂到上限了（邊緣拉多少、看到的就差多少）
      isFull: shownHeight >= maxHeight - 1,
      clientX,
      clientY,
      // 閱讀器章節裡翻譯框所在的那一頁（一般網頁是 null）。按下時量一次，拖曳中不重量
      bounds: getTranBoxPageBounds(position, size),
    });
  }

  // 保证翻译窗口在拖拽和缩放时不会移出屏幕可视区。閱讀器章節裡左右只在翻譯框所在的那一頁：
  // 章節有好幾頁寬，拖出這一頁就看不到了。上下照看得到的高度收：內容不多的框，下面還有空間就拖得下去
  const limitX = (x, w) =>
    limitNumber(
      x,
      getMinTranBoxX(origin.bounds),
      getMaxTranBoxX(w, origin.bounds)
    );
  const limitY = (y, shown) => limitNumber(y, 0, getMaxTranBoxY(shown));

  // 拉左右：右邊不動（拉左邊時）或左邊不動，頂到邊了才往另一邊長
  const resizeWidth = (dx) => {
    const isLeft = /Left/.test(direction);
    const w = limitNumber(
      origin.w + (isLeft ? -dx : dx),
      Math.min(minSize.w, origin.w),
      Math.min(maxSize.w, getMaxTranBoxContentWidth(origin.bounds))
    );
    return { x: limitX(isLeft ? origin.x + origin.w - w : origin.x, w), w };
  };

  // 拉上下：對面那條邊不動，拉到視窗的邊就停。往另一邊長的話會蓋住剛避開的字
  const resizeHeight = (dy) => {
    const isTop = /Top/.test(direction);
    const { y, shownHeight, wantedHeight } = origin;
    const room = isTop ? y : getMaxTranBoxY(shownHeight) - y;
    const pulled = Math.min(isTop ? -dy : dy, Math.max(0, room));
    const maxH = Math.min(maxSize.h, getMaxTranBoxContentHeight());
    const shown = limitNumber(
      shownHeight + pulled,
      Math.min(minSize.h, shownHeight),
      maxH
    );
    const wanted = getWantedHeight(origin, pulled, shown);
    const next = {
      h:
        wanted === wantedHeight ? wanted : limitNumber(wanted, minSize.h, maxH),
    };
    if (pulled > 0 && !origin.isFull) {
      // 內容沒那麼多、又往外拉：看到的高度不變，頂邊照樣跟著滑鼠。
      // 不再照這一次縮矮的高度，之後內容變多，能多高就多高
      next.y = isTop ? y - pulled : y;
    } else {
      next.y = isTop ? y + shownHeight - shown : y;
      // 內容本來就很少、往內拉不動時上限照舊，之後內容變多還長得出來
      next.maxHeight = shown === shownHeight ? origin.heightLimit : shown;
    }
    return { ...next, y: limitY(next.y, Math.min(shown, shownHeight)) };
  };

  // 指针/触控移动事件
  function handlePointerMove(e) {
    if (!origin) return;

    const { clientX, clientY } = isMobile ? e.targetTouches[0] : e;
    // 计算偏移量
    const dx = clientX - origin.clientX;
    const dy = clientY - origin.clientY;
    if (!origin.dragging) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      setOrigin({ ...origin, dragging: true });
    }

    if (direction === "Header") {
      onMove?.({
        x: limitX(origin.x + dx, size.w),
        y: limitY(origin.y + dy, origin.shownHeight),
      });
      return;
    }

    // 只拉寬時高度與上下的位置都不提：暫時縮矮的高度不寫回去，不然會越用越矮；
    // 固定住底邊的框也還是固定住底邊
    onResize?.({
      ...(/Left|Right/.test(direction)
        ? resizeWidth(dx)
        : { x: origin.x, w: origin.w }),
      ...(/Top|Bottom/.test(direction) && resizeHeight(dy)),
    });
  }

  // 指针/触控抬起结束事件
  function handlePointerUp(e) {
    e.stopPropagation();
    setOrigin(null);
  }

  // REVIEW: handlePointerDown 中针对 isMobile 使用 TouchEvent 的 targetTouches[0] 获取坐标，非 isMobile 使用 PointerEvent。但在一些混合模式设备上（同时支持触屏和鼠标），使用 PointerEvent 代替 TouchEvent 可以获得更好的跨设备体验，同时能避免因 TouchEvent 与 PointerEvent 双重监听导致的事件冲突。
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
    <div {...props} {...touchProps}>
      {children}
    </div>
  );
}

/**
 * 可拖拽、可拉伸调整大小的绝对定位弹性容器组件
 *
 * position.above 為 true 時 y 是框的底邊，內容變多時往上長，不會往下蓋住選取的字（見 libs/tranboxPosition.js）。
 * maxHeight 是內容區現在最高多高（框暫時縮矮時比 size.h 小）；沒給就是 size.h。heightLimit 見上面的 Pointer。
 * 使用者拖標題列時呼叫 onMove，拉邊緣時呼叫 onResize（見上面的 Pointer）。
 */
export default function DraggableResizable({
  header,
  children,
  position = {
    x: 0,
    y: 0,
  },
  size = {
    w: 600,
    h: 400,
  },
  minSize = {
    w: 300,
    h: 200,
  },
  maxSize = {
    w: 1200,
    h: 1200,
  },
  maxHeight = size.h,
  heightLimit,
  onMove,
  onResize,
  autoHeight,
  ...props
}) {
  // 边缘拉伸触发边线的物理像素宽度
  const lineWidth = 4;
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";

  // 一圈細邊框加柔和的投影，和網頁分得開；深色模式不再用白色外光暈（看起來像發光的框）
  const glowShadow = isDark
    ? "0 0 0 1px rgba(148,163,184,0.24), 0 12px 32px rgba(0,0,0,0.5)"
    : "0 0 0 1px rgba(15,23,42,0.06), 0 8px 24px rgba(15,23,42,0.14)";

  const opts = {
    size,
    position,
    maxHeight,
    heightLimit,
    onMove,
    onResize,
    minSize,
    maxSize,
  };

  const frame = (
    <Box
      className="KT-draggable"
      style={{
        touchAction: "none", // 阻止系统默认的触摸手势行为
        flexShrink: 0,
        // CSS Grid 网格划分 3x3 空间，用于完美排布四周及顶部的拉伸触控条
        display: "grid",
        gridTemplateColumns: `${lineWidth * 2}px ${size.w}px ${lineWidth * 2}px`,
        gridTemplateRows: `${lineWidth * 2}px auto ${lineWidth * 2}px`,
        // 不裁切：四周只有 8px 的拉伸區，裁掉的話卡片的投影會被切成一條直線
      }}
      {...props}
    >
      {/* ---------------- 顶部与两侧的拉伸触发点组件 ---------------- */}
      <Pointer
        direction="TopLeft"
        style={{
          transform: `translate(${lineWidth}px, ${lineWidth}px)`,
          cursor: "nw-resize",
        }}
        {...opts}
      />
      <Pointer
        direction="Top"
        style={{
          margin: `0 ${lineWidth}px`,
          transform: `translate(0px, ${lineWidth}px)`,
          cursor: "row-resize",
        }}
        {...opts}
      />
      <Pointer
        direction="TopRight"
        style={{
          transform: `translate(-${lineWidth}px, ${lineWidth}px)`,
          cursor: "ne-resize",
        }}
        {...opts}
      />
      <Pointer
        direction="Left"
        style={{
          margin: `${lineWidth}px 0`,
          transform: `translate(${lineWidth}px, 0px)`,
          cursor: "col-resize",
        }}
        {...opts}
      />

      {/* ---------------- 容器内部主体卡片区域 ---------------- */}
      <Paper
        className="KT-draggable-body"
        elevation={4}
        sx={{
          width: size.w,
          maxWidth: size.w,
          minWidth: 0,
          // 用字串指定像素：sx 的數字會乘上主題的圓角 10，4 會變成 40px，短譯文看起來像膠囊
          borderRadius: "12px",
          overflow: "hidden",
          backgroundColor: theme.palette.background.paper,
          boxShadow: glowShadow,
        }}
      >
        {/* 顶部标题栏 (可拖动它来移动整个窗口位置) */}
        <Pointer
          className="KT-draggable-header"
          direction="Header"
          style={{ cursor: "move" }}
          {...opts}
        >
          {header}
        </Pointer>

        {/* 内容展示区 (支持纵向滚动，高度自适应或固定) */}
        <Box
          className="KT-draggable-container"
          sx={() => {
            const containerStyle = autoHeight
              ? {
                  width: size.w,
                  maxHeight,
                  overflow: "hidden auto",
                  wordBreak: "break-word",
                }
              : {
                  width: size.w,
                  height: maxHeight,
                  overflow: "hidden auto",
                  wordBreak: "break-word",
                };

            // 自定义滚动条风格：軌道跟底板同色，深色模式不再另用一套 #1f1f23
            const scrollbarTrackColor = theme.palette.background.paper;
            const scrollbarThumbColor =
              theme.palette.mode === "dark"
                ? alpha(theme.palette.text.primary, 0.28)
                : alpha(theme.palette.text.primary, 0.24);

            return {
              ...containerStyle,
              backgroundColor: theme.palette.background.paper,
              "&::-webkit-scrollbar": {
                width: 10,
                height: 10,
              },
              "&::-webkit-scrollbar-track": {
                background: scrollbarTrackColor,
              },
              "&::-webkit-scrollbar-thumb": {
                backgroundColor: scrollbarThumbColor,
                borderRadius: 8,
                border: `2px solid ${theme.palette.background.paper}`,
              },
              "&::-webkit-scrollbar-thumb:hover": {
                backgroundColor: alpha(theme.palette.text.primary, 0.36),
              },
              // firefox
              scrollbarWidth: "thin",
              scrollbarColor: `${scrollbarThumbColor} ${scrollbarTrackColor}`,
            };
          }}
        >
          {children}
        </Box>
      </Paper>

      {/* ---------------- 右下侧及底部拉伸触发点组件 ---------------- */}
      <Pointer
        direction="Right"
        style={{
          margin: `${lineWidth}px 0`,
          transform: `translate(-${lineWidth}px, 0px)`,
          cursor: "col-resize",
        }}
        {...opts}
      />
      <Pointer
        direction="BottomLeft"
        style={{
          transform: `translate(${lineWidth}px, -${lineWidth}px)`,
          cursor: "ne-resize",
        }}
        {...opts}
      />
      <Pointer
        direction="Bottom"
        style={{
          margin: `0 ${lineWidth}px`,
          transform: `translate(0px, -${lineWidth}px)`,
          cursor: "row-resize",
        }}
        {...opts}
      />
      <Pointer
        direction="BottomRight"
        style={{
          transform: `translate(-${lineWidth}px, -${lineWidth}px)`,
          cursor: "nw-resize",
        }}
        {...opts}
      />
    </Box>
  );

  // 外層只管定位，高度是 0（不擋網頁的點擊）：框從這條線往下長，above 時改成往上長。
  // 不用 CSS 的 bottom 固定底邊：網頁的 <body> 有 transform 時，bottom 會變成離整頁最底下多遠
  return (
    <div
      style={{
        position: "fixed",
        left: position.x,
        top: position.y,
        height: 0,
        zIndex: 2147483647,
        display: "flex",
        alignItems: position.above ? "flex-end" : "flex-start",
      }}
    >
      {frame}
    </div>
  );
}
