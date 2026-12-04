import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendBgMsg, getCurTab } from "../../libs/msg";
import { tryClearCaches } from "../../libs/cache";
import { saveRule } from "../../libs/rules";
import { kissLog } from "../../libs/log";
import {
  MSG_SAVE_RULE,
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
  popup_blacklist_added: "已加入黑名單：{0}",
  popup_blacklist_removed_one: "已移出黑名單：{0}",
  key_fallback_service: "Google 翻譯（{name} 尚未設定金鑰）",
  key_missing_service: "{name} 尚未設定金鑰，不會送出翻譯",
  key_missing_fix: "填入金鑰",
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

jest.mock("../../libs/rules", () => ({
  saveRule: jest.fn(),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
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

    act(() => view.button("add_to_blacklist").click());

    expect(view.container.textContent).toContain("已加入黑名單：example.com");
    expect(view.container.textContent).not.toContain("add_to_blacklist: ");
    view.unmount();
  });

  test("reports the blacklist removal as a past-tense result with a full-width colon", async () => {
    mockContextSetting = { uiLang: "zh_TW", blacklist: "example.com" };
    const view = await render();

    act(() => view.button("remove_from_blacklist").click());

    expect(view.container.textContent).toContain("已移出黑名單：example.com");
    expect(view.container.textContent).not.toContain("remove_from_blacklist: ");
    view.unmount();
  });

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

  test.each([
    ["the service has a key", { transApis: [openai({ key: "sk-test" })] }],
    ["the rule's service is not in the list", { transApis: [] }],
  ])("shows nothing extra when %s", async (_, setting) => {
    const view = await renderWith({
      thirdPartyConsent: THIRD_PARTY_CONSENT_GRANTED,
      ...setting,
    });

    expect(view.container.textContent).not.toContain("尚未設定金鑰");
    const combobox = serviceField(view).querySelector('[role="combobox"]');
    expect(combobox.hasAttribute("aria-describedby")).toBe(false);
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
