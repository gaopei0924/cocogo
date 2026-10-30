/**
 * 新安裝預設規則只寫給真正的新使用者。
 *
 * 擴充功能有安裝事件（background 呼叫 tryInitDefaultData）；油猴腳本沒有，
 * 改在第一次執行時呼叫 tryInitFirstRunRules。兩條路徑都不能讓
 * 「已在用、但從沒存過規則」的使用者被默默換成閱讀樣式。
 */
import {
  GLOBLA_RULE,
  INSTALL_DEFAULT_RULES,
  OPT_STYLE_HIGHLIGHT,
  OPT_STYLE_NONE,
  OPT_STYLE_READING,
  STOKEY_RULES,
  STOKEY_SETTING,
} from "../config";
import {
  getRules,
  getRulesWithDefault,
  tryInitDefaultData,
  tryInitFirstRunRules,
} from "./storage";
import { matchRule } from "./rules";

// 本測試走 localStorage 路徑，不需要真實的 browser API
jest.mock("webextension-polyfill", () => ({}));

jest.mock("./subRules", () => ({
  loadOrFetchSubRules: jest.fn(),
}));

jest.mock("./sync", () => ({
  trySyncRules: jest.fn(),
}));

const match = () =>
  matchRule("https://example.com/book", {
    injectRules: false,
    subrulesList: [],
  });

const storeJson = (key, value) =>
  window.localStorage.setItem(key, JSON.stringify(value));

describe("沒有存過規則時的退路", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("getRules() 回 null 時，比對結果是「無」樣式", async () => {
    expect(await getRules()).toBeNull();
    expect((await getRulesWithDefault())[0].textStyle).toBe(OPT_STYLE_NONE);

    const rule = await match();
    expect(rule.textStyle).toBe(OPT_STYLE_NONE);
  });
});

describe("擴充功能安裝時寫入的預設（tryInitDefaultData）", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("新安裝寫入閱讀樣式的規則", async () => {
    await tryInitDefaultData("zh_TW");

    expect(await getRules()).toEqual(INSTALL_DEFAULT_RULES);
    expect((await match()).textStyle).toBe(OPT_STYLE_READING);
  });

  test("已存的規則不會被覆蓋（每次更新也會呼叫這支）", async () => {
    const saved = [{ ...GLOBLA_RULE, textStyle: OPT_STYLE_NONE }];
    storeJson(STOKEY_RULES, saved);

    await tryInitDefaultData("zh_TW");

    expect(await getRules()).toEqual(saved);
    expect((await match()).textStyle).toBe(OPT_STYLE_NONE);
  });
});

describe("油猴腳本第一次執行（tryInitFirstRunRules）", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("設定與規則都沒有：當成新安裝，寫入閱讀樣式", async () => {
    await expect(tryInitFirstRunRules()).resolves.toBe(true);

    expect(await getRules()).toEqual(INSTALL_DEFAULT_RULES);
    expect((await match()).textStyle).toBe(OPT_STYLE_READING);
  });

  test("已存過設定但沒存過規則（舊使用者）：不寫入，維持「無」", async () => {
    storeJson(STOKEY_SETTING, { uiLang: "zh_TW" });

    await expect(tryInitFirstRunRules()).resolves.toBe(false);

    expect(await getRules()).toBeNull();
    expect((await match()).textStyle).toBe(OPT_STYLE_NONE);
  });

  test("已存過規則：不覆蓋", async () => {
    const saved = [{ ...GLOBLA_RULE, textStyle: OPT_STYLE_HIGHLIGHT }];
    storeJson(STOKEY_RULES, saved);

    await expect(tryInitFirstRunRules()).resolves.toBe(false);

    expect(await getRules()).toEqual(saved);
  });

  test("重複執行結果不變：第二頁不會再寫一次", async () => {
    await tryInitFirstRunRules();
    // 使用者改成別的樣式後，下一頁再跑一次也不能被蓋回去
    const changed = [{ ...GLOBLA_RULE, textStyle: OPT_STYLE_HIGHLIGHT }];
    storeJson(STOKEY_RULES, changed);

    await expect(tryInitFirstRunRules()).resolves.toBe(false);
    expect(await getRules()).toEqual(changed);
  });
});
