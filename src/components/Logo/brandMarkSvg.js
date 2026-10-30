/**
 * @file brandMarkSvg.js
 * @description 把 libs/svg.js 的 BRAND_MARK 幾何畫成 SVG 字串，供 Logo 元件內嵌使用。
 *
 * 與工具列圖示（scripts/gen-icons.mjs）、頁面內的 createLogoSVG 共用同一組幾何，
 * 改品牌標記時只需要改 BRAND_MARK。
 */

import { BRAND_MARK } from "../../libs/svg";

const SVG_NS = "http://www.w3.org/2000/svg";

/** 圓角矩形轉成 <rect> 字串 */
const rect = ({ x, y, width, height, rx }, attrs = "") =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}"${attrs}/>`;

/**
 * 產生 Cocogo 品牌標記的 SVG 原始碼。
 *
 * @param {Object} [options]
 * @param {boolean} [options.active=true] 啟用時用品牌青藍，停用時用石板灰
 * @returns {string} SVG 原始碼（純 ASCII，可直接 base64）
 */
export function buildBrandMarkSvg({ active = true } = {}) {
  const fill = active ? BRAND_MARK.colorActive : BRAND_MARK.colorIdle;
  const line = BRAND_MARK.lineColor;

  return [
    `<svg xmlns="${SVG_NS}" viewBox="${BRAND_MARK.viewBox}">`,
    rect(BRAND_MARK.background, ` fill="${fill}"`),
    rect(BRAND_MARK.lineTop, ` fill="${line}"`),
    rect(
      BRAND_MARK.lineBottom,
      ` fill="${line}" fill-opacity="${BRAND_MARK.lineBottomOpacity}"`
    ),
    "</svg>",
  ].join("");
}
