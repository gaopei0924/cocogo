import { act } from "react";
import { createRoot } from "react-dom/client";
import Settings from "./Setting";
import { tryClearCaches } from "../../libs/cache";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 基本設定的「立即清除全部快取」：要等清除真的完成，依結果說成功或失敗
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
  // 清除成功後會重新查一次快取用量（見 Setting.cacheDays.test.js）
  tryGetCacheUsage: jest.fn(() => Promise.resolve(null)),
}));

jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(() => Promise.resolve()),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: { uiLang: "zh_TW", clearCache: false },
    updateSetting: jest.fn(),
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

async function clickClearAll() {
  const link = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "clear_all_cache_now"
  );
  expect(link).not.toBeUndefined();
  await act(async () => {
    link.click();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("基本設定：立即清除全部快取", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // 預設按下確認；個別測試再改成取消
    mockConfirm.mockResolvedValue(true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test("先確認；按取消就不清除", async () => {
    mockConfirm.mockResolvedValue(false);
    await renderSettings();

    await clickClearAll();

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ danger: true, message: "clear_cache_confirm" })
    );
    expect(tryClearCaches).not.toHaveBeenCalled();
  });

  test("清除成功才顯示成功", async () => {
    tryClearCaches.mockResolvedValue(true);
    await renderSettings();

    await clickClearAll();

    expect(tryClearCaches).toHaveBeenCalledTimes(1);
    expect(mockAlert.success).toHaveBeenCalledWith("popup_cache_cleared");
    expect(mockAlert.error).not.toHaveBeenCalled();
  });

  test("清除失敗時顯示錯誤，不假裝成功", async () => {
    tryClearCaches.mockResolvedValue(false);
    await renderSettings();

    await clickClearAll();

    expect(mockAlert.error).toHaveBeenCalledWith("popup_cache_clear_failed");
    expect(mockAlert.success).not.toHaveBeenCalled();
  });

  test("還沒清完不會先說成功", async () => {
    let finish;
    tryClearCaches.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await renderSettings();

    await clickClearAll();
    expect(mockAlert.success).not.toHaveBeenCalled();

    await act(async () => {
      finish(true);
    });
    expect(mockAlert.success).toHaveBeenCalledWith("popup_cache_cleared");
  });
});
