import { I18N } from "./i18n";

// Popup 與網頁面板的「重新翻譯畫面上的段落」按鈕（views/Popup/PopupCont.js）
describe("重新翻譯畫面上的段落的文案", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  const NEW_KEYS = [
    "retranslate_visible",
    "retranslate_visible_hint",
    "popup_retranslate_sent",
    "popup_retranslate_none",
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

  test("繁中用台灣說法：畫面上的段落、快取、計費，不寫「屏幕」「緩存」「這一頁」", () => {
    expect(I18N.retranslate_visible.zh_TW).toBe("重新翻譯畫面上的段落");
    expect(I18N.popup_retranslate_sent.zh_TW).toBe(
      "已要求重新翻譯畫面上的段落"
    );
    // 一段都沒送：畫面上沒有翻好的段落，或剛按過、都還在等回應，所以說「目前」
    expect(I18N.popup_retranslate_none.zh_TW).toBe(
      "畫面上目前沒有翻好的段落可以重新翻譯"
    );
    NEW_KEYS.forEach((key) => {
      expect(I18N[key].zh_TW).not.toMatch(/屏幕|緩存|这|這一頁|點擊/);
    });
  });

  test("說明每種語言都講到會重新送出、AI 服務會再計費、譯文可能一樣", () => {
    const hint = I18N.retranslate_visible_hint;
    expect(hint.zh_TW).toBe(
      "畫面上的段落會重新送出翻譯，不用快取裡的譯文。AI 服務會再次計費，譯文也可能和原本一樣。"
    );
    expect(hint.en).toMatch(/again/i);
    expect(hint.en).toMatch(/charge/i);
    expect(hint.en).toMatch(/same translation/i);
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, /AI/.test(hint[lang])]).toEqual([lang, true]);
    });
  });
});
