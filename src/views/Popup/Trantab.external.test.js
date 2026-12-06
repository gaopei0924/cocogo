/**
 * 獨立的翻譯視窗（popup.html#tranbox）會跟著別處存的設定更新。
 * 要守住的事：設定頁改了不相干的東西，視窗裡的文字不會被重新送出去翻譯；
 * 真的改到正在用的服務（金鑰、模型）時才換成新的設定。
 *
 * 用真正的 SettingProvider 與 libs/storage.js，底下換成 chrome.storage 的替身；
 * TranForm 換成探針，照翻譯結果元件（Selection/TranCont.js）的方式用物件引用當 effect 的相依。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import Popup from "./index";
import { SettingProvider } from "../../hooks/Setting";
import {
  DEFAULT_SETTING,
  SETTINGS_VERSION_V2,
  STOKEY_SETTING,
} from "../../config";
import {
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
jest.mock("../../libs/client", () => ({ isExt: true, isGm: false }));
jest.mock("../../libs/syncPolyfill", () => ({ syncDataPolyfill: jest.fn() }));
jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(),
  sendTopFrameMsg: jest.fn(),
  getCurTab: jest.fn(),
}));
jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

// 獨立視窗只顯示翻譯表單；其餘畫面牽連翻譯服務的模組，這裡用不到
jest.mock("./PopupCont", () => () => null);
jest.mock("./Header", () => () => null);

// 探針的紀錄：mock 開頭的變數才能在 jest.mock 的工廠裡使用
const mockProbe = { sends: [], lists: [], apiSlugs: null };

jest.mock("../Selection/TranForm", () => {
  const { useEffect, useMemo } = require("react");
  return function MockTranForm({ transApis, apiSlugs }) {
    const apiSetting = useMemo(
      () => transApis.find((api) => api.apiSlug === "OpenAI"),
      [transApis]
    );
    mockProbe.lists.push(transApis);
    mockProbe.apiSlugs = apiSlugs;
    // 和 TranCont 一樣：服務設定的物件一換就重新送出
    useEffect(() => {
      mockProbe.sends.push(apiSetting);
    }, [apiSetting]);
    return null;
  };
});

const BASE = {
  ...DEFAULT_SETTING,
  version: SETTINGS_VERSION_V2,
  darkMode: "light",
};

const withApi = (setting, slug, patch) => ({
  ...setting,
  transApis: setting.transApis.map((api) =>
    api.apiSlug === slug ? { ...api, ...patch } : api
  ),
});

let root;

async function settle() {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function openWindow() {
  window.location.hash = "#tranbox";
  root = createRoot(document.createElement("div"));
  act(() => {
    root.render(
      <SettingProvider context="popup">
        <Popup />
      </SettingProvider>
    );
  });
  await settle();
}

const writeFromOptions = async (setting) => {
  await act(async () => {
    writeElsewhere(STOKEY_SETTING, setting);
  });
  await settle();
};

const lastList = () => mockProbe.lists[mockProbe.lists.length - 1];

beforeEach(() => {
  resetFakeStorage();
  mockProbe.sends = [];
  mockProbe.lists = [];
  mockProbe.apiSlugs = null;
  seedStored(STOKEY_SETTING, BASE);
});

afterEach(() => {
  act(() => root.unmount());
  window.location.hash = "";
});

describe("獨立翻譯視窗跟著別處的設定更新時", () => {
  test("不相干的修改（深色模式、黑名單）不會重新送出", async () => {
    await openWindow();
    expect(mockProbe.sends).toHaveLength(1);
    const firstList = lastList();

    await writeFromOptions({
      ...BASE,
      darkMode: "dark",
      blacklist: "a.example.com",
    });

    expect(mockProbe.sends).toHaveLength(1);
    expect(lastList()).toBe(firstList);
  });

  test("字幕設定變了（設定頁每動一下就存一次）不會重新送出", async () => {
    await openWindow();
    const firstList = lastList();

    await writeFromOptions({
      ...BASE,
      subtitleSetting: { ...BASE.subtitleSetting, zzProbeField: 1 },
    });

    expect(mockProbe.sends).toHaveLength(1);
    expect(lastList()).toBe(firstList);
  });

  test("改了別的服務：正在用的服務不重新送出，清單裡那個服務換成新的", async () => {
    await openWindow();
    const firstList = lastList();

    await writeFromOptions(withApi(BASE, "Google", { zzProbeField: 1 }));

    expect(mockProbe.sends).toHaveLength(1);
    const list = lastList();
    expect(list).not.toBe(firstList);
    expect(list.find((api) => api.apiSlug === "Google").zzProbeField).toBe(1);
    expect(list.find((api) => api.apiSlug === "OpenAI")).toBe(
      firstList.find((api) => api.apiSlug === "OpenAI")
    );
  });

  test("改了正在用的服務的金鑰：換成新的設定（重新送出一次）", async () => {
    await openWindow();

    await writeFromOptions(withApi(BASE, "OpenAI", { key: "sk-new-key" }));

    expect(mockProbe.sends).toHaveLength(2);
    expect(mockProbe.sends[1].key).toBe("sk-new-key");
  });

  test("金鑰改了又改回來：各送一次，之後只改深色模式不再送", async () => {
    await openWindow();

    await writeFromOptions(withApi(BASE, "OpenAI", { key: "sk-new-key" }));
    await writeFromOptions({ ...BASE, darkMode: "dark" });
    await writeFromOptions({ ...BASE, darkMode: "auto" });

    // 換金鑰一次、換回來一次；後面只改深色模式的那一次不算
    expect(mockProbe.sends).toHaveLength(3);
    expect(mockProbe.sends[2].key).toBe(mockProbe.sends[0].key);
  });

  test("這個視窗只是跟著看，不會把設定寫回去", async () => {
    await openWindow();

    await writeFromOptions(withApi(BASE, "OpenAI", { key: "sk-new-key" }));
    await writeFromOptions({
      ...BASE,
      subtitleSetting: { ...BASE.subtitleSetting, zzProbeField: 1 },
    });

    expect(writesTo(STOKEY_SETTING)).toEqual([]);
  });
});
