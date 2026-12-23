import { I18N, newI18n } from "../config/i18n";
import { getCaptionLangName } from "./captionStatus";

// YouTube 字幕翻譯失敗、AI 斷句失敗時給使用者看的文案：五種介面語言都要有，繁中用台灣說法與全形標點
const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
const FAILURE_KEYS = [
  "subtitle_translate_failed",
  "subtitle_translate_stopped",
  "subtitle_ai_segment_failed",
  "subtitle_ai_context_failed",
  "subtitle_load_failed_no_data",
  "subtitle_load_failed_empty",
];

describe("字幕失敗提示的文案", () => {
  test.each(FAILURE_KEYS)("%s 五種介面語言都有文字", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  test.each(FAILURE_KEYS)("%s 的繁中用全形標點", (key) => {
    expect(I18N[key].zh_TW).not.toMatch(/[:;,!?()]/);
  });

  test.each(FAILURE_KEYS)("%s 的繁中不用陸式用語", (key) => {
    expect(I18N[key].zh_TW).not.toMatch(/內置|視頻|當前|信息|默認/);
  });

  test("某一句翻譯失敗的說明不是舊的英文字串，每種語言都不一樣", () => {
    const texts = UI_LANG_CODES.map(
      (lang) => I18N.subtitle_translate_failed[lang]
    );
    texts.forEach((text) => {
      expect(text).not.toContain("[Translation failed]");
    });
    expect(new Set(texts).size).toBe(UI_LANG_CODES.length);
    expect(newI18n("zh_TW")("subtitle_translate_failed")).toBe(
      "（這一句翻譯失敗）"
    );
  });

  test("AI 斷句失敗的通知說明會改用內建斷句", () => {
    expect(I18N.subtitle_ai_segment_failed.zh_TW).toBe(
      "AI 斷句失敗，這一段改用內建斷句。"
    );
  });

  test("影片內容分析失敗的通知說明翻譯不會參考內容摘要", () => {
    expect(I18N.subtitle_ai_context_failed.zh_TW).toBe(
      "「增強智慧上下文」分析失敗，這部影片翻譯時不會參考內容摘要。"
    );
  });

  test("影片內容分析失敗的通知帶著選單上的名稱，使用者對得出是哪個選項", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, I18N.subtitle_ai_context_failed[lang]]).toEqual([
        lang,
        expect.stringContaining(I18N.ai_enhanced_context[lang]),
      ]);
    });
  });

  test("字幕載入失敗的原因用一句白話說明，五種語言各不相同", () => {
    expect(I18N.subtitle_load_failed_no_data.zh_TW).toBe(
      "無法取得這條字幕的內容。"
    );
    expect(I18N.subtitle_load_failed_empty.zh_TW).toBe(
      "這條字幕沒有任何文字。"
    );
    ["subtitle_load_failed_no_data", "subtitle_load_failed_empty"].forEach(
      (key) => {
        const texts = UI_LANG_CODES.map((lang) => I18N[key][lang]);
        expect([key, new Set(texts).size]).toEqual([key, UI_LANG_CODES.length]);
      }
    );
  });

  test("停止翻譯字幕的通知說明已經停了，以及之後要重新整理頁面", () => {
    expect(I18N.subtitle_translate_stopped.zh_TW).toBe(
      "已停止翻譯這部影片的字幕。問題解決後請重新整理頁面。"
    );
  });

  test("選單上重新開啟字幕清單的開關沿用既有的「顯示字幕清單」", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N.show_subtitle_list?.[lang]]).toEqual([
        lang,
        "string",
      ]);
    });
    expect(I18N.show_subtitle_list.zh_TW).toBe("顯示字幕清單");
  });
});

// 沒有雙語字幕時，選單最下面那一行寫的原因
describe("選單上沒有雙語字幕的原因", () => {
  const REASON_KEYS = [
    "subtitles_cc_off",
    "subtitles_none",
    "subtitles_already_target_lang",
    "subtitles_pick_other_lang",
  ];

  test.each(REASON_KEYS)("%s 五種介面語言都有文字，各不相同", (key) => {
    const texts = UI_LANG_CODES.map((lang) => I18N[key]?.[lang]);
    texts.forEach((text, index) => {
      expect([UI_LANG_CODES[index], typeof text]).toEqual([
        UI_LANG_CODES[index],
        "string",
      ]);
      expect(text.trim()).not.toBe("");
    });
    expect(new Set(texts).size).toBe(UI_LANG_CODES.length);
  });

  test("CC 沒開時說清楚要按哪裡", () => {
    expect(I18N.subtitles_cc_off.zh_TW).toBe("CC 字幕沒開，按這裡打開");
    expect(I18N.subtitles_none.zh_TW).toBe("這部影片沒有字幕");
  });

  test("字幕已經是目標語言時，用介面語言說出是哪一種語言", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, I18N.subtitles_already_target_lang[lang]]).toEqual([
        lang,
        expect.stringContaining("{lang}"),
      ]);
    });
    const sentence = (uiLang, captionLang) =>
      newI18n(uiLang)("subtitles_already_target_lang").replace(
        "{lang}",
        getCaptionLangName(captionLang, uiLang)
      );
    // 影片常常也有別的語言的字幕，是 YouTube 自己選了中文那一軌：說清楚是「現在選的」
    expect(sentence("zh_TW", "zh-Hant")).toBe(
      "現在選的就是中文字幕，不用翻譯。"
    );
    expect(sentence("zh_TW", "en-US")).toBe("現在選的就是英文字幕，不用翻譯。");
    expect(sentence("zh", "zh-CN")).toBe("现在选的就是中文字幕，不用翻译。");
    expect(sentence("en", "zh-TW")).toBe(
      "The selected subtitles are already in Chinese. No translation needed."
    );
    expect(sentence("ja", "zh-TW")).toBe(
      "選択中の字幕は中国語なので、翻訳は不要です。"
    );
    expect(sentence("ko", "zh-TW")).toBe(
      "지금 선택한 자막이 중국어이므로 번역할 필요가 없습니다."
    );
  });
});

describe("選單的「字幕大小」", () => {
  test.each(["subtitle_size", "subtitle_size_smaller", "subtitle_size_larger"])(
    "%s 五種介面語言都有文字",
    (key) => {
      UI_LANG_CODES.forEach((lang) => {
        expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
        expect(I18N[key][lang].trim()).not.toBe("");
      });
    }
  );

  test("兩顆按鈕的名稱聽得出是哪一顆", () => {
    expect(I18N.subtitle_size.zh_TW).toBe("字幕大小");
    expect(I18N.subtitle_size_smaller.zh_TW).toBe("縮小字幕");
    expect(I18N.subtitle_size_larger.zh_TW).toBe("放大字幕");
    UI_LANG_CODES.forEach((lang) => {
      expect(I18N.subtitle_size_smaller[lang]).not.toBe(
        I18N.subtitle_size_larger[lang]
      );
    });
  });
});

// 播放器上的字幕選單按鈕給螢幕閱讀器唸的名稱（前面接上產品名稱）
describe("字幕選單按鈕的名稱", () => {
  test("五種介面語言都有文字，繁中用台灣說法", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N.subtitle_menu_button?.[lang]]).toEqual([
        lang,
        "string",
      ]);
      expect(I18N.subtitle_menu_button[lang].trim()).not.toBe("");
    });
    expect(I18N.subtitle_menu_button.zh_TW).toBe("字幕設定");
  });
});
