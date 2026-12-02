/**
 * 背景頁把「停用 Origin 名單」寫成 DNR 動態規則：只接受單純的 http(s) 網址或網域、
 * 轉成有錨點的比對條件，其他項目略過並記錄。
 * 「停用 CSP 名單」2026-12 拿掉：設定裡留著的名單不套用，舊版加上的 CSP 規則（ID 1～9999）每次都清掉。
 */
import browser from "webextension-polyfill";
import { MSG_UPDATE_CSP, DEFAULT_SETTING } from "./config";
import { kissLog } from "./libs/log";
import { getSettingWithDefault } from "./libs/storage";

const mockListeners = {};

jest.mock("webextension-polyfill", () => {
  const listen = (name) => ({
    addListener: (cb) => {
      mockListeners[name] = cb;
    },
  });
  return {
    runtime: {
      onInstalled: listen("onInstalled"),
      onStartup: listen("onStartup"),
      onMessage: listen("onMessage"),
      onConnect: listen("onConnect"),
    },
    contextMenus: {
      removeAll: jest.fn(),
      create: jest.fn(),
    },
    declarativeNetRequest: {
      getDynamicRules: jest.fn(),
      updateDynamicRules: jest.fn(),
    },
  };
});

// config 會讀 LogLevel；背景頁啟動時會呼叫 logger.setLevel
jest.mock("./libs/log", () => ({
  kissLog: jest.fn(),
  logger: { setLevel: jest.fn() },
  LogLevel: { INFO: { value: 1 } },
}));
jest.mock("./views/Options/apiKeyOnboarding", () => ({
  markApiKeyNoticePending: jest.fn(),
}));
jest.mock("./libs/storage", () => ({
  getSettingWithDefault: jest.fn(),
  tryInitDefaultData: jest.fn(),
  runDataMigration: jest.fn(),
  migrateStoredTransApis: jest.fn(),
}));
jest.mock("./libs/sync", () => ({
  trySyncSettingAndRules: jest.fn(),
  trySyncRules: jest.fn(),
  syncData: jest.fn(),
}));
jest.mock("./libs/fetch", () => ({
  fetchHandle: jest.fn(),
  fetchStreamNative: jest.fn(),
}));
jest.mock("./libs/cache", () => ({
  tryClearCaches: jest.fn(),
  getHttpCache: jest.fn(),
  putHttpCache: jest.fn(),
  // 啟動與更新時清掉過期快取（libs/cache.js）
  pruneExpiredHttpCache: jest.fn(() => Promise.resolve(0)),
}));
jest.mock("./libs/msg", () => ({
  sendTabMsg: jest.fn(),
  getCurTabId: jest.fn(),
}));
jest.mock("./libs/subRules", () => ({ trySyncAllSubRules: jest.fn() }));
jest.mock("./libs/rules", () => ({ saveRule: jest.fn() }));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const dispatch = (action, args, sender = {}) =>
  mockListeners.onMessage({ action, args }, sender);

const appliedUpdate = () => {
  expect(
    browser.declarativeNetRequest.updateDynamicRules
  ).toHaveBeenCalledTimes(1);
  return browser.declarativeNetRequest.updateDynamicRules.mock.calls[0][0];
};

const filtersOf = (rules) => rules.map((rule) => rule.condition.urlFilter);

beforeAll(() => {
  require("./background");
});

beforeEach(() => {
  browser.declarativeNetRequest.getDynamicRules.mockResolvedValue([
    { id: 1 },
    { id: 2 },
    { id: 10000 },
  ]);
  browser.declarativeNetRequest.updateDynamicRules.mockResolvedValue(undefined);
  browser.contextMenus.removeAll.mockResolvedValue(undefined);
});

describe("CSP and Origin lists become anchored DNR rules", () => {
  // 舊版留下的 CSP 規則是 ID 1、2（見 beforeEach），Origin 規則是 10000
  test("a CSP list is no longer applied and old CSP rules are removed", async () => {
    await dispatch(MSG_UPDATE_CSP, {
      csplist: "https://github.com,\nexample.com",
    });

    expect(appliedUpdate()).toEqual({ removeRuleIds: [1, 2], addRules: [] });
    expect(kissLog).not.toHaveBeenCalledWith(
      expect.stringContaining("csplist"),
      expect.anything()
    );
  });

  test("an Origin list update replaces the Origin rules and clears old CSP rules", async () => {
    await dispatch(MSG_UPDATE_CSP, { orilist: "dict.youdao.com" });

    const { removeRuleIds, addRules } = appliedUpdate();
    expect(removeRuleIds).toEqual([1, 2, 10000]);
    expect(addRules).toHaveLength(1);
    expect(addRules[0].condition.urlFilter).toBe("||dict.youdao.com^");
    expect(addRules[0].action.requestHeaders).toEqual([
      { header: "Origin", operation: "set", value: "https://dict.youdao.com" },
    ]);
  });

  test("a list of only bad entries still clears the old rules", async () => {
    await dispatch(MSG_UPDATE_CSP, { orilist: "http" });

    expect(appliedUpdate()).toEqual({
      removeRuleIds: [1, 2, 10000],
      addRules: [],
    });
    expect(kissLog).toHaveBeenCalledWith(expect.stringContaining("orilist"), [
      "http",
    ]);
  });

  test("startup ignores a CSP list left in old settings and applies only the Origin list", async () => {
    getSettingWithDefault.mockResolvedValue({
      contextMenuType: 0,
      csplist: "https://github.com",
      orilist: DEFAULT_SETTING.orilist,
      subrulesList: [],
    });

    await mockListeners.onStartup();
    // onStartup 不等待 updateCspRules，讓排隊中的 Promise 跑完
    await new Promise((resolve) => setTimeout(resolve, 0));

    const { removeRuleIds, addRules } = appliedUpdate();
    expect(removeRuleIds).toEqual([1, 2, 10000]);
    expect(filtersOf(addRules)).toEqual(["|https://dict.youdao.com^"]);
    expect(addRules[0].condition.excludedInitiatorDomains).toEqual([
      "youdao.com",
    ]);
    expect(
      addRules.some((rule) => rule.action.responseHeaders !== undefined)
    ).toBe(false);
  });

  test("a DNR failure is logged instead of breaking the background page", async () => {
    const err = new Error("DNR unavailable");
    browser.declarativeNetRequest.updateDynamicRules.mockRejectedValue(err);

    await expect(
      dispatch(MSG_UPDATE_CSP, { orilist: "https://dict.youdao.com" })
    ).resolves.toBeUndefined();
    expect(kissLog).toHaveBeenCalledWith("update csp rules", err);
  });
});
