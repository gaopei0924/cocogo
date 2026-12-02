/**
 * @file brandMarkSvg.js
 * @description 把 libs/svg.js 的 BRAND_MARK（鸚鵡頭）畫成 SVG 字串，供 Logo 元件內嵌使用。
 *
 * 與工具列圖示（scripts/gen-icons.mjs）、頁面內的 createLogoSVG 共用同一份路徑
 * （config/brandMark.json），改品牌標記時只需要改那一份。
 */

import { brandMarkShapes, brandMarkViewBox } from "../../libs/svg";

const SVG_NS = "http://www.w3.org/2000/svg";

// Logo 元件以 object-fit: contain 顯示：鸚鵡佔 96%，留一點邊讓抗鋸齒的邊緣不被切掉
const LOGO_FILL = 0.96;

/** 一個形狀轉成元素字串（屬性值都是路徑、數字或色碼，不需要跳脫） */
const element = ({ tag, attrs }) =>
  `<${tag}${Object.entries(attrs)
    .map(([key, value]) => ` ${key}="${value}"`)
    .join("")}/>`;

/**
 * 產生 Cocogo 品牌標記的 SVG 原始碼。
 *
 * @param {Object} [options]
 * @param {boolean} [options.active=true] 啟用時用彩色，停用時用灰色
 * @returns {string} SVG 原始碼（純 ASCII，可直接 base64）
 */
export function buildBrandMarkSvg({ active = true } = {}) {
  return [
    `<svg xmlns="${SVG_NS}" viewBox="${brandMarkViewBox(LOGO_FILL)}">`,
    ...brandMarkShapes(active).map(element),
    "</svg>",
  ].join("");
}
