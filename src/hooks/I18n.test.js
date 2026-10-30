import { act } from "react";
import { createRoot } from "react-dom/client";
import { getI18n, useDocumentLang, withShortcutHint } from "./I18n";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let mockUiLang = "zh_TW";

jest.mock("./Setting", () => ({
  useSetting: () => ({ setting: { uiLang: mockUiLang } }),
}));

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

  // 不認得的語言會顯示 zh_TW 文案，括號跟著文案用全形
  test("an unknown UI language uses the brackets of its zh_TW fallback text", () => {
    expect(withShortcutHint("翻譯", "Alt+Q", "fr")).toBe("翻譯（Alt+Q）");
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
