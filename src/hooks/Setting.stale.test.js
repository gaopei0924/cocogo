/**
 * 「開了很久的畫面不會把後來改的設定蓋回去」：真正的 SettingProvider、useStorage 與 libs/storage.js，
 * 底下換成 chrome.storage 的替身。每個 mount() 代表一個畫面（一個分頁裡的翻譯框、面板，或一個設定頁），
 * 共用同一份儲存。
 */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { SettingProvider, useSetting } from "./Setting";
import { useDarkMode } from "./ColorMode";
import { useBlacklistRemoval } from "../views/Popup/useBlacklistRemoval";
import {
  appendBlacklistEntry,
  splitBlacklist,
} from "../views/Popup/blacklistEdit";
import {
  DEFAULT_SETTING,
  KV_SETTING_KEY,
  SETTINGS_VERSION_V2,
  STOKEY_SETTING,
  STOKEY_SYNC,
  THIRD_PARTY_CONSENT_DENIED,
  THIRD_PARTY_CONSENT_GRANTED,
} from "../config";
import {
  fakeControl,
  peekStored,
  resetFakeStorage,
  seedStored,
  writeElsewhere,
  writesTo,
} from "../libs/fakeExtStorage.testUtils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock(
  "webextension-polyfill",
  () => require("../libs/fakeExtStorage.testUtils").fakeBrowser
);
jest.mock("../libs/client", () => ({ isExt: true, isGm: false }));
jest.mock("../libs/syncPolyfill", () => ({ syncDataPolyfill: jest.fn() }));
jest.mock("../libs/msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("../libs/log", () => ({
  ...jest.requireActual("../libs/log"),
  kissLog: jest.fn(),
}));

const BASE = {
  ...DEFAULT_SETTING,
  version: SETTINGS_VERSION_V2,
  darkMode: "light",
  blacklist: "old.example.com",
  thirdPartyConsent: THIRD_PARTY_CONSENT_GRANTED,
};

const keyOf = (setting, slug = "OpenAI") =>
  setting.transApis.find((api) => api.apiSlug === slug)?.key;

// 別處（設定頁）存了新的金鑰，並撤回第三方服務的同意
const withNewKey = (setting, key = "sk-new-key") => ({
  ...setting,
  thirdPartyConsent: THIRD_PARTY_CONSENT_DENIED,
  transApis: setting.transApis.map((api) =>
    api.apiSlug === "OpenAI" ? { ...api, key } : api
  ),
});

const roots = [];

