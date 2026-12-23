/**
 * 選取文字翻譯框（字典說明、漢典欄位名稱、重試、文字大小）與輸入框翻譯提示新增的介面文字：
 * 五個介面語言都要有；zh_TW 用台灣用語與全形標點；漢典欄位保留 {0} 讓字典內容照原樣填進去。
 */
import { I18N, newI18n } from "./i18n";

const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
const ZDIC_KEYS = [
  "zdic_bushou",
  "zdic_wubi",
  "zdic_fanti",
  "zdic_yiti",
  "zdic_en",
  "zdic_de",
  "zdic_fr",
];
const DICT_NAME_KEYS = ["dict_name_bing", "dict_name_youdao", "dict_name_zdic"];
const NEW_KEYS = [
  "tranbox_text_size",
  "tranbox_text_size_helper",
  "tranbox_text_size_small",
  "tranbox_text_size_standard",
  "tranbox_text_size_large",
  "tranbox_text_size_xlarge",
  "dict_not_found",
  "dict_lookup_failed",
  "dict_source_failed",
  ...DICT_NAME_KEYS,
  "tranbox_retry",
  "input_trans_same_lang",
  "input_trans_write_failed",
  ...ZDIC_KEYS,
];

describe("選取文字翻譯框與輸入框翻譯新增的 i18n 文字", () => {
  test.each(NEW_KEYS)("%s 每個介面語言都有翻譯", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([key, lang, typeof I18N[key]?.[lang]]).toEqual([
        key,
        lang,
        "string",
      ]);
      expect(I18N[key][lang].trim()).not.toBe("");
    });
  });

  test("zh_TW 的句子用全形標點，不混半形逗號、句號、冒號", () => {
    NEW_KEYS.forEach((key) => {
      expect([key, I18N[key].zh_TW]).not.toEqual([
        key,
        expect.stringMatching(/[,.:;!?]/),
      ]);
    });
  });

  test("zh_TW 不用簡體字（以前漢典固定顯示簡體的「五笔、繁体、异体」）", () => {
    const simplified = /[笔体异词询试译击态请写]/;
    NEW_KEYS.forEach((key) => {
      expect([key, I18N[key].zh_TW]).not.toEqual([
        key,
        expect.stringMatching(simplified),
      ]);
    });
  });

  test.each(["dict_source_failed", ...ZDIC_KEYS])(
    "%s 每個語言都只有一個 {0}",
    (key) => {
      UI_LANG_CODES.forEach((lang) => {
        expect([lang, I18N[key][lang].split("{0}").length - 1]).toEqual([
          lang,
          1,
        ]);
      });
    }
  );

  test("每個 key 只定義一次（重複的 key 會讓後面那個悄悄蓋掉前面的）", () => {
    const fs = require("fs");
    const path = require("path");
    const source = fs.readFileSync(path.join(__dirname, "i18n.js"), "utf8");
    NEW_KEYS.forEach((key) => {
      const count = source.split(new RegExp(`^  ${key}: \\{`, "m")).length - 1;
      expect([key, count]).toEqual([key, 1]);
    });
  });

  test("台灣用語：重試、查不到這個字", () => {
    const i18n = newI18n("zh_TW");
    expect(i18n("tranbox_retry")).toBe("重試");
    expect(i18n("dict_not_found")).toBe("查不到這個字。");
    expect(i18n("dict_lookup_failed")).toBe("查詢失敗，請稍候再試。");
    const failed = (name) => i18n("dict_source_failed").replace("{0}", name);
    expect(DICT_NAME_KEYS.map((key) => failed(i18n(key)))).toEqual([
      "Bing 字典查詢失敗。",
      "有道字典查詢失敗。",
      "漢典查詢失敗。",
    ]);
    expect(failed(i18n("english_suggest"))).toBe("英文建議查詢失敗。");
    expect(i18n("zdic_wubi")).toBe("五筆：{0}");
  });
});
