import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  getI18n,
  resolveI18nText,
  useDocumentLang,
  withShortcutHint,
} from "./I18n";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let mockUiLang = "zh_TW";

jest.mock("./Setting", () => ({
  useSetting: () => ({ setting: { uiLang: mockUiLang } }),
}));

describe("resolveI18nText", () => {
  const messages = {
    full: { zh: "简", en: "En", zh_TW: "繁", ja: "日", ko: "한" },
    only_tw: { zh_TW: "繁", en: "En" },
    only_en: { en: "En" },
    empty_ja: { zh_TW: "繁", ja: "" },
  };

  test("uses the current language when it has a value", () => {
    expect(resolveI18nText(messages, "ja", "full")).toBe("日");
    expect(resolveI18nText(messages, "zh", "full")).toBe("简");
  });

  test("falls back to zh_TW, then en, when the current language is missing", () => {
    expect(resolveI18nText(messages, "ja", "only_tw")).toBe("繁");
    expect(resolveI18nText(messages, "ko", "only_en")).toBe("En");
  });

  test("treats an empty string as missing so labels never render blank", () => {
    expect(resolveI18nText(messages, "ja", "empty_ja")).toBe("繁");
  });

  test("returns the default text only when no language has the key", () => {
    expect(resolveI18nText(messages, "ja", "missing", "預設")).toBe("預設");
    expect(resolveI18nText(messages, "ja", "missing")).toBe("");
    expect(resolveI18nText(undefined, "ja", "full", "預設")).toBe("預設");
  });
});

describe("getI18n", () => {
  test("reads the shared dictionary", () => {
    expect(getI18n("en", "translate_alt")).toBe("Translate");
    expect(getI18n("zh_TW", "translate_alt")).toBe("翻譯");
  });

  test("falls back to Traditional Chinese for an unknown UI language", () => {
    expect(getI18n("fr", "translate_alt")).toBe("翻譯");
  });
});

describe("withShortcutHint", () => {
  test.each([
    ["zh_TW", "翻譯", "翻譯（Alt+Q）"],
    ["zh", "翻译", "翻译（Alt+Q）"],
    ["ja", "翻訳", "翻訳（Alt+Q）"],
    ["en", "Translate", "Translate (Alt+Q)"],
    ["ko", "번역", "번역 (Alt+Q)"],
  ])("formats %s labels with the matching brackets", (uiLang, label, expected) => {
    expect(withShortcutHint(label, "Alt+Q", uiLang)).toBe(expected);
  });

  test("returns the bare label when no shortcut is assigned", () => {
    expect(withShortcutHint("翻譯", "", "zh_TW")).toBe("翻譯");
    expect(withShortcutHint("翻譯", undefined, "zh_TW")).toBe("翻譯");
  });
});

describe("useDocumentLang", () => {
  const originalLang = document.documentElement.lang;

  function Probe() {
    useDocumentLang();
    return null;
  }

  afterEach(() => {
    document.documentElement.lang = originalLang;
  });

  test("keeps <html lang> in sync with the UI language setting", () => {
    const container = document.createElement("div");
    const root = createRoot(container);

    mockUiLang = "zh_TW";
    act(() => root.render(<Probe />));
    expect(document.documentElement.lang).toBe("zh-Hant-TW");

    mockUiLang = "en";
    act(() => root.render(<Probe key="en" />));
    expect(document.documentElement.lang).toBe("en");

    act(() => root.unmount());
  });
});
