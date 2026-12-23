/**
 * 設定頁搜尋的索引（settingsIndex.js）和真正的頁面對得上：把每一頁渲染出來，用跳過去時同一套
 * 找法（revealSetting.js）確認欄位代號還在，框起來的那一格裡看得到索引寫的標籤。
 * 以後有人改了欄位的 name、標籤或搬到別頁，忘了改索引就會在這裡失敗。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { DEFAULT_SETTING } from "../../config";
import Apis from "./Apis";
import DarkModeButton from "./DarkModeButton";
import InputSetting from "./InputSetting";
import MouseHoverSetting from "./MouseHover";
import Rules from "./Rules";
import Setting from "./Setting";
import SubtitleSetting from "./Subtitle";
import SyncSetting from "./SyncSetting";
import Tranbox from "./Tranbox";
import { findTarget, frameOf, openNextGate } from "./revealSetting";
import { SETTING_ENTRIES } from "./settingsIndex";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollTo = () => {};

// 每一頁都是整份 MUI 表單，機器忙的時候會超過預設的 5 秒
jest.setTimeout(30000);

// 介面文字就是 i18n key，直接拿索引的 label 來比
jest.mock("../../hooks/I18n", () => ({ useI18n: () => (key) => key }));

// 頁面自己做了哪些不該做的事：改設定、送請求
const mockSideEffects = [];

// 各頁的 hook（字幕、翻譯框、快速鍵…）都從 useSetting 取值，換掉這一個就能用真的
let mockSetting;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockSetting,
    updateSetting: () => mockSideEffects.push("改設定"),
    updateChild: () => () => mockSideEffects.push("改設定"),
    reloadSetting: () => {},
  }),
}));

jest.mock("../../libs/modelList", () => ({
  ...jest.requireActual("../../libs/modelList"),
  fetchModelList: async () => {
    mockSideEffects.push("讀模型清單");
    return [];
  },
}));

let mockIsExt = true;
jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  get isExt() {
    return mockIsExt;
  },
}));

jest.mock("../../libs/browser", () => ({
  browser: undefined,
  isBg: () => false,
}));
jest.mock("../../libs/msg", () => ({ sendBgMsg: async () => null }));
jest.mock("../../libs/cache", () => ({
  tryClearCaches: async () => {},
  tryGetCacheUsage: async () => null,
}));
jest.mock("../../libs/subRules", () => ({
  syncSubRules: async () => [],
  loadOrFetchSubRules: async () => [],
}));
jest.mock("../../libs/sync", () => ({}));
jest.mock("../../apis", () => ({}));
jest.mock("../../libs/storage", () => ({
  getRulesWithDefault: async () => [],
  getSyncWithDefault: async () => ({}),
  getDisabledSubRules: async () => [],
}));

jest.mock("../../hooks/Alert", () => ({ useAlert: () => ({}) }));
jest.mock("../../hooks/Confirm", () => ({ useConfirm: () => () => {} }));
jest.mock("../../hooks/Fab", () => ({
  useFab: () => ({ fab: {}, updateFab: () => {} }),
}));
jest.mock("../../hooks/Rules", () => {
  const { GLOBAL_KEY, GLOBLA_RULE } = jest.requireActual("../../config");
  return {
    useRules: () => ({ list: [{ ...GLOBLA_RULE, pattern: GLOBAL_KEY }] }),
  };
});
jest.mock("../../hooks/SubRules", () => ({
  useSubRules: () => ({ subList: [], selectedRules: [] }),
}));
jest.mock("../../hooks/Sync", () => ({
  useSync: () => ({ sync: { syncType: "WebDAV" }, updateSync: () => {} }),
  useSyncCaches: () => ({ dataCaches: {} }),
}));

// 選了斷句服務、氣泡顯示、WebDAV 之後才有的欄位也要畫出來；服務留一個就好，整份清單渲染很慢
const SETTING = {
  ...DEFAULT_SETTING,
  transApis: DEFAULT_SETTING.transApis.filter(
    ({ apiSlug }) => apiSlug === "OpenAI"
  ),
  tranboxSetting: { ...DEFAULT_SETTING.tranboxSetting, apiSlugs: ["OpenAI"] },
  subtitleSetting: {
    ...DEFAULT_SETTING.subtitleSetting,
    apiSlug: "OpenAI",
    segSlug: "OpenAI",
  },
  inputRule: { ...DEFAULT_SETTING.inputRule, apiSlug: "OpenAI" },
  mouseHoverSetting: {
    ...DEFAULT_SETTING.mouseHoverSetting,
    displayMode: "bubble",
  },
};

const PAGES = {
  "/": Setting,
  "/apis": Apis,
  "/rules": Rules,
  "/tranbox": Tranbox,
  "/subtitle": SubtitleSetting,
  "/mousehover": MouseHoverSetting,
  "/input": InputSetting,
  "/sync": SyncSetting,
};

let container;
let root;

const unmount = () => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
};

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

const mount = async (Component, tagName = "main") => {
  container = document.createElement(tagName);
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<Component />);
  });
  await flush();
};

const openAllGates = async () => {
  // 每一頁最多三層（分頁、規則的區塊、「更多」），多跑幾次無妨
  for (let i = 0; i < 6; i += 1) {
    act(() => openNextGate());
    await flush();
  }
};

/** 索引說有、頁面上卻找不到（或標籤對不上）的項目 */
const mismatches = (entries) =>
  entries
    .map(({ id, name, label, everyPage }) => {
      const target = findTarget(name, everyPage);
      if (!target) {
        return `${id}：找不到這個欄位`;
      }
      return frameOf(target).textContent.includes(label)
        ? ""
        : `${id}：旁邊的標籤不是 ${label}`;
    })
    .filter(Boolean);

