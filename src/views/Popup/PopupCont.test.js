import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendBgMsg, sendTabMsg, getCurTab } from "../../libs/msg";
import { tryClearCaches } from "../../libs/cache";
import { getSiteRuleState, saveRule } from "../../libs/rules";
import { kissLog } from "../../libs/log";
import { reportContextLost } from "../../libs/extContext";
import {
  MSG_SAVE_RULE,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_TOGGLE,
  OPT_TRANS_DEEPL,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_OPENAI,
  THIRD_PARTY_CONSENT_DENIED,
  THIRD_PARTY_CONSENT_GRANTED,
} from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_TEXTS = {
  translate_alt: "翻譯",
  text_style_alt: "譯文樣式",
  lang_auto_detect: "自動偵測",
  popup_rule_saved: "已儲存本站規則：{0}",
  popup_rule_save_failed: "本站規則儲存失敗，請稍後再試。",
  popup_rule_disabled_exists: "{0} 已經有一條停用的規則。",
  popup_blacklist_added: "已加入黑名單：{0}",
  popup_blacklist_removed_one: "已移出黑名單：{0}",
  popup_blacklist_save_failed: "黑名單沒有改成：{0}。",
  key_fallback_service: "Google 翻譯（{name} 尚未設定金鑰）",
  key_missing_service: "{name} 尚未設定金鑰，不會送出翻譯",
  key_missing_fix: "填入金鑰",
  site_auto_translate: "一律翻譯這個網站",
  site_auto_translate_hint: "每次打開 {0} 都會自動翻譯",
  popup_site_auto_on: "之後打開 {0} 都會自動翻譯",
  popup_site_auto_off: "已取消自動翻譯：{0}",
  popup_api_no_key_group: "還沒填金鑰",
  popup_api_no_key_tag: "未填金鑰",
};

jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(),
  sendTabMsg: jest.fn(),
  getCurTab: jest.fn(),
}));

jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
}));

jest.mock("../../hooks/I18n", () => ({
  ...jest.requireActual("../../hooks/I18n"),
  useI18n: () => (key) => MOCK_TEXTS[key] || key,
}));

// 「贊賞支持」只有設定了贊助頁網址才會出現（.env 預設留空），
// 這裡給一個測試網址，才能確認 Popup 用的是共用的 PopupFooter
jest.mock("../../config/brand", () => ({
  ...jest.requireActual("../../config/brand"),
  BRAND_SUPPORT_URL: "https://example.test/support",
}));

const mockUpdateSetting = jest.fn();
let mockContextSetting;

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockContextSetting,
    updateSetting: mockUpdateSetting,
  }),
}));

jest.mock("../../hooks/CustomStyles", () => ({
  useAllTextStyles: () => ({ allTextStyles: [] }),
}));

jest.mock("../../libs/cache", () => ({
  tryClearCaches: jest.fn(() => Promise.resolve(true)),
}));

