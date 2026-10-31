import {
  DEFAULT_MOUSE_HOVER_BUBBLE_STYLE,
  DEFAULT_MOUSE_HOVER_SETTING,
  DEFAULT_SETTING,
  DEFAULT_SUBTITLE_SETTING,
  DEFAULT_TRANBOX_SETTING,
  isKeyFallbackEnabled,
} from "./setting";
import { BRAND_COLOR, SURFACE_DARK } from "./brand";

/**
 * 把 CSS 宣告字串拆成「屬性 → 值」的物件，方便逐項斷言。
 *
 * @param {string} css 以分號分隔的 CSS 宣告。
 * @returns {Record<string, string>} 屬性名稱對應值。
 */
const parseCss = (css) =>
  Object.fromEntries(
    css
      .split(";")
      .map((decl) => decl.trim())
      .filter(Boolean)
      .map((decl) => {
        const index = decl.indexOf(":");
        return [decl.slice(0, index).trim(), decl.slice(index + 1).trim()];
      })
  );

describe("新安裝的預設設定", () => {
  test("劃詞翻譯框與 Popup 文字翻譯預設翻成繁體中文，第二語言維持英文", () => {
    expect(DEFAULT_TRANBOX_SETTING.toLang).toBe("zh-TW");
    expect(DEFAULT_TRANBOX_SETTING.toLang2).toBe("en");
    // Popup 的文字翻譯分頁讀的是同一份 tranboxSetting
    expect(DEFAULT_SETTING.tranboxSetting.toLang).toBe("zh-TW");
  });

  test("介面語言的備援值是繁體中文", () => {
    expect(DEFAULT_SETTING.uiLang).toBe("zh_TW");
  });

  test("字幕底色加深到 0.72，亮畫面上白字仍可讀", () => {
    const css = parseCss(DEFAULT_SUBTITLE_SETTING.windowStyle);

    expect(css["background-color"]).toBe("rgba(0, 0, 0, 0.72)");
    expect(DEFAULT_SETTING.subtitleSetting.windowStyle).toBe(
      DEFAULT_SUBTITLE_SETTING.windowStyle
    );
  });

  test("懸停氣泡改用中性深色底加品牌色左邊框，不再是 MUI 預設藍", () => {
    const css = parseCss(DEFAULT_MOUSE_HOVER_BUBBLE_STYLE);

    expect(css.background).toBe(SURFACE_DARK);
    expect(css["border-left"]).toBe(`3px solid ${BRAND_COLOR}`);
    expect(css.color).toBe("#fff");
    expect(DEFAULT_MOUSE_HOVER_BUBBLE_STYLE).not.toMatch(
      /rgb\(\s*25\s*,\s*118\s*,\s*210\s*\)/
    );
    expect(DEFAULT_MOUSE_HOVER_SETTING.bubbleStyle).toBe(
      DEFAULT_MOUSE_HOVER_BUBBLE_STYLE
    );
  });
});

// 沒有金鑰時改用 Google 翻譯：新安裝預設開著，開箱就能翻；使用者可以在基本設定關掉
describe("沒有金鑰時的備援開關", () => {
  test("新安裝預設開啟", () => {
    expect(DEFAULT_SETTING.fallbackOnMissingKey).toBe(true);
    expect(isKeyFallbackEnabled(DEFAULT_SETTING)).toBe(true);
  });

  test("舊設定沒有這個欄位時視同開啟", () => {
    expect(isKeyFallbackEnabled({})).toBe(true);
    expect(isKeyFallbackEnabled(undefined)).toBe(true);
    expect(isKeyFallbackEnabled(null)).toBe(true);
  });

  test("明確關閉時才停用", () => {
    expect(isKeyFallbackEnabled({ fallbackOnMissingKey: false })).toBe(false);
    expect(isKeyFallbackEnabled({ fallbackOnMissingKey: true })).toBe(true);
  });
});
