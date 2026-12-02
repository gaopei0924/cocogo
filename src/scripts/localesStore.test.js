/**
 * @jest-environment node
 */
import fs from "fs";
import path from "path";

// Chrome 線上應用程式商店的名稱與摘要直接取自 manifest 的 app_name／app_description，
// 後台不能改；右鍵選單與 chrome://extensions/shortcuts 的名稱也來自這裡。
// 審查員主要看預設語系 en，摘要要說得出為什麼需要所有網站、右鍵選單與字幕。
const LOCALES_DIR = path.resolve(__dirname, "../../public/_locales");
const LOCALES = fs
  .readdirSync(LOCALES_DIR)
  .filter((name) =>
    fs.existsSync(path.join(LOCALES_DIR, name, "messages.json"))
  );

const readMessages = (locale) =>
  JSON.parse(
    fs.readFileSync(path.join(LOCALES_DIR, locale, "messages.json"), "utf8")
  );

const en = readMessages("en");

describe("public/_locales 的商店字串", () => {
  test("八個語系都在", () => {
    expect(LOCALES.sort()).toEqual(
      ["de", "en", "es", "fr", "ja", "ko", "zh_CN", "zh_TW"].sort()
    );
  });

  test.each(LOCALES)("%s：和英文版有一樣的 key", (locale) => {
    expect(Object.keys(readMessages(locale)).sort()).toEqual(
      Object.keys(en).sort()
    );
  });

  // 商店的上限：名稱 75 字元、摘要 132 字元（以字元計，跟 Python len() 一樣）
  test.each(LOCALES)("%s：名稱與摘要不超過商店上限", (locale) => {
    const messages = readMessages(locale);
    expect([...messages.app_name.message].length).toBeLessThanOrEqual(75);
    expect([...messages.app_description.message].length).toBeLessThanOrEqual(
      132
    );
  });

  test.each([
    ["en", ["web pages", "selected text", "subtitles"]],
    ["de", ["Webseiten", "markierten Text", "Untertitel"]],
    ["es", ["webs", "texto seleccionado", "subtítulos"]],
    ["fr", ["Sites web", "sélection", "sous-titres"]],
  ])("%s：摘要提到網頁、選取文字與字幕，不只講讀書", (locale, phrases) => {
    const { message } = readMessages(locale).app_description;
    for (const phrase of phrases) {
      expect(message).toContain(phrase);
    }
  });

  test("英文的右鍵選單與快速鍵名稱說得清楚", () => {
    expect(en.open_options.message).toBe("Open Settings");
    const vague = Object.entries(en).filter(([, { message }]) =>
      /Popup Box|Independent Window|Open Setting$/.test(message)
    );
    expect(vague).toEqual([]);
  });

  test("選取文字的右鍵項目保留 %s", () => {
    for (const locale of LOCALES) {
      expect([
        locale,
        readMessages(locale).translate_selection.message.includes("%s"),
      ]).toEqual([locale, true]);
    }
  });
});