// rules.js 連帶載入儲存與擴充功能 API，這裡只留 PopupCont 用到的；
// SITE_RULE_KEYS 照抄 rules.js（pickSiteRuleValues 的測試在 libs/rules.test.js）
jest.mock("../../libs/rules", () => ({
  SITE_RULE_KEYS: [
    "apiSlug",
    "fromLang",
    "toLang",
    "textStyle",
    "transOpen",
    "transOnly",
    "transOnlyRevert",
    "autoScan",
    "scanAll",
    "hasRichText",
  ],
  // 與 libs/rules.js 相同的字串（requireActual 會載入 webextension-polyfill，所以寫死）
  SAVE_RULE_DISABLED_ERROR:
    "save rule: a disabled rule with this pattern exists",
  saveRule: jest.fn(),
  getSiteRuleState: jest.fn(),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

// 寫不進儲存時請管理器提示重新整理（真正的 reportContextLost 會先確認擴充功能真的失效了）
jest.mock("../../libs/extContext", () => ({
  ...jest.requireActual("../../libs/extContext"),
  reportContextLost: jest.fn(),
}));

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <PopupCont
        rule={{
          transOpen: "false",
          textStyle: "",
          apiSlug: "",
          fromLang: "auto",
          toLang: "zh-TW",
        }}
        setting={{ transApis: [] }}
        setRule={jest.fn()}
        setSetting={jest.fn()}
        handleOpenSetting={jest.fn()}
        {...props}
      />
    )
  );
  await flush();
  return {
    container,
    button: (text) =>
      [...container.querySelectorAll("button")].find(
        (b) => b.textContent === text
      ),
    query: (selector) => container.querySelector(selector),
    queryAll: (selector) => [...container.querySelectorAll(selector)],
    // 打開某個下拉選單（選單 disablePortal，選項會渲染在 container 裡）
    openSelect: async (name) => {
      const combobox = container
        .querySelector(`input[name="${name}"]`)
        .closest(".MuiInputBase-root")
        .querySelector('[role="combobox"]');
      await act(async () => {
        combobox.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, button: 0 })
        );
      });
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("PopupCont", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockContextSetting = { uiLang: "zh_TW", blacklist: "" };
    tryClearCaches.mockResolvedValue(true);
    sendBgMsg.mockResolvedValue([
      { name: "toggleTranslate", shortcut: "Alt+Q" },
      { name: "toggleStyle", shortcut: "Alt+C" },
    ]);
    getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
    saveRule.mockReset();
    saveRule.mockResolvedValue(undefined);
    getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
  });

  test("labels the main switch with the real shortcut in full-width brackets", async () => {
    const view = await render();

    expect(view.container.textContent).toContain("翻譯（Alt+Q）");
    expect(view.container.textContent).toContain("譯文樣式（Alt+C）");
    view.unmount();
  });

  test("uses the shared footer and never links to the upstream store page", async () => {
    const view = await render();

    expect(view.button("appreciate_support")).not.toBeUndefined();
    expect(view.button("setting")).not.toBeUndefined();
    expect(view.container.innerHTML).not.toMatch(/kiss-translator/i);
    view.unmount();
  });

  test("asks first, and cancel keeps the cache", async () => {
    const view = await render();

    await act(async () => {
      view.button("clear_all_cache").click();
    });
    expect(view.container.textContent).toContain("clear_cache_confirm");
    expect(tryClearCaches).not.toHaveBeenCalled();
    // 預設焦點在取消
    expect(document.activeElement.textContent).toBe("cancel");

    await act(async () => {
      view.button("cancel").click();
    });
    await flush();

    expect(tryClearCaches).not.toHaveBeenCalled();
    expect(view.container.textContent).not.toContain("clear_cache_confirm");
    view.unmount();
  });

  test("confirms that the cache was cleared", async () => {
    const view = await render();

    await act(async () => {
      view.button("clear_all_cache").click();
    });
    await act(async () => {
      view.button("clear_cache_confirm_action").click();
    });
    await flush();

    expect(tryClearCaches).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain("popup_cache_cleared");
    view.unmount();
  });

  test("says so when clearing the cache fails", async () => {
    tryClearCaches.mockResolvedValue(false);
    const view = await render();

    await act(async () => {
      view.button("clear_all_cache").click();
    });
    await act(async () => {
      view.button("clear_cache_confirm_action").click();
    });
    await flush();

    expect(view.container.textContent).toContain("popup_cache_clear_failed");
    expect(view.container.textContent).not.toContain("popup_cache_cleared");
    expect(view.container.querySelector(".MuiAlert-filledError")).not.toBe(
      null
    );
    view.unmount();
  });

  test("adds the selected domain with the same joiner as the default list", async () => {
    mockContextSetting = {
      uiLang: "zh_TW",
      blacklist: "https://translate.google.com\nhttps://www.deepl.com",
    };
    const view = await render();

    act(() => view.button("add_to_blacklist").click());

    const updater = mockUpdateSetting.mock.calls[0][0];
    expect(
      updater({
        blacklist: "https://translate.google.com\nhttps://www.deepl.com",
      })
    ).toEqual({
      blacklist:
        "https://translate.google.com,\nhttps://www.deepl.com,\nexample.com",
    });
    view.unmount();
  });

  test("offers removal only for an exact entry and removes just that entry", async () => {
    mockContextSetting = {
      uiLang: "zh_TW",
      blacklist: "*.example.com\nexample.com",
    };
    const view = await render();

    // 選到的 example.com 本身就在清單裡：可以移出，而且只移出這一筆
    act(() => view.button("remove_from_blacklist").click());
    const updater = mockUpdateSetting.mock.calls[0][0];
    expect(updater({ blacklist: "*.example.com\nexample.com" })).toEqual({
      blacklist: "*.example.com",
    });
    view.unmount();
  });

  test("reports the blacklist addition as a past-tense result with a full-width colon", async () => {
    const view = await render();

    await act(async () => view.button("add_to_blacklist").click());
    await flush();

    expect(view.container.textContent).toContain("已加入黑名單：example.com");
    expect(view.container.textContent).not.toContain("add_to_blacklist: ");
    view.unmount();
  });

  test("reports the blacklist removal as a past-tense result with a full-width colon", async () => {
    mockContextSetting = { uiLang: "zh_TW", blacklist: "example.com" };
    const view = await render();

    await act(async () => view.button("remove_from_blacklist").click());
    await flush();

    expect(view.container.textContent).toContain("已移出黑名單：example.com");
    expect(view.container.textContent).not.toContain("remove_from_blacklist: ");
    view.unmount();
  });

  // 網頁內的面板在 Cocogo 更新後的舊分頁裡：讀寫儲存都失敗，updateSetting 回 false、更新函式沒跑
  test.each([
    ["add_to_blacklist", "", "已加入黑名單：example.com"],
    ["remove_from_blacklist", "example.com", "已移出黑名單：example.com"],
  ])(
    "%s: a failed write shows an error instead of the result and asks for the reload hint",
    async (buttonText, blacklist, successText) => {
      mockContextSetting = { uiLang: "zh_TW", blacklist };
      mockUpdateSetting.mockResolvedValue(false);
      const view = await render();

      await act(async () => view.button(buttonText).click());
      await flush();

      expect(view.container.textContent).not.toContain(successText);
      expect(view.container.textContent).toContain(
        "黑名單沒有改成：example.com。"
      );
      expect(reportContextLost).toHaveBeenCalledWith({ inUse: true });
      view.unmount();
    }
  );

  // 別的分頁剛改好：儲存裡本來就是使用者要的樣子，沒有寫入（false）也算成功
  test.each([
    ["add_to_blacklist", "", "example.com", "已加入黑名單：example.com"],
    ["remove_from_blacklist", "example.com", "", "已移出黑名單：example.com"],
  ])(
    "%s: nothing to write because storage already matches still reports success",
    async (buttonText, shown, stored, successText) => {
      mockContextSetting = { uiLang: "zh_TW", blacklist: shown };
      mockUpdateSetting.mockImplementation(async (updater) => {
        updater({ blacklist: stored });
        return false;
      });
      const view = await render();

      await act(async () => view.button(buttonText).click());
      await flush();

      expect(view.container.textContent).toContain(successText);
      expect(reportContextLost).not.toHaveBeenCalled();
      view.unmount();
    }
  );

  test("shows the saved message only after the rule has really been saved", async () => {
    let finishSave;
    saveRule.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      })
    );
    const view = await render();

    await act(async () => {
      view.button("save_rule").click();
    });
    expect(saveRule).toHaveBeenCalledWith(
      expect.objectContaining({ pattern: "example.com" })
    );
    // 還沒存好就不能說存好了
    expect(view.container.textContent).not.toContain("已儲存本站規則");

    await act(async () => {
      finishSave();
    });
    await flush();

    expect(view.container.textContent).toContain("已儲存本站規則：example.com");
    expect(view.query(".MuiAlert-filledSuccess")).not.toBe(null);
    view.unmount();
  });

  test("says so when saving the rule fails instead of claiming success", async () => {
    saveRule.mockRejectedValue(new Error("storage quota"));
    const view = await render();

    await act(async () => {
      view.button("save_rule").click();
    });
    await flush();

    expect(view.container.textContent).toContain(
      "本站規則儲存失敗，請稍後再試。"
    );
    expect(view.container.textContent).not.toContain("已儲存本站規則");
    expect(view.query(".MuiAlert-filledError")).not.toBe(null);
    // 錯誤細節仍然留在記錄裡，方便查原因
    expect(kissLog).toHaveBeenCalledWith("save rule", expect.any(Error));
    view.unmount();
  });

  test("a disabled rule for this site is named instead of a generic failure", async () => {
    saveRule.mockRejectedValue(
      new Error("save rule: a disabled rule with this pattern exists")
    );
    const view = await render();

    await act(async () => {
      view.button("save_rule").click();
    });
    await flush();

    expect(view.container.textContent).toContain(
      "example.com 已經有一條停用的規則。"
    );
    expect(view.container.textContent).not.toContain("本站規則儲存失敗");
    expect(view.query(".MuiAlert-filledError")).not.toBe(null);
    view.unmount();
  });

  test("in the in-page panel, waits for the background to save before reporting", async () => {
    sendBgMsg.mockImplementation(async (action) => {
      if (action === MSG_SAVE_RULE) {
        throw new Error("background failed");
      }
      return [];
    });
    const view = await render({ isContent: true });

    await act(async () => {
      view.button("save_rule").click();
    });
    await flush();

    expect(sendBgMsg).toHaveBeenCalledWith(
      MSG_SAVE_RULE,
      expect.objectContaining({ pattern: expect.any(String) })
    );
    expect(saveRule).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain(
      "本站規則儲存失敗，請稍後再試。"
    );
    expect(view.container.textContent).not.toContain("已儲存本站規則");
    view.unmount();
  });

  test("shows the localized auto-detect label in the source-language list", async () => {
    const view = await render();

    await view.openSelect("fromLang");
    const options = view.queryAll('[role="option"]');
    const auto = options.find((o) => o.dataset.value === "auto");

    expect(auto.textContent).toBe("自動偵測");
    expect(options.filter((o) => o.textContent.includes("AutoDetect"))).toEqual(
      []
    );
    view.unmount();
  });

  // file:// 頁面的網域選項是解碼後的本機路徑，可能含有 $&、$$ 這類 String.replace 的替換樣式
  const DOLLAR_PATH = "/Users/me/Books/a$&b$$c.txt";
  test.each([
    ["save_rule", "", `已儲存本站規則：${DOLLAR_PATH}`],
    ["add_to_blacklist", "", `已加入黑名單：${DOLLAR_PATH}`],
    ["remove_from_blacklist", DOLLAR_PATH, `已移出黑名單：${DOLLAR_PATH}`],
  ])(
    "the %s result shows a path containing $ exactly as it is",
    async (buttonText, blacklist, expected) => {
      mockContextSetting = { uiLang: "zh_TW", blacklist };
      getCurTab.mockResolvedValue({
        id: 1,
        url: "file:///Users/me/Books/a%24%26b%24%24c.txt",
      });
      const view = await render();

      await act(async () => {
        view.button(buttonText).click();
      });
      await flush();

      expect(view.container.textContent).toContain(expected);
      view.unmount();
    }
  );

  test.each([
    ["autoScan", "autoscan_hint"],
    ["scanAll", "scan_all_nodes_hint"],
    ["hasRichText", "richtext_hint"],
    ["isPlainText", "plain_text_hint"],
  ])(
    "the %s switch input is described by its hint for screen readers",
    async (name, hintKey) => {
      const view = await render();

      const input = view.query(`input[name="${name}"]`);
      const describedBy = input.getAttribute("aria-describedby");
      expect(describedBy).toEqual(expect.any(String));
      const hint = view.query(`[id="${describedBy}"]`);

      expect(hint.textContent).toBe(hintKey);
      view.unmount();
    }
  );

  test("hovering a switch shows its hint inside the panel, not on the host page", async () => {
    const view = await render();
    const label = view.query('input[name="autoScan"]').closest("label");

    await act(async () => {
      label.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      // MUI Tooltip 預設延遲 100ms 才打開
      await new Promise((resolve) => setTimeout(resolve, 150));
    });

    const tooltip = view.query('[role="tooltip"]');
    expect(tooltip.textContent).toBe("autoscan_hint");
    // 開關原本的名稱不能被說明蓋掉（Tooltip 預設會在子元素加 aria-label）
    expect(label.hasAttribute("aria-label")).toBe(false);
    view.unmount();
  });

  test("each hint id is unique so the four switches are not mixed up", async () => {
    const view = await render();

    const ids = ["autoScan", "scanAll", "hasRichText", "isPlainText"].map(
      (name) =>
        view.query(`input[name="${name}"]`).getAttribute("aria-describedby")
    );

    expect(new Set(ids).size).toBe(4);
    view.unmount();
  });

  test("does not claim removal when only a broader pattern matches", async () => {
    mockContextSetting = { uiLang: "zh_TW", blacklist: "*example*" };
    const view = await render();

    // example.com 不是清單裡的項目，按鈕應該是「加入」而不是假裝能移出
    expect(view.button("remove_from_blacklist")).toBeUndefined();
    expect(view.button("add_to_blacklist")).not.toBeUndefined();
    view.unmount();
  });
});

