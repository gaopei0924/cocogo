import { DEFAULT_UI_LANG, mapBrowserLangToUiLang } from "./uiLanguage";

describe("uiLanguage", () => {
  test("defaults to Traditional Chinese for a Taiwan-first product", () => {
    expect(DEFAULT_UI_LANG).toBe("zh_TW");
  });

  test.each([
    ["zh-TW", "zh_TW"],
    ["zh-HK", "zh_TW"],
    ["zh-MO", "zh_TW"],
    ["zh-Hant", "zh_TW"],
    ["zh-Hant-TW", "zh_TW"],
    ["zh-Hant-HK", "zh_TW"],
  ])("maps Traditional Chinese locale %s to %s", (lang, expected) => {
    expect(mapBrowserLangToUiLang(lang)).toBe(expected);
  });

  test.each([
    ["zh", "zh"],
    ["zh-CN", "zh"],
    ["zh-SG", "zh"],
    ["zh-Hans", "zh"],
    ["zh-Hans-CN", "zh"],
  ])("maps Simplified Chinese locale %s to %s", (lang, expected) => {
    expect(mapBrowserLangToUiLang(lang)).toBe(expected);
  });

  test("is case-insensitive and accepts underscore separators", () => {
    expect(mapBrowserLangToUiLang("ZH-tw")).toBe("zh_TW");
    expect(mapBrowserLangToUiLang("zh_HK")).toBe("zh_TW");
    expect(mapBrowserLangToUiLang("zh_cn")).toBe("zh");
  });

  test.each([
    ["ja", "ja"],
    ["ja-JP", "ja"],
    ["ko", "ko"],
    ["ko-KR", "ko"],
  ])("maps %s to %s", (lang, expected) => {
    expect(mapBrowserLangToUiLang(lang)).toBe(expected);
  });

  test("falls back to English for other recognised locales", () => {
    expect(mapBrowserLangToUiLang("en-US")).toBe("en");
    expect(mapBrowserLangToUiLang("fr")).toBe("en");
    expect(mapBrowserLangToUiLang("de-DE")).toBe("en");
  });

  test("falls back to the product default when the locale is unavailable", () => {
    expect(mapBrowserLangToUiLang(undefined)).toBe(DEFAULT_UI_LANG);
    expect(mapBrowserLangToUiLang(null)).toBe(DEFAULT_UI_LANG);
    expect(mapBrowserLangToUiLang("")).toBe(DEFAULT_UI_LANG);
    expect(mapBrowserLangToUiLang("   ")).toBe(DEFAULT_UI_LANG);
    expect(mapBrowserLangToUiLang(42)).toBe(DEFAULT_UI_LANG);
  });
});
