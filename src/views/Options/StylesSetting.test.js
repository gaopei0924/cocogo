import { act } from "react";
import { createRoot } from "react-dom/client";
import StylesSetting from "./StylesSetting";
import { useRules } from "../../hooks/Rules";
import { getRulesWithDefault, storage } from "../../libs/storage";
import { kissLog } from "../../libs/log";
import {
  DEFAULT_RULES,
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

// 樣式頁只讀規則：不能透過 useRules（useStorage）把規則寫回儲存、排程同步
jest.mock("../../hooks/Rules", () => ({
  useRules: jest.fn(),
}));

jest.mock("../../libs/storage", () => ({
  getRulesWithDefault: jest.fn(),
  storage: { setObj: jest.fn(), getObj: jest.fn() },
}));

jest.mock("../../libs/log", () => ({
  kissLog: jest.fn(),
  LogLevel: { INFO: { value: 3 } },
}));

jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => jest.fn(),
}));

const mountPage = () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<StylesSetting />);
  });
  const preview = (slug) =>
    container.querySelector(`[data-style-preview="${slug}"]`);
  const marked = () => [...container.querySelectorAll("[data-style-default]")];
  return { container, root, preview, marked };
};

// 等規則讀完（getRulesWithDefault 的 promise 與之後的 setState）
const flushRules = () => act(async () => {});

async function renderPage(globalStyle) {
  getRulesWithDefault.mockResolvedValue([
    { ...GLOBLA_RULE, textStyle: globalStyle },
  ]);
  const page = mountPage();
  await flushRules();
  return page;
}

describe("樣式設定頁的即時預覽", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("每個內建樣式摺疊時就看得到雙語範例", async () => {
    const { preview, root } = await renderPage(OPT_STYLE_READING);
    OPT_STYLE_ALL.forEach((slug) => {
      const box = preview(slug);
      expect(box).toBeTruthy();
      expect(box.textContent).toContain("A good translation reads");
      expect(box.textContent).toContain("好的譯文，讀起來就像一開始就是這麼寫的。");
    });
    act(() => root.unmount());
  });

  test("譯文行標上語言並套用該樣式的 class", async () => {
    const { preview, root } = await renderPage(OPT_STYLE_READING);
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

  test("預覽是純視覺示意，不干擾螢幕閱讀器讀出樣式名稱", async () => {
    const { preview, root } = await renderPage(OPT_STYLE_READING);
    expect(preview(OPT_STYLE_READING).getAttribute("aria-hidden")).toBe("true");
    act(() => root.unmount());
  });

  test("目前全域規則使用的樣式標示「全域預設」", async () => {
    const { marked, root } = await renderPage(OPT_STYLE_NONE);
    expect(marked()).toHaveLength(1);
    expect(marked()[0].getAttribute("data-style-default")).toBe(OPT_STYLE_NONE);
    expect(marked()[0].textContent).toBe("全域預設");
    act(() => root.unmount());
  });

  test("規則還沒讀完前不顯示標記，避免先閃在閱讀樣式上再跳走", async () => {
    let resolveRules;
    getRulesWithDefault.mockReturnValue(
      new Promise((resolve) => {
        resolveRules = resolve;
      })
    );
    const { marked, root } = mountPage();
    expect(marked()).toHaveLength(0);

    await act(async () => {
      resolveRules([{ ...GLOBLA_RULE, textStyle: OPT_STYLE_NONE }]);
    });
    expect(marked().map((el) => el.getAttribute("data-style-default"))).toEqual(
      [OPT_STYLE_NONE]
    );
    act(() => root.unmount());
  });

  test("只讀一次規則，不寫回儲存、也不經過會同步的 useRules", async () => {
    const { root } = await renderPage(OPT_STYLE_READING);
    expect(getRulesWithDefault).toHaveBeenCalledTimes(1);
    expect(useRules).not.toHaveBeenCalled();
    expect(storage.setObj).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("沒存過規則時標在退路規則的樣式（「無」）", async () => {
    getRulesWithDefault.mockResolvedValue(DEFAULT_RULES);
    const { marked, root } = mountPage();
    await flushRules();
    expect(marked().map((el) => el.getAttribute("data-style-default"))).toEqual(
      [OPT_STYLE_NONE]
    );
    act(() => root.unmount());
  });

  test("讀取失敗時記錄錯誤、不顯示標記，頁面照常可用", async () => {
    const error = new Error("storage unavailable");
    getRulesWithDefault.mockRejectedValue(error);
    const { marked, preview, root } = mountPage();
    await flushRules();
    expect(marked()).toHaveLength(0);
    expect(preview(OPT_STYLE_READING)).toBeTruthy();
    expect(kissLog).toHaveBeenCalledWith(expect.any(String), error);
    act(() => root.unmount());
  });

  test("閱讀（推薦）排在第一個，名稱是繁中", async () => {
    const { container, root } = await renderPage(OPT_STYLE_READING);
    const summaries = container.querySelectorAll(".MuiAccordionSummary-content");
    expect(summaries[0].textContent).toContain("閱讀（推薦）");
    act(() => root.unmount());
  });
});
