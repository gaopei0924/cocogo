import { I18N } from "./i18n";

// 網頁上翻譯失敗的重試圖示與錯誤浮層的文案（libs/translator.js 的 #createRetryErrorNode）
describe("重試圖示與錯誤浮層的文案", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  const NEW_KEYS = [
    "page_retry_label",
    "page_retry_hint",
    "page_retry_hint_all",
    "page_retry_hint_after_fix",
    "page_error_hint_refused",
    "page_error_hint_billing",
    "page_error_hint_rate",
    "open_api_setting",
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

  // 段落旁邊那一句要放得下，所以和其他幾句差不多長；「API 設定」在裡面，才會做成連結（libs/failedReason.js）
  test("被服務商拒絕：不說金鑰不對，請讀者去「API 設定」，長度和付款那一句差不多", () => {
    const LABELS = {
      zh: "「接口设置」",
      en: "“API Settings”",
      zh_TW: "「API 設定」",
      ja: "「API設定」",
      ko: "“API 설정”",
    };
    UI_LANG_CODES.forEach((lang) => {
      const text = I18N.page_error_hint_refused?.[lang] ?? "";
      expect([lang, text.includes(LABELS[lang])]).toEqual([lang, true]);
      expect(text).not.toBe(I18N.page_error_hint_auth[lang]);
      expect(text.length).toBeLessThan(
        I18N.page_error_hint_billing[lang].length * 1.25
      );
    });
  });

  test("額度用完請讀者去儲值；一般限流先請讀者等一下，兩句開頭不會混在一起", () => {
    expect(I18N.page_error_hint_billing.zh_TW).toMatch(/額度用完.*儲值/);
    expect(I18N.page_error_hint_billing.zh_TW).not.toMatch(/稍候|過一會兒/);
    expect(I18N.page_error_hint_rate.zh_TW).toMatch(/^短時間內送出太多請求/);
    expect(I18N.page_error_hint_rate.zh_TW).not.toContain("儲值");
  });

  test("「全部重試」的說明每種語言都保留 {count}，而且只出現一次", () => {
    UI_LANG_CODES.forEach((lang) => {
      const matches = I18N.page_retry_hint_all[lang].match(/\{count\}/g) || [];
      expect([lang, matches.length]).toEqual([lang, 1]);
    });
  });

  test("要先處理好的錯誤：先說「處理好之後」再說怎麼重試，沒有 {count}", () => {
    expect(I18N.page_retry_hint_after_fix.zh_TW).toBe(
      "處理好之後，按任何一個圖示就會全部重新翻譯。"
    );
    UI_LANG_CODES.forEach((lang) => {
      expect(I18N.page_retry_hint_after_fix[lang]).not.toMatch(/\{/);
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
