/**
 * 請求相關的新文案：上下文選項的說明（會多送什麼、多花什麼）、
 * 段落沒拿到譯文時的提示、術語輸入框的說明與辨識結果。
 */
import { I18N } from "./i18n";

const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
const KEYS = [
  "use_context_helper",
  "page_error_hint_missing",
  "ai_terms_helper",
  "ai_terms_count",
  "ai_terms_untranslated",
];

describe("API request copy", () => {
  test.each(KEYS)("%s has text in all five languages", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  test.each(KEYS)("%s uses full-width punctuation in zh_TW", (key) => {
    expect(I18N[key].zh_TW).not.toMatch(/[:;,!?()]/);
  });

  test.each(KEYS)("%s uses Taiwan wording in zh_TW", (key) => {
    expect(I18N[key].zh_TW).not.toMatch(
      /內置|當前|用戶|信息|默認|質量|文檔|發送|支持|正則/
    );
  });

  // 開了上下文會多送資料、多花錢：說明裡兩件事都要講
  test("the context option says what is sent and that it costs more", () => {
    const text = I18N.use_context_helper.zh_TW;

    expect(text).toContain("原文與譯文");
    expect(text).toContain("同一個翻譯服務");
    expect(text).toContain("費用");
    expect(I18N.use_context_helper.en).toMatch(/previous/i);
    expect(I18N.use_context_helper.en).toMatch(/pays?/i);
  });

  // 說明放在四分之一寬的下拉選單底下：太長會折成好幾行，把整列撐高
  test("the context option's helper stays short", () => {
    expect(I18N.use_context_helper.zh_TW.length).toBeLessThanOrEqual(50);
    expect(I18N.use_context_helper.zh.length).toBeLessThanOrEqual(50);
    expect(I18N.use_context_helper.en.length).toBeLessThanOrEqual(180);
  });

  // 只有整頁翻譯會篩選術語；字幕斷句與 AI 詞典照舊帶整份，說明不能講成每個請求都篩
  test("the glossary helper limits the per-request filter to page translation", () => {
    expect(I18N.ai_terms_helper.zh_TW).toContain(
      "整頁翻譯時，每次請求只附上該段原文用得到的術語"
    );
    expect(I18N.ai_terms_helper.zh).toContain("整页翻译时");
    expect(I18N.ai_terms_helper.en).toMatch(/In page translation, only/);
    expect(I18N.ai_terms_helper.ja).toContain("ページ翻訳では");
    expect(I18N.ai_terms_helper.ko).toContain("페이지 번역에서는");
  });
});
