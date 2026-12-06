/**
 * useStorage 和「別處的寫入」之間的行為：用真正的 libs/storage.js，底下換成 chrome.storage 的替身。
 *
 * 要守住的事：開了很久的畫面（舊分頁裡的翻譯框、放著沒關的設定頁、第二個設定頁）
 * 不會用手上的舊資料蓋掉別處後來寫的東西（API 金鑰、模型、規則、收藏的單字）。
 */
import { StrictMode, act } from "react";
import { createRoot } from "react-dom/client";
import { useStorage } from "./Storage";
import { syncDataPolyfill } from "../libs/syncPolyfill";
import {
  createGate,
  fakeControl,
  flushEvents,
  listenerCount,
  peekStored,
  removeElsewhere,
  resetFakeStorage,
  seedStored,
  writeElsewhere,
  writeRawElsewhere,
  writesTo,
} from "../libs/fakeExtStorage.testUtils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock(
  "webextension-polyfill",
  () => require("../libs/fakeExtStorage.testUtils").fakeBrowser
);
jest.mock("../libs/client", () => ({ isExt: true, isGm: false }));
// hooks/Storage.js 的同步一律經由 syncPolyfill
jest.mock("../libs/syncPolyfill", () => ({ syncDataPolyfill: jest.fn() }));
jest.mock("../libs/log", () => ({
  ...jest.requireActual("../libs/log"),
  kissLog: jest.fn(),
}));

const KEY = "test_setting";
const SYNC_KEY = "kiss-setting_v2.json";
const DEFAULT = { isDefault: true };

const roots = [];

/**
 * 掛一個用 useStorage 的元件，代表一個畫面（一個分頁、一個設定頁）。
 * 同一個測試裡掛兩個，就是兩個畫面共用同一份儲存。
 */
function mountHook({ key = KEY, defaultVal = DEFAULT, strict = false } = {}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const view = { renders: 0, current: null };

  function Host() {
    view.renders += 1;
    view.current = useStorage(key, defaultVal, SYNC_KEY);
    return null;
  }

  act(() => {
    root.render(
      strict ? (
        <StrictMode>
          <Host />
        </StrictMode>
      ) : (
        <Host />
      )
    );
  });
  const entry = { root, mounted: true };
  roots.push(entry);
  view.unmount = () => {
    if (!entry.mounted) return;
    entry.mounted = false;
    act(() => root.unmount());
  };
  return view;
}

// 讓讀寫的 Promise 與 React 的更新都跑完
async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mountLoaded(options) {
  const view = mountHook(options);
  await settle();
  expect(view.current.isLoading).toBe(false);
  return view;
}

const afterSyncDebounce = async () => {
  act(() => {
    jest.advanceTimersByTime(3000);
  });
  await settle();
};

beforeEach(() => {
  jest.useFakeTimers();
  resetFakeStorage();
  globalThis.__KISS_CONTEXT__ = "options";
  syncDataPolyfill.mockResolvedValue(undefined);
});

afterEach(() => {
  roots.splice(0).forEach((entry) => {
    if (entry.mounted) act(() => entry.root.unmount());
  });
  delete globalThis.__KISS_CONTEXT__;
  jest.useRealTimers();
});

