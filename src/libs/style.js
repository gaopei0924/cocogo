import { css, keyframes } from "@emotion/css";
import {
  OPT_STYLE_NONE,
  OPT_STYLE_LINE,
  OPT_STYLE_DOTLINE,
  OPT_STYLE_DASHLINE,
  OPT_STYLE_WAVYLINE,
  OPT_STYLE_DASHBOX,
  OPT_STYLE_FUZZY,
  OPT_STYLE_HIGHLIGHT,
  OPT_STYLE_BLOCKQUOTE,
  OPT_STYLE_GRADIENT,
  OPT_STYLE_BLINK,
  OPT_STYLE_GLOW,
  OPT_STYLE_COLORFUL,
  DEFAULT_COLOR,
  OPT_STYLE_MARKER,
  OPT_STYLE_GRADIENT_MARKER,
  OPT_STYLE_DASHBOX_BOLD,
  OPT_STYLE_DASHLINE_BOLD,
  OPT_STYLE_WAVYLINE_BOLD,
  OPT_STYLE_READING,
  BRAND_COLOR_STRONG,
} from "../config";

// 品牌色 #0891B2 的 RGB，用來組半透明底色與光暈
const BRAND_RGB = "8, 145, 178";
const brandAlpha = (a) => `rgba(${BRAND_RGB}, ${a})`;

// 這些樣式會注入宿主網頁（不在 shadow root），Theme.js 的 reduced-motion 規則管不到，
// 所以動畫一律包在 no-preference 裡：系統開了「減少動態效果」就只留靜態外觀。
const withMotion = (rules) => `
  @media (prefers-reduced-motion: no-preference) {
    ${rules}
  }
`;

// 發光樣式的兩段光暈：改用品牌色，在白底網頁上也看得到（原本的 #fff 光暈幾乎隱形）
const GLOW_SHADOW_SOFT = `0 0 4px ${brandAlpha(0.45)}, 0 0 10px ${brandAlpha(0.35)}`;
const GLOW_SHADOW_STRONG = `0 0 6px ${brandAlpha(0.6)}, 0 0 16px ${brandAlpha(0.45)}`;

const gradientFlow = keyframes`
  to {
    background-position: 200% center;
  }
`;

const blink = keyframes`
  0%, 100% {
    opacity: 1;
  }
  50% {
    opacity: 0;
  }
`;

const glow = keyframes`
  from {
    text-shadow: ${GLOW_SHADOW_SOFT};
  }
  to {
    text-shadow: ${GLOW_SHADOW_STRONG};
  }
`;

const genLineStyle = (style, color, thickness = 1) => `
  text-decoration-line: underline;
  text-decoration-style: ${style};
  text-decoration-color: ${color};
  text-decoration-thickness: ${thickness}px;
  text-underline-offset: 0.3em;
  -webkit-text-decoration-line: underline;
  -webkit-text-decoration-style: ${style};
  -webkit-text-decoration-color: ${color};
  -webkit-text-decoration-thickness: 1px;
  -webkit-text-underline-offset: 0.3em;

  opacity: 0.8;
  -webkit-opacity: 0.8;
  &:hover {
    opacity: 1;
    -webkit-opacity: 1;
  }
`;

// 中日韓字型沒有斜體字。原文是斜體時（<i>、<em>，或整段用 CSS 設成斜體的引文、書信），
// 譯文會跟著套用，瀏覽器只好把每個方塊字硬壓歪，又醜又難讀。
// 這裡只關掉「合成」出來的斜體：譯文裡的英文人名、數字有真正的斜體字型，照樣是斜體。
// font-synthesis-style 會繼承，譯文裡面的 <i>、<em> 也一起管到；譯文語言靠 translator.js 設在
// 譯文元素上的 lang 判斷，其他語言的譯文不受影響。
// 巢狀選擇器以 & 開頭：shadow root 用的是原始字串（見 genTextClass），舊版 CSS Nesting 只吃得下符號開頭的。
// 每個內建樣式都帶這一段（見 genBuiltinStyles）；自訂樣式不動，要的話可以把這一段照抄進去
const CJK_UPRIGHT = `
  &:lang(zh), &:lang(ja), &:lang(ko) {
    font-synthesis-style: none;
  }
`;

