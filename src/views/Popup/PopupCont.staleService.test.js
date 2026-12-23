/**
 * Popup（與網頁內面板）的兩件事：
 * 1. 規則選的翻譯服務已經刪除或停用時，「翻譯服務」選單以前是一片空白，也沒有任何說明；
 *    現在補一個標示用的選項並在下方說明。
 * 2. 錯誤提示以前和成功提示一樣 3 秒就消失，來不及讀完；現在錯誤留 10 秒。
 *    關閉時也不再把內容重設成空白的綠色提示（淡出時會閃一下）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendBgMsg, getCurTab } from "../../libs/msg";
import { saveRule } from "../../libs/rules";
import { OPT_TRANS_OPENAI } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_TEXTS = {
  api_option_missing: "（已刪除或不存在的服務）",
  api_option_disabled: "{name}（已停用）",
  api_option_missing_helper: "找不到原本選的服務（可能已經刪除），請重新選擇。",
  api_option_disabled_helper: "選的服務已經停用。",
  popup_rule_saved: "已記住這個網站的設定：{0}",
  popup_rule_save_failed: "這個網站的設定沒有存起來，請稍後再試。",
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

// 「記住本站設定」只存面板上改得到的欄位（SITE_RULE_KEYS），也會讀「一律翻譯這個網站」的狀態
// （getSiteRuleState）。rules.js 連帶載入擴充功能 API，這裡照 PopupCont.test.js 的寫法只留用到的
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

const openai = (update = {}) => ({
  apiSlug: "openai",
  apiName: "OpenAI",
  apiType: OPT_TRANS_OPENAI,
  key: "sk-test",
  url: "",
  ...update,
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

// 說明本身的文字，不含後面接的「API 設定」連結
const noteText = (node) =>
  [...(node?.childNodes ?? [])]
    .filter((child) => child.nodeType === Node.TEXT_NODE)
    .map((child) => child.textContent)
    .join("")
    .trim();

async function render({
  apiSlug = "openai",
  transApis = [openai()],
  handleOpenSetting = jest.fn(),
} = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <PopupCont
        rule={{
          transOpen: "false",
          textStyle: "",
          apiSlug,
          fromLang: "auto",
          toLang: "zh-TW",
        }}
        setting={{ transApis }}
        setRule={jest.fn()}
        setSetting={jest.fn()}
        handleOpenSetting={handleOpenSetting}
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
    serviceText: () =>
      container
        .querySelector('input[name="apiSlug"]')
        .closest(".MuiInputBase-root")
        .querySelector('[role="combobox"]').textContent,
    captions: () =>
      [...container.querySelectorAll(".MuiTypography-caption")].map(noteText),
    serviceField: () =>
      container
        .querySelector('input[name="apiSlug"]')
        .closest(".MuiInputBase-root"),
    // 選單用 aria-describedby 指到的說明文字（可能不只一段）
    serviceDescriptions: () =>
      (
        container
          .querySelector('input[name="apiSlug"]')
          .closest(".MuiInputBase-root")
          .querySelector('[role="combobox"]')
          .getAttribute("aria-describedby") || ""
      )
        .split(" ")
        .filter(Boolean)
        .map((id) => noteText(document.getElementById(id))),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  sendBgMsg.mockResolvedValue([]);
  getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
  saveRule.mockResolvedValue(undefined);
});

describe("PopupCont service that no longer exists", () => {
  test("a listed service shows its name and no hint", async () => {
    const view = await render();

    expect(view.serviceText()).toBe("OpenAI");
    expect(view.serviceDescriptions()).toEqual([]);
    expect(view.captions()).not.toContain(MOCK_TEXTS.api_option_missing_helper);
    expect(view.captions()).not.toContain(
      MOCK_TEXTS.api_option_disabled_helper
    );
    view.unmount();
  });

  test("a deleted service is marked instead of leaving the field blank", async () => {
    const view = await render({ apiSlug: "deleted-service" });

    expect(view.serviceText()).toBe("（已刪除或不存在的服務）");
    expect(view.captions()).toContain(
      "找不到原本選的服務（可能已經刪除），請重新選擇。"
    );
    view.unmount();
  });

  test("a disabled service keeps its name with a mark", async () => {
    const view = await render({
      apiSlug: "claude",
      transApis: [
        openai(),
        { apiSlug: "claude", apiName: "My Claude", isDisabled: true },
      ],
    });

    expect(view.serviceText()).toBe("My Claude（已停用）");
    expect(view.captions()).toContain("選的服務已經停用。");
    view.unmount();
  });

  // 下方的說明要和選單綁在一起：報讀軟體停在選單上時才會唸出「請重新選擇」，
  // 找不到服務時欄位本身也要是錯誤的樣子，不能只有底下一行紅字
  test("a deleted service marks the field as an error and ties the note to it", async () => {
    const view = await render({ apiSlug: "deleted-service" });

    expect(view.serviceField().classList.contains("Mui-error")).toBe(true);
    expect(view.serviceDescriptions()).toEqual([
      "找不到原本選的服務（可能已經刪除），請重新選擇。",
    ]);
    view.unmount();
  });

  test("a disabled service ties the note to the field without the error look", async () => {
    const view = await render({
      apiSlug: "claude",
      transApis: [
        openai(),
        {
          apiSlug: "claude",
          apiName: "My Claude",
          apiType: OPT_TRANS_OPENAI,
          key: "sk-test",
          isDisabled: true,
        },
      ],
    });

    expect(view.serviceField().classList.contains("Mui-error")).toBe(false);
    expect(view.serviceDescriptions()).toEqual(["選的服務已經停用。"]);
    view.unmount();
  });

  test("a listed service has no note attached", async () => {
    const view = await render();

    expect(view.serviceField().classList.contains("Mui-error")).toBe(false);
    expect(view.serviceDescriptions()).toEqual([]);
    view.unmount();
  });
});

describe("PopupCont link from the stale service note", () => {
  // 停用的服務要到「API設定」才能重新啟用，說明後面直接給連結，點了就開到那個服務
  test("the note links to the API settings of the chosen service", async () => {
    const handleOpenSetting = jest.fn();
    const view = await render({
      apiSlug: "claude",
      transApis: [
        openai(),
        { apiSlug: "claude", apiName: "My Claude", isDisabled: true },
      ],
      handleOpenSetting,
    });

    const link = view.button("apis_setting");
    expect(link).toBeDefined();
    act(() => link.click());

    expect(handleOpenSetting).toHaveBeenCalledTimes(1);
    expect(handleOpenSetting).toHaveBeenCalledWith(
      expect.objectContaining({ type: "click" }),
      { path: "/apis", apiSlug: "claude" }
    );
    view.unmount();
  });

  test("no link when the service is fine", async () => {
    const view = await render();

    expect(view.button("apis_setting")).toBeUndefined();
    view.unmount();
  });
});

describe("PopupCont message bar timing", () => {
  const alertNode = (view) => view.container.querySelector(".MuiAlert-root");
  const advance = (ms) =>
    act(() => {
      jest.advanceTimersByTime(ms);
    });

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("an error stays for 10 seconds, long enough to read", async () => {
    saveRule.mockRejectedValue(new Error("storage quota"));
    const view = await render();

    await act(async () => {
      view.button("save_rule").click();
    });
    await flush();
    expect(alertNode(view).textContent).toContain("這個網站的設定沒有存起來");

    advance(3500);
    expect(alertNode(view)).not.toBeNull();
    expect(alertNode(view).textContent).toContain("這個網站的設定沒有存起來");

    advance(5500);
    expect(alertNode(view)).not.toBeNull();

    // 滿 10 秒開始收起來：淡出期間還是原本那條紅色錯誤，不會變成空白的綠色提示
    advance(1100);
    const fading = alertNode(view);
    expect(fading).not.toBeNull();
    expect(fading.className).toContain("MuiAlert-filledError");
    expect(fading.textContent).toContain("這個網站的設定沒有存起來");
    expect(view.container.querySelector(".MuiAlert-filledSuccess")).toBeNull();

    advance(1000);
    expect(alertNode(view)).toBeNull();
    view.unmount();
  });

  test("a success message still goes away after 3 seconds", async () => {
    const view = await render();

    await act(async () => {
      view.button("save_rule").click();
    });
    await flush();
    expect(alertNode(view).textContent).toContain("已記住這個網站的設定");

    advance(2900);
    expect(alertNode(view)).not.toBeNull();

    // 滿 3 秒開始收起來，再等淡出動畫結束
    advance(200);
    advance(1000);
    expect(alertNode(view)).toBeNull();
    view.unmount();
  });
});
