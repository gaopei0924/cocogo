import { I18N, UI_LANGS } from "../../config";
import { isLinkableFocusId } from "../../libs/optionsLink";
import { NAV_GROUPS } from "./Navigator";
import {
  SETTING_ENTRIES,
  findSettingEntry,
  settingPath,
  staysOnPage,
} from "./settingsIndex";

// 頁名與圖示取自側欄（Navigator.js），它用的 hook 會載入只能在擴充功能裡跑的程式
jest.mock("../../hooks/I18n", () => ({ useI18n: () => (key) => key }));

const UI_LANG_CODES = UI_LANGS.map(([code]) => code);
const entry = (id) => SETTING_ENTRIES.find((item) => item.id === id);

describe("索引本身", () => {
  test("沒有重複的項目", () => {
    const allIds = SETTING_ENTRIES.map(({ id }) => id);
    expect(allIds.filter((id, i) => allIds.indexOf(id) !== i)).toEqual([]);
    expect(allIds.length).toBeGreaterThanOrEqual(70);
  });

  test("側欄的每一頁都有一筆，沒有多出不存在的頁", () => {
    const pages = NAV_GROUPS.flatMap(({ items }) =>
      items.map(({ url }) => url)
    );
    const indexed = SETTING_ENTRIES.filter(({ name }) => !name).map(
      ({ path }) => path
    );
    expect([...indexed].sort()).toEqual([...pages].sort());
  });

  test.each(SETTING_ENTRIES.map((item) => [item.id, item]))(
    "%s 的標籤、位置與同義詞五種語言都有",
    (id, { label, placeLabel, words }) => {
      for (const key of [label, placeLabel, ...words]) {
        for (const lang of UI_LANG_CODES) {
          expect([key, lang, Boolean(I18N[key]?.[lang]?.trim())]).toEqual([
            key,
            lang,
            true,
          ]);
        }
      }
    }
  );

  test("欄位代號都能放進網址，控制它的那一格也在同一頁", () => {
    for (const { id, name, path, parents = [] } of SETTING_ENTRIES) {
      if (name) {
        expect([id, isLinkableFocusId(name)]).toEqual([id, true]);
      }
      // apiList 是「API 設定」的服務清單，不是一格設定，搜尋不會列出來
      for (const parent of parents.filter((each) => each !== "apiList")) {
        expect([id, findSettingEntry(path, parent)?.name]).toEqual([
          id,
          parent,
        ]);
      }
    }
    expect(entry("/subtitle:segPromptSlug").parents).toEqual(["segSlug"]);
  });

  test("每一組同義詞都有接上，沒有留下用不到的文字", () => {
    const used = new Set(SETTING_ENTRIES.flatMap(({ words }) => words));
    const defined = Object.keys(I18N).filter((key) =>
      key.startsWith("search_words_")
    );
    expect(defined.length).toBeGreaterThan(0);
    expect(defined.filter((key) => !used.has(key))).toEqual([]);
  });
});

describe("連結", () => {
  test("欄位帶 ?focus=，頁面本身不帶，翻譯服務帶 ?api=", () => {
    expect(settingPath(entry("/tranbox:aiDictApiSlug"))).toBe(
      "/tranbox?focus=aiDictApiSlug"
    );
    expect(settingPath(entry("/subtitle"))).toBe("/subtitle");
    expect(settingPath({ path: "/apis", apiSlug: "OpenAI" })).toBe(
      "/apis?api=OpenAI"
    );
  });

  // SettingsSearch.js 的 to 用的就是這個（見 src/dependencySecurity.test.js 的 REVIEWED_ROUTER_LINK_TARGETS）
  test("不管哪一筆都是設定頁裡的路徑，服務代號夾帶別的字也不會變成別的網址", () => {
    for (const item of SETTING_ENTRIES.filter(({ everyPage }) => !everyPage)) {
      expect(settingPath(item)).toMatch(/^\/[a-z]*(\?focus=[A-Za-z0-9_-]+)?$/);
    }
    for (const apiSlug of ["\\\\evil.com", "//evil.com", "a/../b", "a&b=c"]) {
      expect(settingPath({ path: "/apis", apiSlug })).toBe("/apis");
    }
  });

  test("頁首的按鈕、人已經在 API 設定時那一頁的欄位，留在原地標出來", () => {
    expect(staysOnPage(entry("*:darkMode"), "/rules")).toBe(true);
    expect(staysOnPage(entry("/apis:key"), "/apis")).toBe(true);
    expect(staysOnPage(entry("/apis:key"), "/")).toBe(false);
    expect(staysOnPage(entry("/apis"), "/apis")).toBe(false);
    expect(staysOnPage(entry("/tranbox:textSize"), "/tranbox")).toBe(false);
  });
});

describe("網址要求標出的欄位", () => {
  test("索引裡有、而且就在那一頁才算", () => {
    expect(findSettingEntry("/tranbox", "aiDictApiSlug").label).toBe(
      "ai_dict_api"
    );
    // 同名的欄位各自屬於自己那一頁
    expect(findSettingEntry("/rules", "transOpen").label).toBe(
      "translate_switch"
    );
    expect(findSettingEntry("/input", "transOpen").label).toBe(
      "use_input_box_translation"
    );
  });

  test("頁首的按鈕在哪一頁都算", () => {
    expect(findSettingEntry("/rules", "darkMode").everyPage).toBe(true);
    expect(findSettingEntry("/about", "darkMode").everyPage).toBe(true);
  });

  test.each([
    ["/subtitle", "aiDictApiSlug"],
    ["/tranbox", "nothing"],
    ["/tranbox", "constructor"],
    ["/tranbox", ""],
    ["/tranbox", undefined],
    ["/gone", "uiLang"],
  ])("%s 的 %s 不算", (path, name) => {
    expect(findSettingEntry(path, name)).toBe(null);
  });
});
