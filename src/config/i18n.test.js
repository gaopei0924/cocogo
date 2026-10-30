import { I18N, newI18n } from "./i18n";

// 頁面內（內容腳本、字幕、油猴選單）用的 newI18n 要跟設定頁的 getI18n 走同一條備援：
// 目前語言 → zh_TW → en → defaultText，空字串視同缺字
describe("newI18n", () => {
  const TEST_KEY = "__test_newI18n_fallback";

  afterEach(() => {
    delete I18N[TEST_KEY];
  });

  test("uses the requested language when it has text", () => {
    expect(newI18n("en")("translate_alt")).toBe("Translate");
    expect(newI18n("zh_TW")("translate_alt")).toBe("翻譯");
  });

  test("falls back to Traditional Chinese when the language is missing or unknown", () => {
    expect(newI18n(undefined)("translate_alt")).toBe("翻譯");
    expect(newI18n("")("translate_alt")).toBe("翻譯");
    expect(newI18n("fr")("translate_alt")).toBe("翻譯");
  });

  test("treats an empty string as missing and then tries zh_TW, then en", () => {
    I18N[TEST_KEY] = { ja: "", en: "English only" };
    expect(newI18n("ja")(TEST_KEY)).toBe("English only");

    I18N[TEST_KEY] = { ja: "", zh_TW: "繁體", en: "English" };
    expect(newI18n("ja")(TEST_KEY)).toBe("繁體");
  });

  test("returns the default text (or an empty string) for an unknown key", () => {
    expect(newI18n("zh_TW")("__no_such_key__")).toBe("");
    expect(newI18n("zh_TW")("__no_such_key__", "備用")).toBe("備用");
  });
});
