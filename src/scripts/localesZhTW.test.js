/**
 * @jest-environment node
 */
import fs from "fs";
import path from "path";

// 右鍵選單與 chrome://extensions/shortcuts 的快速鍵名稱來自 public/_locales，
// 不經過 config/i18n.js，所以另外守住繁中（台灣）的用語
const LOCALES_DIR = path.resolve(__dirname, "../../public/_locales");

const readMessages = (locale) =>
  JSON.parse(
    fs.readFileSync(path.join(LOCALES_DIR, locale, "messages.json"), "utf8")
  );

const zhTW = readMessages("zh_TW");
const en = readMessages("en");
const zhTWEntries = Object.entries(zhTW).map(([key, { message }]) => [
  key,
  message,
]);

describe("public/_locales/zh_TW 文案", () => {
  test("和英文版有一樣的 key，不會有選單項目缺字", () => {
    expect(Object.keys(zhTW).sort()).toEqual(Object.keys(en).sort());
  });

  test("每個 message 都不是空字串", () => {
    zhTWEntries.forEach(([key, message]) => {
      expect([key, typeof message]).toEqual([key, "string"]);
      expect(message.trim()).not.toBe("");
    });
  });

  test("引號用全形「」，不用半形雙引號", () => {
    const offenders = zhTWEntries.filter(([, message]) =>
      message.includes('"')
    );
    expect(offenders).toEqual([]);
  });

  // 介面裡選字翻譯叫「選取文字」，開啟一律用「開啟」
  test.each(["劃詞", "打開"])("不用陸式說法「%s」", (term) => {
    const offenders = zhTWEntries.filter(([, message]) =>
      message.includes(term)
    );
    expect(offenders).toEqual([]);
  });

  test("整頁翻譯的右鍵項目是切換，不能只寫「開啟翻譯」", () => {
    // 已經翻譯的頁面按下去會關掉翻譯，名稱要說得出兩種結果
    expect(zhTW.toggle_translate.message.startsWith("開啟翻譯")).toBe(false);
  });

  test("選取文字的右鍵項目保留 %s，才能帶出選到的字", () => {
    expect(zhTW.translate_selection.message).toContain("%s");
  });
});
