import { buildBrandMarkSvg } from "./brandMarkSvg";

const SVG_MIME = "image/svg+xml";

/**
 * SVG 字串轉成 data URI。
 *
 * 擴充功能頁、內容腳本、service worker 與油猴環境都有 btoa；萬一沒有，
 * 退回 URL 編碼的 data URI，圖示一樣能顯示。
 *
 * @param {string} svg 純 ASCII 的 SVG 原始碼
 * @returns {string} data URI
 */
const toSvgDataUri = (svg) =>
  typeof globalThis.btoa === "function"
    ? `data:${SVG_MIME};base64,${globalThis.btoa(svg)}`
    : `data:${SVG_MIME},${encodeURIComponent(svg)}`;

// Cocogo 品牌標記（啟用色）的內嵌圖示。
// 由 BRAND_MARK 即時產生，不再內嵌上游 KISS Translator 的舊 favicon。
export const FAVICON_BASE64 = toSvgDataUri(buildBrandMarkSvg());
