/**
 * @file cacheUsageText.js
 * @description 設定頁「翻譯快取」下方那一行用量說明的文字（純函式）。
 */

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

// 小於 10 的保留一位小數（1.5 MB），其餘取整數（12 MB）；反正只是「大約」
const round = (value) =>
  value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value));

/**
 * 位元組數換成好讀的大小。不是有效數字時回傳空字串。
 *
 * @param {number} bytes 位元組數
 * @returns {string} 例如 "320 KB"、"12 MB"、"1.5 GB"
 */
export const formatStorageSize = (bytes) => {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "";
  }
  if (bytes < MB) {
    return `${Math.round(bytes / KB)} KB`;
  }
  if (bytes < GB) {
    return `${round(bytes / MB)} MB`;
  }
  return `${round(bytes / GB)} GB`;
};

/**
 * 快取用量說明：「目前有 3,214 筆快取；整個擴充功能大約用了 12 MB 的儲存空間。」
 * 大小是整個擴充功能的用量（瀏覽器只給得出這個數字），所以文案說「整個擴充功能大約」；
 * 瀏覽器給不出大小時只說筆數。還沒查到（usage 是 null）回傳空字串。
 *
 * @param {Function} i18n 介面文字函式
 * @param {{count: number, bytes: number|null}|null|undefined} usage libs/cache.js tryGetCacheUsage 的結果
 * @returns {string}
 */
export const formatCacheUsage = (i18n, usage) => {
  if (!usage || !Number.isFinite(usage.count)) {
    return "";
  }
  // 千分位固定用半形逗號，五種介面語言都看得懂
  const count = usage.count.toLocaleString("en-US");
  const size = formatStorageSize(usage.bytes);
  if (!size) {
    return i18n("cache_usage_count").replace("{count}", count);
  }
  return i18n("cache_usage").replace("{count}", count).replace("{size}", size);
};
