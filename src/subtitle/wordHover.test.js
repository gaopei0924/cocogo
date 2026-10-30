import { BRAND_COLOR } from "../config/brand";
import { apiMicrosoftDict } from "../apis/index.js";
import { addWordHoverStyles, WordTooltipController } from "./wordHover";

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

describe("WordTooltipController close button", () => {
  const DICT_RESULT = {
    aus: [{ key: "美", phonetic: "həˈloʊ" }],
    trs: [{ pos: "int.", def: "你好" }],
    sentences: [{ eng: "Hello there.", chs: "你好。" }],
  };

  beforeEach(() => {
    document.body.innerHTML = "";
    apiMicrosoftDict.mockReset();
  });

  // 氣泡的 HTML 會先經過 DOMPurify，行內的 onclick 會被拿掉，所以關閉鈕必須另外綁事件
  test.each([
    ["查到字典結果", () => apiMicrosoftDict.mockResolvedValue(DICT_RESULT)],
    ["查無定義", () => apiMicrosoftDict.mockResolvedValue(null)],
    ["查詢失敗", () => apiMicrosoftDict.mockRejectedValue(new Error("down"))],
  ])("%s時，按 × 會關閉氣泡", async (_label, arrange) => {
    arrange();
    const controller = new WordTooltipController({});

    await controller.showWordTooltip("hello");

    const closeButton = document.querySelector(".kiss-word-tooltip-close");
    expect(closeButton).not.toBeNull();
    expect(closeButton.getAttribute("onclick")).toBeNull();

    closeButton.click();

    expect(document.querySelector(".kiss-word-tooltip")).toBeNull();
    expect(controller.tooltipEl).toBeNull();
  });
});
