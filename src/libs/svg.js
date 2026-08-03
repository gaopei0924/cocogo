/**
 * 各种 UI 动画和图标的 SVG 静态模板
 */
export const loadingSvg = `<svg viewBox="-20 0 100 100" 
     style="display: inline-block; width: 1em; height: 1em; vertical-align: middle;">
  <circle fill="#0891B2" stroke="none" cx="6" cy="50" r="6">
    <animateTransform attributeName="transform" dur="1s" type="translate" values="0 15 ; 0 -15; 0 15" repeatCount="indefinite" begin="0.1"/>
  </circle>
  <circle fill="#0891B2" stroke="none" cx="30" cy="50" r="6">
    <animateTransform attributeName="transform" dur="1s" type="translate" values="0 10 ; 0 -10; 0 10" repeatCount="indefinite" begin="0.2"/>
  </circle>
  <circle fill="#0891B2" stroke="none" cx="54" cy="50" r="6">
    <animateTransform attributeName="transform" dur="1s" type="translate" values="0 5 ; 0 -5; 0 5" repeatCount="indefinite" begin="0.3"/>
  </circle>
</svg>
`;

// 内部辅助函数：在特定的 XML 命名空间中创建 SVG 元素并设置属性
function createSVGElement(tag, attributes) {
  const svgNS = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(svgNS, tag);
  for (const key in attributes) {
    el.setAttribute(key, attributes[key]);
  }
  return el;
}

/**
 * 动态创建 Loading 动画 SVG 元素节点
 * @returns {SVGElement}
 */
export function createLoadingSVG() {
  const svg = createSVGElement("svg", {
    viewBox: "-20 0 100 100",
    style:
      "display: inline-block; width: 1em; height: 1em; vertical-align: middle;",
  });

  const circleData = [
    { cx: "6", begin: "0.1", values: "0 15 ; 0 -15; 0 15" },
    { cx: "30", begin: "0.2", values: "0 10 ; 0 -10; 0 10" },
    { cx: "54", begin: "0.3", values: "0 5 ; 0 -5; 0 5" },
  ];

  circleData.forEach((data) => {
    const circle = createSVGElement("circle", {
      fill: "#0891B2",
      stroke: "none",
      cx: data.cx,
      cy: "50",
      r: "6",
    });
    const animation = createSVGElement("animateTransform", {
      attributeName: "transform",
      dur: "1s",
      type: "translate",
      values: data.values,
      repeatCount: "indefinite",
      begin: data.begin,
    });
    circle.appendChild(animation);
    svg.appendChild(circle);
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