/** 掛一個畫面；Probe 把這個畫面拿到的設定與操作交出來 */
function mount(context, tabUrl = "https://old.example.com/page") {
  const view = { current: null };

  function Probe() {
    const setting = useSetting();
    const dark = useDarkMode();
    const removal = useBlacklistRemoval(tabUrl);
    useEffect(() => {
      view.current = { ...setting, ...dark, removal };
    });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  act(() => {
    root.render(
      <SettingProvider context={context}>
        <Probe />
      </SettingProvider>
    );
  });
  roots.push(root);
  return view;
}

async function settle() {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mountLoaded(context, tabUrl) {
  const view = mount(context, tabUrl);
  await settle();
  expect(view.current).not.toBeNull();
  return view;
}

// 同步時間是防抖 300 毫秒後才寫
const afterSyncMetaDebounce = async () => {
  act(() => {
    jest.advanceTimersByTime(400);
  });
  await settle();
};

beforeEach(() => {
  jest.useFakeTimers();
  resetFakeStorage();
});

afterEach(() => {
  roots.splice(0).forEach((root) => act(() => root.unmount()));
  delete globalThis.__KISS_CONTEXT__;
  jest.useRealTimers();
});

describe("舊分頁裡的畫面（翻譯框、網頁上的面板）", () => {
  // 兩種情況都要守住：收到了別處寫入的通知，以及沒收到（分頁被凍結、油猴腳本沒有通知）
  describe.each([
    ["有收到別處寫入的通知", false],
    ["沒收到通知", true],
  ])("%s", (_name, dropEvents) => {
    test("翻譯框按深色模式：只改深色模式，後來存的金鑰與撤回的同意都還在", async () => {
      seedStored(STOKEY_SETTING, BASE);
      const box = await mountLoaded("tranbox");
      fakeControl.dropEvents = dropEvents;
      act(() => writeElsewhere(STOKEY_SETTING, withNewKey(BASE)));
      await settle();

      await act(async () => {
        box.current.toggleDarkMode();
      });
      await settle();

      const stored = peekStored(STOKEY_SETTING);
      expect(stored.darkMode).toBe("dark");
      expect(keyOf(stored)).toBe("sk-new-key");
      expect(stored.thirdPartyConsent).toBe(THIRD_PARTY_CONSENT_DENIED);
      // 只寫了一次，而且除了深色模式以外和別處存的那一份一模一樣
      expect(writesTo(STOKEY_SETTING)).toEqual([
        { ...withNewKey(BASE), darkMode: "dark" },
      ]);
      // 這個畫面自己也換成最新的設定
      expect(box.current.darkMode).toBe("dark");
      expect(keyOf(box.current.setting)).toBe("sk-new-key");
    });

    test("網頁上的面板按「加入黑名單」：只改黑名單，金鑰還在，別處加的網站也還在", async () => {
      seedStored(STOKEY_SETTING, BASE);
      const panel = await mountLoaded("contentPopup");
      fakeControl.dropEvents = dropEvents;
      act(() =>
        writeElsewhere(STOKEY_SETTING, {
          ...withNewKey(BASE),
          blacklist: "old.example.com,\nother.example.com",
        })
      );
      await settle();

      // 和 views/Popup/PopupCont.js 的 handleAddToBlacklist 同一種寫法
      await act(async () => {
        panel.current.updateSetting((pre) => ({
          ...pre,
          blacklist: appendBlacklistEntry(pre?.blacklist, "kobo.example.com"),
        }));
      });
      await settle();

      const stored = peekStored(STOKEY_SETTING);
      expect(splitBlacklist(stored.blacklist)).toEqual([
        "old.example.com",
        "other.example.com",
        "kobo.example.com",
      ]);
      expect(keyOf(stored)).toBe("sk-new-key");
      expect(stored.thirdPartyConsent).toBe(THIRD_PARTY_CONSENT_DENIED);
      expect(writesTo(STOKEY_SETTING)).toHaveLength(1);
    });

    test("面板按「移出黑名單」：只移掉這個網站，金鑰還在", async () => {
      seedStored(STOKEY_SETTING, BASE);
      const panel = await mountLoaded("contentPopup");
      fakeControl.dropEvents = dropEvents;
      act(() =>
        writeElsewhere(STOKEY_SETTING, {
          ...withNewKey(BASE),
          blacklist: "old.example.com,\nother.example.com",
        })
      );
      await settle();

      await act(async () => {
        panel.current.removal.request();
      });
      await settle();

      const stored = peekStored(STOKEY_SETTING);
      expect(splitBlacklist(stored.blacklist)).toEqual(["other.example.com"]);
      expect(keyOf(stored)).toBe("sk-new-key");
    });
  });

  test("工具列面板、懸浮球的設定也一樣先讀再寫", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const popup = await mountLoaded("popup");
    const fab = await mountLoaded("fab");
    fakeControl.dropEvents = true;
    writeElsewhere(STOKEY_SETTING, withNewKey(BASE));

    await act(async () => {
      popup.current.updateSetting({ darkMode: "dark" });
    });
    await act(async () => {
      fab.current.updateSetting({ uiLang: "en" });
    });
    await settle();

    const stored = peekStored(STOKEY_SETTING);
    expect(keyOf(stored)).toBe("sk-new-key");
    expect(stored.darkMode).toBe("dark");
    expect(stored.uiLang).toBe("en");
  });

  test("同一頁的翻譯框和面板各改一項，兩項都在", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const box = await mountLoaded("tranbox");
    const panel = await mountLoaded("contentPopup");

    await act(async () => {
      box.current.toggleDarkMode();
      panel.current.updateSetting((pre) => ({
        ...pre,
        blacklist: appendBlacklistEntry(pre?.blacklist, "kobo.example.com"),
      }));
    });
    await settle();

    const stored = peekStored(STOKEY_SETTING);
    expect(stored.darkMode).toBe("dark");
    expect(splitBlacklist(stored.blacklist)).toContain("kobo.example.com");
    expect(box.current.setting.blacklist).toBe(stored.blacklist);
    expect(panel.current.darkMode).toBe("dark");
  });

  test("寫入了才更新同步時間；內容沒變就不更新", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const panel = await mountLoaded("contentPopup");

    // 這個網站本來就在黑名單裡：沒有東西要寫
    await act(async () => {
      panel.current.updateSetting((pre) => ({
        ...pre,
        blacklist: appendBlacklistEntry(pre?.blacklist, "old.example.com"),
      }));
    });
    await afterSyncMetaDebounce();
    expect(writesTo(STOKEY_SETTING)).toEqual([]);
    expect(peekStored(STOKEY_SYNC)).toBeUndefined();

    await act(async () => {
      panel.current.updateSetting((pre) => ({
        ...pre,
        blacklist: appendBlacklistEntry(pre?.blacklist, "new.example.com"),
      }));
    });
    await afterSyncMetaDebounce();
    expect(writesTo(STOKEY_SETTING)).toHaveLength(1);
    expect(
      peekStored(STOKEY_SYNC).syncMeta[KV_SETTING_KEY].updateAt
    ).toBeGreaterThan(0);
  });

  test("擴充功能重新載入後的舊分頁：按了不丟錯，畫面與儲存都不變", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const box = await mountLoaded("tranbox");
    fakeControl.failWith = new Error("Extension context invalidated.");

    await act(async () => {
      box.current.toggleDarkMode();
    });
    await afterSyncMetaDebounce();

    expect(box.current.darkMode).toBe("light");
    expect(peekStored(STOKEY_SETTING)).toEqual(BASE);
  });

  test("舊分頁還留著 boolean 的 darkMode、別處已經升級過：不會把別處選的模式改掉", async () => {
    seedStored(STOKEY_SETTING, { ...BASE, darkMode: true });
    fakeControl.dropEvents = true;
    // 分頁載入的同時，別處已經升級並改成 auto，還存了金鑰
    const box = mount("tranbox");
    writeElsewhere(STOKEY_SETTING, { ...withNewKey(BASE), darkMode: "auto" });
    await settle();

    const stored = peekStored(STOKEY_SETTING);
    expect(stored.darkMode).toBe("auto");
    expect(keyOf(stored)).toBe("sk-new-key");
    expect(box.current.darkMode).toBe("auto");
  });
});

