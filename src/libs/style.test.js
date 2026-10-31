import { getContrastRatio } from "@mui/material/styles";
import { builtinStylesMap, genTextClass } from "./style";
import {
  OPT_STYLE_ALL,
  OPT_STYLE_BLINK,
  OPT_STYLE_BLOCKQUOTE,
  OPT_STYLE_GLOW,
  OPT_STYLE_GRADIENT,
  OPT_STYLE_GRADIENT_MARKER,
  OPT_STYLE_HIGHLIGHT,
  OPT_STYLE_MARKER,
  OPT_STYLE_READING,
  DEFAULT_CUSTOM_STYLES,
} from "../config/styles";
import { BRAND_COLOR_STRONG, DOM_PREFIX } from "../config/brand";

// 把 CSS 字串壓成單行、去掉多餘空白，方便比對
const flat = (code) => code.replace(/\s+/g, " ").trim();

// 移除所有 prefers-reduced-motion: no-preference 區塊（只處理一層巢狀，足夠內建樣式使用）
const stripMotionBlocks = (code) =>
  flat(code).replace(
    /@media \(prefers-reduced-motion: no-preference\) \{[^{}]*\}/g,
    ""
  );

describe("閱讀（推薦）樣式", () => {
  test("是內建樣式的第一個選項", () => {
    expect(OPT_STYLE_READING).toBe("cocogo_reading");
    expect(OPT_STYLE_ALL[0]).toBe(OPT_STYLE_READING);
  });

  test("行高 1.8、字距 .02em、透明度 .88", () => {
    const code = flat(builtinStylesMap[OPT_STYLE_READING]);
    expect(code).toContain("line-height: 1.8;");
    expect(code).toContain("letter-spacing: 0.02em;");
    expect(code).toContain("opacity: 0.88;");
  });

  test("會產生對應的 class 與樣式表", () => {
    const [textClass, textStyles] = genTextClass();
    expect(textClass[OPT_STYLE_READING]).toEqual(expect.any(String));
    expect(textStyles).toContain(`.${textClass[OPT_STYLE_READING]}`);
  });
});

