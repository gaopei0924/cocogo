import { act } from "react";
import { createRoot } from "react-dom/client";
import ContentFab from "./ContentFab";
import { MSG_POPUP_TOGGLE, MSG_TRANS_TOGGLE } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 設定改由測試直接提供，不經過 webextension-polyfill 的儲存
jest.mock("../../hooks/Setting", () => ({
  SettingProvider: ({ children }) => children,
  useSetting: () => ({
    setting: { uiLang: "zh_TW", darkMode: "light" },
    updateSetting: jest.fn(),
  }),
}));

jest.mock("../../libs/storage", () => ({
  putFab: jest.fn(),
}));

function renderFab(fabConfig) {
  const processActions = jest.fn();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <ContentFab fabConfig={fabConfig} processActions={processActions} />
    );
  });
  const button = container.querySelector("button");
  return { button, processActions, root, container };
}

describe("ContentFab 的可讀名稱跟點擊行為一致", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("預設（點擊開面板）時，aria-label 是「開啟 Cocogo 面板」", () => {
    const { button, processActions, root } = renderFab({});
    expect(button.getAttribute("aria-label")).toBe("開啟 Cocogo 面板");

    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(processActions).toHaveBeenCalledWith({ action: MSG_POPUP_TOGGLE });
    act(() => root.unmount());
  });

  test("設成點擊直接翻譯時，aria-label 是「切換整頁翻譯」", () => {
    const { button, processActions, root } = renderFab({ fabClickAction: 1 });
    expect(button.getAttribute("aria-label")).toBe("切換整頁翻譯");

    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(processActions).toHaveBeenCalledWith({ action: MSG_TRANS_TOGGLE });
    act(() => root.unmount());
  });

  test("不再出現寫死的英文 aria-label", () => {
    const { button, root } = renderFab({});
    expect(button.getAttribute("aria-label")).not.toBe("Toggle translation");
    act(() => root.unmount());
  });
});
