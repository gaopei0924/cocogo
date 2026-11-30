import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { isMobile } from "../../libs/mobile";
import { brandMarkShapes, brandMarkViewBox } from "../../libs/svg";
import { newI18n } from "../../config/i18n";
import { isTrustedEvent } from "../../libs/trustedEvent";

// 桌面 24px（原本 20px 太小，不好點也不好找）；行動裝置維持 32px 觸控尺寸
const BTN_SIZE = isMobile ? 32 : 24;
const LABEL_KEY = "translate_selected_text";

// 按鈕的可讀名稱；缺字時由 newI18n 依序退回繁中、英文。直接讀字典，不經過設定 Hook（這顆按鈕不在 SettingProvider 裡）
const getLabel = (uiLang) => newI18n(uiLang)(LABEL_KEY);

// 按鈕是圓形：白底加淡灰外框，品牌標記（鸚鵡）放在中間。鸚鵡的臉是白的，
// 直接放在白色網頁上會像破了一個洞；圓底讓它在任何網頁底色上都看得清楚，也看得出是按鈕。
// 圓角取一半，鍵盤焦點環才會貼著圓形
const BTN_RADIUS = Math.round(BTN_SIZE / 2);
// 鸚鵡佔按鈕邊長的七成，四周留給圓底
const MARK_VIEWBOX = brandMarkViewBox(0.7);
const [VIEW_X, VIEW_Y, VIEW_SIDE] = MARK_VIEWBOX.split(" ").map(Number);
const BADGE = Object.freeze({
  cx: VIEW_X + VIEW_SIDE / 2,
  cy: VIEW_Y + VIEW_SIDE / 2,
  // 外框約 1px（24px 按鈕），畫在圓的內側才不會被 viewBox 切掉
  strokeWidth: VIEW_SIDE / 24,
  r: VIEW_SIDE / 2 - VIEW_SIDE / 48,
});
const MARK_SHAPES = brandMarkShapes(true);

const ACTIVATION_KEYS = Object.freeze(["Enter", " "]);
// 懸停觸發模式下，指標要在按鈕上停留這麼久才翻譯（毫秒）。
// 按鈕就出現在剛放開滑鼠的位置旁，選完字移開滑鼠時常會掃過它，不等一下就會誤開翻譯框、花掉一次 API 額度
const HOVER_TRIGGER_DELAY_MS = 300;
const CAPTURE = Object.freeze({ capture: true });
// 使用者用滑鼠或觸控操作過，之前按的 Tab 就不再代表「用鍵盤移到這顆按鈕」
const POINTER_EVENT_TYPES = Object.freeze([
  "pointerdown",
  "mousedown",
  "touchstart",
]);

/**
 * 🔒 記住使用者最近一次真實的鍵盤或指標操作是不是 Tab。
 * 網頁用 focus() 搶焦點時也會產生 isTrusted 的 focus 事件，分不出是誰移的焦點；
 * 但網頁造不出 isTrusted 的 Tab，所以「焦點移進來之前，使用者最後按的是 Tab」才算鍵盤導覽。
 * @returns {{ current: boolean }} 最近一次真實操作是否為 Tab
 */
function useLastInputWasTab() {
  const lastWasTabRef = useRef(false);

  useEffect(() => {
    const handleKey = (e) => {
      if (isTrustedEvent(e)) lastWasTabRef.current = e.key === "Tab";
    };
    const handlePointer = (e) => {
      if (isTrustedEvent(e)) lastWasTabRef.current = false;
    };
    window.addEventListener("keydown", handleKey, CAPTURE);
    POINTER_EVENT_TYPES.forEach((type) =>
      window.addEventListener(type, handlePointer, CAPTURE)
    );
    return () => {
      window.removeEventListener("keydown", handleKey, CAPTURE);
      POINTER_EVENT_TYPES.forEach((type) =>
        window.removeEventListener(type, handlePointer, CAPTURE)
      );
    };
  }, []);

  return lastWasTabRef;
}

/**
 * 划词翻译悬浮触发按钮组件 (网页上划词后出现的蓝色小图标)
 *
 * @param {Object} props
 * @param {Function} props.onTrigger - 点击/触摸按钮时的翻译触发回调
 * @param {string} props.btnEvent - 触发按钮动作的事件类型（如 "onMouseUp" 或 "onTouchEnd"；"onMouseOver" 懸停模式要停留 300ms 才觸發）
 * @param {Object} props.position - 选区计算出的原始绝对坐标 { x, y }
 * @param {number} props.btnOffsetX - 悬浮按钮的横向偏移量
 * @param {number} props.btnOffsetY - 悬浮按钮的纵向偏移量
 * @param {string} [props.uiLang] - 介面語言，用來產生按鈕的可讀名稱
 */