describe("別處寫入時接手新值", () => {
  test("狀態跟著更新；不寫回、也不排程雲端同步", async () => {
    seedStored(KEY, { key: "sk-old", darkMode: "light" });
    const view = await mountLoaded();

    act(() => writeElsewhere(KEY, { key: "sk-new", darkMode: "light" }));
    await afterSyncDebounce();

    expect(view.current.data).toEqual({ key: "sk-new", darkMode: "light" });
    expect(writesTo(KEY)).toEqual([]);
    expect(syncDataPolyfill).not.toHaveBeenCalled();
  });

  test("之後再 update：寫入的是合併了新值的整份資料，別處寫的金鑰還在", async () => {
    seedStored(KEY, { key: "sk-old", darkMode: "light" });
    const view = await mountLoaded();

    act(() => writeElsewhere(KEY, { key: "sk-new", darkMode: "light" }));
    await settle();
    act(() => view.current.update({ darkMode: "dark" }));
    await settle();

    expect(peekStored(KEY)).toEqual({ key: "sk-new", darkMode: "dark" });
    expect(writesTo(KEY)).toEqual([{ key: "sk-new", darkMode: "dark" }]);
  });

  test("自己寫入後收到的通知不會多寫一次，也不會多畫一次", async () => {
    seedStored(KEY, { n: 1 });
    const view = await mountLoaded();

    act(() => view.current.save({ n: 2 }));
    await settle();
    const rendersAfterSave = view.renders;
    await afterSyncDebounce();

    expect(view.current.data).toEqual({ n: 2 });
    expect(writesTo(KEY)).toEqual([{ n: 2 }]);
    expect(view.renders).toBe(rendersAfterSave);
  });

  test("通知比寫入的回應晚到也一樣：不多寫、不多畫", async () => {
    seedStored(KEY, { n: 1 });
    const view = await mountLoaded();
    fakeControl.holdEvents = true;

    act(() => view.current.save({ n: 2 }));
    await settle();
    const rendersAfterSave = view.renders;
    act(() => flushEvents());
    await settle();

    expect(view.current.data).toEqual({ n: 2 });
    expect(writesTo(KEY)).toEqual([{ n: 2 }]);
    expect(view.renders).toBe(rendersAfterSave);
  });

  test("內容沒變的欄位沿用原本的物件（設定頁的表單靠物件引用判斷要不要重設）", async () => {
    const apis = [
      { apiSlug: "OpenAI", key: "sk-1" },
      { apiSlug: "DeepL", key: "" },
    ];
    seedStored(KEY, { transApis: apis, subtitle: { on: true }, blacklist: "" });
    const view = await mountLoaded();
    const before = view.current.data;

    // 別處只改了黑名單
    act(() =>
      writeElsewhere(KEY, {
        transApis: apis,
        subtitle: { on: true },
        blacklist: "example.com",
      })
    );
    await settle();

    const after = view.current.data;
    expect(after).not.toBe(before);
    expect(after.blacklist).toBe("example.com");
    expect(after.transApis).toBe(before.transApis);
    expect(after.subtitle).toBe(before.subtitle);
  });

  test("清單裡只改了一筆：其他項目沿用原本的物件，前面插入一筆也一樣", async () => {
    const rules = [
      { pattern: "a.com", transOpen: "true" },
      { pattern: "b.com", transOpen: "false" },
    ];
    seedStored(KEY, rules);
    const view = await mountLoaded({ defaultVal: [] });
    const [ruleA, ruleB] = view.current.data;

    // 背景頁在最前面存了一條新規則，並改了 b.com
    act(() =>
      writeElsewhere(KEY, [
        { pattern: "new.com", transOpen: "true" },
        { pattern: "a.com", transOpen: "true" },
        { pattern: "b.com", transOpen: "true" },
      ])
    );
    await settle();

    const after = view.current.data;
    expect(after.map((rule) => rule.pattern)).toEqual([
      "new.com",
      "a.com",
      "b.com",
    ]);
    expect(after[1]).toBe(ruleA);
    expect(after[2]).not.toBe(ruleB);
    expect(after[2].transOpen).toBe("true");
  });

  test("設定裡的服務清單只改了一個服務：其他服務的物件不變", async () => {
    seedStored(KEY, {
      transApis: [
        { apiSlug: "OpenAI", key: "sk-1" },
        { apiSlug: "DeepL", key: "" },
      ],
    });
    const view = await mountLoaded();
    const [openai, deepl] = view.current.data.transApis;

    act(() =>
      writeElsewhere(KEY, {
        transApis: [
          { apiSlug: "OpenAI", key: "sk-1" },
          { apiSlug: "DeepL", key: "dl-2" },
        ],
      })
    );
    await settle();

    expect(view.current.data.transApis[0]).toBe(openai);
    expect(view.current.data.transApis[1]).not.toBe(deepl);
    expect(view.current.data.transApis[1].key).toBe("dl-2");
  });

  test("欄位名稱是 __proto__ 或 constructor（收藏的單字）也照一般欄位處理", async () => {
    seedStored(KEY, { apple: { createdAt: 1 } });
    const view = await mountLoaded({ defaultVal: {} });

    // 用 JSON 字串建立，__proto__ 才會是一般欄位
    const next = JSON.parse(
      '{"apple":{"createdAt":1},"__proto__":{"createdAt":2},"constructor":{"createdAt":3}}'
    );
    act(() => writeElsewhere(KEY, next));
    await settle();

    expect(Object.keys(view.current.data).sort()).toEqual([
      "__proto__",
      "apple",
      "constructor",
    ]);
    expect(Object.getPrototypeOf(view.current.data)).toBe(Object.prototype);
  });

  test("鍵被別處刪除：回到預設值，不把預設值寫進儲存", async () => {
    seedStored(KEY, { n: 1 });
    const view = await mountLoaded();

    act(() => removeElsewhere(KEY));
    await settle();

    expect(view.current.data).toEqual(DEFAULT);
    expect(peekStored(KEY)).toBeUndefined();
    expect(writesTo(KEY)).toEqual([]);
  });

  test("別處寫進無法解析的內容：當成沒有值，回到預設值、不寫入", async () => {
    seedStored(KEY, { n: 1 });
    const view = await mountLoaded();

    act(() => writeRawElsewhere(KEY, "{not json"));
    await settle();

    expect(view.current.data).toEqual(DEFAULT);
    expect(writesTo(KEY)).toEqual([]);
  });

  test("卸載後取消訂閱；StrictMode 重跑 effect 也只留一個監聽", async () => {
    seedStored(KEY, { n: 1 });
    const view = await mountLoaded({ strict: true });
    expect(listenerCount()).toBe(1);

    view.unmount();
    expect(listenerCount()).toBe(0);
  });

  test("自己呼叫 remove 之後維持 null，不會被刪除的通知換回預設值", async () => {
    seedStored(KEY, { n: 1 });
    const view = await mountLoaded();

    await act(async () => {
      await view.current.remove();
    });
    await settle();

    expect(view.current.data).toBeNull();
    expect(peekStored(KEY)).toBeUndefined();
  });

  test("reload 讀到的值不寫回、不同步", async () => {
    seedStored(KEY, { n: 1 });
    const view = await mountLoaded();
    fakeControl.dropEvents = true; // 這個畫面沒收到通知
    writeElsewhere(KEY, { n: 2 });

    await act(async () => {
      await view.current.reload();
    });
    await afterSyncDebounce();

    expect(view.current.data).toEqual({ n: 2 });
    expect(writesTo(KEY)).toEqual([]);
    expect(syncDataPolyfill).not.toHaveBeenCalled();
  });
});