describe("設定頁", () => {
  beforeEach(() => {
    globalThis.__KISS_CONTEXT__ = "options";
  });

  test("修改後畫面立刻反映，不必等讀寫", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const options = await mountLoaded("options");

    act(() => {
      options.current.updateSetting({ minLength: 7 });
    });

    expect(options.current.setting.minLength).toBe(7);
    await settle();
    expect(peekStored(STOKEY_SETTING).minLength).toBe(7);
  });

  test("設定頁開著時，工具列面板把網站加進黑名單；之後在設定頁改別的選項，網站還在", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const options = await mountLoaded("options");
    const popup = await mountLoaded("popup");

    await act(async () => {
      popup.current.updateSetting((pre) => ({
        ...pre,
        blacklist: appendBlacklistEntry(pre?.blacklist, "kobo.example.com"),
      }));
    });
    await settle();
    act(() => {
      options.current.updateSetting({ minLength: 7 });
    });
    await settle();

    const stored = peekStored(STOKEY_SETTING);
    expect(stored.minLength).toBe(7);
    expect(splitBlacklist(stored.blacklist)).toEqual([
      "old.example.com",
      "kobo.example.com",
    ]);
  });

  test("開了兩個設定頁：在其中一頁貼了金鑰，回另一頁改任何設定，金鑰還在", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const pageA = await mountLoaded("options");
    const pageB = await mountLoaded("options");

    act(() => {
      pageB.current.updateSetting((pre) => withNewKey(pre, "sk-pasted"));
    });
    await settle();
    act(() => {
      pageA.current.updateSetting({ darkMode: "dark" });
    });
    await settle();

    const stored = peekStored(STOKEY_SETTING);
    expect(keyOf(stored)).toBe("sk-pasted");
    expect(stored.darkMode).toBe("dark");
    expect(keyOf(pageA.current.setting)).toBe("sk-pasted");
    expect(pageB.current.setting.darkMode).toBe("dark");
  });

  test("別處只改了不相干的欄位：翻譯服務清單還是同一個物件（API 表單不會被重設）", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const options = await mountLoaded("options");
    const before = options.current.setting.transApis;

    act(() =>
      writeElsewhere(STOKEY_SETTING, {
        ...peekStored(STOKEY_SETTING),
        blacklist: "kobo.example.com",
      })
    );
    await settle();

    expect(options.current.setting.blacklist).toBe("kobo.example.com");
    expect(options.current.setting.transApis).toBe(before);
  });

  test("別處改了另一個服務的金鑰：沒改到的服務還是同一個物件", async () => {
    seedStored(STOKEY_SETTING, BASE);
    const options = await mountLoaded("options");
    const before = options.current.setting.transApis;
    const untouchedIndex = before.findIndex((api) => api.apiSlug !== "OpenAI");
    const openaiIndex = before.findIndex((api) => api.apiSlug === "OpenAI");

    act(() =>
      writeElsewhere(
        STOKEY_SETTING,
        withNewKey(peekStored(STOKEY_SETTING), "sk-elsewhere")
      )
    );
    await settle();

    const after = options.current.setting.transApis;
    expect(after[openaiIndex].key).toBe("sk-elsewhere");
    expect(after[untouchedIndex]).toBe(before[untouchedIndex]);
  });
});

