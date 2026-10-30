import { createPortal } from "react-dom";
import { isMobile } from "../../libs/mobile";
import { BRAND_MARK } from "../../libs/svg";
import { newI18n } from "../../config/i18n";

// 桌面 24px（原本 20px 太小，不好點也不好找）；行動裝置維持 32px 觸控尺寸
const BTN_SIZE = isMobile ? 32 : 24;
const LABEL_KEY = "translate_selected_text";

// 按鈕的可讀名稱；介面語言缺字時退回英文。直接讀字典，不經過設定 Hook（這顆按鈕不在 SettingProvider 裡）
const getLabel = (uiLang) =>
  newI18n(uiLang)(LABEL_KEY) || newI18n("en")(LABEL_KEY);

// 圓角比例跟品牌標記一致，鍵盤焦點環才會貼著圖示外形
const BTN_RADIUS = Math.round(
  (BRAND_MARK.background.rx / BRAND_MARK.background.width) * BTN_SIZE
);

/**
 * 划词翻译悬浮触发按钮组件 (网页上划词后出现的蓝色小图标)
 *
 * @param {Object} props
 * @param {Function} props.onTrigger - 点击/触摸按钮时的翻译触发回调
 * @param {string} props.btnEvent - 触发按钮动作的事件类型（如 "onMouseUp" 或 "onTouchEnd"）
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

  // 用 Tab 聚焦後可用 Enter 或空白鍵觸發，跟真正的按鈕一樣
  const handleKeyDown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onTrigger(e);
    }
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
      onKeyDown={handleKeyDown}
      {...{ [btnEvent]: onTrigger }}
    >
      {/* 品牌标记：几何一律取自 libs/svg.js 的 BRAND_MARK，不在此处复制路径资料 */}
      {/* 尺寸同時寫在行內樣式：按鈕掛在宿主網頁，網頁的 svg { width: … } 會蓋過屬性 */}
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={String(BTN_SIZE)}
        height={String(BTN_SIZE)}
        viewBox={BRAND_MARK.viewBox}
        version="1.1"
        aria-hidden="true"
        focusable="false"
        style={{ display: "block", width: BTN_SIZE, height: BTN_SIZE }}
      >
        <rect {...BRAND_MARK.background} fill={BRAND_MARK.colorActive} />
        <rect {...BRAND_MARK.lineTop} fill={BRAND_MARK.lineColor} />
        <rect
          {...BRAND_MARK.lineBottom}
          fill={BRAND_MARK.lineColor}
          fillOpacity={BRAND_MARK.lineBottomOpacity}
        />
      </svg>
    </div>
  );

  // 利用 createPortal 直接渲染挂载在宿主页面的 body 最外层
  return createPortal(buttonElement, document.body);
}
