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
  popup_rule_saved: "已記住這個網站的設定：{0}",
  popup_rule_save_failed: "這個網站的設定沒有存起來，請稍後再試。",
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

// 「更多選項」展開還是收起存在儲存裡（libs/storage.js 會連帶載入擴充功能 API）。
// 這裡要看的東西多半在裡面，當成使用者上次留著展開；收起時的樣子見 PopupCont.moreOptions.test.js
jest.mock("../../libs/storage", () => ({
  getPanelState: async () => ({ moreOptions: true }),
  putPanelState: async () => {},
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
    // 「套用到哪個網站」：面板上最後一個下拉選單
    pickSite: async (site) => {
      const combobox = [...container.querySelectorAll('[role="combobox"]')].at(
        -1
      );
      await act(async () => {
        combobox.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, button: 0 })
        );
      });
      await act(async () => {
        container
          .querySelector(`[role="option"][data-value="${site}"]`)
          .click();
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
    expect(view.container.textContent).not.toContain("已記住這個網站的設定");

    await act(async () => {
      finishSave();
    });
    await flush();

    expect(view.container.textContent).toContain(
      "已記住這個網站的設定：example.com"
    );
    expect(view.query(".MuiAlert-filledSuccess")).not.toBe(null);
    view.unmount();
  });

  // 版面實際怎麼排由 e2e 第 24 組驗；這裡守住「以頁尾為準、往上長、整條寬」這幾個設定
  test.each([
    ["網頁上的面板", true],
    ["工具列面板", false],
  ])("%s：操作後的提示放在「設定」正上方", async (_name, isContent) => {
    sendBgMsg.mockResolvedValue([]);
    saveRule.mockResolvedValue(undefined);
    const view = await render({ isContent });
    await act(async () => view.button("save_rule").click());
    await flush();

    const snackbar = view.query(".MuiSnackbar-root");
    expect(snackbar.textContent).toContain("已記住這個網站的設定");
    // 行內樣式才蓋得掉 MUI 在寬畫面上置中的 @media 規則
    expect(snackbar.style.position).toBe("absolute");
    expect(snackbar.style.bottom).toBe("calc(100% + 8px)");
    expect(snackbar.style.left).toBe("8px");
    expect(snackbar.style.right).toBe("8px");
    expect(snackbar.style.transform).toBe("none");
    // 提示還沒消失就打開下拉選單：選單（MUI 的 modal 是 1300）在上面，選項不會被蓋住
    expect(Number(snackbar.style.zIndex)).toBeLessThan(1300);

    const footer = snackbar.parentElement;
    expect(getComputedStyle(footer).position).toBe("relative");
    expect(footer.contains(view.button("setting"))).toBe(true);
    expect(footer.contains(view.query('input[name="transOnly"]'))).toBe(false);
    view.unmount();
  });

  // 提示往上長，越長越靠近「隱藏原文」：太長的網域（或本機檔案的路徑）只留頭尾
  test("提示裡太長的網域只留頭尾，存進去的還是完整的", async () => {
    const LONG = "a-really-long-subdomain.some-company-name.example.com";
    getCurTab.mockResolvedValue({ id: 1, url: `https://${LONG}/a` });
    const view = await render();
    await act(async () => view.button("save_rule").click());
    await flush();

    const message = view.query(".MuiSnackbar-root").textContent;
    expect(message).toMatch(
      /^已記住這個網站的設定：a-really-long-s\.\.\..*example\.com$/
    );
    expect(message).not.toContain(LONG);
    expect(saveRule).toHaveBeenCalledWith(
      expect.objectContaining({ pattern: LONG })
    );
    view.unmount();
  });

  test.each([
    ["一般的提示 3 秒後收起來", null, 3000],
    ["錯誤要讀完、照著做，留 10 秒", new Error("storage quota"), 10000],
  ])("%s", async (_name, error, duration) => {
    jest.useFakeTimers();
    try {
      if (error) saveRule.mockRejectedValue(error);
      const view = await render();
      await act(async () => view.button("save_rule").click());
      await flush();

      const message = () => view.query(".MuiSnackbar-root");
      expect(message().textContent).not.toBe("");
      act(() => jest.advanceTimersByTime(duration - 100));
      expect(message()).not.toBeNull();
      act(() => jest.advanceTimersByTime(200));
      act(() => jest.advanceTimersByTime(1000)); // 收起來的動畫也跑完
      expect(message()).toBeNull();
      view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  describe("前一則提示還在的時候", () => {
    // 網頁上的面板把點擊攔在面板裡（Action/Draggable.js），MUI 掛在 document 上的監聽收不到
    const keepInside = (e) => e.stopPropagation();
    const advance = (ms) => act(() => jest.advanceTimersByTime(ms));
    const message = (view) => view.query(".MuiSnackbar-root");

    beforeEach(() => {
      jest.useFakeTimers();
      document.body.addEventListener("click", keepInside);
    });
    afterEach(() => {
      document.body.removeEventListener("click", keepInside);
      jest.useRealTimers();
    });

    const renderPanel = (
      processActions = jest.fn(() => ({ retranslated: 1 }))
    ) =>
      render({
        rule: { transOpen: "true", textStyle: "", apiSlug: "", toLang: "ja" },
        processActions,
        isContent: true,
      });
    const press = async (view, name) => {
      await act(async () => view.button(name).click());
      await flush();
    };

    // 提示蓋在「更多選項」上面，錯誤還會留 10 秒。收的時機不能太早：
    // 點擊才進行到一半就重畫，開關會被還原成原來的樣子，按了沒有反應
    test("按面板上別的開關：照樣切換，提示也收起來", async () => {
      const processActions = jest.fn();
      const view = await renderPanel(processActions);
      sendBgMsg.mockRejectedValue(new Error("storage quota"));
      await press(view, "save_rule");
      expect(view.query(".MuiAlert-filledError")).not.toBeNull();

      await act(async () => view.query('input[name="transOnly"]').click());
      expect(processActions).toHaveBeenCalledWith({
        action: MSG_TRANS_PUTRULE,
        args: { transOnly: "true" },
      });
      advance(1000); // 收起來的動畫
      expect(message(view)).toBeNull();
      view.unmount();
    });

    // 以前第二則會照第一則剩下的時間收掉，只閃一下
    test.each([
      ["別的提示", "save_rule", "已記住這個網站的設定：localhost"],
      ["同樣的提示", "retranslate_visible", "popup_retranslate_sent"],
    ])("接著又來%s：從頭計時", async (_name, button, text) => {
      const view = await renderPanel();
      sendBgMsg.mockResolvedValue({ pattern: "localhost", removed: false });

      await press(view, "retranslate_visible");
      expect(message(view).textContent).toBe("popup_retranslate_sent");
      advance(2900);
      await press(view, button);
      expect(view.queryAll(".MuiSnackbar-root")).toHaveLength(1);
      expect(message(view).textContent).toBe(text);
      // 分兩次走：時間到了之後，收起來的動畫要下一次才跑得完
      advance(1500);
      advance(1300);
      expect(message(view)).not.toBeNull();

      advance(300);
      advance(1000);
      expect(message(view)).toBeNull();
      view.unmount();
    });

    // 滑鼠停在提示上時 MUI 會停止倒數：去按被它蓋住的「更多選項」，提示就一直不走
    test("滑鼠停在提示上不會自己收，點提示的任何地方就收起來", async () => {
      const view = await renderPanel();
      await press(view, "retranslate_visible");
      const text = view.query(".MuiAlert-message");
      act(() => {
        text.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      advance(5000);
      advance(1000);
      expect(message(view)).not.toBeNull();

      await act(async () => text.click());
      advance(1000);
      expect(message(view)).toBeNull();
      view.unmount();
    });

    test("提示上的叉叉跟著介面語言，按了就收起來", async () => {
      const view = await renderPanel();
      await press(view, "retranslate_visible");
      const close = message(view).querySelector("button");
      expect(close.getAttribute("aria-label")).toBe("close");

      await act(async () => close.click());
      advance(1000);
      expect(message(view)).toBeNull();
      view.unmount();
    });
  });

  test("「設定」只有一顆，而且固定在捲動的內容外面", async () => {
    const view = await render();
    const scroller = view
      .queryAll("div")
      .find((el) => getComputedStyle(el).overflowY === "auto");

    expect(
      view.queryAll("button").filter((b) => b.textContent === "setting")
    ).toHaveLength(1);
    expect(scroller.contains(view.button("setting"))).toBe(false);
    // 內容都在捲動的那一層裡：最上面的開關與最下面的「重新翻譯」
    expect(scroller.contains(view.query('input[name="transOnly"]'))).toBe(true);
    expect(scroller.contains(view.button("retranslate_visible"))).toBe(true);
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
      "這個網站的設定沒有存起來，請稍後再試。"
    );
    expect(view.container.textContent).not.toContain("已記住這個網站的設定");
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
    expect(view.container.textContent).not.toContain(
      "這個網站的設定沒有存起來"
    );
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
      "這個網站的設定沒有存起來，請稍後再試。"
    );
    expect(view.container.textContent).not.toContain("已記住這個網站的設定");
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
    ["save_rule", "", `已記住這個網站的設定：${DOLLAR_PATH}`],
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

  // 收在「更多選項」裡的開關：說明看得見，也接在開關上
  const INLINE_HINTS = [
    ["autoScan", "autoscan_hint"],
    ["scanAll", "scan_all_nodes_hint"],
    ["hasRichText", "richtext_hint"],
    ["isPlainText", "plain_text_hint"],
    ["tranboxEnabled", "popup_selection_hint"],
    // 這裡的假設定沒有這兩項的快速鍵
    ["mouseHoverEnabled", "popup_hover_hint_no_key"],
    ["inputTransEnabled", "popup_input_hint_no_key"],
  ];
  test.each(INLINE_HINTS)(
    "the %s switch input is described by its hint for screen readers",
    async (name, hintKey) => {
      const view = await render();

      const input = view.query(`input[name="${name}"]`);
      const describedBy = input.getAttribute("aria-describedby");
      expect(describedBy).toEqual(expect.any(String));
      const hint = view.query(`[id="${describedBy}"]`);

      expect(hint.textContent).toBe(hintKey);
      expect(hint.hidden).toBe(false);
      view.unmount();
    }
  );

  // 說明泡泡以前 0.1 秒就跳出來、還會接住滑鼠：從「翻譯」移到「隱藏原文」的路上跳出別的開關的說明，
  // 剛好蓋在「隱藏原文」上，按下去沒有反應
  describe("說明泡泡", () => {
    const switchLabel = (view, name) =>
      view.query(`input[name="${name}"]`).closest("label");
    const send = (el, type) =>
      act(() => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      });
    const advance = (ms) =>
      act(() => {
        jest.advanceTimersByTime(ms);
      });
    const hints = (view) =>
      view.queryAll('[role="tooltip"]').map((el) => el.textContent);

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    // 「隱藏原文」打開時，底下的「滑鼠停留時顯示原文」也有說明
    const renderWithHints = () =>
      render({
        rule: {
          transOpen: "true",
          transOnly: "true",
          textStyle: "",
          apiSlug: "",
          fromLang: "auto",
          toLang: "zh-TW",
        },
      });
    const SITE_AUTO_HINT = "每次打開 example.com 都會自動翻譯";

    test("滑鼠停住 0.6 秒才出現，畫在面板裡面，而且不接滑鼠", async () => {
      const view = await renderWithHints();
      const label = switchLabel(view, "siteAuto");

      send(label, "mouseover");
      advance(550);
      expect(hints(view)).toEqual([]);

      advance(100);
      expect(hints(view)).toEqual([SITE_AUTO_HINT]);
      expect(
        getComputedStyle(view.query('[role="tooltip"]')).pointerEvents
      ).toBe("none");
      // 開關原本的名稱不能被說明蓋掉（Tooltip 預設會在子元素加 aria-label）
      expect(label.hasAttribute("aria-label")).toBe(false);
      view.unmount();
    });

    test("滑鼠只是經過就不出現；出現過一次之後，移到下一個開關一樣要停住", async () => {
      const view = await renderWithHints();
      const first = switchLabel(view, "siteAuto");
      const second = switchLabel(view, "transOnlyRevert");

      send(first, "mouseover");
      advance(300);
      send(first, "mouseout");
      advance(1000);
      expect(hints(view)).toEqual([]);

      send(first, "mouseover");
      advance(650);
      expect(hints(view)).toEqual([SITE_AUTO_HINT]);
      send(first, "mouseout");
      send(second, "mouseover");
      advance(550);
      expect(hints(view)).not.toContain("transonly_revert_hint");
      advance(100);
      expect(hints(view)).toContain("transonly_revert_hint");
      view.unmount();
    });

    test("用鍵盤移到開關上，說明照樣出現", async () => {
      const view = await renderWithHints();

      act(() => view.query('input[name="siteAuto"]').focus());
      advance(650);

      expect(hints(view)).toEqual([SITE_AUTO_HINT]);
      view.unmount();
    });

    test("「更多選項」裡的說明直接寫在開關下面，不再跳泡泡", async () => {
      const view = await renderWithHints();

      send(switchLabel(view, "autoScan"), "mouseover");
      advance(2000);

      expect(hints(view)).toEqual([]);
      view.unmount();
    });
  });

  test("each hint id is unique so the switches are not mixed up", async () => {
    const view = await render();

    const ids = ["siteAuto", ...INLINE_HINTS.map(([name]) => name)].map(
      (name) =>
        view.query(`input[name="${name}"]`).getAttribute("aria-describedby")
    );

    expect(new Set(ids).size).toBe(INLINE_HINTS.length + 1);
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
      // 後面還有「填入金鑰」的連結
      (node) =>
        node.textContent.startsWith("Google 翻譯（OpenAI 尚未設定金鑰）")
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
    const handleOpenSetting = jest.fn();
    const view = await renderWith(
      { transApis: [openai()], thirdPartyConsent: "unset" },
      { handleOpenSetting }
    );

    const button = view.button("填入金鑰");
    expect(button).toBeTruthy();
    act(() => button.click());
    expect(handleOpenSetting).toHaveBeenCalledTimes(1);
    // 帶上缺金鑰的服務，設定頁才會直接選好它，不用在清單裡找；
    // 事件也要交出去，網頁面板才分得出是不是使用者真的點的
    expect(handleOpenSetting).toHaveBeenCalledWith(
      expect.objectContaining({ type: "click" }),
      { path: "/apis", apiSlug: openai().apiSlug }
    );
    view.unmount();
  });

  // 頁尾的「翻譯服務」連結也一樣：打開後先選好這一頁正在用的服務
  test("the footer link opens the API settings of the service in use", async () => {
    const handleOpenSetting = jest.fn();
    const view = await renderWith(
      { transApis: [openai()], thirdPartyConsent: "unset" },
      { handleOpenSetting }
    );

    act(() => view.button("translate_service").click());

    expect(handleOpenSetting).toHaveBeenCalledWith(
      expect.objectContaining({ type: "click" }),
      { path: "/apis", apiSlug: openai().apiSlug }
    );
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

// 「記住本站設定」只送面板改得到的欄位；網址與沿用值由 saveRule（網頁面板是背景頁）自己算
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
      // transOpen 不在裡面：這一頁正在翻譯，不代表使用者要它每次打開都自動翻譯
      values: {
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
    expect(call[1].values).not.toHaveProperty("transOpen");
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

  test("a wider site picked by the user is saved for that site, not only where a rule already exists", async () => {
    getCurTab.mockResolvedValue({ id: 1, url: "https://news.example.com/a" });
    const view = await renderSiteAuto();
    await view.pickSite("*.example.com");

    await toggleSiteAuto(view);

    expect(saveRule).toHaveBeenCalledWith({
      href: "https://news.example.com/a",
      pattern: "*.example.com",
      values: { transOpen: "true" },
      inPlace: false,
    });
    view.unmount();
  });

  // 改的是這個網站現在套用的那一條；選的範圍自己也有一條時跟著一起關（見 libs/rules.js）
  test("turning it off changes the rule in use and passes the picked site along", async () => {
    getCurTab.mockResolvedValue({ id: 1, url: "https://news.example.com/a" });
    getSiteRuleState.mockResolvedValue({
      transOpen: true,
      pattern: "news.example.com",
    });
    saveRule.mockResolvedValue({ pattern: "*.example.com", removed: true });
    const view = await renderSiteAuto();
    await view.pickSite("*.example.com");

    await toggleSiteAuto(view);

    expect(saveRule).toHaveBeenCalledWith({
      href: "https://news.example.com/a",
      pattern: "*.example.com",
      values: { transOpen: "false" },
      inPlace: true,
    });
    expect(view.container.textContent).toContain(
      "已取消自動翻譯：*.example.com"
    );
    view.unmount();
  });

  // 說明寫的網域要和按下去會改的一樣：選了別的範圍才打開，存的是選的那一個；
  // 那個範圍自己也開著的話，按下去會一起關
  const NEWS_ONLY = ["news.example.com"];
  const BOTH = ["news.example.com", "*.example.com"];
  test.each([
    ["off, this site", [], "news.example.com", "news.example.com"],
    ["off, a wider site", [], "*.example.com", "*.example.com"],
    [
      "on, a wider site that is off",
      NEWS_ONLY,
      "*.example.com",
      "news.example.com",
    ],
    ["on, a wider site that is on too", BOTH, "*.example.com", "*.example.com"],
    [
      "on together with a wider site, this site",
      BOTH,
      "news.example.com",
      "news.example.com",
    ],
  ])(
    "the hint names what the switch is about: %s",
    async (_name, autoPatterns, picked, named) => {
      getCurTab.mockResolvedValue({ id: 1, url: "https://news.example.com/a" });
      getSiteRuleState.mockResolvedValue({
        transOpen: autoPatterns.length > 0,
        pattern: "news.example.com",
        autoPatterns,
      });
      const view = await renderSiteAuto();
      if (picked !== "news.example.com") await view.pickSite(picked);

      const hintId = siteAutoInput(view).getAttribute("aria-describedby");
      expect(view.query(`[id="${hintId}"]`).textContent).toBe(
        `每次打開 ${named} 都會自動翻譯`
      );
      view.unmount();
    }
  );

  // 變成不能按的那一刻，用鍵盤按的人焦點就掉到網頁上了
  test("stays usable while saving; more presses are ignored until it is done", async () => {
    let finish;
    saveRule.mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({ pattern: "example.com", removed: false });
      })
    );
    const view = await renderSiteAuto();
    const input = siteAutoInput(view);
    input.focus();

    await toggleSiteAuto(view);
    expect(input.disabled).toBe(false);
    expect(document.activeElement).toBe(input);

    await toggleSiteAuto(view);
    expect(saveRule).toHaveBeenCalledTimes(1);

    getSiteRuleState.mockResolvedValue({
      transOpen: true,
      pattern: "example.com",
    });
    finish();
    await flush();
    expect(input.checked).toBe(true);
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
      "這個網站的設定沒有存起來，請稍後再試。"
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
