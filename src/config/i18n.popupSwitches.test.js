import { I18N } from "./i18n";

// Popup「隱藏原文」底下的「滑鼠停留時顯示原文」，以及三個功能開關存進設定後的提示
// （views/Popup/PopupCont.js）
describe("Popup 開關的文案", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  // {0} 會換成功能名稱（selection_translate 等）
  const FEATURE_KEYS = [
    "popup_feature_on",
    "popup_feature_off",
    "popup_feature_tab_only",
    "popup_feature_save_failed",
  ];
  const KEYS = ["transonly_revert", "transonly_revert_hint", ...FEATURE_KEYS];

  test.each(KEYS)("%s 五種介面語言都有文字", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  test.each(FEATURE_KEYS)("%s 每種語言都留著功能名稱的位置", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, I18N[key][lang].split("{0}").length - 1]).toEqual([
        lang,
        1,
      ]);
    });
  });

  // 存起來的是所有網站的設定，提示要講清楚範圍（以前只切換這個分頁）
  test("開啟、關閉的提示每種語言都說是所有網站", () => {
    const ALL_SITES = {
      zh: "所有网站",
      en: "all sites",
      zh_TW: "所有網站",
      ja: "すべてのサイト",
      ko: "모든 사이트",
    };
    ["popup_feature_on", "popup_feature_off"].forEach((key) => {
      UI_LANG_CODES.forEach((lang) => {
        expect([key, lang, I18N[key][lang].includes(ALL_SITES[lang])]).toEqual([
          key,
          lang,
          true,
        ]);
      });
    });
  });

  test("繁中用全形標點與台灣說法", () => {
    const texts = KEYS.map((key) => I18N[key].zh_TW);
    expect(texts).toEqual([
      "滑鼠停留時顯示原文",
      "把滑鼠移到譯文上停一下，就暫時顯示那一段的原文；移開就恢復。",
      "已開啟{0}（所有網站；其他開著的分頁重新整理後套用）",
      "已關閉{0}（所有網站；其他開著的分頁重新整理後套用）",
      "這個網站在「{0}」的黑名單裡：只切換這個分頁，不改所有網站的設定。",
      "{0}的開關沒有存起來。請稍後再試；如果 Cocogo 剛更新過，請先重新整理網頁。",
    ]);
    texts.forEach((text) => {
      expect(text).not.toMatch(/[:;,!?()]/);
      expect(text).not.toMatch(/刷新|頁籤|標籤頁|鼠標|懸浮|設置|保存/);
    });
  });

  // 設定頁規則裡，延遲欄位就在「滑鼠停留時顯示原文」旁邊（views/Options/Rules.js），兩個用同一個說法
  test("設定頁的延遲欄位和開關用同一個說法", () => {
    expect(I18N.transonly_revert_delay.zh_TW).toBe("滑鼠停留延遲（秒）");
  });
});
