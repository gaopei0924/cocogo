/**
 * Popup 與網頁上的面板切換「選取文字翻譯」等開關時存進設定：用真正的 SettingProvider 與 libs/storage.js
 * （底下換成 chrome.storage 的替身）。網頁上的面板一個分頁只掛一次、藏起來也不卸載，
 * 手上的設定可能是很久以前的；存的時候不能把那一份寫回去，蓋掉之後在設定頁存的金鑰與選項。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SettingProvider } from "../../hooks/Setting";
import PopupCont from "./PopupCont";
import { sendBgMsg, sendTabMsg, getCurTab } from "../../libs/msg";
import { getSiteRuleState } from "../../libs/rules";
import {
  DEFAULT_SETTING,
  SETTINGS_VERSION_V2,
  STOKEY_PANEL,
  STOKEY_SETTING,
  STOKEY_SYNC,
  THIRD_PARTY_CONSENT_DENIED,
  THIRD_PARTY_CONSENT_GRANTED,
} from "../../config";
import {
  fakeControl,
  peekStored,
  resetFakeStorage,
  seedStored,
  writeElsewhere,
  writesTo,
} from "../../libs/fakeExtStorage.testUtils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock(
  "webextension-polyfill",
  () => require("../../libs/fakeExtStorage.testUtils").fakeBrowser
);
jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
  isGm: false,
}));
jest.mock("../../libs/syncPolyfill", () => ({ syncDataPolyfill: jest.fn() }));
jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(),
  sendTabMsg: jest.fn(),
  getCurTab: jest.fn(),
}));
jest.mock("../../hooks/CustomStyles", () => ({
  useAllTextStyles: () => ({ allTextStyles: [] }),
}));
jest.mock("../../libs/cache", () => ({
  tryClearCaches: jest.fn(() => Promise.resolve(true)),
}));
jest.mock("../../libs/rules", () => ({
  SITE_RULE_KEYS: [],
  SAVE_RULE_DISABLED_ERROR:
    "save rule: a disabled rule with this pattern exists",
  saveRule: jest.fn(),
  getSiteRuleState: jest.fn(),
}));
jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));
jest.mock("../../libs/extContext", () => ({
  ...jest.requireActual("../../libs/extContext"),
  reportContextLost: jest.fn(),
}));

const BASE = {
  ...DEFAULT_SETTING,
  version: SETTINGS_VERSION_V2,
  uiLang: "zh_TW",
  thirdPartyConsent: THIRD_PARTY_CONSENT_GRANTED,
  tranboxSetting: { ...DEFAULT_SETTING.tranboxSetting, transOpen: true },
};

const keyOf = (setting) =>
  setting.transApis.find((api) => api.apiSlug === "OpenAI")?.key;

// 面板打開之後，別處（設定頁）存了新的金鑰，並撤回第三方服務的同意
const withNewKey = (setting) => ({
  ...setting,
  thirdPartyConsent: THIRD_PARTY_CONSENT_DENIED,
  transApis: setting.transApis.map((api) =>
    api.apiSlug === "OpenAI" ? { ...api, key: "sk-new-key" } : api
  ),
});

const RULE = {
  transOpen: "true",
  textStyle: "",
  apiSlug: "",
  fromLang: "auto",
  toLang: "zh-TW",
};

const roots = [];

async function settle() {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mount(context, props) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <SettingProvider context={context}>
        <PopupCont
          rule={RULE}
          setting={BASE}
          setRule={jest.fn()}
          setSetting={jest.fn()}
          handleOpenSetting={jest.fn()}
          {...props}
        />
      </SettingProvider>
    );
  });
  roots.push({ root, container });
  await settle();
  return container;
}

beforeEach(() => {
  jest.useFakeTimers();
  resetFakeStorage();
  seedStored(STOKEY_PANEL, { moreOptions: true }); // 這三個開關收在「更多選項」裡
  sendBgMsg.mockResolvedValue([]);
  sendTabMsg.mockResolvedValue(undefined);
  getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
  getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
});

afterEach(() => {
  roots.splice(0).forEach(({ root, container }) => {
    act(() => root.unmount());
    container.remove();
  });
  jest.useRealTimers();
});

describe.each([
  [
    "網頁上的面板",
    "contentPopup",
    { isContent: true, processActions: jest.fn() },
  ],
  ["工具列的 Popup", "popup", {}],
])("%s", (_name, context, props) => {
  // 兩種情況都要守住：收到了別處寫入的通知，以及沒收到（分頁被凍結）
  test.each([
    ["有收到別處寫入的通知", false],
    ["沒收到通知", true],
  ])(
    "關掉「選取文字翻譯」：只改這一項，之後存的金鑰與撤回的同意都還在（%s）",
    async (_case, dropEvents) => {
      seedStored(STOKEY_SETTING, BASE);
      const container = await mount(context, props);
      fakeControl.dropEvents = dropEvents;
      act(() => writeElsewhere(STOKEY_SETTING, withNewKey(BASE)));
      await settle();

      await act(async () => {
        container.querySelector('input[name="tranboxEnabled"]').click();
      });
      await settle();

      const stored = peekStored(STOKEY_SETTING);
      expect(stored.tranboxSetting.transOpen).toBe(false);
      expect(keyOf(stored)).toBe("sk-new-key");
      expect(stored.thirdPartyConsent).toBe(THIRD_PARTY_CONSENT_DENIED);
      // 只寫了一次，而且除了這個開關以外和別處存的那一份一模一樣
      expect(writesTo(STOKEY_SETTING)).toEqual([
        {
          ...withNewKey(BASE),
          tranboxSetting: { ...BASE.tranboxSetting, transOpen: false },
        },
      ]);
      expect(container.textContent).toContain(
        "已關閉選取文字翻譯（所有網站；其他開著的分頁重新整理後套用）"
      );
    }
  );

  // 按一下開關不能讓這台的整份設定變成比雲端新：下次同步會把別台電腦改好的設定整份蓋掉
  test("切換開關不更新同步時間", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const container = await mount(context, props);

    await act(async () => {
      container.querySelector('input[name="tranboxEnabled"]').click();
    });
    await settle();
    // 同步時間是延遲 300 毫秒才寫（debounceSyncMeta）
    act(() => {
      jest.advanceTimersByTime(400);
    });
    await settle();

    expect(peekStored(STOKEY_SETTING).tranboxSetting.transOpen).toBe(false);
    expect(peekStored(STOKEY_SYNC)).toBeUndefined();
  });
});