beforeEach(() => {
  mockSetting = SETTING;
  mockIsExt = true;
  mockSideEffects.length = 0;
  window.location.hash = "";
});

afterEach(unmount);

const entriesOf = (path) =>
  SETTING_ENTRIES.filter((entry) => entry.name && entry.path === path);

test("有欄位的每一頁都在這裡檢查", () => {
  const paths = SETTING_ENTRIES.filter(
    ({ name, everyPage }) => name && !everyPage
  ).map(({ path }) => path);
  expect([...new Set(paths)].sort()).toEqual(Object.keys(PAGES).sort());
});

test.each(Object.entries(PAGES))(
  "%s 的每一格都在，標籤也對得上",
  async (path, Component) => {
    await mount(Component);
    await openAllGates();

    const entries = entriesOf(path).filter(
      ({ userscriptOnly }) => !userscriptOnly
    );
    expect(entries.length).toBeGreaterThan(0);
    expect(mismatches(entries)).toEqual([]);
  }
);

// 全域規則的「比對網址」固定是 *，改不了
const NOT_SEARCHABLE = { "/rules": ["pattern"] };

test.each(Object.entries(PAGES))(
  "%s 上看得到的每一格都搜尋得到",
  async (path, Component) => {
    await mount(Component);
    await openAllGates();

    const frames = entriesOf(path)
      .map(({ name }) => findTarget(name))
      .filter(Boolean)
      .map(frameOf);
    const missing = [...container.querySelectorAll("[name]")]
      .filter((element) => !frames.some((frame) => frame.contains(element)))
      .map((element) => element.getAttribute("name"));
    expect([...new Set(missing)]).toEqual(NOT_SEARCHABLE[path] || []);
  }
);

// 服務填好金鑰，模型清單才讀得了
const WITH_KEY = {
  ...SETTING,
  transApis: SETTING.transApis.map((api) => ({ ...api, key: "test-key" })),
};

// 跳過來時焦點停在整格的外框上（revealSetting.js 的 focusFrame）
const focusFrameOf = async (target) => {
  const frame = frameOf(target);
  frame.setAttribute("tabindex", "-1");
  act(() => frame.focus());
  await flush();
};

// 外框的焦點事件也會傳到裡面元件的 onFocus，可是使用者還沒進到輸入框
test.each(Object.entries(PAGES))(
  "%s 標出每一格時不送請求、不改設定",
  async (path, Component) => {
    mockSetting = WITH_KEY;
    await mount(Component);
    await openAllGates();
    // 有的頁面一打開就會補齊缺的設定，那和標出來無關
    mockSideEffects.length = 0;

    for (const { name } of entriesOf(path)) {
      const target = findTarget(name);
      if (target) {
        await focusFrameOf(target);
      }
    }
    act(() => document.activeElement.blur());
    await flush();
    expect(mockSideEffects).toEqual([]);
  }
);

test("標出「模型」時不讀模型清單，進到輸入框才帶著金鑰去讀", async () => {
  mockSetting = WITH_KEY;
  await mount(Apis);
  const target = findTarget("model");
  mockSideEffects.length = 0;

  await focusFrameOf(target);
  expect(document.activeElement).toBe(frameOf(target));
  expect(mockSideEffects).toEqual([]);

  act(() => target.focus());
  await flush();
  expect(mockSideEffects).toEqual(["讀模型清單"]);
});

test("油猴腳本版才有的翻譯框快速鍵也對得上，只有擴充功能才有的快取設定不在畫面上", async () => {
  mockIsExt = false;
  await mount(Tranbox);
  expect(
    mismatches(entriesOf("/tranbox").filter((entry) => entry.userscriptOnly))
  ).toEqual([]);
  unmount();

  await mount(Setting);
  const extOnly = entriesOf("/").filter((entry) => entry.extOnly);
  expect(extOnly.length).toBeGreaterThan(0);
  expect(extOnly.filter(({ name }) => findTarget(name))).toEqual([]);
});

test("「API 設定」的服務清單在畫面上：那個服務沒有某一格時改標這裡", async () => {
  await mount(Apis);
  expect(findTarget("apiList").textContent).toContain("OpenAI");
});

test("選著沒有串流的服務時，「API 設定」的每一格都有東西可以標：自己、控制它的，或服務清單", async () => {
  mockSetting = {
    ...SETTING,
    transApis: DEFAULT_SETTING.transApis.filter(
      ({ apiSlug }) => apiSlug === "Google2"
    ),
  };
  await mount(Apis);
  await openAllGates();
  expect(findTarget("useStream")).toBe(undefined);

  const lost = entriesOf("/apis").filter(
    ({ name, parents }) => ![name, ...parents].some((each) => findTarget(each))
  );
  expect(lost.map(({ id }) => id)).toEqual([]);
});

test("頁首的深色模式按鈕", async () => {
  await mount(DarkModeButton, "header");
  expect(findTarget("darkMode", true).tagName).toBe("BUTTON");
});