describe("閱讀樣式在「僅顯示譯文」時不調淡", () => {
  // 照 translator.js 的插入方式組出譯文節點：
  // wrapper 裡一個換行 <br>（長段落）或空白 span（短句）加上套樣式的 inner；
  // 隱藏原文時這個 <br>／span 會帶 hidden，這是「僅顯示譯文」唯一的 DOM 訊號
  const buildWrapper = ({ hidden, separator = "br", translationFirst = false }) => {
    const [textClass] = genTextClass();
    const wrapper = document.createElement(`${DOM_PREFIX}-t`);
    wrapper.className = `${DOM_PREFIX}-wrapper notranslate`;
    const inner = document.createElement("font");
    inner.className = `${DOM_PREFIX}-inner ${textClass[OPT_STYLE_READING]}`;
    inner.textContent = "譯文";
    const sep =
      separator === "br"
        ? document.createElement("br")
        : Object.assign(document.createElement("span"), {
            className: `${DOM_PREFIX}-space`,
            textContent: " ",
          });
    sep.hidden = hidden;
    const children = translationFirst ? [inner, sep] : [sep, inner];
    children.forEach((child) => wrapper.appendChild(child));
    document.body.appendChild(wrapper);
    return inner;
  };
  const opacityOf = (el) => window.getComputedStyle(el).opacity;

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("雙語對照時譯文略淡（.88），跟原文分得出來", () => {
    expect(opacityOf(buildWrapper({ hidden: false }))).toBe("0.88");
    expect(
      opacityOf(buildWrapper({ hidden: false, separator: "space" }))
    ).toBe("0.88");
  });

  test("隱藏原文（長段落用 <br>）時恢復不透明", () => {
    expect(opacityOf(buildWrapper({ hidden: true }))).toBe("1");
  });

  test("隱藏原文（短句用空白 span）時恢復不透明", () => {
    expect(opacityOf(buildWrapper({ hidden: true, separator: "space" }))).toBe(
      "1"
    );
  });

  test("譯文在上的排列也照樣處理（分隔元素在 inner 後面）", () => {
    expect(
      opacityOf(buildWrapper({ hidden: false, translationFirst: true }))
    ).toBe("0.88");
    expect(
      opacityOf(buildWrapper({ hidden: true, translationFirst: true }))
    ).toBe("1");
    expect(
      opacityOf(
        buildWrapper({ hidden: true, separator: "space", translationFirst: true })
      )
    ).toBe("1");
  });

  test("shadow root 用的原始樣式字串也帶著這兩條規則", () => {
    const [textClass, textStyles] = genTextClass();
    const code = flat(textStyles);
    const cls = textClass[OPT_STYLE_READING];
    expect(code).toContain(`.${cls} {`);
    expect(code).toContain("[hidden] + & { opacity: 1;");
    expect(code).toContain("&:has(+ [hidden]) { opacity: 1;");
  });

  test("巢狀選擇器以符號開頭，舊版 CSS Nesting 也解析得了（shadow root 用原始字串）", () => {
    const code = flat(builtinStylesMap[OPT_STYLE_READING]);
    expect(code).toMatch(/\[hidden\] \+ & \{ opacity: 1;/);
    // 兩條規則分開寫：不支援 :has() 的瀏覽器只會丟掉那一條，不會連 [hidden] + & 一起失效
    expect(code).not.toMatch(/\[hidden\] \+ &,/);
  });
});

describe("反白標示與馬克筆的對比", () => {
  test("反白標示改用深一階品牌色，白字達 AA", () => {
    const code = flat(builtinStylesMap[OPT_STYLE_HIGHLIGHT]);
    expect(code).toContain(`background-color: ${BRAND_COLOR_STRONG};`);
    expect(code).toContain("color: #fff;");
    expect(getContrastRatio("#FFFFFF", BRAND_COLOR_STRONG)).toBeGreaterThanOrEqual(4.5);
  });

  test("馬克筆改用半透明品牌色底，不再用實色蓋住文字", () => {
    const code = flat(builtinStylesMap[OPT_STYLE_MARKER]);
    expect(code).toContain("rgba(8, 145, 178, 0.22) 45%");
    // 疊在白底上的實際底色，深色內文 #333 仍有足夠對比
    const blended = "rgb(201, 231, 238)";
    expect(getContrastRatio("#333333", blended)).toBeGreaterThanOrEqual(4.5);
  });

  test("漸層馬克筆同樣改用半透明品牌色", () => {
    const code = flat(builtinStylesMap[OPT_STYLE_GRADIENT_MARKER]);
    expect(code).toContain("rgba(8, 145, 178, 0.3) 20%");
    expect(code).not.toContain("#0891B2 20%");
  });

  test("引用樣式的底色換成品牌色，不再用舊 KISS 藍", () => {
    const code = flat(builtinStylesMap[OPT_STYLE_BLOCKQUOTE]);
    expect(code).not.toMatch(/32,\s*156,\s*238/);
    expect(code).toContain("rgba(8, 145, 178, 0.12)");
  });
});

describe("動畫尊重 prefers-reduced-motion", () => {
  test.each([OPT_STYLE_GRADIENT, OPT_STYLE_BLINK, OPT_STYLE_GLOW])(
    "%s 的 animation 只寫在 no-preference 區塊裡",
    (slug) => {
      const code = flat(builtinStylesMap[slug]);
      expect(code).toMatch(
        /@media \(prefers-reduced-motion: no-preference\) \{[^{}]*animation:/
      );
      expect(stripMotionBlocks(code)).not.toMatch(/animation/);
    }
  );

  test("閃現只播 3 次（3 秒，低於 WCAG 2.2.2 的 5 秒）", () => {
    const code = flat(builtinStylesMap[OPT_STYLE_BLINK]);
    expect(code).toMatch(/animation: \S+ 1s 3;/);
    expect(code).not.toContain("infinite");
  });

  test("發光改用品牌色光暈，關閉動畫時仍保留靜態光暈", () => {
    const code = flat(builtinStylesMap[OPT_STYLE_GLOW]);
    expect(code).not.toMatch(/#fff\b|#0073e6|#ff4da6/i);
    expect(stripMotionBlocks(code)).toMatch(
      /text-shadow: [^;]*rgba\(8, 145, 178/
    );
  });
});

describe("自訂樣式預設", () => {
  test("預設文字色改用達 AA 的深一階品牌色", () => {
    expect(DEFAULT_CUSTOM_STYLES[0].styleCode).toBe(
      `color: ${BRAND_COLOR_STRONG};`
    );
  });
});
