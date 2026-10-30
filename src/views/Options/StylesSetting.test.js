import { act } from "react";
import { createRoot } from "react-dom/client";
import StylesSetting from "./StylesSetting";
import { useRules } from "../../hooks/Rules";
import {
  GLOBLA_RULE,
  OPT_STYLE_ALL,
  OPT_STYLE_HIGHLIGHT,
  OPT_STYLE_NONE,
  OPT_STYLE_READING,
} from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: { uiLang: "zh_TW", customStyles: [] },
    updateSetting: jest.fn(),
  }),
}));

jest.mock("../../hooks/I18n", () => {
  const { I18N } = jest.requireActual("../../config/i18n");
  return {
    useI18n:
      () =>
      (key, defaultText = "") =>
        I18N[key]?.zh_TW ?? defaultText,
  };
});

jest.mock("../../hooks/Rules", () => ({
  useRules: jest.fn(),
}));

jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => jest.fn(),
}));

function renderPage(globalStyle) {
  useRules.mockReturnValue({
    list: [{ ...GLOBLA_RULE, textStyle: globalStyle }],
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<StylesSetting />);
  });
  const preview = (slug) =>
    container.querySelector(`[data-style-preview="${slug}"]`);
  return { container, root, preview };
}

describe("樣式設定頁的即時預覽", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("每個內建樣式摺疊時就看得到雙語範例", () => {
    const { preview, root } = renderPage(OPT_STYLE_READING);
    OPT_STYLE_ALL.forEach((slug) => {
      const box = preview(slug);
      expect(box).toBeTruthy();
      expect(box.textContent).toContain("A good translation reads");
      expect(box.textContent).toContain("好的譯文，讀起來就像一開始就是這麼寫的。");
    });
    act(() => root.unmount());
  });

  test("譯文行標上語言並套用該樣式的 class", () => {
    const { preview, root } = renderPage(OPT_STYLE_READING);
    const source = preview(OPT_STYLE_READING).querySelector('[lang="en"]');
    const translation = preview(OPT_STYLE_READING).querySelector(
      '[lang="zh-TW"]'
    );
    expect(source).toBeTruthy();
    expect(translation).toBeTruthy();
    // 閱讀樣式的行高 1.8 要真的套在譯文上
    expect(window.getComputedStyle(translation).lineHeight).toBe("1.8");

    const highlight = preview(OPT_STYLE_HIGHLIGHT).querySelector(
      '[lang="zh-TW"]'
    );
    expect(window.getComputedStyle(highlight).backgroundColor).toBe(
      "rgb(14, 116, 144)"
    );
    act(() => root.unmount());
  });

  test("預覽是純視覺示意，不干擾螢幕閱讀器讀出樣式名稱", () => {
    const { preview, root } = renderPage(OPT_STYLE_READING);
    expect(preview(OPT_STYLE_READING).getAttribute("aria-hidden")).toBe("true");
    act(() => root.unmount());
  });

  test("目前全域規則使用的樣式標示「全域預設」", () => {
    const { container, root } = renderPage(OPT_STYLE_NONE);
    const marked = [...container.querySelectorAll("[data-style-default]")];
    expect(marked).toHaveLength(1);
    expect(marked[0].getAttribute("data-style-default")).toBe(OPT_STYLE_NONE);
    expect(marked[0].textContent).toBe("全域預設");
    act(() => root.unmount());
  });

  test("閱讀（推薦）排在第一個，名稱是繁中", () => {
    const { container, root } = renderPage(OPT_STYLE_READING);
    const summaries = container.querySelectorAll(".MuiAccordionSummary-content");
    expect(summaries[0].textContent).toContain("閱讀（推薦）");
    act(() => root.unmount());
  });
});
