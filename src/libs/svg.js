/**
 * 各种 UI 动画和图标的 SVG 静态模板
 */
import BRAND_MARK_DATA from "../config/brandMark.json";

// 内部辅助函数：在特定的 XML 命名空间中创建 SVG 元素并设置属性
function createSVGElement(tag, attributes) {
  const svgNS = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(svgNS, tag);
  for (const key in attributes) {
    el.setAttribute(key, attributes[key]);
  }
  return el;
}

// 讀取「減少動態效果」偏好；jsdom 等環境沒有 matchMedia，讀不到一律當成沒有偏好
function prefersReducedMotion() {
  try {
    return !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  } catch {
    return false;
  }
}

// 讓單一圓點上下彈跳（Web Animations API）。
// 每次只跑一輪（iterations: 1），跑完時圓點若還在頁面上才再跑下一輪：
// 無限輪（Infinity）的 WAAPI 動畫在節點被移除後不會自動停止，時間軸會一直抓著
// 已拆下的圓點並每個畫格持續重算，一章翻完數百個載入點就會變成整頁空轉、耗電。
// 跑完時已被拆下就 cancel()：釋放動畫，圓點回到中線。代價是同一個載入點之後若又被
// 接回頁面，會維持整齊的靜止樣子（同「減少動態效果」）、不再跳動。目前呼叫端都是
// 建好就同步插入、拆下就丟棄，碰不到這種情況；日後真有重新掛回的需求，請由呼叫端
// 重新建立載入點，不要改回 Infinity。
function bounceDot(circle, amplitude, delay) {
  // 每段各自 ease-in-out，上下兩端都放慢，等同上游 CSS 版的 animation-timing-function
  const keyframes = [
    { transform: `translateY(${amplitude}px)`, easing: "ease-in-out" },
    { transform: `translateY(-${amplitude}px)`, easing: "ease-in-out" },
    { transform: `translateY(${amplitude}px)` },
  ];
  const animation = circle.animate(keyframes, {
    duration: 1000,
    delay,
    iterations: 1,
    // 等待起跑與兩輪之間都停在最低點，重播時才不會閃一下回到中線
    fill: "both",
  });
  animation.onfinish = () => {
    if (!circle.isConnected) {
      animation.cancel();
      return;
    }
    // 錯開的起跑延遲只在第一輪需要，之後歸零才不會讓三個點的節奏越拉越開
    animation.effect?.updateTiming?.({ delay: 0 });
    animation.play();
  };
}

/**
 * 动态创建 Loading 动画 SVG 元素节点
 *
 * ⚠️ 不可改回 SVG SMIL（<animateTransform>/<animate>/<set>）：
 *    上游回報在密集頁面上大量移除仍在播放的 SMIL 動畫（例如切換「僅顯示譯文」），
 *    會觸發 Blink 的斷言（SVGAnimateElement::UpdateKeyframeValues，STATUS_BREAKPOINT），
 *    整個分頁直接當掉；我們每段翻譯完成、還原、重翻時都會成批拆掉載入點，正是同一種情況。
 *    也不要學上游在每個 SVG 裡塞 <style>@keyframes：在 HTML 文件中那等於每段都加減一份全頁樣式表。
 *    改用 Web Animations API：不受網頁 CSP 限制，也不需要任何樣式表；
 *    環境沒有 Element.animate，或使用者開啟「減少動態效果」時，三個點就靜止顯示。
 *
 * @returns {SVGElement}
 */
export function createLoadingSVG() {
  const svg = createSVGElement("svg", {
    viewBox: "-20 0 100 100",
    style:
      "display: inline-block; width: 1em; height: 1em; vertical-align: middle;",
    // 純裝飾的載入動畫，不讓螢幕閱讀器在每個段落念出一個沒有名稱的圖形
    "aria-hidden": "true",
    focusable: "false",
  });

  const circleData = [
    { cx: "6", amplitude: 15, delay: 100 },
    { cx: "30", amplitude: 10, delay: 200 },
    { cx: "54", amplitude: 5, delay: 300 },
  ];

  const animate = !prefersReducedMotion();

  circleData.forEach((data) => {
    const circle = createSVGElement("circle", {
      fill: "#0891B2",
      stroke: "none",
      cx: data.cx,
      cy: "50",
      r: "6",
    });
    svg.appendChild(circle);
    if (animate && typeof circle.animate === "function") {
      bounceDot(circle, data.amplitude, data.delay);
    }
  });

  return svg;
}

/**
 * 动态创建翻译失败重试图标 SVG 元素节点并绑定悬浮高亮事件
 * 圖示直接畫在網頁上，底色可能是白的也可能是閱讀器的夜間模式，所以用不透明的 #d32f2f：
 * 白底 4.98:1、黑底 4.22:1，兩邊都超過非文字的 3:1（原本 #F44336 加 0.7 透明度在白底只有 2.61:1）。
 * 滑鼠移上去改成稍微放大，不再靠透明度區分。
 * @returns {SVGElement}
 */
