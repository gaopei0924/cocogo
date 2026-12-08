import { I18N } from "./i18n";

// pkg/tranbox 新增的介面文字：每個語系都要有，缺任何一個 getI18n 會回空字串
const TRANBOX_KEYS = [
  "tranbox_lock",
  "tranbox_pin",
  "tranbox_compact",
  "sug_not_supported",
  "subtitle_vocab_empty",
  "tranbox_unsent_hint",
];
const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];

describe("劃詞翻譯框新增的 i18n 文字", () => {
  test.each(TRANBOX_KEYS)("%s 每個介面語言都有翻譯", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect(I18N[key]?.[lang]).toEqual(expect.any(String));
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  test("繁中文案不混用簡體字", () => {
    const simplifiedOnly = /[锁译点击随选简该持态击]/;
    TRANBOX_KEYS.forEach((key) => {
      expect(I18N[key].zh_TW).not.toMatch(simplifiedOnly);
    });
  });
});
