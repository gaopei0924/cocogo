/**
 * 中日韓字型沒有斜體字。原文是斜體（<i>、<em>、整段斜體的引文）時譯文會跟著套用，
 * 瀏覽器只好把方塊字硬壓歪。內建樣式都帶一段規則，譯文是中日韓語時關掉「合成」的斜體；
 * 譯文裡的英文、數字有真正的斜體字型，不受影響。其他語言的譯文也不受影響。
 *
 * 真的瀏覽器裡算出來的樣式（含 XHTML 的電子書章節）在 E2E 第 13 組測。
 */
import { builtinStylesMap, genTextClass } from "./style";
import { OPT_STYLE_ALL, OPT_STYLE_NONE } from "../config/styles";
import { DOM_PREFIX } from "../config/brand";

// 把 CSS 字串壓成單行、去掉多餘空白，方便比對
const flat = (code) => code.replace(/\s+/g, " ").trim();

const RULE =
  "&:lang(zh), &:lang(ja), &:lang(ko) { font-synthesis-style: none; }";

// 照 translator.js 的做法組出譯文元素：套樣式的 class，lang 是譯文的語言
const buildInner = (className, lang) => {
  const wrapper = document.createElement(`${DOM_PREFIX}-t`);
  const inner = document.createElement("font");
  inner.lang = lang;
  inner.className = `${DOM_PREFIX}-inner ${className}`;
  const emphasis = document.createElement("i");
  emphasis.textContent = "譯文";
  inner.appendChild(emphasis);
  wrapper.appendChild(inner);
  document.body.appendChild(wrapper);
  return inner;
};
const synthesisOf = (el) =>
  window.getComputedStyle(el).getPropertyValue("font-synthesis-style");

describe("內建樣式：中日韓譯文不合成斜體", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("每一個內建樣式都帶這段規則", () => {
    expect(Object.keys(builtinStylesMap).sort()).toEqual(
      [...OPT_STYLE_ALL].sort()
    );
    OPT_STYLE_ALL.forEach((slug) => {
      expect(flat(builtinStylesMap[slug])).toContain(RULE);
    });
  });

  test("「無樣式」原本是空的，現在只有這段規則", () => {
    expect(flat(builtinStylesMap[OPT_STYLE_NONE])).toBe(RULE);
  });

  test.each(["zh-TW", "zh-CN", "ja", "ko"])(
    "譯文語言是 %s：每個內建樣式都關掉合成斜體",
    (lang) => {
      const [textClass] = genTextClass();
      OPT_STYLE_ALL.forEach((slug) => {
        expect(synthesisOf(buildInner(textClass[slug], lang))).toBe("none");
      });
    }
  );

  test.each(["en", "fr", "de", "ru"])(
    "譯文語言是 %s：不動，斜體照舊",
    (lang) => {
      const [textClass] = genTextClass();
      OPT_STYLE_ALL.forEach((slug) => {
        expect(synthesisOf(buildInner(textClass[slug], lang))).not.toBe("none");
      });
    }
  );

  test("shadow root 用的原始樣式字串裡，每個內建樣式的 class 也帶著這段規則", () => {
    const [textClass, textStyles] = genTextClass();
    const code = flat(textStyles);
    OPT_STYLE_ALL.forEach((slug) => {
      const start = code.indexOf(`.${textClass[slug]} {`);
      expect(start).toBeGreaterThanOrEqual(0);
      // 這個 class 的區塊到下一個 class 開頭為止
      const next = code.indexOf(" .css-", start + 1);
      const block = code.slice(start, next === -1 ? undefined : next);
      expect(block).toContain(RULE);
    });
  });

  test("巢狀選擇器每一個都以 & 開頭（舊版 CSS Nesting 也解析得了）", () => {
    const selectors = flat(builtinStylesMap[OPT_STYLE_NONE])
      .split("{")[0]
      .split(",")
      .map((selector) => selector.trim());
    expect(selectors).toHaveLength(3);
    selectors.forEach((selector) =>
      expect(selector.startsWith("&")).toBe(true)
    );
  });

  test("自訂樣式不加這段規則，內容原封不動", () => {
    const custom = { styleSlug: "custom_test_style", styleCode: "color: red;" };
    const [textClass, textStyles] = genTextClass([custom]);
    const code = flat(textStyles);
    expect(code).toContain(`.${textClass[custom.styleSlug]} { color: red; }`);
    expect(
      synthesisOf(buildInner(textClass[custom.styleSlug], "zh-TW"))
    ).not.toBe("none");
  });
});
