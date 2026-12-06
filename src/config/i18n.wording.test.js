/**
 * 2.3 介面用字統一的守門：同一個功能只有一個名字、繁中的括號一律全形、
 * 中文與英文之間留空格、刪節號用「……」。新文案違反時這裡會擋下來，不用等使用者看到。
 */
import { I18N } from "./i18n";

const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];

const valuesOf = (lang) =>
  Object.entries(I18N).filter(([, value]) => typeof value?.[lang] === "string");

const zhTWValues = () => valuesOf("zh_TW");

describe("同一個功能只有一個名字", () => {
  // transOnly 在 Popup、快速鍵、油猴選單都叫「隱藏原文」，規則頁以前叫「僅顯示譯文」，
  // 看起來像兩個功能
  test.each(UI_LANG_CODES)(
    "規則頁的 transOnly 開關和 Popup 開關同名（%s）",
    (lang) => {
      expect(I18N.show_only_translations[lang]).toBe(I18N.transonly_alt[lang]);
    }
  );

  test("繁中統一叫「隱藏原文」", () => {
    expect(I18N.show_only_translations.zh_TW).toBe("隱藏原文");
    expect(I18N.toggle_transonly_shortcut.zh_TW).toContain("「隱藏原文」");
  });

  // 每一組左邊是統一後的說法，右邊是不能再出現的舊說法或陸式說法
  test.each([
    ["隱藏原文", "僅顯示譯文"],
    ["隱藏原文", "只顯示譯文"],
    ["Cocogo 面板", "彈出視窗"],
    ["Cocogo 面板", "彈出選單"],
    ["翻譯框", "翻譯視窗"],
    ["選取文字翻譯", "選字翻譯"],
    ["選取文字翻譯", "劃詞"],
    ["快速鍵", "快捷鍵"],
    ["快速鍵／手勢", "捷徑"],
    ["翻譯服務", "翻譯引擎"],
    ["快取", "緩存"],
    ["金鑰", "密鑰"],
    ["重新整理", "刷新"],
  ])("繁中用「%s」，不用「%s」", (_unified, banned) => {
    const offenders = zhTWValues()
      .filter(([, value]) => value.zh_TW.includes(banned))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  // 快速鍵、浮動按鈕、油猴選單打開的都是網頁裡的 Cocogo 面板
  test.each(UI_LANG_CODES)(
    "浮動按鈕「點一下時」的選項和按鈕本身的名稱一致（%s）",
    (lang) => {
      expect(I18N.fab_click_menu[lang]).toBe(I18N.fab_open_panel[lang]);
      expect(I18N.open_menu[lang]).toBe(I18N.fab_open_panel[lang]);
    }
  );

  test("開啟面板的快速鍵與油猴選單用「Cocogo 面板」", () => {
    expect(I18N.toggle_popup_shortcut.zh_TW).toBe("「開啟 Cocogo 面板」快速鍵");
    expect(I18N.open_menu.zh_TW).toBe(I18N.fab_open_panel.zh_TW);
  });

  test("選取文字旁的按鈕叫「翻譯按鈕」，位置、位移的設定用同一個名字", () => {
    expect(I18N.tranbtn_position_mode.zh_TW).toBe("翻譯按鈕位置");
    expect(I18N.tranbtn_offset_x.zh_TW).toContain("翻譯按鈕");
  });

  test("觸控的觸發方式是手勢，不是快速鍵", () => {
    expect(I18N.touch_translate_shortcut.zh_TW).toBe("觸控翻譯手勢（可多選）");
  });

  // 字幕設定頁的開關和第三方服務同意清單講的是同一個功能
  test("字幕的懸停查字和第三方服務說明用同一個「查字」", () => {
    expect(I18N.subtitle_hover_lookup.zh_TW).toBe("滑鼠懸停查字");
    expect(I18N.third_party_consent_switch.zh_TW).toContain("字幕查字");
  });

  // 英文介面以 Popup 的「Hide Original」為準（瀏覽器快速鍵頁的指令名稱在 public/_locales，另計）
  test("英文介面的 transOnly 也只叫「Hide Original」", () => {
    expect(I18N.show_only_translations.en).toBe("Hide Original");
    const offenders = valuesOf("en")
      .filter(([, value]) =>
        /show translations? only|show only translations?|translation-only/i.test(
          value.en
        )
      )
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  test("英文介面的翻譯框統一叫 translation box", () => {
    const offenders = valuesOf("en")
      .filter(([, value]) =>
        /transbox|translate box|translate popup|pop-up window/i.test(value.en)
      )
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  // 日文、韓文也各自只用一個翻譯框名稱（翻訳ボックス／번역 상자）；입력창 是輸入框翻譯，不算
  test.each([
    ["ja", /翻訳ポップアップ|翻訳ウィンドウ/],
    ["ko", /번역창|번역 창/],
  ])("%s 介面的翻譯框不再用舊名稱", (lang, banned) => {
    const offenders = valuesOf(lang)
      .filter(([, value]) => banned.test(value[lang]))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  test("AI 斷句服務不同時的提醒用「服務」，不說「引擎」", () => {
    expect(I18N.seg_trans_diff_warning.zh_TW).not.toContain("引擎");
    expect(I18N.seg_trans_diff_warning.en).not.toMatch(/engine/i);
  });
});

describe("繁中的括號一律全形", () => {
  // 只有這兩句要照字面放半形括號：Markdown 連結語法，以及照抄的 User-Agent 範例
  const ASCII_PAREN_ALLOWED = new Set(["about_md_local", "custom_header_help"]);

  test("沒有任何 zh_TW 文案用半形括號", () => {
    const offenders = zhTWValues()
      .filter(([key]) => !ASCII_PAREN_ALLOWED.has(key))
      .filter(([, value]) => /[()]/.test(value.zh_TW))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  test("例外清單裡的每一句真的需要半形括號（不需要了就該移出清單）", () => {
    expect(I18N.about_md_local.zh_TW).toMatch(/\]\(https?:/);
    expect(I18N.custom_header_help.zh_TW).toContain("Mozilla/5.0 (");
  });

  test("數值範圍用全形括號與「–」，單位寫成中文", () => {
    const ranges = zhTWValues().filter(([, value]) =>
      /（[^）]*\d[-–]\d[^）]*）/.test(value.zh_TW)
    );
    expect(ranges.length).toBeGreaterThan(10);
    const offenders = ranges
      .filter(([, value]) => /\d-\d|\d\s*(ms|s|px)）/.test(value.zh_TW))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  test.each([
    ["fetch_limit", "最大同時請求數量（1–100）"],
    ["batch_size", "彙整請求最大段落數（1–100）"],
    ["http_timeout", "請求逾時時間（1–600 秒）"],
    ["fetch_interval", "每次請求間隔時間（0–5000 毫秒）"],
    ["pagescroll_root_margin", "捲動時提前翻譯的距離（0–10000 像素）"],
    ["translate_service_multiple", "翻譯服務（可多選）"],
  ])("%s 寫成「%s」", (key, expected) => {
    expect(I18N[key].zh_TW).toBe(expected);
  });

  test("說明裡照字面引用的符號用「」框起來，不用半形括號", () => {
    expect(I18N.pattern_helper.zh_TW).toContain("星號「*」");
    expect(I18N.think_ignore.zh_TW).toContain("英文逗號「,」");
  });
});

describe("繁中與英文之間留空格", () => {
  const HAN = "[\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff]";
  const TIGHT = new RegExp(`${HAN}[A-Za-z]|[A-Za-z]${HAN}`);

  test("漢字與英文字母之間都有空格", () => {
    const offenders = zhTWValues()
      .filter(([, value]) => TIGHT.test(value.zh_TW))
      .map(([key, value]) => `${key}: ${value.zh_TW}`);
    expect(offenders).toEqual([]);
  });

  test.each([
    ["has_shadowroot", "掃描 Shadow DOM"],
    ["ai_terms", "AI 專業術語"],
    ["apis_setting", "API 設定"],
    ["ai_segmentation", "AI 智慧斷句"],
  ])("%s 寫成「%s」", (key, expected) => {
    expect(I18N[key].zh_TW).toBe(expected);
  });

  // 停用服務的說明叫使用者去的分頁名稱要和分頁本身一字不差
  test("說明裡提到的「API 設定」和分頁名稱相同", () => {
    expect(I18N.api_option_disabled_helper.zh_TW).toContain(
      `「${I18N.apis_setting.zh_TW}」`
    );
  });
});

describe("繁中的刪節號用「……」", () => {
  const SUBTITLE_STATUS_KEYS = [
    "ai_context_analyzing",
    "try_get_subtitle_data",
    "subtitle_data_processing",
    "starting_to_process_subtitle",
    "starting_reprocess_events",
    "ai_processing_pls_wait",
    "processing_subtitles",
  ];

  test("沒有任何 zh_TW 文案用半形的「...」", () => {
    const offenders = zhTWValues()
      .filter(([, value]) => value.zh_TW.includes("..."))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  test("「…」一律兩個連用", () => {
    const offenders = zhTWValues()
      .filter(([, value]) => value.zh_TW.replace(/……/g, "").includes("…"))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  test.each(SUBTITLE_STATUS_KEYS)("字幕狀態「%s」以「……」結尾", (key) => {
    expect(I18N[key].zh_TW).toMatch(/[^…]……$/);
  });

  test("「AI 正在分析影片內容……」", () => {
    expect(I18N.ai_context_analyzing.zh_TW).toBe("AI 正在分析影片內容……");
  });
});

describe("第二目標語言的說明照程式實際的行為寫", () => {
  // 改用第二目標語言只看「原文語言是自動偵測、而且偵測結果就是目標語言」（views/Selection/TranForm.js），
  // 偵測預設用瀏覽器內建的，不是「依賴遠端語言偵測」
  test.each(UI_LANG_CODES)("%s 不再說依賴遠端偵測", (lang) => {
    expect(I18N.to_lang2_helper[lang]).not.toMatch(
      /遠端|远程|remote|リモート|원격/i
    );
  });

  test.each(UI_LANG_CODES)("%s 提到自動偵測與停用的選項名稱", (lang) => {
    const text = I18N.to_lang2_helper[lang];
    expect(text).toContain(I18N.lang_auto_detect[lang]);
    expect(text).toContain(I18N.disable[lang]);
  });
});

describe("字幕查字氣泡的「查詢中」", () => {
  test.each(UI_LANG_CODES)("dict_looking_up 的 %s 有文字", (lang) => {
    expect(typeof I18N.dict_looking_up[lang]).toBe("string");
    expect(I18N.dict_looking_up[lang].trim()).not.toBe("");
  });

  test("繁中寫「查詢中……」", () => {
    expect(I18N.dict_looking_up.zh_TW).toBe("查詢中……");
  });
});
