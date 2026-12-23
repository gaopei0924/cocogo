import { act } from "react";
import { createRoot } from "react-dom/client";
import Popup from "./index";
import {
  sendBgMsg,
  sendTabMsg,
  sendTopFrameMsg,
  getCurTab,
} from "../../libs/msg";
import { browser } from "../../libs/browser";
import { kissLog } from "../../libs/log";
import { MSG_OPEN_OPTIONS, MSG_TRANS_GETRULE } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mockUpdateSetting = jest.fn();
let mockSetting;

jest.mock("../../libs/msg", () => ({
  sendTabMsg: jest.fn(),
  sendTopFrameMsg: jest.fn(),
  sendBgMsg: jest.fn(),
  getCurTab: jest.fn(),
}));

jest.mock("../../libs/browser", () => ({
  browser: {
    runtime: { openOptionsPage: jest.fn() },
    tabs: {
      reload: jest.fn(() => Promise.resolve()),
      getZoomSettings: jest.fn(),
    },
    scripting: { executeScript: jest.fn() },
    extension: { isAllowedFileSchemeAccess: jest.fn() },
  },
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

// 「贊賞支持」按鈕只在設定了它的網址（BRAND_SUPPORT_URL）時顯示；給一個假網址，
// 才驗證得到載入中不顯示、無法翻譯的頁面仍顯示底部連結
jest.mock("../../config/brand", () => ({
  ...jest.requireActual("../../config/brand"),
  BRAND_SUPPORT_URL: "https://example.com/cocogo/support",
}));

// 帶 {0} 的文案用簡短樣板，才驗證得到畫面上列出的黑名單項目
const MOCK_TEXTS = {
  popup_blacklist_confirm_shared: "shared:{0}",
  popup_blacklist_removed_entries: "removed:{0}",
  popup_list_separator: " | ",
};

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => MOCK_TEXTS[key] ?? key,
  useDocumentLang: jest.fn(),
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockSetting,
    updateSetting: mockUpdateSetting,
  }),
}));

function mockComponent(testId) {
  return function MockComponent() {
    const React = require("react");
    return React.createElement("div", { "data-testid": testId });
  };
}

jest.mock("./PopupCont", () => mockComponent("popup-cont"));
// libs/storage.js 會連帶載入擴充功能 API；這裡只確認一打開就先讀「更多選項」的狀態
const mockGetPanelState = jest.fn();
jest.mock("../../libs/storage", () => ({
  getPanelState: (...args) => mockGetPanelState(...args),
  putPanelState: jest.fn(),
}));
jest.mock("../Selection/TranForm", () => mockComponent("tranform"));
jest.mock("./Header", () => {
  return function MockHeader({ toggleTab }) {
    const React = require("react");
    return React.createElement("button", {
      "data-testid": "header-toggle",
      onClick: toggleTab,
    });
  };
});

function createDeferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function render() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<Popup />));
  return {
    container,
    byTestId: (id) => container.querySelector(`[data-testid='${id}']`),
    button: (text) =>
      [...container.querySelectorAll("button")].find(
        (b) => b.textContent === text
      ),
    buttonsNamed: (text) =>
      [...container.querySelectorAll("button")].filter(
        (b) => b.textContent === text
      ),
    // 會捲動的那一層（jsdom 不排版，看樣式）
    scroller: () =>
      [...container.querySelectorAll("div")].find(
        (el) => getComputedStyle(el).overflowY === "auto"
      ),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("Popup states", () => {
  let closeSpy;
  const originalClient = process.env.REACT_APP_CLIENT;

  beforeEach(() => {
    jest.clearAllMocks();
    window.location.hash = "";
    process.env.REACT_APP_CLIENT = "chrome";
    browser.scripting.executeScript.mockResolvedValue([
      { result: "text/html" },
    ]);
    browser.extension.isAllowedFileSchemeAccess.mockResolvedValue(true);
    mockSetting = {
      uiLang: "zh_TW",
      blacklist: "",
      tranboxSetting: { apiSlugs: [], fromLang: "auto", toLang: "zh-TW" },
      transApis: [],
      prompts: [],
      subtitleSetting: {},
      langDetector: "-",
    };
    closeSpy = jest.spyOn(window, "close").mockImplementation(() => {});
  });

  afterEach(() => {
    closeSpy.mockRestore();
    if (originalClient === undefined) {
      delete process.env.REACT_APP_CLIENT;
    } else {
      process.env.REACT_APP_CLIENT = originalClient;
    }
  });

  test("shows a loading skeleton instead of the support links while waiting", async () => {
    const pending = createDeferred();
    sendTopFrameMsg.mockReturnValueOnce(pending.promise);

    const view = render();
    await flush();

    const loading = view.byTestId("popup-loading");
    expect(loading).not.toBe(null);
    expect(loading.getAttribute("aria-busy")).toBe("true");
    expect(view.button("appreciate_support")).toBeUndefined();

    await act(async () => {
      pending.resolve({ rule: { transOpen: "false" }, setting: {} });
      await pending.promise;
    });
    await flush();

    expect(view.byTestId("popup-loading")).toBe(null);
    expect(view.byTestId("popup-cont")).not.toBe(null);
    view.unmount();
  });

  test("「更多選項」的狀態一打開就先讀，不等網頁回覆", async () => {
    sendTopFrameMsg.mockReturnValueOnce(new Promise(() => {}));

    const view = render();
    await flush();

    expect(view.byTestId("popup-loading")).not.toBe(null);
    expect(mockGetPanelState).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  test("asks only the top frame which rule is active", async () => {
    // 多 frame 頁面（例如 Kobo 閱讀器）每個 frame 都會回覆自己的規則，
    // 廣播時可能拿到章節 iframe 的規則，再被「儲存規則」存成整個網站的規則
    sendTopFrameMsg.mockResolvedValueOnce({
      rule: { transOpen: "true" },
      setting: {},
    });

    const view = render();
    await flush();

    expect(sendTopFrameMsg).toHaveBeenCalledTimes(1);
    expect(sendTopFrameMsg).toHaveBeenCalledWith(MSG_TRANS_GETRULE);
    expect(sendTabMsg).not.toHaveBeenCalled();
    expect(view.byTestId("popup-cont")).not.toBe(null);
    view.unmount();
  });

  test("explains that browser pages cannot be translated", async () => {
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({ id: 1, url: "chrome://newtab/" });

    const view = render();
    await flush();

    expect(view.container.textContent).toContain(
      "popup_unavailable_restricted_title"
    );
    expect(view.container.textContent).toContain(
      "popup_unavailable_restricted_desc"
    );
    expect(view.button("popup_reload_page")).toBeUndefined();
    expect(view.button("appreciate_support")).not.toBeUndefined();
    // 網址看得到是 chrome://，不是本機檔案，不需要提檔案權限
    expect(view.container.textContent).not.toContain("popup_file_access_hint");
    // 只有可翻譯的一般頁面才去探測文件類型
    expect(browser.scripting.executeScript).not.toHaveBeenCalled();
    // 空狀態裡的 Logo 只是裝飾，不讓螢幕閱讀器念出來
    expect(
      view
        .byTestId("popup-unavailable")
        .querySelector("img")
        .getAttribute("alt")
    ).toBe("");

    act(() => view.button("popup_text_translate").click());
    expect(view.byTestId("tranform")).not.toBe(null);
    view.unmount();
  });

  // Chrome 的工具列面板最高 600px：頁首、提示、內容、頁尾加起來不能超過，否則整頁會多出一條捲軸
  test("整個面板最高 600px，「設定」在每種狀態都只有一顆、不跟著內容捲動", async () => {
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({ id: 1, url: "chrome://newtab/" });
    const view = render();
    await flush();

    expect(getComputedStyle(view.container.firstChild).maxHeight).toBe("600px");
    expect(view.buttonsNamed("setting")).toHaveLength(1);
    expect(view.scroller().contains(view.button("setting"))).toBe(false);
    expect(view.scroller().contains(view.byTestId("popup-unavailable"))).toBe(
      true
    );

    // 文字翻譯分頁也用得到設定：同樣的頁尾
    act(() => view.button("popup_text_translate").click());
    expect(view.buttonsNamed("setting")).toHaveLength(1);
    expect(view.scroller().contains(view.button("setting"))).toBe(false);
    expect(view.scroller().contains(view.byTestId("tranform"))).toBe(true);
    view.unmount();
  });

  // Chrome 的 600px 是縮放前的大小。照 600px 排的話會多一條捲軸，「設定」掉到視窗外面
  test.each([
    ["125%", async () => ({ defaultZoomFactor: 1.25 }), "480px"],
    ["110%", async () => ({ defaultZoomFactor: 1.1 }), "545px"],
    ["100%", async () => ({ defaultZoomFactor: 1 }), "600px"],
    // 縮小時 Chrome 一樣最多給 600px 高
    ["80%", async () => ({ defaultZoomFactor: 0.8 }), "600px"],
    ["問不到", () => Promise.reject(new Error("no such api")), "600px"],
    [
      "沒有這個 API",
      () => {
        throw new TypeError("not a function");
      },
      "600px",
    ],
  ])(
    "Chrome 預設的網頁縮放是 %s：最高 %s",
    async (_name, getZoomSettings, expected) => {
      browser.tabs.getZoomSettings.mockImplementation(getZoomSettings);
      sendTopFrameMsg.mockResolvedValueOnce({
        rule: { transOpen: "true" },
        setting: {},
      });
      const view = render();
      await flush();

      expect(getComputedStyle(view.container.firstChild).maxHeight).toBe(
        expected
      );
      view.unmount();
    }
  );

  describe("打開設定頁", () => {
    async function openUnavailable() {
      sendTopFrameMsg.mockResolvedValueOnce(undefined);
      getCurTab.mockResolvedValueOnce({ id: 1, url: "chrome://newtab/" });
      const view = render();
      await flush();
      return view;
    }

    const click = async (button) => {
      act(() => button.click());
      await flush();
    };

    test("這一頁不能翻譯時，三個直達連結照樣能用，開好之後關掉面板", async () => {
      sendBgMsg.mockResolvedValue(undefined);
      const view = await openUnavailable();

      await click(view.button("ai_dict"));
      expect(sendBgMsg).toHaveBeenLastCalledWith(MSG_OPEN_OPTIONS, {
        path: "/tranbox",
        focus: "aiDictApiSlug",
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);

      await click(view.button("popup_link_subtitle"));
      expect(sendBgMsg).toHaveBeenLastCalledWith(MSG_OPEN_OPTIONS, {
        path: "/subtitle",
      });

      // 沒有這一頁的規則，不指定服務，由設定頁自己選正在用的
      await click(view.button("translate_service"));
      expect(sendBgMsg).toHaveBeenLastCalledWith(MSG_OPEN_OPTIONS, {
        path: "/apis",
        apiSlug: undefined,
      });
      expect(browser.runtime.openOptionsPage).not.toHaveBeenCalled();
      view.unmount();
    });

    test("文字翻譯分頁的「翻譯服務」先選好這裡用的第一個服務", async () => {
      sendBgMsg.mockResolvedValue(undefined);
      mockSetting = {
        ...mockSetting,
        tranboxSetting: {
          ...mockSetting.tranboxSetting,
          apiSlugs: ["DeepL", "OpenAI"],
        },
      };
      const view = await openUnavailable();
      act(() => view.button("popup_text_translate").click());

      await click(view.button("translate_service"));

      expect(sendBgMsg).toHaveBeenLastCalledWith(MSG_OPEN_OPTIONS, {
        path: "/apis",
        apiSlug: "DeepL",
      });
      view.unmount();
    });

    test("「設定」維持打開一般的設定頁", async () => {
      const view = await openUnavailable();

      await click(view.button("setting"));

      expect(browser.runtime.openOptionsPage).toHaveBeenCalledTimes(1);
      expect(sendBgMsg).not.toHaveBeenCalled();
      view.unmount();
    });

    test("沒有開成功時留著面板，只寫進記錄", async () => {
      const err = new Error("no receiver");
      sendBgMsg.mockRejectedValue(err);
      const view = await openUnavailable();

      await click(view.button("popup_link_subtitle"));

      expect(closeSpy).not.toHaveBeenCalled();
      expect(kissLog).toHaveBeenCalledWith("open options page", err);
      view.unmount();
    });
  });

  test("mentions file access when Chrome hides the url and file access is off", async () => {
    browser.extension.isAllowedFileSchemeAccess.mockResolvedValue(false);
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({ id: 1 });

    const view = render();
    await flush();

    expect(view.container.textContent).toContain(
      "popup_unavailable_restricted_title"
    );
    expect(view.container.textContent).toContain("popup_file_access_hint");
    view.unmount();
  });

  test("does not trust the file-access API outside Chromium builds", async () => {
    process.env.REACT_APP_CLIENT = "firefox";
    browser.extension.isAllowedFileSchemeAccess.mockResolvedValue(false);
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({ id: 1 });

    const view = render();
    await flush();

    expect(browser.extension.isAllowedFileSchemeAccess).not.toHaveBeenCalled();
    expect(view.container.textContent).not.toContain("popup_file_access_hint");
    view.unmount();
  });

  test("asks for file access on a local file instead of offering a useless reload", async () => {
    browser.extension.isAllowedFileSchemeAccess.mockResolvedValue(false);
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({ id: 4, url: "file:///Users/me/a.html" });

    const view = render();
    await flush();

    expect(view.container.textContent).toContain(
      "popup_unavailable_file_access_title"
    );
    expect(view.container.textContent).toContain(
      "popup_unavailable_file_access_desc"
    );
    expect(view.button("popup_reload_page")).toBeUndefined();
    view.unmount();
  });

  test("explains that a JSON response is not a web page", async () => {
    browser.scripting.executeScript.mockResolvedValue([
      { result: "application/json" },
    ]);
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({
      id: 5,
      url: "https://api.example.com/v1/users",
    });

    const view = render();
    await flush();

    expect(browser.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: { tabId: 5 } })
    );
    expect(view.container.textContent).toContain(
      "popup_unavailable_unsupported_title"
    );
    expect(view.container.textContent).toContain(
      "popup_unavailable_unsupported_desc"
    );
    expect(view.button("popup_reload_page")).toBeUndefined();
    expect(view.button("popup_text_translate")).not.toBeUndefined();
    view.unmount();
  });

  test("falls back to the url when the document cannot be probed", async () => {
    const err = new Error("Cannot access contents of the page");
    browser.scripting.executeScript.mockRejectedValue(err);
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({
      id: 6,
      url: "https://cdn.example.com/photo.png",
    });

    const view = render();
    await flush();

    expect(kissLog).toHaveBeenCalledWith("probe document type", err);
    expect(view.container.textContent).toContain(
      "popup_unavailable_unsupported_title"
    );
    view.unmount();
  });

  test("offers a reload when a normal page has no content script yet", async () => {
    sendTopFrameMsg.mockRejectedValueOnce(new Error("boom"));
    getCurTab.mockResolvedValueOnce({ id: 7, url: "https://example.com/a" });

    const view = render();
    await flush();

    expect(kissLog).toHaveBeenCalledWith("query rule", expect.any(Error));
    expect(view.container.textContent).toContain(
      "popup_unavailable_not_ready_title"
    );

    await act(async () => {
      view.button("popup_reload_page").click();
    });
    await flush();

    expect(browser.tabs.reload).toHaveBeenCalledWith(7);
    expect(closeSpy).toHaveBeenCalled();
    view.unmount();
  });

  describe("while the page is still loading", () => {
    // 等內容腳本的計時用假時鐘；每走一段就把排隊中的 Promise 都跑完
    async function advance(ms) {
      await act(async () => {
        jest.advanceTimersByTime(ms);
      });
      await act(async () => {
        for (let i = 0; i < 10; i += 1) {
          await Promise.resolve();
        }
      });
    }

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    test("says the page is loading and shows the settings once the page answers", async () => {
      sendTopFrameMsg
        .mockRejectedValueOnce(new Error("Receiving end does not exist."))
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ rule: { transOpen: "false" }, setting: {} });
      getCurTab.mockResolvedValue({
        id: 7,
        url: "https://example.com/a",
        status: "loading",
      });

      const view = render();
      await advance(0);

      // 不是「要重新整理」，而是「頁面還在載入」
      const loading = view.byTestId("popup-loading");
      expect(loading).not.toBe(null);
      expect(loading.textContent).toContain("popup_loading_page");
      expect(loading.getAttribute("aria-label")).toBe("popup_loading_page");
      expect(view.container.textContent).not.toContain(
        "popup_unavailable_not_ready_title"
      );
      expect(view.button("popup_reload_page")).toBeUndefined();

      await advance(500);
      expect(view.byTestId("popup-loading")).not.toBe(null);

      await advance(500);
      expect(view.byTestId("popup-loading")).toBe(null);
      expect(view.byTestId("popup-cont")).not.toBe(null);
      expect(sendTopFrameMsg).toHaveBeenCalledTimes(3);
      view.unmount();
    });

    test("stops asking when the popup closes", async () => {
      sendTopFrameMsg.mockResolvedValue(undefined);
      getCurTab.mockResolvedValue({
        id: 7,
        url: "https://example.com/a",
        status: "loading",
      });

      const view = render();
      await advance(0);
      view.unmount();
      await advance(5000);

      expect(sendTopFrameMsg).toHaveBeenCalledTimes(1);
    });

    test("a blacklisted page that is still loading goes straight to the blacklist screen", async () => {
      mockSetting = { ...mockSetting, blacklist: "example.com" };
      sendTopFrameMsg.mockResolvedValue(undefined);
      getCurTab.mockResolvedValue({
        id: 7,
        url: "https://example.com/a",
        status: "loading",
      });

      const view = render();
      await advance(0);

      // 黑名單裡的網站內容腳本不會回覆：不說「載入完就能翻譯」，也不多等
      expect(view.container.textContent).not.toContain("popup_loading_page");
      expect(view.container.textContent).toContain(
        "popup_unavailable_blacklisted_title"
      );
      expect(sendTopFrameMsg).toHaveBeenCalledTimes(1);
      view.unmount();
    });

    test("a page that already finished loading gets one more try before the reload hint", async () => {
      sendTopFrameMsg.mockResolvedValue(undefined);
      getCurTab.mockResolvedValue({
        id: 7,
        url: "https://example.com/a",
        status: "complete",
      });

      const view = render();
      await advance(0);

      expect(view.byTestId("popup-loading")).not.toBe(null);
      expect(view.container.textContent).not.toContain("popup_loading_page");

      await advance(600);

      expect(sendTopFrameMsg).toHaveBeenCalledTimes(2);
      expect(view.container.textContent).toContain(
        "popup_unavailable_not_ready_title"
      );
      expect(view.button("popup_reload_page")).not.toBeUndefined();
      view.unmount();
    });
  });

  test("lets the user lift the blacklist for this site", async () => {
    mockSetting = {
      ...mockSetting,
      blacklist: "https://translate.google.com,\nexample.com",
    };
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({ id: 3, url: "https://example.com/a" });

    const view = render();
    await flush();

    expect(view.container.textContent).toContain(
      "popup_unavailable_blacklisted_title"
    );

    act(() => view.button("remove_from_blacklist").click());

    expect(mockUpdateSetting).toHaveBeenCalledTimes(1);
    const updater = mockUpdateSetting.mock.calls[0][0];
    const before = { blacklist: "https://translate.google.com,\nexample.com" };
    expect(updater(before)).toEqual({
      blacklist: "https://translate.google.com",
    });
    expect(before.blacklist).toBe("https://translate.google.com,\nexample.com");

    expect(view.container.textContent).toContain("removed:example.com");
    expect(view.button("popup_reload_page")).not.toBeUndefined();
    view.unmount();
  });

  test("asks before removing a pattern that also covers other sites", async () => {
    mockSetting = {
      ...mockSetting,
      blacklist: "*.google.com,\ndocs.google.com,\na.com",
    };
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({
      id: 3,
      url: "https://docs.google.com/document/d/1",
    });

    const view = render();
    await flush();

    act(() => view.button("remove_from_blacklist").click());

    // 先說明會影響哪些規則，還不能動到設定
    expect(mockUpdateSetting).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain("shared:*.google.com");
    expect(view.button("popup_text_translate")).toBeUndefined();

    act(() => view.button("popup_blacklist_remove_anyway").click());

    expect(mockUpdateSetting).toHaveBeenCalledTimes(1);
    const updater = mockUpdateSetting.mock.calls[0][0];
    expect(
      updater({ blacklist: "*.google.com,\ndocs.google.com,\na.com" })
    ).toEqual({ blacklist: "a.com" });
    expect(view.container.textContent).toContain(
      "removed:docs.google.com | *.google.com"
    );
    expect(view.button("popup_reload_page")).not.toBeUndefined();
    view.unmount();
  });

  test("can back out of removing a shared pattern", async () => {
    mockSetting = { ...mockSetting, blacklist: "*.google.com" };
    sendTopFrameMsg.mockResolvedValueOnce(undefined);
    getCurTab.mockResolvedValueOnce({ id: 3, url: "https://docs.google.com/" });

    const view = render();
    await flush();

    act(() => view.button("remove_from_blacklist").click());
    act(() => view.button("cancel").click());

    expect(mockUpdateSetting).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain(
      "popup_unavailable_blacklisted_desc"
    );
    expect(view.button("remove_from_blacklist")).not.toBeUndefined();
    view.unmount();
  });

  test("opens straight into text translation in the separate window", async () => {
    window.location.hash = "#tranbox";

    const view = render();
    await flush();

    expect(view.byTestId("tranform")).not.toBe(null);
    expect(view.byTestId("popup-loading")).toBe(null);
    expect(sendTopFrameMsg).not.toHaveBeenCalled();
    expect(sendTabMsg).not.toHaveBeenCalled();
    view.unmount();
  });
});
