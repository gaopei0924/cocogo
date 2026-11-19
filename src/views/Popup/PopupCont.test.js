import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendBgMsg, getCurTab } from "../../libs/msg";
import { tryClearCaches } from "../../libs/cache";
import { saveRule } from "../../libs/rules";
import { kissLog } from "../../libs/log";
import { MSG_SAVE_RULE } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_TEXTS = {
  translate_alt: "翻譯",
  text_style_alt: "譯文樣式",
  lang_auto_detect: "自動偵測",
  popup_rule_saved: "已儲存本站規則：{0}",
  popup_rule_save_failed: "本站規則儲存失敗，請稍後再試。",
  popup_blacklist_added: "已加入黑名單：{0}",
  popup_blacklist_removed_one: "已移出黑名單：{0}",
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

  test("confirms that the cache was cleared", async () => {
    const view = await render();

    await act(async () => {
      view.button("clear_cache").click();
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
      view.button("clear_cache").click();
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