// 選用的服務還沒填金鑰：「翻譯服務」下面整列標出實際的處理（整頁與懸停翻譯都用這個服務）
describe("PopupCont service without an API key", () => {
  const openai = (update = {}) => ({
    apiSlug: "openai",
    apiName: "OpenAI",
    apiType: OPT_TRANS_OPENAI,
    key: "",
    url: "",
    ...update,
  });

  const renderWith = (setting, props = {}) =>
    render({
      rule: {
        transOpen: "false",
        textStyle: "",
        apiSlug: "openai",
        fromLang: "auto",
        toLang: "zh-TW",
      },
      setting,
      ...props,
    });

  const serviceField = (view) =>
    view.query('input[name="apiSlug"]').closest(".MuiInputBase-root");

  beforeEach(() => {
    jest.clearAllMocks();
    mockContextSetting = { uiLang: "zh_TW", blacklist: "" };
    sendBgMsg.mockResolvedValue([]);
    getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
  });

  test("says Google translates instead once third-party services are allowed", async () => {
    const view = await renderWith({
      transApis: [openai()],
      thirdPartyConsent: THIRD_PARTY_CONSENT_GRANTED,
    });

    const note = [...view.queryAll(".MuiTypography-caption")].find(
      (node) => node.textContent === "Google 翻譯（OpenAI 尚未設定金鑰）"
    );
    expect(note).toBeTruthy();
    const combobox = serviceField(view).querySelector('[role="combobox"]');
    expect(combobox.getAttribute("aria-describedby")).toBe(note.id);
    expect(serviceField(view).classList.contains("Mui-error")).toBe(false);
    view.unmount();
  });

  test.each([
    ["before the user has decided", { thirdPartyConsent: "unset" }],
    [
      "after the user declined",
      { thirdPartyConsent: THIRD_PARTY_CONSENT_DENIED },
    ],
    [
      "with the Google switch off",
      {
        thirdPartyConsent: THIRD_PARTY_CONSENT_GRANTED,
        fallbackOnMissingKey: false,
      },
    ],
  ])("warns that nothing is sent %s", async (_, update) => {
    const view = await renderWith({ transApis: [openai()], ...update });

    expect(view.container.textContent).toContain(
      "OpenAI 尚未設定金鑰，不會送出翻譯"
    );
    expect(view.container.textContent).not.toContain("Google 翻譯（");
    expect(serviceField(view).classList.contains("Mui-error")).toBe(true);
    view.unmount();
  });

  // 服務不在清單時沒有金鑰提示，但選單會指到「已刪除或不存在的服務」的說明
  // （見 PopupCont.staleService.test.js），所以那一列的 aria-describedby 是有的
  test.each([
    [
      "the service has a key",
      { transApis: [openai({ key: "sk-test" })] },
      false,
    ],
    ["the rule's service is not in the list", { transApis: [] }, true],
  ])("shows nothing extra when %s", async (_, setting, hasStaleNote) => {
    const view = await renderWith({
      thirdPartyConsent: THIRD_PARTY_CONSENT_GRANTED,
      ...setting,
    });

    expect(view.container.textContent).not.toContain("尚未設定金鑰");
    const combobox = serviceField(view).querySelector('[role="combobox"]');
    expect(combobox.hasAttribute("aria-describedby")).toBe(hasStaleNote);
    view.unmount();
  });

  // 提示旁的「填入金鑰」直接打開設定頁的 API 設定（Popup 與網頁內面板各自傳入怎麼打開）
  test("offers a button that opens the API settings", async () => {
    const handleOpenApiSetting = jest.fn();
    const view = await renderWith(
      { transApis: [openai()], thirdPartyConsent: "unset" },
      { handleOpenApiSetting }
    );

    const button = view.button("填入金鑰");
    expect(button).toBeTruthy();
    act(() => button.click());
    expect(handleOpenApiSetting).toHaveBeenCalledTimes(1);
    // 帶上缺金鑰的服務，設定頁才會直接選好它，不用在清單裡找
    expect(handleOpenApiSetting).toHaveBeenCalledWith(openai().apiSlug);
    view.unmount();
  });

  test("shows no button when no handler is given", async () => {
    const view = await renderWith({
      transApis: [openai()],
      thirdPartyConsent: "unset",
    });

    expect(view.button("填入金鑰")).toBeUndefined();
    view.unmount();
  });
});

