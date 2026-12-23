import { I18N } from "./i18n";

// Cocogo 面板的名稱與說明（views/Popup/PopupCont.js）：開關與按鈕用白話，看名稱就知道是做什麼的
describe("Cocogo 面板的名稱", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  const NEW_KEYS = [
    "popup_more_options",
    "popup_section_site",
    "popup_section_features",
    "popup_quick_settings",
    "popup_link_subtitle",
    "popup_selection_hint",
    "popup_selection_hint_direct",
    "popup_selection_hint_key",
    "popup_selection_hint_no_button",
    "popup_hover_hint",
    "popup_hover_hint_no_key",
    "popup_hover_hint_direct",
    "popup_input_hint",
    "popup_input_hint_repeat",
    "popup_input_hint_no_key",
  ];

  test.each(NEW_KEYS)("%s 五種介面語言都有文字", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  // 面板與設定頁的規則表單是同一個設定，兩邊的名稱要一樣
  test.each([
    ["autoscan_alt", "auto_scan_page", "自動找段落"],
    ["richtext_alt", "has_rich_text", "保留粗體與連結"],
  ])("%s 與 %s 同一個名稱", (panelKey, optionsKey, name) => {
    expect(I18N[panelKey].zh_TW).toBe(name);
    UI_LANG_CODES.forEach((lang) => {
      expect(I18N[optionsKey][lang]).toBe(I18N[panelKey][lang]);
    });
  });

  test("其他名稱與存好之後的提示", () => {
    expect(I18N.plain_text_translate.zh_TW).toBe("純文字檔模式");
    expect(I18N.domain.zh_TW).toBe("套用到哪個網站");
    expect(I18N.save_rule.zh_TW).toBe("記住本站設定");
    // 隱私權政策引用了這兩個名稱，不能改
    expect(I18N.scan_all_nodes.zh_TW).toBe("掃描全部節點");
    expect(I18N.site_auto_translate.zh_TW).toBe("一律翻譯這個網站");
  });

  // 說明裡提到別的開關，名稱要和那個開關上寫的一樣，才找得到
  test("「一律翻譯這個網站」的說明提到「隱藏原文」會一起記住", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect(I18N.site_auto_translate_hint[lang]).toContain(
        I18N.transonly_alt[lang]
      );
    });
    // 頁面文字會自動送出去，這一句不能省
    expect(I18N.site_auto_translate_hint.zh_TW).toContain(
      "頁面文字會自動送給翻譯服務"
    );
  });

  test("舊名稱沒有留在別的說明裡", () => {
    const OLD_NAMES =
      /自動掃描|自动扫描|富文字|富文本|純文字翻譯|纯文本翻译|儲存本站規則|保存本站规则|auto scan|rich text|save this site rule|自動スキャン|リッチテキスト|자동 스캔|리치 텍스트/i;
    const leftovers = Object.entries(I18N).flatMap(([key, texts]) =>
      Object.entries(texts)
        .filter(([, text]) => OLD_NAMES.test(text))
        .map(([lang]) => `${key}.${lang}`)
    );
    expect(leftovers).toEqual([]);
  });

  test("「掃描全部節點」的說明不寫 Shadow DOM", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect(I18N.scan_all_nodes_hint[lang]).not.toMatch(/shadow/i);
    });
    expect(I18N.scan_all_nodes_hint.zh_TW).toContain("網頁元件裡面的文字");
  });

  test.each([
    "popup_rule_saved",
    "popup_hover_hint",
    "popup_input_hint",
    "site_auto_translate_hint",
  ])("%s 每種語言都留著 {0} 的位置", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, I18N[key][lang].split("{0}").length - 1]).toEqual([
        lang,
        1,
      ]);
    });
  });

  test("連按幾次的說法兩個位置都在", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect(I18N.popup_input_hint_repeat[lang]).toContain("{0}");
      expect(I18N.popup_input_hint_repeat[lang]).toContain("{1}");
    });
  });

  // 操作後的提示放在「設定」上面、往上長（views/Popup/PopupCont.js 的 SNACKBAR_STYLE）。
  // 面板 360px 寬，文字的位置是 260px、14px 的字：一行約 18 個中文字。這裡用字數粗估，
  // 太長時先提醒；真正的版面在 e2e 第 24 組量
  describe("操作後的提示放得進面板", () => {
    const LINE = 18.5;
    // 中日文一個字算 1，韓文略窄，英文與數字約一半，空格更窄
    const widthOf = (text) =>
      [...text].reduce((sum, char) => {
        if (char === " ") return sum + 0.3;
        if (/[\uac00-\ud7a3]/.test(char)) return sum + 0.9;
        return sum + (char.charCodeAt(0) > 0x2000 ? 1 : 0.5);
      }, 0);
    const FEATURES = [
      "selection_translate",
      "mousehover_translate",
      "input_translate",
    ];
    // 最寬的那一個：功能名稱挑最長的，網域用一般的長度
    const filled = (key, lang) => {
      const names = key.startsWith("popup_feature_")
        ? FEATURES.map((feature) => I18N[feature][lang])
        : ["www.slowreader.example"];
      return Math.max(
        ...names.map((name) => widthOf(I18N[key][lang].replace("{0}", name)))
      );
    };

    test.each([
      "popup_rule_saved",
      "popup_blacklist_added",
      "popup_blacklist_removed_one",
      "popup_site_auto_on",
      "popup_site_auto_off",
      "popup_feature_on",
      "popup_feature_off",
      "popup_feature_tab_only",
      "popup_cache_cleared",
      "popup_retranslate_sent",
      "popup_retranslate_none",
    ])("一般的提示兩行以內：%s", (key) => {
      UI_LANG_CODES.forEach((lang) => {
        const lines = filled(key, lang) / LINE;
        expect([lang, lines <= 2 ? "兩行以內" : lines]).toEqual([
          lang,
          "兩行以內",
        ]);
      });
    });

    // 錯誤要說清楚怎麼辦，可以長一點，但不能碰到上面的「隱藏原文」
    test.each([
      "popup_rule_save_failed",
      "popup_rule_disabled_exists",
      "popup_blacklist_save_failed",
      "popup_feature_save_failed",
      "popup_cache_clear_failed",
    ])("錯誤四行以內：%s", (key) => {
      UI_LANG_CODES.forEach((lang) => {
        const lines = filled(key, lang) / LINE;
        expect([lang, lines <= 4 ? "四行以內" : lines]).toEqual([
          lang,
          "四行以內",
        ]);
      });
    });
  });
});
