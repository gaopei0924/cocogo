import { I18N } from "./i18n";

// 「沒有 API 金鑰時改用 Google 翻譯」開關的說明：開著的網頁現在不必重新整理就會套用
// （見 TranslatorManager 的設定監看），只有 YouTube 字幕仍要重新整理
describe("改用 Google 翻譯開關的說明", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  const KEY = "key_fallback_switch_helper";

  test("五種介面語言都有文字，也都提到 YouTube 字幕", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[KEY]?.[lang]]).toEqual([lang, "string"]);
      expect([lang, I18N[KEY][lang].includes("YouTube")]).toEqual([lang, true]);
    });
  });

  test("不再說開著的分頁都要重新整理", () => {
    expect(I18N[KEY].zh_TW).not.toContain("已經開著的分頁要重新整理才會生效");
    expect(I18N[KEY].en).not.toContain(
      "Tabs that are already open pick up the change after you reload them"
    );
    expect(I18N[KEY].zh).not.toContain("已打开的标签页需要刷新才会生效");
  });

  test("繁中用全形標點與台灣說法", () => {
    const text = I18N[KEY].zh_TW;
    expect(text).toContain(
      "變更後，已經開著的網頁會直接套用，YouTube 字幕則要重新整理頁面才會生效。"
    );
    expect(text).not.toMatch(/[:;,!?()]/);
    expect(text).not.toMatch(/刷新|頁籤|標籤頁|擴展|加載/);
  });
});
