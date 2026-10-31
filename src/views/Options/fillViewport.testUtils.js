/* eslint-env jest */
/**
 * 測試用：讀出 emotion 替某個元素注入的樣式規則。
 *
 * jsdom 不套用 media query、也不排版，撐滿視窗的版面只能從規則文字檢查：
 * md 以上（MUI 預設 900px）的宣告放在 @media (min-width:900px) 裡。
 */
const MD_MEDIA_PREFIX = "@media (min-width:900px)";

const injectedRules = () =>
  Array.from(document.querySelectorAll("style")).flatMap((style) =>
    Array.from(style.sheet?.cssRules || []).map((rule) => rule.cssText)
  );

const rulesFor = (element) => {
  const classes = Array.from(element.classList).filter((name) =>
    name.startsWith("css-")
  );
  return injectedRules().filter((text) =>
    classes.some((name) => text.includes(`.${name} `))
  );
};

/** 元素在所有寬度都生效的宣告 */
export const baseCss = (element) =>
  rulesFor(element)
    .filter((text) => !text.startsWith("@media"))
    .join("\n");

/** 元素只在 md 以上生效的宣告 */
export const mdCss = (element) =>
  rulesFor(element)
    .filter((text) => text.startsWith(MD_MEDIA_PREFIX))
    .join("\n");

/** 元素的全部宣告（含各斷點） */
export const allCss = (element) => rulesFor(element).join("\n");

/**
 * 斷言主從式頁面遵守 ContentShell 的撐滿契約：
 * 根元素、Stack、主從面板在 md 以上一路 flex 撐滿，不寫死 100vh；md 以下維持原本的區塊排版。
 *
 * @param {HTMLElement} root 頁面根元素
 * @param {HTMLElement} stack 根元素下的 Stack
 * @param {HTMLElement} masterDetail 左清單、右詳情的面板
 */
export const expectFillLayout = (root, stack, masterDetail) => {
  expect(mdCss(root)).toMatch(/display: flex;/);
  expect(mdCss(root)).toMatch(/min-height: 0;/);
  expect(mdCss(root)).toMatch(/[^-]flex: 1;/);
  // 窄螢幕不變：根元素不是 flex 容器
  expect(baseCss(root)).not.toMatch(/display: flex;/);

  expect(mdCss(stack)).toMatch(/[^-]flex: 1;/);
  expect(mdCss(stack)).toMatch(/min-height: 0;/);

  expect(mdCss(masterDetail)).toMatch(/[^-]flex: 1;/);
  expect(mdCss(masterDetail)).toMatch(/min-height: 0;/);
  expect(allCss(masterDetail)).not.toMatch(/100vh/);
};
