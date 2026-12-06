/**
 * 翻譯快取保留天數的設定值：預設 7 天，只接受 7／30／90，其餘一律當成 7 天。
 * 舊版存下來的設定沒有這個欄位，行為要和以前一樣（7 天）。
 */
import {
  CACHE_DAYS_OPTIONS,
  DEFAULT_CACHE_DAYS,
  DEFAULT_CACHE_TIMEOUT,
  DEFAULT_SETTING,
  cacheDaysToSeconds,
  normalizeCacheDays,
} from "./index";

const DAY_SECONDS = 24 * 3600;

describe("cacheDays setting", () => {
  test("defaults to 7 days, the same as the old fixed lifetime", () => {
    expect(DEFAULT_CACHE_DAYS).toBe(7);
    expect(DEFAULT_SETTING.cacheDays).toBe(7);
    expect(cacheDaysToSeconds(DEFAULT_SETTING.cacheDays)).toBe(
      DEFAULT_CACHE_TIMEOUT
    );
  });

  test("offers 7, 30 and 90 days", () => {
    expect(CACHE_DAYS_OPTIONS).toEqual([7, 30, 90]);
  });

  test.each([7, 30, 90])("%s days is kept as chosen", (days) => {
    expect(normalizeCacheDays(days)).toBe(days);
    expect(cacheDaysToSeconds(days)).toBe(days * DAY_SECONDS);
  });

  test.each([
    ["a missing field", undefined],
    ["null", null],
    ["zero", 0],
    ["a negative number", -30],
    ["a number that is not offered", 14],
    ["a huge number", 36500],
    ["a numeric string", "30"],
    ["NaN", NaN],
    ["an object", { days: 30 }],
  ])("%s falls back to 7 days", (_, value) => {
    expect(normalizeCacheDays(value)).toBe(7);
    expect(cacheDaysToSeconds(value)).toBe(7 * DAY_SECONDS);
  });
});
