import {
  DEFAULT_UI_LANG,
  applyDocumentLang,
  joinSentences,
  mapBrowserLangToUiLang,
  resolveI18nText,
  toDocumentLang,
  usesFullwidthPunctuation,
} from "./uiLanguage";

describe("uiLanguage", () => {
  test("defaults to Traditional Chinese for a Taiwan-first product", () => {
    expect(DEFAULT_UI_LANG).toBe("zh_TW");
  });

  test.each([
    // 只寫「zh」沒有地區時，以台灣使用者為主，一律用繁體
    ["zh", "zh_TW"],
    ["zh-TW", "zh_TW"],
    ["zh-HK", "zh_TW"],
    ["zh-MO", "zh_TW"],
    ["zh-US", "zh_TW"],
    ["zh-Hant", "zh_TW"],
    ["zh-Hant-TW", "zh_TW"],
    ["zh-Hant-HK", "zh_TW"],
    // 明確寫出繁體字（Hant）時，以文字變體為準，不看地區
    ["zh-Hant-CN", "zh_TW"],
  ])("maps Traditional Chinese locale %s to %s", (lang, expected) => {
    expect(mapBrowserLangToUiLang(lang)).toBe(expected);
  });

  test.each([
    ["zh-CN", "zh"],
    ["zh-SG", "zh"],
    ["zh-Hans", "zh"],
    ["zh-Hans-CN", "zh"],
    ["zh-Hans-SG", "zh"],
    // 明確寫出簡體字（Hans）時，以文字變體為準，不看地區
    ["zh-Hans-TW", "zh"],
    ["zh-cmn-Hans-CN", "zh"],
  ])("maps Simplified Chinese locale %s to %s", (lang, expected) => {
    expect(mapBrowserLangToUiLang(lang)).toBe(expected);
  });

  test("is case-insensitive and accepts underscore separators", () => {
    expect(mapBrowserLangToUiLang("ZH-tw")).toBe("zh_TW");
    expect(mapBrowserLangToUiLang("zh_HK")).toBe("zh_TW");
    expect(mapBrowserLangToUiLang("zh_cn")).toBe("zh");
    expect(mapBrowserLangToUiLang(" ZH ")).toBe("zh_TW");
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

describe("toDocumentLang", () => {
  test.each([
    ["zh_TW", "zh-Hant-TW"],
    ["zh", "zh-Hans"],
    ["en", "en"],
    ["ja", "ja"],
    ["ko", "ko"],
  ])("maps UI language %s to BCP 47 tag %s", (uiLang, expected) => {
    expect(toDocumentLang(uiLang)).toBe(expected);
  });

  test("falls back to Traditional Chinese for unknown UI languages", () => {
    expect(toDocumentLang(undefined)).toBe("zh-Hant-TW");
    expect(toDocumentLang("fr")).toBe("zh-Hant-TW");
  });
});

describe("applyDocumentLang", () => {
  const originalLang = document.documentElement.lang;

  afterEach(() => {
    document.documentElement.lang = originalLang;
  });

  test("writes the BCP 47 tag to <html lang>", () => {
    applyDocumentLang("en");
    expect(document.documentElement.lang).toBe("en");

    applyDocumentLang("zh_TW");
    expect(document.documentElement.lang).toBe("zh-Hant-TW");
  });

  test("ignores a missing document instead of throwing", () => {
    expect(() => applyDocumentLang("en", undefined)).not.toThrow();
    expect(() => applyDocumentLang("en", {})).not.toThrow();
  });
});

describe("resolveI18nText", () => {
  const messages = {
    full: { zh: "简", en: "En", zh_TW: "繁", ja: "日", ko: "한" },
    only_tw: { zh_TW: "繁", en: "En" },
    only_en: { en: "En" },
    empty_ja: { zh_TW: "繁", ja: "" },
  };

  test("uses the current language when it has a value", () => {
    expect(resolveI18nText(messages, "ja", "full")).toBe("日");
    expect(resolveI18nText(messages, "zh", "full")).toBe("简");
  });

  test("falls back to zh_TW, then en, when the current language is missing", () => {
    expect(resolveI18nText(messages, "ja", "only_tw")).toBe("繁");
    expect(resolveI18nText(messages, "ko", "only_en")).toBe("En");
  });

  test("treats an empty string as missing so labels never render blank", () => {
    expect(resolveI18nText(messages, "ja", "empty_ja")).toBe("繁");
  });

  test("returns the default text only when no language has the key", () => {
    expect(resolveI18nText(messages, "ja", "missing", "預設")).toBe("預設");
    expect(resolveI18nText(messages, "ja", "missing")).toBe("");
    expect(resolveI18nText(undefined, "ja", "full", "預設")).toBe("預設");
  });
});

describe("fullwidth punctuation and sentence joining", () => {
  test.each([
    ["zh_TW", true],
    ["zh", true],
    ["ja", true],
    ["en", false],
    ["ko", false],
  ])("%s uses fullwidth punctuation: %s", (uiLang, expected) => {
    expect(usesFullwidthPunctuation(uiLang)).toBe(expected);
  });

  // 不認得的語言代碼會顯示 zh_TW 文案（見 resolveI18nText），標點也要跟著用全形
  test.each([undefined, "", "fr"])(
    "an unknown language %p follows the zh_TW fallback text",
    (uiLang) => {
      expect(usesFullwidthPunctuation(uiLang)).toBe(true);
    }
  );

  test("Chinese and Japanese sentences are joined without a space", () => {
    expect(joinSentences(["已匯入設定。", "請重新填寫。"], "zh_TW")).toBe(
      "已匯入設定。請重新填寫。"
    );
    expect(
      joinSentences(["インポートしました。", "再入力してください。"], "ja")
    ).toBe("インポートしました。再入力してください。");
  });

  test("other languages put one space between sentences", () => {
    expect(joinSentences(["Imported.", "Enter it again."], "en")).toBe(
      "Imported. Enter it again."
    );
    expect(joinSentences(["가져왔습니다.", "다시 입력하세요."], "ko")).toBe(
      "가져왔습니다. 다시 입력하세요."
    );
  });

  test("a single sentence is returned as is", () => {
    expect(joinSentences(["Imported."], "en")).toBe("Imported.");
    expect(joinSentences([], "zh_TW")).toBe("");
  });
});