// 面板只有 360px 寬：選好的語言只顯示名稱前半段，下拉清單裡仍是完整名稱
describe("PopupCont language selects", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockContextSetting = { uiLang: "zh_TW", blacklist: "" };
    sendBgMsg.mockResolvedValue([]);
    getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
  });

  test("the chosen target language shows only its short name", async () => {
    const view = await render();
    const shown = view
      .query('input[name="toLang"]')
      .closest(".MuiInputBase-root")
      .querySelector('[role="combobox"]').textContent;

    expect(shown).toBe("繁體中文");

    await view.openSelect("toLang");
    expect(
      view
        .queryAll('[role="option"]')
        .some(
          (option) => option.textContent === "繁體中文 - Traditional Chinese"
        )
    ).toBe(true);
    view.unmount();
  });
});

// 「儲存本站規則」只送面板改得到的欄位；網址與沿用值由 saveRule（網頁面板是背景頁）自己算
describe("PopupCont save rule payload", () => {
  const FULL_RULE = {
    transOpen: "true",
    apiSlug: "openai",
    fromLang: "auto",
    toLang: "zh-TW",
    textStyle: "reading",
    transOnly: "true",
    autoScan: "false",
    scanAll: "false",
    hasRichText: "true",
    isPlainText: true,
    // 分頁裡合併好的規則還帶著這些，不能存進個人規則
    selector: "p, li",
    ignoreSelector: "pre, #root",
    injectCss: "body { color: red }",
    terms: "a=b",
    pattern: "https://readnow.kobo.com/",
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockContextSetting = { uiLang: "zh_TW", blacklist: "" };
    sendBgMsg.mockResolvedValue([]);
    getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
    saveRule.mockResolvedValue({ pattern: "example.com", removed: false });
    getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
  });

  test("the Popup sends the page url and only the fields the panel can change", async () => {
    const view = await render({ rule: FULL_RULE });

    await act(async () => {
      view.button("save_rule").click();
    });
    await flush();

    expect(saveRule).toHaveBeenCalledTimes(1);
    const [args] = saveRule.mock.calls[0];
    expect(args).toEqual({
      href: "https://example.com/a",
      pattern: "example.com",
      inPlace: false,
      values: {
        transOpen: "true",
        apiSlug: "openai",
        fromLang: "auto",
        toLang: "zh-TW",
        textStyle: "reading",
        transOnly: "true",
        autoScan: "false",
        scanAll: "false",
        hasRichText: "true",
      },
    });
    view.unmount();
  });

  test("the in-page panel lets the background read the page url itself", async () => {
    const view = await render({ rule: FULL_RULE, isContent: true });
    sendBgMsg.mockClear();

    await act(async () => {
      view.button("save_rule").click();
    });
    await flush();

    const call = sendBgMsg.mock.calls.find(
      ([action]) => action === MSG_SAVE_RULE
    );
    expect(call[1]).not.toHaveProperty("href");
    expect(call[1].values).not.toHaveProperty("selector");
    expect(call[1].values).not.toHaveProperty("injectCss");
    expect(call[1].values).not.toHaveProperty("isPlainText");
    expect(call[1].inPlace).toBe(false);
    expect(saveRule).not.toHaveBeenCalled();
    view.unmount();
  });
});