describe("好幾個畫面同時要升級舊設定", () => {
  test("boolean 的 darkMode：升級一次就停，不會互相寫來寫去", async () => {
    seedStored(STOKEY_SETTING, { ...BASE, darkMode: true });
    globalThis.__KISS_CONTEXT__ = "options";
    const options = await mountLoaded("options");
    const box = await mountLoaded("tranbox");
    const panel = await mountLoaded("contentPopup");
    const fab = await mountLoaded("fab");
    await afterSyncMetaDebounce();
    await settle();

    expect(peekStored(STOKEY_SETTING).darkMode).toBe("dark");
    [options, box, panel, fab].forEach((view) => {
      expect(view.current.darkMode).toBe("dark");
    });
    // 每一次寫入的內容都一樣（只有第一次真的改變儲存）
    const writes = writesTo(STOKEY_SETTING);
    expect(writes.length).toBeLessThanOrEqual(2);
    writes.forEach((written) => expect(written.darkMode).toBe("dark"));
  });

  test("同時掛上的畫面（同一個分頁的翻譯框、面板、懸浮球）：只寫一次", async () => {
    seedStored(STOKEY_SETTING, { ...BASE, darkMode: false });
    const views = [mount("tranbox"), mount("contentPopup"), mount("fab")];
    await settle();
    await settle();

    expect(peekStored(STOKEY_SETTING).darkMode).toBe("light");
    views.forEach((view) => expect(view.current.darkMode).toBe("light"));
    expect(writesTo(STOKEY_SETTING)).toHaveLength(1);
  });
});
