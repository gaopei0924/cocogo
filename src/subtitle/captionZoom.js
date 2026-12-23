/**
 * 播放器選單「字幕大小」的倍率。只有固定的幾格，套在字幕框的 CSS zoom 上：
 * 原文、譯文、留白一起變，使用者在設定頁寫的字級與樣式不用動。
 * 和字幕框的位置存在同一筆（STOKEY_SUBTITLE_POS），只留在這台裝置。
 */
export const CAPTION_ZOOMS = [0.9, 1, 1.15, 1.3, 1.5, 1.75, 2];

/**
 * @param {*} value 存下來的倍率。
 * @returns {number} 不在固定的幾格裡（沒存過、壞掉、別的版本存的）就當成 1，和沒調過一樣。
 */
export const normalizeCaptionZoom = (value) =>
  CAPTION_ZOOMS.includes(value) ? value : 1;

/**
 * @param {number} zoom 現在的倍率。
 * @param {number} step 1 是放大一格，-1 是縮小一格。
 * @returns {number|null} 下一格的倍率；已經到頂或到底時是 null。
 */
export const stepCaptionZoom = (zoom, step) =>
  CAPTION_ZOOMS[CAPTION_ZOOMS.indexOf(normalizeCaptionZoom(zoom)) + step] ??
  null;

/**
 * @param {number} zoom 倍率。
 * @returns {string} 選單上的寫法，例如 "115%"。
 */
export const formatCaptionZoom = (zoom) =>
  `${Math.round(normalizeCaptionZoom(zoom) * 100)}%`;

/**
 * 套在字幕框上的 CSS zoom。設定頁自訂的樣式已經寫了 zoom 的話，以它為準再放大：
 * 直接換掉的話，寫了 1.5 倍的人按「＋」（115%）字幕反而變小。
 *
 * @param {number} zoom 倍率。
 * @param {string} customZoom 自訂樣式裡的 zoom：數字或百分比；沒寫、看不出是幾倍的當成 1。
 * @returns {string} 寫進 style.zoom 的值；倍率 1 時就是自訂樣式原本寫的。
 */
export const toCssZoom = (zoom, customZoom) => {
  if (zoom === 1) return customZoom;
  const number = parseFloat(customZoom);
  const base = customZoom.endsWith("%") ? number / 100 : number;
  // 小數乘完會有很長的尾巴（1.5 × 1.15 = 1.7249999999999999）
  return String(Number(((base > 0 ? base : 1) * zoom).toFixed(3)));
};