// 「一律翻譯這個網站」：開關顯示儲存裡的狀態，只改 transOpen，打開時順便開始翻譯這一頁
describe("PopupCont always translate this site", () => {
  const siteAutoInput = (view) => view.query('input[name="siteAuto"]');

  const renderSiteAuto = async (props = {}) => {
    const view = await render(props);
    await flush();
    return view;
  };

  const toggleSiteAuto = async (view) => {
    await act(async () => {
      siteAutoInput(view).click();
    });
    await flush();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockContextSetting = { uiLang: "zh_TW", blacklist: "" };
    sendBgMsg.mockResolvedValue([]);
    getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
    saveRule.mockResolvedValue({ pattern: "example.com", removed: false });
    getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
  });

  test("shows the stored state and names the rule it would change", async () => {
    getSiteRuleState.mockResolvedValue({
      transOpen: true,
      pattern: "*.example.com",
    });
    const view = await renderSiteAuto();

    expect(getSiteRuleState).toHaveBeenCalledWith("https://example.com/a");
    const input = siteAutoInput(view);
    expect(input.checked).toBe(true);
    expect(input.disabled).toBe(false);
    expect(input.closest("label").textContent).toBe("一律翻譯這個網站");
    const hint = view.query(`[id="${input.getAttribute("aria-describedby")}"]`);
    expect(hint.textContent).toBe("每次打開 *.example.com 都會自動翻譯");
    // 上面的「翻譯」開關（第一個開關）仍然只看這個分頁現在有沒有在翻譯
    const [mainSwitch] = view.queryAll('input[type="checkbox"]');
    expect(mainSwitch).not.toBe(input);
    expect(mainSwitch.checked).toBe(false);
    view.unmount();
  });

  test("turning it on saves only transOpen and starts translating this page", async () => {
    const setRule = jest.fn();
    const view = await renderSiteAuto({ setRule });
    getSiteRuleState.mockResolvedValue({
      transOpen: true,
      pattern: "example.com",
    });

    await toggleSiteAuto(view);

    expect(saveRule).toHaveBeenCalledWith({
      href: "https://example.com/a",
      pattern: "example.com",
      values: { transOpen: "true" },
      inPlace: true,
    });
    expect(sendTabMsg).toHaveBeenCalledTimes(1);
    expect(sendTabMsg).toHaveBeenCalledWith(MSG_TRANS_TOGGLE);
    expect(setRule).toHaveBeenCalled();
    expect(siteAutoInput(view).checked).toBe(true);
    expect(view.container.textContent).toContain(
      "之後打開 example.com 都會自動翻譯"
    );
    view.unmount();
  });

  test("does not flip translation off when the page is already translating", async () => {
    const view = await renderSiteAuto({
      rule: {
        transOpen: "true",
        textStyle: "",
        apiSlug: "",
        fromLang: "auto",
        toLang: "zh-TW",
      },
    });

    await toggleSiteAuto(view);

    expect(saveRule).toHaveBeenCalledTimes(1);
    expect(sendTabMsg).not.toHaveBeenCalledWith(MSG_TRANS_TOGGLE);
    view.unmount();
  });

  test("turning it off saves false and leaves the current page alone", async () => {
    getSiteRuleState.mockResolvedValue({
      transOpen: true,
      pattern: "*.example.com",
    });
    saveRule.mockResolvedValue({ pattern: "*.example.com", removed: false });
    const view = await renderSiteAuto();
    getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });

    await toggleSiteAuto(view);

    expect(saveRule).toHaveBeenCalledWith(
      expect.objectContaining({ values: { transOpen: "false" }, inPlace: true })
    );
    expect(sendTabMsg).not.toHaveBeenCalled();
    expect(siteAutoInput(view).checked).toBe(false);
    expect(view.container.textContent).toContain(
      "已取消自動翻譯：*.example.com"
    );
    view.unmount();
  });

  test("the in-page panel saves through the background and starts translating itself", async () => {
    const processActions = jest.fn();
    const view = await renderSiteAuto({ isContent: true, processActions });
    sendBgMsg.mockClear();
    sendBgMsg.mockImplementation(async (action) =>
      action === MSG_SAVE_RULE ? { pattern: "localhost", removed: false } : []
    );

    await toggleSiteAuto(view);

    expect(sendBgMsg).toHaveBeenCalledWith(MSG_SAVE_RULE, {
      pattern: "localhost",
      values: { transOpen: "true" },
      inPlace: true,
    });
    expect(saveRule).not.toHaveBeenCalled();
    expect(processActions).toHaveBeenCalledWith({ action: MSG_TRANS_TOGGLE });
    view.unmount();
  });

  test("a failed save says so and does not start translating", async () => {
    saveRule.mockRejectedValue(new Error("storage quota"));
    const view = await renderSiteAuto();

    await toggleSiteAuto(view);

    expect(view.container.textContent).toContain(
      "本站規則儲存失敗，請稍後再試。"
    );
    expect(sendTabMsg).not.toHaveBeenCalled();
    expect(siteAutoInput(view).checked).toBe(false);
    expect(kissLog).toHaveBeenCalledWith(
      "save site auto translate",
      expect.any(Error)
    );
    view.unmount();
  });

  test("in the in-page panel, a disabled rule reported by the background is named and nothing starts", async () => {
    const processActions = jest.fn();
    sendBgMsg.mockImplementation(async (action) => {
      if (action === MSG_SAVE_RULE) {
        throw new Error("save rule: a disabled rule with this pattern exists");
      }
      return [];
    });
    const view = await renderSiteAuto({ isContent: true, processActions });

    await toggleSiteAuto(view);

    // 網頁面板用的是頁面自己的網址（測試環境是 localhost）
    expect(view.container.textContent).toContain(
      "localhost 已經有一條停用的規則。"
    );
    expect(processActions).not.toHaveBeenCalled();
    expect(siteAutoInput(view).checked).toBe(false);
    view.unmount();
  });

  test("stays disabled until the stored state is known", async () => {
    getSiteRuleState.mockReturnValue(new Promise(() => {}));
    const view = await renderSiteAuto();

    expect(siteAutoInput(view).disabled).toBe(true);
    view.unmount();
  });

  test("is disabled on a page that has no site to save", async () => {
    getCurTab.mockResolvedValue({ id: 1, url: "chrome://newtab/" });
    const view = await renderSiteAuto();

    expect(siteAutoInput(view).disabled).toBe(true);
    expect(getSiteRuleState).not.toHaveBeenCalled();
    view.unmount();
  });

  test("a failed read leaves the switch usable and off", async () => {
    getSiteRuleState.mockRejectedValue(new Error("storage broken"));
    const view = await renderSiteAuto();

    expect(siteAutoInput(view).checked).toBe(false);
    expect(siteAutoInput(view).disabled).toBe(false);
    expect(kissLog).toHaveBeenCalledWith("read site rule", expect.any(Error));
    view.unmount();
  });
});

