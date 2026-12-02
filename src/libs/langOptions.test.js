import { localizeLangOptions, shortLangName } from "./langOptions";
import { OPT_LANGS_FROM_REVERSED } from "../config";
import { newI18n } from "../config/i18n";

describe("localizeLangOptions", () => {
  const OPTIONS = [
    ["auto", "AutoDetect - AutoDetect"],
    ["en", "English - English"],
    ["zh-TW", "繁體中文 - Traditional Chinese"],
  ];

  test("「自動」那一項換成介面語言的「自動偵測」", () => {
    const result = localizeLangOptions(OPTIONS, newI18n("zh_TW"));

    expect(result[0]).toEqual(["auto", "自動偵測"]);
  });

  test("其他語言項目原封不動", () => {
    const result = localizeLangOptions(OPTIONS, newI18n("zh_TW"));

    expect(result.slice(1)).toEqual(OPTIONS.slice(1));
    expect(result[1]).toBe(OPTIONS[1]);
  });

  test("不改動傳進來的陣列（config 的常數還要給 AI 提示詞用）", () => {
    const before = JSON.parse(JSON.stringify(OPTIONS));

    const result = localizeLangOptions(OPTIONS, newI18n("zh_TW"));

    expect(result).not.toBe(OPTIONS);
    expect(OPTIONS).toEqual(before);
  });

  test("沒有「自動」選項時只回傳一份相同內容的新陣列", () => {
    const options = OPTIONS.slice(1);
    const result = localizeLangOptions(options, newI18n("zh_TW"));

    expect(result).toEqual(options);
    expect(result).not.toBe(options);
  });

  test.each([
    ["zh_TW", "自動偵測"],
    ["zh", "自动检测"],
    ["en", "Auto detect"],
    ["ja", "自動検出"],
    ["ko", "자동 감지"],
  ])("%s 介面顯示「%s」", (uiLang, label) => {
    const result = localizeLangOptions(OPTIONS, newI18n(uiLang));

    expect(result[0][1]).toBe(label);
  });

  test("實際的原文語言清單裡不再出現 AutoDetect", () => {
    const result = localizeLangOptions(
      OPT_LANGS_FROM_REVERSED,
      newI18n("zh_TW")
    );

    expect(result.filter(([, name]) => name.includes("AutoDetect"))).toEqual(
      []
    );
    expect(result).toHaveLength(OPT_LANGS_FROM_REVERSED.length);
    // 原本的常數不受影響
    expect(OPT_LANGS_FROM_REVERSED[0]).toEqual([
      "auto",
      "AutoDetect - AutoDetect",
    ]);
  });
});

describe("shortLangName", () => {
  test.each([
    ["繁體中文 - Traditional Chinese", "繁體中文"],
    ["English - English", "English"],
    ["自動偵測", "自動偵測"],
    ["", ""],
    [undefined, ""],
  ])("%p → %p", (name, short) => {
    expect(shortLangName(name)).toBe(short);
  });
});
