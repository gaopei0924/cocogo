/**
 * 漢典：欄位名稱跟著介面語言（以前固定是簡體的「部首、五笔、繁体、异体」），
 * 查詢失敗時不留著上一個字的解釋，錯誤寫進 kissLog（以前是 console.error）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import Zdic from "./Zdic";
import { apiZdic } from "../../apis/zdic";
import { kissLog } from "../../libs/log";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let mockUiLang = "zh_TW";

jest.mock("../../apis/zdic", () => ({
  apiZdic: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => {
  const { newI18n } = jest.requireActual("../../config");
  return { useI18n: () => newI18n(mockUiLang) };
});

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

jest.mock("./AudioBtn", () => ({ AudioBtn: () => null }));

const WATER = {
  text: "水",
  bushou: "水",
  wubi: "IIII",
  fanti: "水",
  yiti: "氵",
  en: "water",
  de: "Wasser",
  fr: "eau",
  results: [{ pinyin: "shuǐ", audioUrl: "", definitions: ["无色无味的液体"] }],
};

describe("Zdic", () => {
  let container;
  let root;

  const render = (text) => {
    act(() => {
      root.render(<Zdic text={text} />);
    });
  };
  const flush = () => act(async () => {});

  beforeEach(() => {
    mockUiLang = "zh_TW";
    apiZdic.mockReset();
    kissLog.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test("繁體中文介面：欄位名稱用繁體與全形冒號，字典內容照原樣", async () => {
    apiZdic.mockResolvedValueOnce(WATER);

    render("水");
    await flush();

    const text = container.textContent;
    expect(text).toContain("部首：水 · 五筆：IIII");
    expect(text).toContain("繁體：水 · 異體：氵");
    expect(text).toContain("英：water");
    expect(text).toContain("德：Wasser");
    expect(text).toContain("法：eau");
    expect(text).toContain("无色无味的液体");
    expect(text).not.toMatch(/\[部首\]|五笔|繁体|异体/);
  });

  test("英文介面：欄位名稱用英文", async () => {
    mockUiLang = "en";
    apiZdic.mockResolvedValueOnce(WATER);

    render("水");
    await flush();

    const text = container.textContent;
    expect(text).toContain("Radical: 水 · Wubi: IIII");
    expect(text).toContain("Traditional: 水 · Variants: 氵");
    expect(text).toContain("English: water");
  });

  test("漢典沒有這個字：顯示查不到", async () => {
    apiZdic.mockResolvedValueOnce(null);

    render("𠀋");
    await flush();

    expect(container.textContent).toContain("查不到這個字。");
    expect(container.textContent).not.toContain("暂无字典数据");
    // 查不到不是失敗，不放「重試」
    expect(container.querySelector("button")).toBeNull();
  });

  test("下一個字查詢失敗：不留著上一個字的解釋，錯誤寫進 kissLog", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation();
    apiZdic
      .mockResolvedValueOnce(WATER)
      .mockRejectedValueOnce(new Error("network down"));

    render("水");
    await flush();
    render("火");
    await flush();

    expect(container.textContent).toContain("火");
    expect(container.querySelector('[role="alert"]').textContent).toBe(
      "漢典查詢失敗。"
    );
    expect(container.textContent).not.toContain("water");
    expect(container.textContent).not.toContain("IIII");
    expect(kissLog).toHaveBeenCalledWith("zdic lookup error: ", "network down");
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();

    // 按「重試」：先變載入中，再查一次同一個字
    apiZdic.mockResolvedValueOnce({ ...WATER, text: "火", en: "fire" });
    const retry = container.querySelector("button");
    expect(retry.getAttribute("aria-label")).toBe("重試 · 漢典");
    act(() => retry.click());
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    await flush();

    expect(apiZdic.mock.calls).toEqual([["水"], ["火"], ["火"]]);
    expect(container.textContent).toContain("英：fire");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});
