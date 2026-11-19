/**
 * 各种 UI 动画和图标的 SVG 静态模板
 */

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
 * @returns {SVGElement}
 */
export function createRetrySVG() {
  const svg = createSVGElement("svg", {
    viewBox: "0 0 24 24",
    style:
      "display: inline-block; width: 1em; height: 1em; vertical-align: middle; cursor: pointer; opacity: 0.7;",
  });

  svg.addEventListener("mouseenter", () => {
    svg.style.opacity = "1";
  });
  svg.addEventListener("mouseleave", () => {
    svg.style.opacity = "0.7";
  });

  // 圆弧还原箭头路径 (↻)
  const path = createSVGElement("path", {
    d: "M17.65 6.35A7.958 7.958 0 0 0 12 4C7.58 4 4.01 7.58 4.01 12S7.58 20 12 20c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z",
    fill: "#F44336",
  });

  svg.appendChild(path);
  return svg;
}

/**
 * Cocogo 品牌标记的几何定义 —— **单一事实来源**。
 *
 * 造型：圆角方块 + 两条横线（上长下短）= 原文一行、译文一行。
 * 比例与 public/images/logo*.png 完全一致（产生器见 src/scripts/gen-icons.mjs）。
 *
 * ⚠️ 任何需要绘制品牌标记的地方都必须引用此处，不要再复制一份路径资料。
 *    上游原本在 libs/svg.js 与 views/Selection/TranBtn.js 各硬编码了一份，
 *    导致换品牌时漏改其中一份。
 */
export const BRAND_MARK = {
  viewBox: "0 0 32 32",
  // 背景圆角方块（色彩依启用状态切换）
  background: { x: 0, y: 0, width: 32, height: 32, rx: 8.26 },
  // 上线（原文）：较长、全不透明
  lineTop: { x: 7.03, y: 10.2, width: 18.64, height: 3.8, rx: 1.9 },
  // 下线（译文）：较短、略降透明度，让译文在视觉上次于原文
  lineBottom: { x: 7.03, y: 18.29, width: 12.66, height: 3.8, rx: 1.9 },
  lineBottomOpacity: 0.78,
  // 与 hooks/Theme.js 及 PNG 图标同一组色票
  colorActive: "#0891B2", // 翻译启用中：品牌青蓝
  colorIdle: "#64748B", // 停用中：石板灰
  lineColor: "#FFFFFF",
};

/**
 * 动态创建 Cocogo 品牌标记 SVG 元素节点。
 *
 * 几何一律取自 BRAND_MARK，不在此处写死数值。
 *
 * @param {Object} [options]
 * @param {string} [options.width] - 宽度
 * @param {string} [options.height] - 高度
 * @param {string} [options.viewBox] - viewBox
 * @param {boolean} [options.isSelected] - 翻译是否启用（启用为品牌青蓝，停用为石板灰）
 * @returns {SVGElement}
 */
export function createLogoSVG({
  width = "24",
  height = "24",
  viewBox = "-5 -5 40 40",
  isSelected = false,
} = {}) {
  const svg = createSVGElement("svg", {
    xmlns: "http://www.w3.org/2000/svg",
    width,
    height,
    viewBox,
    version: "1.1",
  });

  const rect = (spec, extra) =>
    createSVGElement("rect", {
      x: String(spec.x),
      y: String(spec.y),
      width: String(spec.width),
      height: String(spec.height),
      rx: String(spec.rx),
      ...extra,
    });

  svg.appendChild(
    rect(BRAND_MARK.background, {
      fill: isSelected ? BRAND_MARK.colorActive : BRAND_MARK.colorIdle,
    })
  );
  svg.appendChild(rect(BRAND_MARK.lineTop, { fill: BRAND_MARK.lineColor }));
  svg.appendChild(
    rect(BRAND_MARK.lineBottom, {
      fill: BRAND_MARK.lineColor,
      "fill-opacity": String(BRAND_MARK.lineBottomOpacity),
    })
  );

  return svg;
}
