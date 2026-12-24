import { I18N } from "./i18n";

// 設定頁這一批新增的介面文字：刪除服務前的用途提醒、網頁翻譯實際用哪個服務的提示、
// 規則儲存與匯入的結果、快取保留時間，以及選單裡「已刪除／已停用」的服務。
// 缺任何一個語系 getI18n 會回空字串，畫面上就是一塊空白。
const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];

const NEW_KEYS = [
  "api_usage_intro",
  "api_usage_intro_named",
  "api_usage_global_rule",
  "api_usage_rules",
  "api_usage_separator",
  "api_usage_field",
  "api_usage_after_google",
  "api_usage_after_stop",
  "api_usage_after_repick",
  "api_pages_notice_fallback",
  "api_pages_notice_missing",
  "api_pages_notice_gone_fallback",
  "api_pages_notice_gone_missing",
  "api_pages_notice_switch",
  "api_pages_notice_pick",
  "import_rules_scripts_removed_global",
  "import_rules_done",
  "import_rules_done_global",
  "import_rules_styles_cleaned",
  "import_rules_none",
  "rule_saved",
  "global_rule_saved",
  "rule_added",
  "cache_days",
  "cache_days_default",
  "cache_days_option",
  "cache_days_helper",
  "cache_usage",
  "cache_usage_count",
  "api_has_key",
  "page_error_missing_service",
  "subtitle_missing_service",
  "api_option_missing",
  "api_option_disabled",
  "api_option_missing_helper",
  "api_option_disabled_helper",
  "settings_reload_hint",
  "settings_reload_hint_youtube",
  "settings_reload_hint_save",
  "model_list_url_other_api",
  "model_list_url_unknown",
];

// 程式會代入的參數：少了任何一個，畫面上就會漏掉服務名稱、網址或數字
const PLACEHOLDERS = {
  api_usage_intro_named: ["{name}"],
  api_usage_rules: ["{count}", "{patterns}"],
  api_usage_field: ["{page}", "{field}"],
  api_pages_notice_fallback: ["{inUse}"],
  api_pages_notice_missing: ["{inUse}"],
  api_pages_notice_switch: ["{name}"],
  import_rules_scripts_removed_global: ["{0}"],
  import_rules_done: ["{0}"],
  import_rules_done_global: ["{0}"],
  rule_saved: ["{0}"],
  model_list_url_other_api: ["{url}"],
  rule_added: ["{0}"],
  cache_days_default: ["{0}"],
  cache_days_option: ["{0}"],
  cache_usage: ["{count}", "{size}"],
  cache_usage_count: ["{count}"],
  api_option_disabled: ["{name}"],
};

const placeholdersOf = (text) => (text.match(/\{\w+\}/g) || []).sort();

describe("設定頁新增的介面文字", () => {
  test.each(NEW_KEYS)("%s 五種介面語言都有文字", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  test.each(NEW_KEYS)("%s 的繁中用全形標點", (key) => {
    expect(I18N[key].zh_TW).not.toMatch(/[:;,!?()]/);
  });

  test.each(NEW_KEYS)("%s 每種語言的參數都一樣", (key) => {
    const expected = (PLACEHOLDERS[key] || []).slice().sort();
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, placeholdersOf(I18N[key][lang])]).toEqual([lang, expected]);
    });
  });
});

describe("改好設定之後，已經開著的網頁要重新整理", () => {
  // 規則與大部分設定不會即時套用到開著的網頁（libs/liveSetting.js）：不說的話，回到原本的網頁
  // 看什麼都沒變，會以為沒存到
  const RELOAD = {
    zh: /刷新/,
    en: /reload/i,
    zh_TW: /重新整理/,
    ja: /再読み込み/,
    ko: /새로고침/,
  };

  test.each([
    "rule_saved",
    "global_rule_saved",
    "rule_added",
    "settings_reload_hint",
    "settings_reload_hint_youtube",
    "settings_reload_hint_save",
  ])("%s 五種語言都提到要重新整理", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, RELOAD[lang].test(I18N[key][lang])]).toEqual([lang, true]);
    });
  });

  test("字幕頁講的是 YouTube 頁面", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect(I18N.settings_reload_hint_youtube[lang]).toContain("YouTube");
    });
  });
});