describe("通知和自己的寫入交錯時，畫面最後和儲存一致", () => {
  test("較舊那次寫入的通知晚到，不會把較新的修改改回去", async () => {
    seedStored(KEY, { text: "" });
    const view = await mountLoaded();
    fakeControl.holdEvents = true;

    act(() => view.current.save({ text: "a" }));
    await settle();
    // 第二次寫入還在路上
    const gate = createGate();
    fakeControl.beforeSet = () => gate.promise;
    act(() => view.current.save({ text: "ab" }));
    await settle();

    // 這時第一次寫入的通知才到
    act(() => flushEvents());
    await settle();
    expect(view.current.data).toEqual({ text: "ab" });

    fakeControl.beforeSet = null;
    await act(async () => gate.open());
    await settle();
    act(() => flushEvents());
    await settle();

    expect(view.current.data).toEqual({ text: "ab" });
    expect(peekStored(KEY)).toEqual({ text: "ab" });
    expect(writesTo(KEY)).toEqual([{ text: "a" }, { text: "ab" }]);
  });

  test("別處先寫、自己後寫，兩個通知依序晚到：最後畫面是自己寫的那一份，和儲存一致", async () => {
    seedStored(KEY, { who: "start" });
    const view = await mountLoaded();
    fakeControl.holdEvents = true;

    writeElsewhere(KEY, { who: "B" });
    act(() => view.current.save({ who: "A" }));
    await settle();
    expect(peekStored(KEY)).toEqual({ who: "A" });

    act(() => flushEvents());
    await settle();

    expect(view.current.data).toEqual({ who: "A" });
    expect(peekStored(KEY)).toEqual({ who: "A" });
    // 沒有為了「改回來」再寫一次
    expect(writesTo(KEY)).toEqual([{ who: "A" }]);
  });

  test("自己的寫入還沒回應時別處又寫了：以儲存裡最後的值為準", async () => {
    seedStored(KEY, { who: "start" });
    const view = await mountLoaded();

    const gate = createGate();
    fakeControl.afterSet = () => gate.promise;
    act(() => view.current.save({ who: "A" }));
    await settle();
    fakeControl.afterSet = null;
    // A 已經寫進去、回應還沒到；這時 B 寫入
    act(() => writeElsewhere(KEY, { who: "B" }));
    await settle();
    expect(view.current.data).toEqual({ who: "A" });

    await act(async () => gate.open());
    await settle();

    expect(view.current.data).toEqual({ who: "B" });
    expect(peekStored(KEY)).toEqual({ who: "B" });
    expect(writesTo(KEY)).toEqual([{ who: "A" }]);
  });

  test("自己的寫入比別處晚落地：畫面維持自己寫的，和儲存一致", async () => {
    seedStored(KEY, { who: "start" });
    const view = await mountLoaded();

    const gate = createGate();
    fakeControl.beforeSet = () => gate.promise;
    act(() => view.current.save({ who: "A" }));
    await settle();
    fakeControl.beforeSet = null;
    act(() => writeElsewhere(KEY, { who: "B" }));
    await settle();

    await act(async () => gate.open());
    await settle();

    expect(view.current.data).toEqual({ who: "A" });
    expect(peekStored(KEY)).toEqual({ who: "A" });
  });

  test("初次載入的回應晚到、這段期間別處寫入了：最後是別處寫的新值，不是晚到的舊值", async () => {
    seedStored(KEY, { key: "sk-old" });
    const gate = createGate();
    fakeControl.afterGet = () => gate.promise;
    const view = mountHook();
    await settle();
    fakeControl.afterGet = null;

    act(() => writeElsewhere(KEY, { key: "sk-new" }));
    await settle();
    await act(async () => gate.open());
    await settle();

    expect(view.current.isLoading).toBe(false);
    expect(view.current.data).toEqual({ key: "sk-new" });
    expect(writesTo(KEY)).toEqual([]);
  });

  test("兩個畫面：一個存了金鑰，另一個之後改別的欄位，金鑰還在", async () => {
    seedStored(KEY, { key: "", darkMode: "light" });
    const tabA = await mountLoaded();
    const tabB = await mountLoaded();

    act(() => tabB.current.update({ key: "sk-pasted" }));
    await settle();
    act(() => tabA.current.update({ darkMode: "dark" }));
    await settle();

    expect(peekStored(KEY)).toEqual({ key: "sk-pasted", darkMode: "dark" });
    expect(tabA.current.data).toEqual({ key: "sk-pasted", darkMode: "dark" });
    expect(tabB.current.data).toEqual({ key: "sk-pasted", darkMode: "dark" });
  });

  test("兩個畫面各自收到對方的寫入後不會互相寫來寫去", async () => {
    seedStored(KEY, { n: 0 });
    const tabA = await mountLoaded();
    const tabB = await mountLoaded();

    act(() => tabA.current.save({ n: 1 }));
    await settle();
    act(() => tabB.current.save({ n: 2 }));
    await afterSyncDebounce();

    expect(writesTo(KEY)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(tabA.current.data).toEqual({ n: 2 });
    expect(tabB.current.data).toEqual({ n: 2 });
  });

  test("儲存裡沒有值：第一個畫面寫入預設值，其他畫面收到通知也不會再寫", async () => {
    const tabA = await mountLoaded();
    const tabB = await mountLoaded();

    expect(peekStored(KEY)).toEqual(DEFAULT);
    expect(tabA.current.data).toEqual(DEFAULT);
    expect(tabB.current.data).toEqual(DEFAULT);
    // 只有第一個畫面寫了一次預設值
    expect(writesTo(KEY)).toEqual([DEFAULT]);
  });
});

describe("saveFresh / updateFresh：先讀儲存裡最新的值再改", () => {
  test("舊畫面（沒收到通知）只改深色模式：之後才存的金鑰還在，而且只寫一次", async () => {
    seedStored(KEY, { key: "sk-old", darkMode: "light" });
    const oldTab = await mountLoaded();
    fakeControl.dropEvents = true;
    writeElsewhere(KEY, { key: "sk-new", darkMode: "light", consent: false });

    let changed;
    await act(async () => {
      changed = await oldTab.current.updateFresh({ darkMode: "dark" });
    });
    await settle();

    expect(changed).toBe(true);
    expect(peekStored(KEY)).toEqual({
      key: "sk-new",
      darkMode: "dark",
      consent: false,
    });
    expect(writesTo(KEY)).toEqual([
      { key: "sk-new", darkMode: "dark", consent: false },
    ]);
    // 畫面也換成最新的整份資料
    expect(oldTab.current.data).toEqual({
      key: "sk-new",
      darkMode: "dark",
      consent: false,
    });
  });

  test("傳函式時拿到的是儲存裡最新的值，不是畫面上的舊值", async () => {
    seedStored(KEY, { blacklist: "a.com", key: "sk-old" });
    const oldTab = await mountLoaded();
    fakeControl.dropEvents = true;
    writeElsewhere(KEY, { blacklist: "a.com\nb.com", key: "sk-new" });

    const updater = jest.fn((pre) => ({
      ...pre,
      blacklist: `${pre.blacklist}\nc.com`,
    }));
    await act(async () => {
      await oldTab.current.updateFresh(updater);
    });

    expect(updater).toHaveBeenCalledWith({
      blacklist: "a.com\nb.com",
      key: "sk-new",
    });
    expect(peekStored(KEY)).toEqual({
      blacklist: "a.com\nb.com\nc.com",
      key: "sk-new",
    });
  });

  test("saveFresh（清單型資料）：別處加的項目不會被舊畫面的清單蓋掉", async () => {
    seedStored(KEY, { apple: { createdAt: 1 } });
    const oldTab = await mountLoaded({ defaultVal: {} });
    fakeControl.dropEvents = true;
    writeElsewhere(KEY, { apple: { createdAt: 1 }, banana: { createdAt: 2 } });

    await act(async () => {
      await oldTab.current.saveFresh((prev) => ({
        ...prev,
        cherry: { createdAt: 3 },
      }));
    });

    expect(Object.keys(peekStored(KEY))).toEqual(["apple", "banana", "cherry"]);
    expect(Object.keys(oldTab.current.data)).toEqual([
      "apple",
      "banana",
      "cherry",
    ]);
  });

  test("接連兩次修改都會生效（排隊執行），兩個元件各改一項也一樣", async () => {
    seedStored(KEY, { a: 0, b: 0, c: 0 });
    const boxA = await mountLoaded();
    const boxB = await mountLoaded();
    // 讀取慢一拍：沒有排隊的話三次都讀到同一份舊值
    const gate = createGate();
    fakeControl.beforeGet = () => gate.promise;

    let results;
    await act(async () => {
      const pending = Promise.all([
        boxA.current.updateFresh({ a: 1 }),
        boxA.current.updateFresh((pre) => ({ b: pre.b + 1 })),
        boxB.current.updateFresh({ c: 1 }),
      ]);
      gate.open();
      results = await pending;
    });
    await settle();

    expect(results).toEqual([true, true, true]);
    expect(peekStored(KEY)).toEqual({ a: 1, b: 1, c: 1 });
    expect(boxA.current.data).toEqual({ a: 1, b: 1, c: 1 });
    expect(boxB.current.data).toEqual({ a: 1, b: 1, c: 1 });
  });

  test("內容沒變：不寫入、回傳 false，但畫面換成儲存裡最新的值", async () => {
    seedStored(KEY, { darkMode: "dark", key: "sk-old" });
    const oldTab = await mountLoaded();
    fakeControl.dropEvents = true;
    writeElsewhere(KEY, { darkMode: "dark", key: "sk-new" });

    let changed;
    await act(async () => {
      changed = await oldTab.current.updateFresh({ darkMode: "dark" });
    });

    expect(changed).toBe(false);
    expect(writesTo(KEY)).toEqual([]);
    expect(oldTab.current.data).toEqual({ darkMode: "dark", key: "sk-new" });
  });

  test("儲存裡沒有值時以預設值為底", async () => {
    const view = await mountLoaded();
    fakeControl.dropEvents = true;
    removeElsewhere(KEY);

    await act(async () => {
      await view.current.updateFresh({ darkMode: "dark" });
    });

    expect(peekStored(KEY)).toEqual({ isDefault: true, darkMode: "dark" });
  });

  test("讀寫失敗（擴充功能重新載入後的舊分頁）：不丟錯、回傳 false、畫面不變、沒有寫入", async () => {
    seedStored(KEY, { darkMode: "light", key: "sk-1" });
    const oldTab = await mountLoaded();
    const before = oldTab.current.data;
    fakeControl.failWith = new Error("Extension context invalidated.");

    let changed = "not set";
    await act(async () => {
      changed = await oldTab.current.updateFresh({ darkMode: "dark" });
    });
    await settle();

    expect(changed).toBe(false);
    expect(oldTab.current.data).toBe(before);
    expect(peekStored(KEY)).toEqual({ darkMode: "light", key: "sk-1" });
  });

  test("寫入後由通知接手，不會再整份寫一次；通知晚到也一樣", async () => {
    seedStored(KEY, { darkMode: "light" });
    const view = await mountLoaded();
    fakeControl.holdEvents = true;

    await act(async () => {
      await view.current.updateFresh({ darkMode: "dark" });
    });
    await settle();
    expect(view.current.data).toEqual({ darkMode: "dark" });
    const rendersBeforeEvent = view.renders;

    act(() => flushEvents());
    await afterSyncDebounce();

    expect(writesTo(KEY)).toEqual([{ darkMode: "dark" }]);
    expect(view.renders).toBe(rendersBeforeEvent);
  });

  test("等待讀寫的期間別處又寫了更新的值：不會被自己那次的結果蓋回去", async () => {
    seedStored(KEY, { darkMode: "light", n: 0 });
    const view = await mountLoaded();

    const gate = createGate();
    fakeControl.afterSet = () => gate.promise;
    let pending;
    act(() => {
      pending = view.current.updateFresh({ darkMode: "dark" });
    });
    await settle();
    fakeControl.afterSet = null;
    // 自己的寫入已落地（通知也到了），回應還沒回來；這時別處又改了 n
    act(() => writeElsewhere(KEY, { darkMode: "dark", n: 1 }));
    await settle();

    await act(async () => {
      gate.open();
      await pending;
    });
    await settle();

    expect(view.current.data).toEqual({ darkMode: "dark", n: 1 });
    expect(peekStored(KEY)).toEqual({ darkMode: "dark", n: 1 });
  });

  test("設定頁用 saveFresh 一樣會排程雲端同步", async () => {
    seedStored(KEY, { apple: { createdAt: 1 } });
    const view = await mountLoaded({ defaultVal: {} });

    await act(async () => {
      await view.current.saveFresh({});
    });
    await afterSyncDebounce();

    expect(syncDataPolyfill).toHaveBeenCalledTimes(1);
    expect(syncDataPolyfill).toHaveBeenCalledWith(SYNC_KEY, {});
  });

  test("設定頁以外不排程雲端同步；內容沒變時設定頁也不同步", async () => {
    seedStored(KEY, { apple: { createdAt: 1 } });
    const optionsView = await mountLoaded({ defaultVal: {} });
    await act(async () => {
      await optionsView.current.saveFresh((prev) => ({ ...prev }));
    });
    await afterSyncDebounce();
    expect(syncDataPolyfill).not.toHaveBeenCalled();

    globalThis.__KISS_CONTEXT__ = "content";
    await act(async () => {
      await optionsView.current.saveFresh({});
    });
    await afterSyncDebounce();
    expect(peekStored(KEY)).toEqual({});
    expect(syncDataPolyfill).not.toHaveBeenCalled();
  });
});
