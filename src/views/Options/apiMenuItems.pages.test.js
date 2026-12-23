/**
 * 設定頁七個選服務的欄位都用同一套排列（apiMenuItems.js）：只有 OpenAI 填了金鑰時它排在最前面，
 * 停用之後在選單裡看得到但不能選；選了之後存的值和以前一樣。用真的 useApiList 與內建服務清單。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  DEFAULT_INPUT_RULE,
  DEFAULT_SETTING,
  DEFAULT_SUBTITLE_SETTING,
  DEFAULT_TRANBOX_SETTING,
  GLOBAL_KEY,
} from "../../config";
import { I18N } from "../../config/i18n";
import InputSetting from "./InputSetting";
import Rules from "./Rules";
import SubtitleSetting from "./Subtitle";
import Tranbox from "./Tranbox";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 每一頁都是整份 MUI 表單，機器忙的時候會超過預設的 5 秒
jest.setTimeout(30000);

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key, fallback) => {
    const { I18N: dictionary } = jest.requireActual("../../config/i18n");
    return dictionary[key]?.zh_TW || fallback || key;
  },
}));

let mockSetting;
let mockSaved;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockSetting,
    updateSetting: () => {},
    updateChild: (child) => (patch) => {
      mockSaved.push([child, patch]);
    },
    reloadSetting: () => {},
  }),
}));

jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
}));
jest.mock("../../libs/browser", () => ({
  browser: undefined,
  isBg: () => false,
}));
jest.mock("../../libs/msg", () => ({ sendBgMsg: async () => null }));
jest.mock("../../libs/subRules", () => ({ syncSubRules: async () => [] }));
jest.mock("../../libs/storage", () => ({
  getDisabledSubRules: async () => [],
}));
jest.mock("../../libs/sync", () => ({}));
jest.mock("../../apis", () => ({}));
jest.mock("../../hooks/Alert", () => ({ useAlert: () => ({}) }));
jest.mock("../../hooks/Confirm", () => ({ useConfirm: () => () => {} }));

let mockRules;
jest.mock("../../hooks/Rules", () => ({
  useRules: () => ({ list: mockRules, put: () => {} }),
}));
jest.mock("../../hooks/SubRules", () => ({
  useSubRules: () => ({ subList: [], selectedRules: [] }),
}));

const { GLOBLA_RULE } = jest.requireActual("../../config");

// 內建清單裡只有 OpenAI 填了金鑰
const withOpenAI = (patch) =>
  DEFAULT_SETTING.transApis.map((api) =>
    api.apiSlug === "OpenAI" ? { ...api, key: "sk-test", ...patch } : api
  );

let container;
let root;

const mount = (Page) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  return act(async () => {
    root.render(<Page />);
  });
};

const field = (name) =>
  container
    .querySelector(`input[name="${name}"]`)
    .closest(".MuiTextField-root");
const helperOf = (name) => field(name).querySelector(".MuiFormHelperText-root");
const openMenu = (name) =>
  act(async () => {
    field(name)
      .querySelector(".MuiSelect-select")
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  });
const options = () =>
  Array.from(document.querySelectorAll('[role="listbox"] [role="option"]'));
const texts = () => options().map((item) => item.textContent);
const optionOf = (text) => options().find((item) => item.textContent === text);

beforeEach(() => {
  mockSaved = [];
  // 每個欄位先都不是 OpenAI，選單裡的 OpenAI 就不是「目前選著的那一個」
  mockSetting = {
    ...DEFAULT_SETTING,
    transApis: withOpenAI(),
    tranboxSetting: {
      ...DEFAULT_TRANBOX_SETTING,
      apiSlugs: ["Google2"],
      aiDictApiSlug: "-",
    },
    subtitleSetting: {
      ...DEFAULT_SUBTITLE_SETTING,
      apiSlug: "Google2",
      segSlug: "-",
      aiContextSlug: "-",
    },
    inputRule: { ...DEFAULT_INPUT_RULE, apiSlug: "Google2" },
  };
  mockRules = [
    { ...GLOBLA_RULE, pattern: "example.com", apiSlug: GLOBAL_KEY },
    { ...GLOBLA_RULE, pattern: GLOBAL_KEY },
  ];
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const AI_MENUS = [
  ["AI 字典使用的服務", Tranbox, "aiDictApiSlug"],
  ["AI 智慧斷句", SubtitleSetting, "segSlug"],
  ["增強智慧上下文", SubtitleSetting, "aiContextSlug"],
];
const GENERAL_MENUS = [
  ["選取文字翻譯", Tranbox, "apiSlugs"],
  ["輸入框翻譯", InputSetting, "apiSlug"],
  ["字幕翻譯", SubtitleSetting, "apiSlug"],
];

describe("只有 OpenAI 填了金鑰", () => {
  test.each(AI_MENUS)(
    "「%s」：「停用」之後第一個就是 OpenAI，沒填的在小標題後面",
    async (_label, Page, name) => {
      await mount(Page);
      await openMenu(name);

      expect(texts().slice(0, 2)).toEqual(["停用", "OpenAI"]);
      const keyless = texts().filter((text) => text.endsWith("未填金鑰"));
      expect(keyless.length).toBeGreaterThan(5);
      expect(document.querySelector('[role="listbox"]').textContent).toContain(
        "還沒填金鑰"
      );
      // 下方有用途說明，和到「API 設定」的連結
      expect(helperOf(name).querySelector("a").getAttribute("href")).toBe(
        "#/apis"
      );
    }
  );

  test.each(GENERAL_MENUS)(
    "「%s」的翻譯服務：沒填金鑰的都排在 OpenAI 後面",
    async (_label, Page, name) => {
      await mount(Page);
      await openMenu(name);

      const list = texts();
      const firstKeyless = list.findIndex((text) => text.endsWith("未填金鑰"));
      expect(list.indexOf("OpenAI")).toBeGreaterThanOrEqual(0);
      expect(list.indexOf("OpenAI")).toBeLessThan(firstKeyless);
      // 內建就停用的服務沒有填過金鑰，不列出來
      expect(list.some((text) => text.includes("已停用"))).toBe(false);
    }
  );

  const click = (element) => act(async () => element.click());
  const buttonByText = (key) =>
    Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === I18N[key].zh_TW
    );

  test("全域規則的翻譯服務：沒填金鑰的都排在 OpenAI 後面", async () => {
    await mount(Rules);
    await click(container.querySelector("[data-setting-unlock]"));
    await openMenu("apiSlug");

    const firstKeyless = texts().findIndex((text) => text.endsWith("未填金鑰"));
    expect(texts().indexOf("OpenAI")).toBeGreaterThanOrEqual(0);
    expect(texts().indexOf("OpenAI")).toBeLessThan(firstKeyless);
  });

  test("個別網站的規則：「跟隨全域規則」留在最前面", async () => {
    await mount(Rules);
    await click(container.querySelector('[data-setting="personalRules"]'));
    await click(buttonByText("add"));
    expect(
      field("apiSlug").querySelector(".MuiSelect-select").textContent
    ).toBe("跟隨全域規則");
    await openMenu("apiSlug");
    expect(texts()[0]).toBe("跟隨全域規則");
    expect(texts()).toContain("OpenAI");
  });
});

describe("OpenAI 填過金鑰，但在「API 設定」停用了", () => {
  beforeEach(() => {
    mockSetting = {
      ...mockSetting,
      transApis: withOpenAI({ isDisabled: true }),
    };
  });

  test.each([...AI_MENUS, ...GENERAL_MENUS])(
    "「%s」：選單看得到「OpenAI（已停用）」，但不能選",
    async (_label, Page, name) => {
      await mount(Page);
      await openMenu(name);

      const paused = optionOf("OpenAI（已停用）");
      expect(paused.getAttribute("aria-disabled")).toBe("true");
    }
  );

  test.each(AI_MENUS)(
    "「%s」下方的連結直接帶到 OpenAI 的設定",
    async (_label, Page, name) => {
      await mount(Page);
      expect(helperOf(name).querySelector("a").getAttribute("href")).toBe(
        "#/apis?api=OpenAI"
      );
    }
  );
});

describe("選了之後存的值", () => {
  test.each([
    [Tranbox, "aiDictApiSlug", "tranboxSetting", "OpenAI", "OpenAI"],
    [SubtitleSetting, "segSlug", "subtitleSetting", "OpenAI", "OpenAI"],
    [SubtitleSetting, "aiContextSlug", "subtitleSetting", "OpenAI", "OpenAI"],
    [SubtitleSetting, "apiSlug", "subtitleSetting", "OpenAI", "OpenAI"],
    [InputSetting, "apiSlug", "inputRule", "Gemini 未填金鑰", "Gemini"],
  ])("%p 的 %s 存的是服務代號", async (Page, name, child, text, slug) => {
    await mount(Page);
    await openMenu(name);
    await act(async () => optionOf(text).click());

    expect(mockSaved).toEqual([[child, { [name]: slug }]]);
  });

  test("多選的翻譯服務加上一個，原本的順序不變", async () => {
    await mount(Tranbox);
    await openMenu("apiSlugs");
    await act(async () => optionOf("OpenAI").click());

    expect(mockSaved).toEqual([
      ["tranboxSetting", { apiSlugs: ["Google2", "OpenAI"] }],
    ]);
  });
});