export default function TranBtn({
  onTrigger,
  btnEvent,
  position,
  btnOffsetX,
  btnOffsetY,
  uiLang,
}) {
  // 根据偏移配置，计算得出按钮的物理定位坐标
  const left = position.x + btnOffsetX;
  const top = position.y + btnOffsetY;

  const lastInputWasTabRef = useLastInputWasTab();
  // 焦點是不是使用者用 Tab 移進來的；網頁 focus() 搶來的焦點不算
  const focusedByKeyboardRef = useRef(false);

  // 🔒 按鈕掛在網頁的 body（不在 shadow root 裡），網頁找得到 .KT-tranbtn 並派送偽造事件，
  //    讓 Cocogo 翻譯網頁自己選好的文字；只有真實的點擊、觸控、懸停與按鍵才觸發。
  //    殘留風險（UI 偽裝）：按鈕的樣式、位置、圖層都在網頁手上，網頁能把它變透明、蓋上自己的圖案，
  //    或讓它跟著游標走，使用者下一次真實的點擊就落在按鈕上，isTrusted 分辨不出來。
  //    尺寸或透明度檢查擋不住「跟著游標的透明按鈕」，還會被網頁本身的 CSS 誤傷；
  //    真正擋得住要靠 IntersectionObserver v2 或把觸發點移出網頁 DOM，因此接受。
  //    前提仍是使用者剛真的選過字讓按鈕出現，每次選字最多被利用一次（之後按鈕就收起）。
  const handleTrigger = (e) => {
    if (!isTrustedEvent(e)) return;
    onTrigger(e);
  };

  // 懸停觸發：真實的 mouseover 開始計時，停留滿 HOVER_TRIGGER_DELAY_MS 才觸發
  const hoverTimerRef = useRef(null);
  const clearHoverTimer = () => {
    clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
  };
  // 按鈕收起（卸載）時取消還在等的觸發
  useEffect(() => () => clearTimeout(hoverTimerRef.current), []);

  const handleHoverStart = (e) => {
    if (!isTrustedEvent(e)) return;
    // 從按鈕移到裡面的圖示時，圖示的 mouseover 會冒泡上來，已在計時就不重來
    if (hoverTimerRef.current) return;
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      onTrigger(e);
    }, HOVER_TRIGGER_DELAY_MS);
  };

  const handleHoverEnd = (e) => {
    // 從按鈕移到裡面的圖示也會送出 mouseout；指標真的離開按鈕才取消
    const next = e.relatedTarget;
    if (next instanceof Node && e.currentTarget.contains(next)) return;
    clearHoverTimer();
  };

  const triggerProps =
    btnEvent === "onMouseOver"
      ? { onMouseOver: handleHoverStart, onMouseOut: handleHoverEnd }
      : { [btnEvent]: handleTrigger };

  const handleFocus = () => {
    focusedByKeyboardRef.current = lastInputWasTabRef.current;
  };
  const handleBlur = () => {
    focusedByKeyboardRef.current = false;
  };

  // 用 Tab 聚焦後可用 Enter 或空白鍵觸發，跟真正的按鈕一樣。
  // 🔒 網頁能 focus() 這顆按鈕，讓使用者下一次按空白鍵（捲動、翻頁）變成翻譯；
  //    焦點不是用 Tab 移進來的就不攔按鍵，空白鍵照常捲動頁面
  const handleKeyDown = (e) => {
    if (!ACTIVATION_KEYS.includes(e.key)) return;
    if (!focusedByKeyboardRef.current) return;
    e.preventDefault();
    handleTrigger(e);
  };

  const buttonElement = (
    <div
      className="KT-tranbtn"
      role="button"
      tabIndex={0}
      aria-label={getLabel(uiLang)}
      style={{
        cursor: "pointer",
        position: "absolute",
        left,
        top,
        zIndex: 2147483647,
        lineHeight: 0,
        borderRadius: BTN_RADIUS,
      }}
      // 阻止点击按钮时清除文本选区，防止 Hook 立刻隐藏按钮
      // REVIEW: 悬浮按钮使用 position: "absolute" 且挂载在 document.body 下。若网页的 body 元素包含 position: relative 或 transform 属性，会建立新的包含块，可能导致悬浮按钮相对于选区发生严重的定位偏差。为规避这一宿主页面样式的干扰，建议将定位方式改为 position: "fixed"，或直接挂载在插件独立的 Shadow DOM 内。
      onMouseDown={(e) => e.preventDefault()}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      {...triggerProps}
    >
      {/* 品牌标记：几何一律取自 libs/svg.js 的 BRAND_MARK，不在此处复制路径资料 */}
      {/* 尺寸同時寫在行內樣式：按鈕掛在宿主網頁，網頁的 svg { width: … } 會蓋過屬性 */}
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={String(BTN_SIZE)}
        height={String(BTN_SIZE)}
        viewBox={MARK_VIEWBOX}
        version="1.1"
        aria-hidden="true"
        focusable="false"
        style={{ display: "block", width: BTN_SIZE, height: BTN_SIZE }}
      >
        <circle
          cx={BADGE.cx}
          cy={BADGE.cy}
          r={BADGE.r}
          fill="#FFFFFF"
          stroke="#CBD5E1"
          strokeWidth={BADGE.strokeWidth}
        />
        {MARK_SHAPES.map(({ tag: Shape, attrs }) => (
          <Shape key={attrs.d || "eye"} {...attrs} />
        ))}
      </svg>
    </div>
  );

  // 利用 createPortal 直接渲染挂载在宿主页面的 body 最外层
  return createPortal(buttonElement, document.body);
}