// 翻譯服務選單：可以直接用的排前面，還沒填金鑰的排在小標題下面並標出來
describe("PopupCont service menu", () => {
  const api = (apiSlug, apiName, apiType, update = {}) => ({
    apiSlug,
    apiName,
    apiType,
    key: "",
    url: "",
    ...update,
  });
  const TRANS_APIS = [
    api("openai", "OpenAI", OPT_TRANS_OPENAI, { sortOrder: 0 }),
    api("google2", "Google", OPT_TRANS_GOOGLE_2, { sortOrder: 1 }),
    api("deepl", "DeepL", OPT_TRANS_DEEPL, { key: "k", sortOrder: 2 }),
    // 改過網址（自架或代理）就不算缺金鑰，與翻譯時的判斷相同
    api("proxy", "Proxy GPT", OPT_TRANS_OPENAI, {
      url: "https://proxy.example/v1/chat/completions",
      sortOrder: 3,
    }),
    api("openai2", "OpenAI 2", OPT_TRANS_OPENAI, { sortOrder: 4 }),
    api("off", "Disabled", OPT_TRANS_GOOGLE_2, { isDisabled: true }),
  ];

  const renderMenu = (transApis = TRANS_APIS) =>
    render({
      rule: {
        transOpen: "false",
        textStyle: "",
        apiSlug: "openai",
        fromLang: "auto",
        toLang: "zh-TW",
      },
      setting: { transApis, thirdPartyConsent: THIRD_PARTY_CONSENT_GRANTED },
    });

  const shownValue = (view) =>
    view
      .query('input[name="apiSlug"]')
      .closest(".MuiInputBase-root")
      .querySelector('[role="combobox"]').textContent;

  beforeEach(() => {
    jest.clearAllMocks();
    mockContextSetting = { uiLang: "zh_TW", blacklist: "" };
    sendBgMsg.mockResolvedValue([]);
    getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
    getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
  });

  test("lists ready services first and marks the ones without a key", async () => {
    const view = await renderMenu();
    await view.openSelect("apiSlug");

    const listbox = view.query('[role="listbox"]');
    const rows = [...listbox.children].map((li) => [
      li.getAttribute("role"),
      li.textContent,
    ]);
    expect(rows).toEqual([
      ["option", "Google"],
      ["option", "DeepL"],
      ["option", "Proxy GPT"],
      ["presentation", "還沒填金鑰"],
      ["option", "OpenAI 未填金鑰"],
      ["option", "OpenAI 2 未填金鑰"],
    ]);
    view.unmount();
  });

  test("the closed field still shows just the service name", async () => {
    const view = await renderMenu();

    expect(shownValue(view)).toBe("OpenAI");
    view.unmount();
  });

  test("the group header is not an option and clicking it changes nothing", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const view = await renderMenu();
    await view.openSelect("apiSlug");
    const header = [...view.queryAll('[role="listbox"] > li')].find(
      (li) => li.textContent === "還沒填金鑰"
    );

    expect(header.hasAttribute("aria-selected")).toBe(false);
    expect(header.hasAttribute("tabindex")).toBe(false);
    expect(header.hasAttribute("selected")).toBe(false);
    await act(async () => {
      header.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(sendTabMsg).not.toHaveBeenCalled();
    expect(view.query('[role="listbox"]')).not.toBe(null);
    // 小標題沒有被塞進 selected 之類的屬性（React 會對寫到 DOM 的非字串屬性報錯）
    expect(
      errorSpy.mock.calls.filter(([msg]) => String(msg).includes("non-boolean"))
    ).toEqual([]);
    errorSpy.mockRestore();
    view.unmount();
  });

  test("a service without a key can still be chosen", async () => {
    const view = await renderMenu();
    await view.openSelect("apiSlug");

    await act(async () => {
      view
        .query('[role="option"][data-value="openai2"]')
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(sendTabMsg).toHaveBeenCalledWith(MSG_TRANS_PUTRULE, {
      apiSlug: "openai2",
    });
    view.unmount();
  });

  test("no header when every service lacks a key", async () => {
    const view = await renderMenu([
      api("openai", "OpenAI", OPT_TRANS_OPENAI),
      api("openai2", "OpenAI 2", OPT_TRANS_OPENAI),
    ]);
    await view.openSelect("apiSlug");

    expect(view.container.textContent).not.toContain("還沒填金鑰");
    expect(view.queryAll('[role="option"]')).toHaveLength(2);
    view.unmount();
  });
});