describe("跟著行為改掉的舊文案", () => {
  // 保留時間現在可以自己選（7／30／90 天），選項名稱不能再寫死 7 天
  test.each(UI_LANG_CODES)("翻譯快取的名稱（%s）不再寫 7 天", (lang) => {
    expect(I18N.if_clear_cache[lang]).not.toMatch(/7|７/);
  });

  // 快取是下一次開啟瀏覽器時才清的：寫「關閉時清除」，會以為關掉瀏覽器電腦裡就沒有了
  test("重開瀏覽器時清除快取的選項（繁中）寫的是開啟，不是關閉", () => {
    expect(I18N.clear_cache_restart.zh_TW).toBe("下次開啟瀏覽器時清除");
  });

  // 測試連線用的是畫面上還沒儲存的值；原本的說法讓人以為按了「儲存」網頁就會改用這個服務，
  // 實際上網頁用哪個服務看的是全域規則
  test.each([
    ["zh", /开始使用/],
    ["en", /start using/i],
    ["zh_TW", /開始使用/],
    ["ja", /使われるようになります/],
    ["ko", /사용됩니다/],
  ])("測試成功的提醒（%s）不再說儲存後就會開始使用", (lang, banned) => {
    expect(I18N.test_success_unsaved[lang]).not.toMatch(banned);
  });

  test("刪除後的說明分清楚「改用 Google」與「停下來、文字不送出」", () => {
    expect(I18N.api_usage_after_google.zh_TW).toContain("Google");
    expect(I18N.api_usage_after_stop.zh_TW).not.toContain("Google");
    expect(I18N.api_usage_after_stop.zh_TW).toContain("不會送出");
  });

  test("找不到服務時頁面上的說明講明文字沒有送出，並指到規則設定", () => {
    const text = I18N.page_error_missing_service.zh_TW;
    expect(text).toContain("沒有送出");
    expect(text).toContain(I18N.rules_setting.zh_TW);
  });

  test.each(UI_LANG_CODES)(
    "找不到字幕翻譯服務時播放器上的說明（%s）指到側欄的字幕翻譯頁",
    (lang) => {
      expect(I18N.subtitle_missing_service[lang]).toContain(
        I18N.subtitle_translate[lang]
      );
    }
  );

  test("找不到字幕翻譯服務的說明講明文字沒有送出", () => {
    expect(I18N.subtitle_missing_service.zh_TW).toContain("沒有送出");
  });

  // 說明裡提到的頁面名稱要跟側欄上的字一模一樣，使用者才找得到
  test.each(UI_LANG_CODES)("停用服務的說明（%s）用側欄上的頁面名稱", (lang) => {
    expect(I18N.api_option_disabled_helper[lang]).toContain(
      I18N.apis_setting[lang]
    );
  });

  // 保留時間拉長，舊的譯文（術語沒套上、用字不對的）也留得久：說明要告訴使用者怎麼全部重翻，
  // 而且按鈕名稱要和畫面上的一模一樣
  test.each(UI_LANG_CODES)(
    "快取保留時間的說明（%s）指到「立即清除全部快取」",
    (lang) => {
      expect(I18N.cache_days_helper[lang]).toContain(
        I18N.clear_all_cache_now[lang]
      );
    }
  );

  // 停用的服務在選單裡會標成「名稱（已停用）」，說明不能再說它不在選單裡
  test("停用服務的說明不再說它不在選單裡", () => {
    expect(I18N.api_option_disabled_helper.zh_TW).not.toContain("不會出現");
    expect(I18N.api_option_disabled_helper.zh).not.toContain("不会出现");
    expect(I18N.api_option_disabled_helper.en).not.toMatch(/not offered/i);
  });

  test("快取相關文字用台灣說法", () => {
    [
      "if_clear_cache",
      "cache_days",
      "cache_days_helper",
      "cache_usage",
      "cache_usage_count",
    ].forEach((key) => {
      expect([key, I18N[key].zh_TW]).toEqual([
        key,
        expect.stringContaining("快取"),
      ]);
      expect(I18N[key].zh_TW).not.toMatch(/緩存|缓存/);
    });
  });
});