export function createRetrySVG() {
  const svg = createSVGElement("svg", {
    viewBox: "0 0 24 24",
    style:
      "display: inline-block; width: 1em; height: 1em; vertical-align: middle; cursor: pointer;",
  });

  svg.addEventListener("mouseenter", () => {
    svg.style.transform = "scale(1.2)";
  });
  svg.addEventListener("mouseleave", () => {
    svg.style.transform = "";
  });

  // 圆弧还原箭头路径 (↻)
  const path = createSVGElement("path", {
    d: "M17.65 6.35A7.958 7.958 0 0 0 12 4C7.58 4 4.01 7.58 4.01 12S7.58 20 12 20c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z",
    fill: "#d32f2f",
  });

  svg.appendChild(path);
  return svg;
}

/**
 * Cocogo 品牌標記（鸚鵡頭）的幾何與配色 —— **單一事實來源**。
 *
 * 造型：2026-11-30 用 Higgsfield（GPT Image 2.6，SVG 輸出）產生的鸚鵡頭：
 * 青藍的頭與頭頂羽毛、白色臉、深色眼睛、橘色的嘴；頭和嘴圍成 Cocogo 的「C」。
 * 候選稿與原始 SVG 在專案根目錄的 上架資料/logo-候選-20261130/。
 * 路徑放在 config/brandMark.json，工具列 PNG 的產生器（scripts/gen-icons.mjs）讀同一份；
 * 座標是原圖的 1024 方格，鸚鵡佔 bounds 那一塊。
 *
 * - colors.active：翻譯中（品牌青藍 #0891B2，與 hooks/Theme.js 同色票）
 * - colors.idle：停用中（石板灰，嘴巴用中灰，免得和白臉糊成一塊）
 *
 * ⚠️ 任何需要繪製品牌標記的地方都必須引用此處，不要再複製一份路徑資料。
 *    上游原本在 libs/svg.js 與 views/Selection/TranBtn.js 各硬編碼了一份，
 *    導致換品牌時漏改其中一份。
 */
export const BRAND_MARK = BRAND_MARK_DATA;

/**
 * 以鸚鵡為中心的正方形 viewBox，讓鸚鵡較長的一邊佔邊長的 fill 比例。
 * @param {number} [fill] 0～1，1 是貼齊邊緣
 * @returns {string}
 */
export function brandMarkViewBox(fill = 1) {
  const { x, y, width, height } = BRAND_MARK.bounds;
  const side = Math.max(width, height) / fill;
  return [x + width / 2 - side / 2, y + height / 2 - side / 2, side, side]
    .map((n) => String(Math.round(n * 100) / 100))
    .join(" ");
}

/**
 * 鸚鵡的四個形狀，依繪製順序（後面的蓋在前面）：頭、臉、眼睛、嘴。
 * @param {boolean} [active] 翻譯中用彩色，停用用灰色
 * @returns {Array<{tag: "path"|"circle", attrs: Object<string, string>}>}
 */
export function brandMarkShapes(active = true) {
  const colors = active ? BRAND_MARK.colors.active : BRAND_MARK.colors.idle;
  const { cx, cy, r } = BRAND_MARK.eye;
  return [
    { tag: "path", attrs: { d: BRAND_MARK.head, fill: colors.head } },
    { tag: "path", attrs: { d: BRAND_MARK.face, fill: colors.face } },
    {
      tag: "circle",
      attrs: { cx: String(cx), cy: String(cy), r: String(r), fill: colors.eye },
    },
    { tag: "path", attrs: { d: BRAND_MARK.beak, fill: colors.beak } },
  ];
}

/**
 * 动态创建 Cocogo 品牌标记 SVG 元素节点。
 *
 * 几何一律取自 BRAND_MARK，不在此处写死数值。
 * 預設 viewBox 讓鸚鵡佔八成，四周留白（YouTube 字幕按鈕裡和其他播放器按鈕的大小一致）。
 *
 * @param {Object} [options]
 * @param {string} [options.width] - 宽度
 * @param {string} [options.height] - 高度
 * @param {string} [options.viewBox] - viewBox
 * @param {boolean} [options.isSelected] - 翻译是否启用（启用为彩色，停用为灰色）
 * @returns {SVGElement}
 */
export function createLogoSVG({
  width = "24",
  height = "24",
  viewBox = brandMarkViewBox(0.8),
  isSelected = false,
} = {}) {
  const svg = createSVGElement("svg", {
    xmlns: "http://www.w3.org/2000/svg",
    width,
    height,
    viewBox,
    version: "1.1",
  });

  brandMarkShapes(isSelected).forEach(({ tag, attrs }) => {
    svg.appendChild(createSVGElement(tag, attrs));
  });

  return svg;
}
