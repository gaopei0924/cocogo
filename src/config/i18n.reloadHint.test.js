import { I18N } from "./i18n";

// 擴充功能更新或重新載入後，舊分頁上方「請重新整理頁面」的提示文字（libs/reloadHint.js）
describe("重新整理提示的文案", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  // 提示用到的三個鍵：新加的訊息，加上沿用的按鈕與關閉
  const KEYS = ["page_reload_hint", "popup_reload_page", "close"];

  test.each(KEYS)("%s 五種介面語言都有文字", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  test("每種語言都寫出產品名稱，讀者才知道是誰在說話", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, I18N.page_reload_hint[lang].includes("Cocogo")]).toEqual([
        lang,
        true,
      ]);
    });
  });

  test("繁中用全形標點與台灣說法", () => {
    const text = I18N.page_reload_hint.zh_TW;
    expect(text).toBe(
      "Cocogo 已經更新或重新載入，這個頁面要重新整理後才能繼續翻譯。"
    );
    expect(text).not.toMatch(/[:;,!?()]/);
    expect(text).not.toMatch(/刷新|頁籤|擴展|加載/);
  });
});