const genBaseBuiltinStyles = (color = DEFAULT_COLOR) => ({
  // 閱讀（推薦）：中文接在英文段落下方時，原本沿用英文的 1.4–1.5 行高會擠在一起。
  // 行高 1.8 只作用在譯文那幾行；字距 .02em 讓方塊字不黏；透明度 .88 讓譯文略淡於原文、一眼分得出。
  // 「僅顯示譯文」時沒有原文可比，調淡只會讓灰字網站的內文掉到 AA 以下，所以恢復不透明。
  // translator.js 隱藏原文時，會把 inner 旁邊的換行 <br> 或空白 span 設成 hidden，這裡就靠它判斷。
  // 兩條規則分開寫：不支援 :has() 的瀏覽器只丟掉第二條；巢狀選擇器都以符號開頭，舊版 CSS Nesting 也吃得下。
  [OPT_STYLE_READING]: `
    line-height: 1.8;
    letter-spacing: 0.02em;
    opacity: 0.88;
    -webkit-opacity: 0.88;
    [hidden] + & {
      opacity: 1;
      -webkit-opacity: 1;
    }
    &:has(+ [hidden]) {
      opacity: 1;
      -webkit-opacity: 1;
    }
  `,
  // 无样式
  [OPT_STYLE_NONE]: ``,
  // 下划线
  [OPT_STYLE_LINE]: genLineStyle("solid", color),
  // 点状线
  [OPT_STYLE_DOTLINE]: genLineStyle("dotted", color),
  // 虚线
  [OPT_STYLE_DASHLINE]: genLineStyle("dashed", color),
  // 虚线加粗
  [OPT_STYLE_DASHLINE_BOLD]: genLineStyle("dashed", color, 2),
  // 波浪线
  [OPT_STYLE_WAVYLINE]: genLineStyle("wavy", color),
  // 波浪线加粗
  [OPT_STYLE_WAVYLINE_BOLD]: genLineStyle("wavy", color, 2),
  // 虚线框
  [OPT_STYLE_DASHBOX]: `
    border: 1px dashed ${color};
    display: block;
    padding: 0.2em 0.3em;
    box-sizing: border-box;
  `,
  // 虚线框加粗
  [OPT_STYLE_DASHBOX_BOLD]: `
    border: 2px dashed ${color};
    display: block;
    padding: 0.2em 0.3em;
    box-sizing: border-box;
  `,
  // 馬克筆：原本用實色 #0891B2 蓋住下半行，#333 內文只剩 3.43:1。
  // 改成 22% 的半透明品牌色，疊在白底上 #333 內文約 9.7:1
  [OPT_STYLE_MARKER]: `
    background: linear-gradient(to top, ${brandAlpha(0.22)} 45%, transparent 45%);
  `,
  // 漸層馬克筆：最濃處改成 30% 半透明品牌色（#333 內文約 8.8:1）
  [OPT_STYLE_GRADIENT_MARKER]: `
    background: linear-gradient(to top, transparent, ${brandAlpha(0.3)} 20%, transparent 60%);
  `,
  // 模糊
  [OPT_STYLE_FUZZY]: `
    filter: blur(0.2em);
    -webkit-filter: blur(0.2em);
    &:hover {
      filter: none;
      -webkit-filter: none;
    }
  `,
  // 反白標示：白字配深一階品牌色（5.36:1，達 AA；原本的 #0891B2 只有 3.68:1）
  [OPT_STYLE_HIGHLIGHT]: `
    color: #fff;
    background-color: ${BRAND_COLOR_STRONG};
  `,
  // 引用
  [OPT_STYLE_BLOCKQUOTE]: `
    opacity: 0.8;
    -webkit-opacity: 0.8;
    display: block;
    padding: 0.25em 0.5em;
    border-left: 0.25em solid ${color};
    background: ${brandAlpha(0.12)};
    &:hover {
      opacity: 1;
      -webkit-opacity: 1;
    }
  `,
  // 渐变
  [OPT_STYLE_GRADIENT]: `
    background-image: linear-gradient(
      90deg,
      #3b82f6,
      #9333ea,
      #ec4899,
      #3b82f6
    );
    background-size: 200% auto;
    color: transparent;
    -webkit-background-clip: text;
    background-clip: text;
    ${withMotion(`animation: ${gradientFlow} 4s linear infinite;`)}
    & * {
      background-color: transparent !important;
    }
  `,
  // 閃現：只閃 3 次（共 3 秒），不再無限循環（WCAG 2.2.2：超過 5 秒的閃動要能停止）
  [OPT_STYLE_BLINK]: `
    ${withMotion(`animation: ${blink} 1s 3;`)}
  `,
  // 發光：靜態光暈打底，允許動態時才在兩段光暈之間呼吸
  [OPT_STYLE_GLOW]: `
    text-shadow: ${GLOW_SHADOW_SOFT};
    ${withMotion(`animation: ${glow} 2s ease-in-out infinite alternate;`)}
  `,
  // 多彩
  [OPT_STYLE_COLORFUL]: `
    color: #333;
    background: linear-gradient(
      45deg,
      LightGreen 20%,
      LightPink 20% 40%,
      LightSalmon 40% 60%,
      LightSeaGreen 60% 80%,
      LightSkyBlue 80%
    );
    &:hover {
      color: #111;
    };
  `,
});

// 內建樣式：每一個（包含「無樣式」）後面都接上 CJK_UPRIGHT
const genBuiltinStyles = (color) =>
  Object.fromEntries(
    Object.entries(genBaseBuiltinStyles(color)).map(([slug, code]) => [
      slug,
      `${code}${CJK_UPRIGHT}`,
    ])
  );

/**
 * 根据内置样式和用户自定义样式，生成唯一的 CSS Class 类名映射与全局样式表字符串
 * // REVIEW: 样式生成冗余与潜在冲突风险。
 * // 在 `genTextClass` 中，直接调用了 `@emotion/css` 的 `css` 方法。
 * // 这一步会将生成的样式规则自动同步插入到当前宿主文档的全局 `<style>` 标签中。
 * // 随后，代码又遍历了一遍样式拼装为 `textStyles` 字符串，并在 `translator.js` 中放入 `adoptedStyleSheets` 中挂载。
 * // 这样会在同一页面产生双重样式渲染（一次在顶层文档，一次在 Shadow DOM 内部），产生了内存和渲染性能冗余，
 * // 且如果 `@emotion/css` 被运行在限制了 CSP 或者隔离的 Shadow 环境下，可能会由于无法直接操作全局 document 的头部导致运行期报错。
 * @param {Array} customStyles - 用户自定义样式表
 * @returns {Array} [textClass, textStyles] 返回 Class 映射字典及完整样式表字符串
 */
export const genTextClass = (customStyles = []) => {
  const styles = genBuiltinStyles();
  customStyles.forEach((style) => {
    styles[style.styleSlug] = style.styleCode;
  });

  const textClass = {};
  let textStyles = "";
  Object.entries(styles).forEach(([k, v]) => {
    textClass[k] = css`
      ${v}
    `;
  });
  Object.entries(styles).forEach(([k, v]) => {
    textStyles += `
      .${textClass[k]} {
        ${v}
      }
    `;
  });
  return [textClass, textStyles];
};

export const builtinStylesMap = genBuiltinStyles();
