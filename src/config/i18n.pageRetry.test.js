import { I18N } from "./i18n";

// 網頁上翻譯失敗的重試圖示與錯誤浮層的文案（libs/translator.js 的 #createRetryErrorNode）
describe("重試圖示與錯誤浮層的文案", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  const NEW_KEYS = [
    "page_retry_label",
    "page_retry_hint",
    "page_retry_hint_all",
  ];

  test.each(NEW_KEYS)("%s 五種介面語言都有文字", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  test.each(NEW_KEYS)("%s 的繁中用全形標點", (key) => {
    expect(I18N[key].zh_TW).not.toMatch(/[:;,!?()]/);
  });

  test("「全部重試」的說明每種語言都保留 {count}，而且只出現一次", () => {
    UI_LANG_CODES.forEach((lang) => {
      const matches = I18N.page_retry_hint_all[lang].match(/\{count\}/g) || [];
      expect([lang, matches.length]).toEqual([lang, 1]);
    });
  });

  test("繁中用台灣說法：按一下、圖示，不寫「這一頁」（閱讀器裡一個 frame 是一整章）", () => {
    expect(I18N.page_retry_label.zh_TW).toBe("翻譯失敗，按一下重新翻譯");
    expect(I18N.page_retry_hint.zh_TW).toBe("按一下圖示，重新翻譯這一段。");
    expect(I18N.page_retry_hint_all.zh_TW).toBe(
      "共有 {count} 段翻譯失敗，按任何一個圖示就會全部重新翻譯。"
    );
    NEW_KEYS.forEach((key) => {
      expect(I18N[key].zh_TW).not.toMatch(/這一頁|點擊|圖標/);
    });
  });
});
