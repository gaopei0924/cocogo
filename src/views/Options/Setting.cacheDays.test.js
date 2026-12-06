/**
 * 基本設定 > 進階：翻譯快取可以選保留 7／30／90 天，並顯示目前的快取用量。
 * 用量要請背景頁列出整份快取，不便宜：展開「進階」才查，清除快取後再更新。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import Settings from "./Setting";
import { tryClearCaches, tryGetCacheUsage } from "../../libs/cache";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
}));

jest.mock("../../libs/browser", () => ({
  browser: undefined,
  isBg: () => false,
}));

jest.mock("../../libs/cache", () => ({
  tryClearCaches: jest.fn(),
  tryGetCacheUsage: jest.fn(),
}));

jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(() => Promise.resolve()),
}));

const MOCK_TEXTS = {
  cache_days_default: "{0} days (default)",
  cache_days_option: "{0} days",
  cache_usage: "{count} entries, about {size}",
  cache_usage_count: "{count} entries",
};
jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => MOCK_TEXTS[key] || key,
}));

let mockSetting;
const mockUpdateSetting = jest.fn();
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockSetting,
    updateSetting: mockUpdateSetting,
  }),
}));

const mockAlert = { success: jest.fn(), error: jest.fn() };
const mockConfirm = jest.fn();
jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => mockConfirm,
}));
jest.mock("../../hooks/Alert", () => ({
  useAlert: () => mockAlert,
}));

jest.mock("../../hooks/Fab", () => ({
  useFab: () => ({ fab: {}, updateFab: jest.fn() }),
}));

jest.mock("../../hooks/Shortcut", () => ({
  useShortcut: () => ({ shortcut: [], setShortcut: jest.fn() }),
}));

// 與快取無關又很重的區塊換成空元件
jest.mock("./SettingBackup", () => () => null);
jest.mock("./KeyFallbackSwitch", () => () => null);

let container;
let root;

async function renderSettings() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // 這裡的 render 是 React 18 的 root.render，不是 Testing Library 的 render，仍然需要 act
  // eslint-disable-next-line testing-library/no-unnecessary-act
  await act(async () => {
    root.render(<Settings />);
  });
}

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

const cacheDaysField = () =>
  container
    .querySelector('input[name="cacheDays"]')
    .closest(".MuiFormControl-root");

const openAdvanced = async () => {
  const summary = [
    ...container.querySelectorAll(".MuiAccordionSummary-root"),
  ].find((node) => node.textContent === "settings_section_advanced");
  await act(async () => {
    summary.click();
  });
  await flush();
};

const pickOption = async (text) => {
  const combobox = cacheDaysField().querySelector('[role="combobox"]');
  await act(async () => {
    combobox.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 })
    );
  });
  // 選單一關就會把選項收掉（收起的動畫結束時），所以選項有哪些要在點之前先記下來
  const options = [...document.body.querySelectorAll('[role="option"]')];
  const texts = options.map((node) => node.textContent);
  await act(async () => {
    options.find((node) => node.textContent === text).click();
  });
  return texts;
};

describe("基本設定：快取保留時間", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSetting = { uiLang: "zh_TW", clearCache: false, cacheDays: 7 };
    mockConfirm.mockResolvedValue(true);
    tryClearCaches.mockResolvedValue(true);
    tryGetCacheUsage.mockResolvedValue({
      count: 3214,
      bytes: 12 * 1024 * 1024,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = "";
  });

  test("shows the chosen lifetime and offers 7, 30 and 90 days", async () => {
    mockSetting.cacheDays = 30;
    await renderSettings();

    const field = cacheDaysField();
    expect(field.textContent).toContain("cache_days");
    expect(field.querySelector('[role="combobox"]').textContent).toBe(
      "30 days"
    );
    expect(container.querySelector('input[name="cacheDays"]').value).toBe("30");

    const offered = await pickOption("90 days");

    expect(offered).toEqual(["7 days (default)", "30 days", "90 days"]);
    expect(mockUpdateSetting).toHaveBeenCalledWith({ cacheDays: 90 });
  });

  test.each([
    ["an old setting without the field", undefined],
    ["a value that is not offered", 365],
  ])(
    "%s shows the default 7 days, like the background uses",
    async (_, cacheDays) => {
      mockSetting.cacheDays = cacheDays;
      await renderSettings();

      expect(
        cacheDaysField().querySelector('[role="combobox"]').textContent
      ).toBe("7 days (default)");
    }
  );

  test("warns that shortening deletes older translations", async () => {
    await renderSettings();

    expect(cacheDaysField().textContent).toContain("cache_days_helper");
  });

  test("is disabled when the cache is cleared every time the browser closes", async () => {
    mockSetting.clearCache = true;
    await renderSettings();

    expect(container.querySelector('input[name="cacheDays"]').disabled).toBe(
      true
    );
  });

  test("the old select no longer claims a fixed 7 days and still works", async () => {
    await renderSettings();

    const field = container
      .querySelector('input[name="clearCache"]')
      .closest(".MuiFormControl-root");
    expect(field.textContent).toContain("if_clear_cache");
    expect(field.querySelector('[role="combobox"]').textContent).toBe(
      "clear_cache_never"
    );
  });

  test("the usage is not requested until the advanced section is opened", async () => {
    await renderSettings();
    await flush();

    expect(tryGetCacheUsage).not.toHaveBeenCalled();
    expect(cacheDaysField().textContent).not.toContain("entries");

    await openAdvanced();

    expect(tryGetCacheUsage).toHaveBeenCalledTimes(1);
    expect(cacheDaysField().textContent).toContain(
      "3,214 entries, about 12 MB"
    );
  });

  test("shows only the count when the size is unknown, and nothing when the usage is unknown", async () => {
    tryGetCacheUsage.mockResolvedValue({ count: 5, bytes: null });
    await renderSettings();
    await openAdvanced();

    expect(cacheDaysField().textContent).toContain("5 entries");
    expect(cacheDaysField().textContent).not.toContain("about");

    // 收起來再展開會重查一次
    tryGetCacheUsage.mockResolvedValue(null);
    await openAdvanced();
    await openAdvanced();

    expect(tryGetCacheUsage).toHaveBeenCalledTimes(2);
    expect(cacheDaysField().textContent).not.toContain("entries");
  });

  test("clearing the cache refreshes the usage line", async () => {
    await renderSettings();
    await openAdvanced();
    expect(cacheDaysField().textContent).toContain("3,214 entries");

    tryGetCacheUsage.mockResolvedValue({ count: 0, bytes: 2 * 1024 * 1024 });
    const link = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "clear_all_cache_now"
    );
    await act(async () => {
      link.click();
    });
    await flush();

    expect(tryClearCaches).toHaveBeenCalledTimes(1);
    expect(mockAlert.success).toHaveBeenCalledWith("popup_cache_cleared");
    expect(cacheDaysField().textContent).toContain("0 entries, about 2 MB");
  });

  test("a failed clear leaves the usage line alone", async () => {
    tryClearCaches.mockResolvedValue(false);
    await renderSettings();
    await openAdvanced();

    const link = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "clear_all_cache_now"
    );
    await act(async () => {
      link.click();
    });
    await flush();

    expect(mockAlert.error).toHaveBeenCalledWith("popup_cache_clear_failed");
    expect(tryGetCacheUsage).toHaveBeenCalledTimes(1);
    expect(cacheDaysField().textContent).toContain("3,214 entries");
  });
});
