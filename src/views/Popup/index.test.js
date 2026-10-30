import { act } from "react";
import { createRoot } from "react-dom/client";
import Popup from "./index";
import { sendTabMsg, getCurTab } from "../../libs/msg";
import { browser } from "../../libs/browser";
import { kissLog } from "../../libs/log";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mockUpdateSetting = jest.fn();
let mockSetting;

jest.mock("../../libs/msg", () => ({
  sendTabMsg: jest.fn(),
  sendBgMsg: jest.fn(),
  getCurTab: jest.fn(),
}));

jest.mock("../../libs/browser", () => ({
  browser: {
    runtime: { openOptionsPage: jest.fn() },
    tabs: { reload: jest.fn(() => Promise.resolve()) },
  },
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
  useDocumentLang: jest.fn(),
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting, updateSetting: mockUpdateSetting }),
}));

function mockComponent(testId) {
  return function MockComponent() {
    const React = require("react");
    return React.createElement("div", { "data-testid": testId });
  };
}

jest.mock("./PopupCont", () => mockComponent("popup-cont"));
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
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("Popup states", () => {
  let closeSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    window.location.hash = "";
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
  });

  test("shows a loading skeleton instead of the support links while waiting", async () => {
    const pending = createDeferred();
    sendTabMsg.mockReturnValueOnce(pending.promise);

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

  test("explains that browser pages cannot be translated", async () => {
    sendTabMsg.mockResolvedValueOnce(undefined);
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

    act(() => view.button("popup_text_translate").click());
    expect(view.byTestId("tranform")).not.toBe(null);
    view.unmount();
  });

  test("offers a reload when a normal page has no content script yet", async () => {
    sendTabMsg.mockRejectedValueOnce(new Error("boom"));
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

  test("lets the user lift the blacklist for this site", async () => {
    mockSetting = {
      ...mockSetting,
      blacklist: "https://translate.google.com,\nexample.com",
    };
    sendTabMsg.mockResolvedValueOnce(undefined);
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
    expect(updater(before)).toEqual({ blacklist: "https://translate.google.com" });
    expect(before.blacklist).toBe("https://translate.google.com,\nexample.com");

    expect(view.container.textContent).toContain("popup_blacklist_removed");
    expect(view.button("popup_reload_page")).not.toBeUndefined();
    view.unmount();
  });

  test("opens straight into text translation in the separate window", async () => {
    window.location.hash = "#tranbox";

    const view = render();
    await flush();

    expect(view.byTestId("tranform")).not.toBe(null);
    expect(view.byTestId("popup-loading")).toBe(null);
    expect(sendTabMsg).not.toHaveBeenCalled();
    view.unmount();
  });
});
