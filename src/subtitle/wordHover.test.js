import { BRAND_COLOR } from "../config/brand";
import { addWordHoverStyles } from "./wordHover";

jest.mock("../apis/index.js", () => ({
  apiMicrosoftDict: jest.fn(),
}));

describe("addWordHoverStyles", () => {
  beforeEach(() => {
    document.head.innerHTML = "";
  });

  test("字幕查詞的底線、氣泡標題與詞性標記改用品牌色，不再殘留舊的淺藍", () => {
    addWordHoverStyles();

    const css = document.head.querySelector("style").textContent;
    expect(css).not.toMatch(/#4fc3f7/i);
    expect(css).toContain(`text-decoration-color: ${BRAND_COLOR};`);
    expect(css.match(new RegExp(`color: ${BRAND_COLOR};`, "g"))).toHaveLength(
      3
    );
  });

  test("重複呼叫只會注入一份樣式", () => {
    addWordHoverStyles();
    addWordHoverStyles();

    expect(document.head.querySelectorAll("style")).toHaveLength(1);
  });
});
