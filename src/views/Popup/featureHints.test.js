/**
 * 面板上三個功能開關的說明：要和使用者現在的觸發方式一致，讀不到按鍵時不能留下空的引號。
 */
import {
  DEFAULT_MOUSE_HOVER_SETTING,
  DEFAULT_INPUT_RULE,
  DEFAULT_TRANBOX_SETTING,
  OPT_TRANBOX_TRIGGER_HOVER,
  OPT_TRANBOX_TRIGGER_SELECT,
  newI18n,
} from "../../config";
import {
  getInputHint,
  getMouseHoverHint,
  getSelectionHint,
} from "./featureHints";

const i18n = newI18n("zh_TW");

describe("選取文字翻譯", () => {
  test("預設：旁邊出現按鈕（點按鈕或滑過按鈕才翻譯，說法相同）", () => {
    const text = "選取文字後，旁邊會出現翻譯按鈕。";
    expect(getSelectionHint(i18n, DEFAULT_TRANBOX_SETTING, "⌥S")).toBe(text);
    expect(
      getSelectionHint(i18n, { triggerMode: OPT_TRANBOX_TRIGGER_HOVER }, "⌥S")
    ).toBe(text);
    expect(getSelectionHint(i18n, undefined)).toBe(text);
  });

  // 「選取觸發」比「隱藏按鈕」優先（hooks/useSelectionController.js）
  test("選取就翻：不提按鈕", () => {
    expect(
      getSelectionHint(
        i18n,
        { triggerMode: OPT_TRANBOX_TRIGGER_SELECT, hideTranBtn: true },
        "⌥S"
      )
    ).toBe("選取文字後，會直接翻譯。");
  });

  test("把按鈕藏起來了：說要按哪個鍵；沒有快速鍵就說還有右鍵選單", () => {
    const setting = { hideTranBtn: true };
    expect(getSelectionHint(i18n, setting, "⌥S")).toBe(
      "選取文字後，按「⌥S」翻譯。"
    );
    ["", undefined].forEach((shortcut) =>
      expect(getSelectionHint(i18n, setting, shortcut)).toBe(
        "選取文字後，用快速鍵或右鍵選單翻譯。"
      )
    );
  });
});

describe("滑鼠懸停翻譯", () => {
  test("預設是左 Ctrl", () => {
    expect(getMouseHoverHint(i18n, DEFAULT_MOUSE_HOVER_SETTING)).toBe(
      "滑鼠停在段落上，按「左 Ctrl」翻譯那一段。"
    );
  });

  test("只設了第二組快速鍵就寫第二組", () => {
    expect(
      getMouseHoverHint(i18n, { mouseHoverKey: [], mouseHoverKey2: ["F4"] })
    ).toBe("滑鼠停在段落上，按「F4」翻譯那一段。");
  });

  test("兩組都清空：滑鼠一停就翻", () => {
    expect(
      getMouseHoverHint(i18n, { mouseHoverKey: [], mouseHoverKey2: [] })
    ).toBe("滑鼠停在段落上，就會翻譯那一段。");
  });

  test("讀不到設定就不寫按鍵", () => {
    expect(getMouseHoverHint(i18n, undefined)).toBe(
      "滑鼠停在段落上，按快速鍵翻譯那一段。"
    );
  });
});

describe("輸入框翻譯", () => {
  test("預設的快速鍵；清空之後用的也是這一組", () => {
    const expected = /^在輸入框打完字，按「左 (Alt|Option) \+ I」翻譯。$/;
    expect(getInputHint(i18n, DEFAULT_INPUT_RULE)).toMatch(expected);
    expect(getInputHint(i18n, { triggerShortcut: [] })).toMatch(expected);
  });

  test("設成要連按幾次就寫出來", () => {
    expect(
      getInputHint(i18n, { triggerShortcut: ["Space"], triggerCount: 3 })
    ).toBe("在輸入框打完字，連按 3 次「空白鍵」翻譯。");
  });

  test("讀不到設定就不寫按鍵", () => {
    expect(getInputHint(i18n, undefined)).toBe(
      "在輸入框打完字，按快速鍵翻譯。"
    );
  });
});

test("按鍵名稱裡有 $ 也照樣顯示", () => {
  expect(getSelectionHint(i18n, { hideTranBtn: true }, "$&")).toBe(
    "選取文字後，按「$&」翻譯。"
  );
});

test.each(["zh", "en", "zh_TW", "ja", "ko"])(
  "%s：每一種說法都填好了，沒有留下 {0} 或空的引號",
  (lang) => {
    const text = newI18n(lang);
    const hints = [
      getSelectionHint(text, DEFAULT_TRANBOX_SETTING, ""),
      getSelectionHint(text, { triggerMode: OPT_TRANBOX_TRIGGER_SELECT }, ""),
      getSelectionHint(text, { hideTranBtn: true }, "Alt+S"),
      getSelectionHint(text, { hideTranBtn: true }, ""),
      getMouseHoverHint(text, DEFAULT_MOUSE_HOVER_SETTING),
      getMouseHoverHint(text, {}),
      getMouseHoverHint(text, undefined),
      getInputHint(text, DEFAULT_INPUT_RULE),
      getInputHint(text, { triggerCount: 2 }),
      getInputHint(text, undefined),
    ];
    hints.forEach((hint) => {
      expect(hint).toEqual(expect.any(String));
      expect(hint).not.toMatch(/\{\d\}|「」|""/);
    });
    expect(new Set(hints).size).toBe(hints.length);
  }
);
