/**
 * Popup 與網頁面板的「重新翻譯畫面上的段落」按鈕。
 *
 * - 翻譯關著時不能按
 * - 工具列 Popup 用 sendTabMsg 送到分頁的每個 frame；網頁面板交給管理器（processActions）
 * - 有真的重送才說「已要求」；一段都沒送（畫面上沒有翻好的段落、剛按過還在等回應）時照實說
 * - 說明寫出會重新送出、AI 服務會再計費、譯文可能一樣，螢幕閱讀器經 aria-describedby 念得到
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendBgMsg, sendTabMsg, getCurTab } from "../../libs/msg";
import { getSiteRuleState } from "../../libs/rules";
import { kissLog } from "../../libs/log";
import { MSG_TRANS_REFRESH } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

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
  useI18n: () => (key) => key,
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: { uiLang: "zh_TW", blacklist: "" },
    updateSetting: jest.fn(),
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

// rules.js 連帶載入儲存與擴充功能 API，這裡只留 PopupCont 用到的（同 PopupCont.test.js）
jest.mock("../../libs/rules", () => ({
  SITE_RULE_KEYS: [
    "apiSlug",
    "fromLang",
    "toLang",
    "textStyle",
    "transOpen",
    "transOnly",
    "autoScan",
    "scanAll",
    "hasRichText",
  ],
  SAVE_RULE_DISABLED_ERROR:
    "save rule: a disabled rule with this pattern exists",
  saveRule: jest.fn(),
  getSiteRuleState: jest.fn(),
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

async function render({ transOpen = "true", ...props } = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <PopupCont
        rule={{
          transOpen,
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
  const button = () =>
    [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "retranslate_visible"
    );
  return {
    container,
    button,
    click: async () => {
      await act(async () => {
        button().click();
      });
      await flush();
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("PopupCont re-translate the paragraphs on screen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sendBgMsg.mockResolvedValue([]);
    sendTabMsg.mockResolvedValue(undefined);
    getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
    getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
  });

  test("the clear-cache confirmation stays right under its own button, away from this one", async () => {
    const view = await render();
    const clearButton = [...view.container.querySelectorAll("button")].find(
      (b) => b.textContent === "clear_all_cache"
    );
    await act(async () => {
      clearButton.click();
    });
    await flush();

    const alert = view.container.querySelector('[role="alertdialog"]');
    expect(alert).not.toBeNull();
    // DOCUMENT_POSITION_FOLLOWING：「重新翻譯畫面上的段落」在上面，確認訊息緊跟在「清除全部快取」後面
    expect(
      view.button().compareDocumentPosition(clearButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(clearButton.parentElement.nextElementSibling).toBe(alert);
    view.unmount();
  });

  test("the toolbar popup sends it to every frame of the tab", async () => {
    sendTabMsg.mockResolvedValue({ retranslated: 3 });
    const view = await render();

    await view.click();

    expect(sendTabMsg).toHaveBeenCalledWith(MSG_TRANS_REFRESH);
    expect(view.container.textContent).toContain("popup_retranslate_sent");
    view.unmount();
  });

  // 沒有 frame 回覆時是 undefined（見 libs/translatorManager.js 的 #handleBrowserMessage）
  test("the toolbar popup says so when no frame had anything to send", async () => {
    const view = await render();

    await view.click();

    expect(sendTabMsg).toHaveBeenCalledWith(MSG_TRANS_REFRESH);
    expect(view.container.textContent).toContain("popup_retranslate_none");
    expect(view.container.textContent).not.toContain("popup_retranslate_sent");
    view.unmount();
  });

  test.each([
    ["the page itself re-sent some", { retranslated: 2 }, "sent"],
    [
      "a chapter frame re-sent some",
      Promise.resolve({ retranslated: 1 }),
      "sent",
    ],
    ["nothing was re-sent", Promise.resolve({ retranslated: 0 }), "none"],
  ])(
    "the in-page panel asks the page's manager: %s",
    async (_name, reply, shown) => {
      const processActions = jest.fn(() => reply);
      const view = await render({ isContent: true, processActions });

      await view.click();

      expect(processActions).toHaveBeenCalledWith({
        action: MSG_TRANS_REFRESH,
      });
      expect(sendTabMsg).not.toHaveBeenCalledWith(MSG_TRANS_REFRESH);
      expect(view.container.textContent).toContain(
        `popup_retranslate_${shown}`
      );
      expect(view.container.textContent).not.toContain(
        `popup_retranslate_${shown === "sent" ? "none" : "sent"}`
      );
      view.unmount();
    }
  );

  test("cannot be pressed while translation is off", async () => {
    const view = await render({ transOpen: "false" });

    expect(view.button().disabled).toBe(true);
    view.unmount();
  });

  test("the hint about billing is tied to the button for screen readers", async () => {
    const view = await render();
    const button = view.button();

    const hint = view.container.querySelector(
      `[id="${button.getAttribute("aria-describedby")}"]`
    );
    expect(hint.textContent).toBe("retranslate_visible_hint");
    view.unmount();
  });

  test("a failure to reach the page is only logged", async () => {
    const error = new Error("Could not establish connection.");
    sendTabMsg.mockRejectedValue(error);
    const view = await render();

    await view.click();

    expect(kissLog).toHaveBeenCalledWith("retranslate visible", error);
    expect(view.container.textContent).not.toContain("popup_retranslate_");
    view.unmount();
  });
});
