import { DEFAULT_CUSTOM_STYLE_NAME, localizeCustomStyle } from "./CustomStyles";

// 只測純函式：Setting 會載入 storage（需要擴充功能環境），這裡換成空的
// （jest.mock 會被提到 import 之前執行）
jest.mock("./Setting", () => ({ useSetting: jest.fn() }));
jest.mock("./I18n", () => ({ useI18n: jest.fn() }));

const i18n = (key, fallback) =>
  key === "custom_style_default_name" ? "自訂樣式" : fallback || key;

describe("localizeCustomStyle", () => {
  test("沒改過名字的預設自訂樣式照介面語言顯示", () => {
    const style = {
      styleSlug: "custom",
      styleName: DEFAULT_CUSTOM_STYLE_NAME,
      styleCode: "color: red;",
    };
    expect(localizeCustomStyle(style, i18n)).toEqual({
      ...style,
      styleName: "自訂樣式",
    });
    // 不改動原本的物件（設定裡存的值照舊）
    expect(style.styleName).toBe("Custom Style");
  });

  test("使用者取過名字的樣式原樣顯示", () => {
    const style = { styleSlug: "custom_1", styleName: "我的樣式" };
    expect(localizeCustomStyle(style, i18n)).toBe(style);
  });
});
