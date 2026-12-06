/**
 * 設定頁「翻譯快取」下方那一行用量說明。大小是整個擴充功能的用量，只能說「大約」；
 * 瀏覽器給不出大小時只說筆數，還沒查到時什麼都不顯示。
 */
import { formatCacheUsage, formatStorageSize } from "./cacheUsageText";
import { newI18n } from "../../config";

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

describe("formatStorageSize", () => {
  test.each([
    [0, "0 KB"],
    [320 * KB, "320 KB"],
    [MB - 1, "1024 KB"],
    [MB, "1 MB"],
    [1.5 * MB, "1.5 MB"],
    [12.4 * MB, "12 MB"],
    [800 * MB, "800 MB"],
    [1.26 * GB, "1.3 GB"],
    [25 * GB, "25 GB"],
  ])("%s bytes -> %s", (bytes, text) => {
    expect(formatStorageSize(bytes)).toBe(text);
  });

  test.each([[null], [undefined], [NaN], [-1], ["12"]])(
    "%p is not a size",
    (value) => {
      expect(formatStorageSize(value)).toBe("");
    }
  );
});

describe("formatCacheUsage", () => {
  const zhTW = newI18n("zh_TW");

  test("shows the entry count with separators and the approximate size", () => {
    expect(formatCacheUsage(zhTW, { count: 3214, bytes: 12 * MB })).toBe(
      "目前有 3,214 筆快取；整個擴充功能大約用了 12 MB 的儲存空間。"
    );
  });

  test("shows only the count when the browser gives no size", () => {
    expect(formatCacheUsage(zhTW, { count: 0, bytes: null })).toBe(
      "目前有 0 筆快取。"
    );
  });

  test.each([[null], [undefined], [{}], [{ count: "many" }]])(
    "shows nothing for %p",
    (usage) => {
      expect(formatCacheUsage(zhTW, usage)).toBe("");
    }
  );

  test.each(["zh", "en", "zh_TW", "ja", "ko"])(
    "%s fills in both numbers",
    (lang) => {
      const text = formatCacheUsage(newI18n(lang), {
        count: 1500,
        bytes: 3 * MB,
      });
      expect(text).toContain("1,500");
      expect(text).toContain("3 MB");
      expect(text).not.toMatch(/\{\w+\}/);
    }
  );
});
