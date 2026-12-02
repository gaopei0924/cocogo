import { I18N } from "./i18n";
import { OPT_STYLE_ALL } from "./styles";

// 繁中（台灣）介面文案的用語守門：主要使用者看的是 zh_TW，陸式用語和重複的選項名稱都要擋住
const zhTWValues = () =>
  Object.entries(I18N).filter(([, value]) => typeof value?.zh_TW === "string");

describe("譯文樣式名稱（zh_TW）", () => {
  const names = OPT_STYLE_ALL.map((slug) => I18N[slug]?.zh_TW);

  test("每個樣式都有繁中名稱", () => {
    names.forEach((name, i) => {
      expect([OPT_STYLE_ALL[i], typeof name]).toEqual([
        OPT_STYLE_ALL[i],
        "string",
      ]);
      expect(name.trim()).not.toBe("");
    });
  });

  test("名稱彼此不重複，選單裡分得出來", () => {
    expect(new Set(names).size).toBe(OPT_STYLE_ALL.length);
  });

  test("底線樣式用台灣說法「底線」，不用「下劃」", () => {
    expect(names.filter((name) => name.includes("下劃"))).toEqual([]);
  });
});

describe("zh_TW 不用陸式用語", () => {
  // 只有這兩個 key 的「介面」真的是使用者介面；其他地方原本是「接口」（API）轉過來的
  const UI_MEANING_KEYS = new Set(["ui_lang", "use_simple_style"]);

  test("「介面」只用在指使用者介面的地方，API 要說 API 或服務", () => {
    const offenders = zhTWValues()
      .filter(([key, value]) => !UI_MEANING_KEYS.has(key))
      .filter(([, value]) => value.zh_TW.includes("介面"))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  test("新版不會自動更新：版本提醒不叫人等自動更新", () => {
    expect(I18N.version_warning.zh_TW).not.toMatch(/自動(升級|更新)/);
  });

  // 只擋明確的陸式說法；字體、列表、閾值在台灣也通用，不列入
  test.each(["內置", "滾動", "當前", "單擊", "雙擊"])(
    "沒有任何 zh_TW 文案用「%s」",
    (term) => {
      const offenders = zhTWValues()
        .filter(([, value]) => value.zh_TW.includes(term))
        .map(([key]) => key);
      expect(offenders).toEqual([]);
    }
  );
});

describe("自動偵測、開關說明與 Popup 結果提示的新文案", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  const NEW_KEYS = [
    "lang_auto_detect",
    "autoscan_hint",
    "scan_all_nodes_hint",
    "richtext_hint",
    "plain_text_hint",
    "popup_rule_saved",
    "popup_rule_save_failed",
    "popup_blacklist_added",
    "popup_blacklist_removed_one",
  ];
  // 結果提示要把網域帶進去
  const DOMAIN_KEYS = [
    "popup_rule_saved",
    "popup_blacklist_added",
    "popup_blacklist_removed_one",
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

  test.each(DOMAIN_KEYS)("%s 每種語言都保留 {0}", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, I18N[key][lang]]).toEqual([
        lang,
        expect.stringContaining("{0}"),
      ]);
    });
  });
});

describe("雲端同步檔未加密的說明、翻譯框與頁面面板的名稱", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  const NEW_KEYS = [
    "sync_remote_plaintext_error",
    "tranbox_dialog_label",
    "content_panel_label",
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

  test("螢幕閱讀器念出的面板名稱用台灣說法", () => {
    expect(I18N.tranbox_dialog_label.zh_TW).toBe("Cocogo 翻譯框");
    expect(I18N.content_panel_label.zh_TW).toBe("Cocogo 面板");
  });

  test("同步檔未加密時告訴使用者到雲端刪掉 cocogo 的同步檔", () => {
    const text = I18N.sync_remote_plaintext_error.zh_TW;
    expect(text).toContain("沒有加密");
    expect(text).toContain("刪除");
    expect(text).toContain("cocogo");
  });

  // 雲端的明文同步檔現在一律拒收（libs/sync.js syncData），不再自動轉成加密資料；
  // 同步頁上方的說明要跟拒收時的錯誤訊息講同一件事
  test.each([
    ["zh", /自动|迁移/],
    ["en", /automatic|migrat/i],
    ["zh_TW", /自動|遷移/],
    ["ja", /自動|移行/],
    ["ko", /자동|마이그레이션/],
  ])("同步頁的加密說明（%s）不再說會自動遷移明文資料", (lang, banned) => {
    expect(I18N.sync_warn_encryption[lang]).not.toMatch(banned);
  });

  test("同步頁的加密說明（zh_TW）說明沒加密的雲端資料不會套用", () => {
    const text = I18N.sync_warn_encryption.zh_TW;
    expect(text).toContain("沒加密");
    expect(text).toContain("不會套用");
    expect(text).not.toMatch(/[:;,!?()]/);
  });
});
