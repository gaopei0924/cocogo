/**
 * 背景頁的訊息處理器：
 * - 規則與設定的雲端同步改由背景頁執行，content.js 才不必打包 webdav。
 * - 注入 CSS 要落在發出訊息的那個分頁與 frame，而不是目前作用中的分頁；
 *   用 scripting.insertCSS（不在網頁主環境執行程式），沒有 scripting 的 MV2 退回 tabs.insertCSS。
 * - 🔒 跨 frame 指令轉發：只接受分頁內容腳本送來的可轉發動作，清理參數後廣播給同分頁所有 frame。
 */
import browser from "webextension-polyfill";
import {
  KV_RULES_KEY,
  KV_SETTING_KEY,
  KV_WORDS_KEY,
  MSG_GET_HTTPCACHE,
  MSG_INJECT_CSS,
  MSG_OPEN_OPTIONS,
  MSG_PUT_HTTPCACHE,
  MSG_OPEN_TRANBOX,
  MSG_RELAY_TO_FRAMES,
  MSG_SAVE_RULE,
  MSG_SYNC_DATA,
  MSG_SYNC_RULES,
  MSG_TRANS_GETRULE,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_TOGGLE,
  MSG_TRANS_TOP_STATE,
  MSG_UPDATE_ICON,
} from "./config";
import { syncData, trySyncRules } from "./libs/sync";
import { saveRule } from "./libs/rules";
import { getCurTabId } from "./libs/msg";
import { getHttpCache, putHttpCache } from "./libs/cache";

const mockListeners = {};

jest.mock("webextension-polyfill", () => {
  const listen = (name) => ({
    addListener: (cb) => {
      mockListeners[name] = cb;
    },
  });
  return {
    runtime: {
      openOptionsPage: jest.fn(),
      getURL: (path) => `chrome-extension://cocogo/${path}`,
      onInstalled: listen("onInstalled"),
      onStartup: listen("onStartup"),
      onMessage: listen("onMessage"),
      onConnect: listen("onConnect"),
    },
    scripting: {
      executeScript: jest.fn(),
      insertCSS: jest.fn(),
    },
    tabs: {
      create: jest.fn(),
      insertCSS: jest.fn(),
      sendMessage: jest.fn(),
    },
    action: {
      setIcon: jest.fn(),
    },
  };
});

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
}));
jest.mock("./libs/msg", () => ({
  sendTabMsg: jest.fn(),
  getCurTabId: jest.fn(),
}));
jest.mock("./libs/subRules", () => ({ trySyncAllSubRules: jest.fn() }));
jest.mock("./libs/rules", () => ({ saveRule: jest.fn() }));
jest.mock("./libs/injector", () => ({
  injectInternalCss: jest.fn(),
}));
jest.mock("./libs/builtinAI", () => ({
  chromeDetect: jest.fn(),
  chromeTranslate: jest.fn(),
}));

const dispatch = (action, args, sender = {}) =>
  mockListeners.onMessage({ action, args }, sender);

beforeAll(() => {
  require("./background");
});

describe("cloud sync on behalf of content scripts and extension pages", () => {
  test("syncs the user rules", async () => {
    trySyncRules.mockResolvedValue(undefined);

    await dispatch(MSG_SYNC_RULES);

    expect(trySyncRules).toHaveBeenCalledTimes(1);
  });

  test("returns the sync result to the page that asked", async () => {
    const remote = { value: { remote: true }, isNew: true };
    syncData.mockResolvedValue(remote);

    await expect(
      dispatch(MSG_SYNC_DATA, { key: KV_SETTING_KEY, value: { local: true } })
    ).resolves.toBe(remote);
    expect(syncData).toHaveBeenCalledWith(KV_SETTING_KEY, { local: true });
  });

  test.each([KV_SETTING_KEY, KV_RULES_KEY, KV_WORDS_KEY])(
    "accepts the %s sync file",
    async (key) => {
      syncData.mockResolvedValue(undefined);

      await dispatch(MSG_SYNC_DATA, { key, value: {} });

      expect(syncData).toHaveBeenCalledWith(key, {});
    }
  );

  test("passes a sync failure back to the page", async () => {
    syncData.mockRejectedValue(new Error("sync data got err"));

    await expect(
      dispatch(MSG_SYNC_DATA, { key: KV_SETTING_KEY, value: {} })
    ).rejects.toThrow("sync data got err");
  });

  test("refuses to sync an unknown file", async () => {
    await expect(
      dispatch(MSG_SYNC_DATA, { key: "../other.json", value: {} })
    ).rejects.toThrow();
    await expect(dispatch(MSG_SYNC_DATA)).rejects.toThrow();
    expect(syncData).not.toHaveBeenCalled();
  });

  test("a rule saved through the background is synced by the background", async () => {
    saveRule.mockResolvedValue({ pattern: "example.com", removed: false });
    const values = { transOpen: "true" };

    await expect(
      dispatch(
        MSG_SAVE_RULE,
        { pattern: "example.com", values },
        { tab: { id: 1, url: "https://example.com/a" } }
      )
    ).resolves.toEqual({ pattern: "example.com", removed: false });

    expect(saveRule).toHaveBeenCalledWith(
      {
        href: "https://example.com/a",
        pattern: "example.com",
        values,
        inPlace: false,
      },
      trySyncRules
    );
  });
});

// 🔒 網頁內的 Cocogo 面板請背景頁存規則：網址用瀏覽器給的 sender，網域只能是這個網址的選項
describe("saving a site rule for the in-page panel", () => {
  const SENDER = { tab: { id: 3, url: "https://readnow.kobo.com/book/1" } };

  beforeEach(() => {
    saveRule.mockReset();
    saveRule.mockResolvedValue({ pattern: "readnow.kobo.com", removed: false });
  });

  test("uses the tab url from the browser, not one from the message", async () => {
    await dispatch(
      MSG_SAVE_RULE,
      {
        href: "https://evil.example/",
        pattern: "*.kobo.com",
        values: { transOpen: "true" },
        inPlace: true,
      },
      SENDER
    );

    expect(saveRule).toHaveBeenCalledWith(
      {
        href: SENDER.tab.url,
        pattern: "*.kobo.com",
        values: { transOpen: "true" },
        inPlace: true,
      },
      trySyncRules
    );
  });

  // 分頁的網址會帶著帳號密碼，網頁自己的 location.href 沒有
  test("leaves the login out of the tab url", async () => {
    await dispatch(
      MSG_SAVE_RULE,
      { pattern: "http://nas/", values: { transOpen: "true" }, inPlace: true },
      { tab: { id: 3, url: "http://admin:pw@nas/photos" } }
    );

    expect(saveRule.mock.calls[0][0].href).toBe("http://nas/photos");
  });

  test.each([
    ["another site", "evil.example"],
    ["every site", "*"],
    ["a non-string pattern", ["readnow.kobo.com"]],
  ])("refuses a pattern for %s", async (_, pattern) => {
    await expect(
      dispatch(
        MSG_SAVE_RULE,
        { pattern, values: { transOpen: "true" } },
        SENDER
      )
    ).rejects.toThrow();
    expect(saveRule).not.toHaveBeenCalled();
  });

  test("refuses a message that does not come from a tab", async () => {
    await expect(
      dispatch(MSG_SAVE_RULE, {
        pattern: "readnow.kobo.com",
        values: { transOpen: "true" },
      })
    ).rejects.toThrow();
    expect(saveRule).not.toHaveBeenCalled();
  });

  test("only a real true turns on the switch mode", async () => {
    await dispatch(
      MSG_SAVE_RULE,
      { pattern: "readnow.kobo.com", values: {}, inPlace: "yes" },
      SENDER
    );

    expect(saveRule.mock.calls[0][0].inPlace).toBe(false);
  });
});

describe("custom CSS injection", () => {
  const CSS = ".ad { display: none; }";
  const { insertCSS } = browser.scripting;

  beforeEach(() => {
    browser.scripting.insertCSS = insertCSS;
    insertCSS.mockResolvedValue(undefined);
    browser.tabs.insertCSS.mockResolvedValue(undefined);
    getCurTabId.mockResolvedValue(99);
  });

  afterEach(() => {
    browser.scripting.insertCSS = insertCSS;
  });

  const injectedTarget = () => insertCSS.mock.calls[0][0].target;

  test("lands in the frame that asked, even when its tab is in the background", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 3 });

    expect(insertCSS).toHaveBeenCalledWith({
      target: { tabId: 7, frameIds: [3] },
      css: CSS,
    });
    expect(getCurTabId).not.toHaveBeenCalled();
  });

  test("does not run any code in the page's main world", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 3 });

    expect(browser.scripting.executeScript).not.toHaveBeenCalled();
  });

  test("the top frame (frameId 0) is targeted on its own", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 0 });

    expect(injectedTarget()).toEqual({ tabId: 7, frameIds: [0] });
  });

  test("without a frame id it covers every frame of the sender's tab", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 } });

    expect(injectedTarget()).toEqual({ tabId: 7, allFrames: true });
  });

  test("a sender outside any tab falls back to the active tab", async () => {
    await dispatch(MSG_INJECT_CSS, CSS, { id: "extension-id" });

    expect(injectedTarget()).toEqual({ tabId: 99, allFrames: true });
  });

  test.each([undefined, "", "   ", 42, { css: CSS }])(
    "injects nothing for %p",
    async (args) => {
      await dispatch(MSG_INJECT_CSS, args, { tab: { id: 7 }, frameId: 3 });

      expect(insertCSS).not.toHaveBeenCalled();
      expect(browser.tabs.insertCSS).not.toHaveBeenCalled();
    }
  );

  test("an injection failure is passed back to the sender", async () => {
    insertCSS.mockRejectedValue(
      new Error("Cannot access contents of the page")
    );

    await expect(
      dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 3 })
    ).rejects.toThrow("Cannot access contents of the page");
  });

  describe("MV2 builds without the scripting API", () => {
    beforeEach(() => {
      browser.scripting.insertCSS = undefined;
    });

    test("insert into the sender's frame with tabs.insertCSS", async () => {
      await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 3 });

      expect(browser.tabs.insertCSS).toHaveBeenCalledWith(7, {
        code: CSS,
        frameId: 3,
      });
    });

    test("the top frame is frame 0, not all frames", async () => {
      await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 }, frameId: 0 });

      expect(browser.tabs.insertCSS).toHaveBeenCalledWith(7, {
        code: CSS,
        frameId: 0,
      });
    });

    test("without a frame id every frame of the tab gets the CSS", async () => {
      await dispatch(MSG_INJECT_CSS, CSS, { tab: { id: 7 } });

      expect(browser.tabs.insertCSS).toHaveBeenCalledWith(7, {
        code: CSS,
        allFrames: true,
      });
    });
  });
});

describe("frame relay broadcast", () => {
  const TOP_FRAME = { tab: { id: 7 }, frameId: 0 };

  beforeEach(() => {
    browser.tabs.sendMessage.mockResolvedValue(undefined);
  });

  test("broadcasts a top-frame action to every frame of the sender's tab", async () => {
    await expect(
      dispatch(MSG_RELAY_TO_FRAMES, { action: MSG_TRANS_TOGGLE }, TOP_FRAME)
    ).resolves.toBe(true);

    // 不帶 frameId：同分頁的每個 frame（含 shadow root 裡、巢狀的 iframe）都收得到
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(1);
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(7, {
      action: MSG_TRANS_TOGGLE,
      args: undefined,
      frameRelay: true,
    });
  });

  test("re-sanitizes rule patches before they reach the frames", async () => {
    await dispatch(
      MSG_RELAY_TO_FRAMES,
      {
        action: MSG_TRANS_PUTRULE,
        args: { toLang: "ja", transStartHook: "() => {}", selector: "script" },
      },
      TOP_FRAME
    );

    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(7, {
      action: MSG_TRANS_PUTRULE,
      args: { toLang: "ja" },
      frameRelay: true,
    });
  });

  test.each([
    [
      "an action that is not relayable",
      { action: MSG_OPEN_TRANBOX, args: { text: "x" } },
      TOP_FRAME,
    ],
    [
      "an extension page without a tab",
      { action: MSG_TRANS_TOGGLE },
      { id: "ext" },
    ],
    ["a malformed payload", undefined, TOP_FRAME],
  ])("ignores %s", async (_label, args, sender) => {
    await expect(dispatch(MSG_RELAY_TO_FRAMES, args, sender)).resolves.toBe(
      false
    );
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
  });

  test("a delivery failure is logged instead of rejected", async () => {
    browser.tabs.sendMessage.mockRejectedValue(
      new Error("Could not establish connection. Receiving end does not exist.")
    );

    await expect(
      dispatch(MSG_RELAY_TO_FRAMES, { action: MSG_TRANS_TOGGLE }, TOP_FRAME)
    ).resolves.toBe(false);
  });
});

describe("translation cache and incognito tabs", () => {
  const ENTRY = { input: "https://api.example/translate", init: {}, data: {} };

  beforeEach(() => {
    putHttpCache.mockResolvedValue(undefined);
    getHttpCache.mockResolvedValue({ trText: "cached" });
  });

  test("🔒 a translation from an incognito tab is not written to disk", async () => {
    // 未設定 manifest 的 incognito（spanning 模式）時，無痕分頁與一般分頁共用同一份 CacheStorage
    await dispatch(MSG_PUT_HTTPCACHE, ENTRY, {
      tab: { id: 5, incognito: true },
      frameId: 0,
    });

    expect(putHttpCache).not.toHaveBeenCalled();
  });

  test("a translation from a regular tab is cached", async () => {
    await dispatch(MSG_PUT_HTTPCACHE, ENTRY, {
      tab: { id: 5, incognito: false },
      frameId: 0,
    });

    expect(putHttpCache).toHaveBeenCalledTimes(1);
    expect(putHttpCache).toHaveBeenCalledWith(ENTRY);
  });

  test("an extension page without a tab still writes the cache", async () => {
    await dispatch(MSG_PUT_HTTPCACHE, ENTRY, { id: "ext" });

    expect(putHttpCache).toHaveBeenCalledWith(ENTRY);
  });

  test("an incognito tab can still read what the regular profile cached", async () => {
    await expect(
      dispatch(MSG_GET_HTTPCACHE, ENTRY, { tab: { id: 5, incognito: true } })
    ).resolves.toEqual({ trText: "cached" });
  });
});

describe("toolbar icon follows the top frame only", () => {
  beforeEach(() => {
    browser.action.setIcon.mockResolvedValue(undefined);
  });

  const iconTabOf = () => browser.action.setIcon.mock.calls[0][0].tabId;

  test("the top frame (frameId 0) updates its tab's icon", async () => {
    await dispatch(MSG_UPDATE_ICON, true, { tab: { id: 7 }, frameId: 0 });

    expect(browser.action.setIcon).toHaveBeenCalledTimes(1);
    expect(iconTabOf()).toBe(7);
    expect(browser.action.setIcon.mock.calls[0][0].path[16]).toBe(
      "images/logo16_active.png"
    );
  });

  test("a sender without a frame id counts as the top frame", async () => {
    await dispatch(MSG_UPDATE_ICON, false, { tab: { id: 7 } });

    expect(browser.action.setIcon).toHaveBeenCalledTimes(1);
    expect(browser.action.setIcon.mock.calls[0][0].path[16]).toBe(
      "images/logo16.png"
    );
  });

  test("a chapter iframe turning on or off leaves the tab icon alone", async () => {
    // Kobo 閱讀器的章節 iframe 各自開關翻譯時，圖示不該跟著跳
    await dispatch(MSG_UPDATE_ICON, true, { tab: { id: 7 }, frameId: 3 });
    await dispatch(MSG_UPDATE_ICON, false, { tab: { id: 7 }, frameId: 12 });

    expect(browser.action.setIcon).not.toHaveBeenCalled();
  });

  test("a prerendered page's main frame still updates the icon after activation", async () => {
    // Chrome 預先轉譯（網址列預測、搜尋結果的 speculation rules）的頁面，
    // 主 frame 的 frameId 不是 0、啟用後也不變；網址與分頁相同就是這個分頁的主 frame
    const url = "https://example.com/article";
    await dispatch(MSG_UPDATE_ICON, true, {
      tab: { id: 7, url },
      frameId: 9,
      url,
    });

    expect(browser.action.setIcon).toHaveBeenCalledTimes(1);
    expect(iconTabOf()).toBe(7);
  });

  test.each([
    ["a srcdoc chapter", "about:srcdoc"],
    ["an about:blank frame", "about:blank"],
    ["a blob chapter", "blob:https://readnow.kobo.com/1234"],
    ["a cross-origin embed", "https://embed.example.net/widget"],
  ])(
    "%s with a non-zero frame id leaves the icon alone",
    async (_label, url) => {
      await dispatch(MSG_UPDATE_ICON, true, {
        tab: { id: 7, url: "https://readnow.kobo.com/book" },
        frameId: 3,
        url,
      });

      expect(browser.action.setIcon).not.toHaveBeenCalled();
    }
  );

  test("a frame and a tab that both lack a url are not treated as the same page", async () => {
    await dispatch(MSG_UPDATE_ICON, true, {
      tab: { id: 7, url: "" },
      frameId: 3,
      url: "",
    });
    await dispatch(MSG_UPDATE_ICON, true, { tab: { id: 7 }, frameId: 4 });

    expect(browser.action.setIcon).not.toHaveBeenCalled();
  });
});

describe("a new iframe asks for the top frame's on/off state", () => {
  const CHAPTER_FRAME = { tab: { id: 7 }, frameId: 5 };
  // 頂層 frame 回覆 GETRULE 時會帶上整份設定，裡面有 API 金鑰
  const TOP_REPLY = {
    rule: { transOpen: "true", apiSlug: "openai", selector: "p" },
    setting: { transApis: [{ key: "sk-test-top-frame-secret" }] },
  };

  beforeEach(() => {
    browser.tabs.sendMessage.mockResolvedValue(TOP_REPLY);
  });

  // 只要兩個開關，請頂層別把整份設定（約 30 KB）傳過來
  test("asks frame 0 of the sender's tab for just its on/off flags", async () => {
    await dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME);

    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(1);
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: MSG_TRANS_GETRULE, args: { stateOnly: true } },
      { frameId: 0 }
    );
  });

  test("works with the slim reply that carries only the two flags", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOpen: "true", transOnly: "false" },
    });

    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toEqual({ transOpen: "true", transOnly: "false" });
  });

  test("🔒 returns only the on/off flag, never the settings with keys", async () => {
    const state = await dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME);

    expect(state).toEqual({ transOpen: "true" });
    expect(Object.keys(state)).toEqual(["transOpen"]);
    expect(JSON.stringify(state)).not.toContain("sk-test");
  });

  test("🔒 also forwards the translation-only flag, and nothing else", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { ...TOP_REPLY.rule, transOnly: "true", apiKey: "sk-test-rule" },
      setting: TOP_REPLY.setting,
      apiKey: "sk-test-reply",
    });

    const state = await dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME);

    expect(state).toEqual({ transOpen: "true", transOnly: "true" });
    expect(Object.keys(state).sort()).toEqual(["transOnly", "transOpen"]);
    expect(JSON.stringify(state)).not.toContain("sk-test");
  });

  test("forwards a bilingual (transOnly false) flag too", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOpen: "true", transOnly: "false" },
      setting: {},
    });

    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toEqual({ transOpen: "true", transOnly: "false" });
  });

  test.each([
    ["a number", 1],
    ["a boolean", true],
    ["another string", "yes"],
    ["an inherit value", "*"],
    ["an object", { toString: () => "true" }],
    ["null", null],
  ])(
    "🔒 drops an invalid translation-only flag (%s)",
    async (_label, transOnly) => {
      browser.tabs.sendMessage.mockResolvedValue({
        rule: { transOpen: "true", transOnly },
        setting: TOP_REPLY.setting,
      });

      const state = await dispatch(
        MSG_TRANS_TOP_STATE,
        undefined,
        CHAPTER_FRAME
      );

      expect(state).toEqual({ transOpen: "true" });
      expect(Object.keys(state)).toEqual(["transOpen"]);
    }
  );

  // 讀者在頂層改過的規則欄位（Popup 換了翻譯服務、語言、樣式）一起轉給新的章節，
  // 翻到下一章才不會又變回儲存的設定
  test("forwards the rule fields the reader changed in the top frame", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOpen: "true", transOnly: "false" },
      patch: { apiSlug: "DeepSeek", toLang: "ja", textStyle: "dash_box" },
    });

    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toEqual({
      transOpen: "true",
      transOnly: "false",
      patch: { apiSlug: "DeepSeek", toLang: "ja", textStyle: "dash_box" },
    });
  });

  // Popup「隱藏原文」底下的「滑鼠停留時顯示原文」：翻到下一章滑鼠停在譯文上也要能看原文
  test("forwards the hover-to-show-original switch, only as a flag string", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOpen: "true", transOnly: "true" },
      patch: { transOnlyRevert: "true", transOnlyRevertDelay: "0" },
    });
    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toEqual({
      transOpen: "true",
      transOnly: "true",
      patch: { transOnlyRevert: "true" },
    });

    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOpen: "true" },
      patch: { transOnlyRevert: true },
    });
    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toEqual({ transOpen: "true" });
  });

  test("🔒 re-validates the patch: only whitelisted fields with valid values, never keys or settings", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOpen: "true" },
      patch: {
        toLang: "ja",
        apiKey: "sk-test-patch",
        injectJs: "alert(1)",
        selector: "script",
        textStyle: { evil: true },
        transOnly: "true",
        isPlainText: true,
      },
      setting: TOP_REPLY.setting,
    });

    const state = await dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME);

    expect(state).toEqual({ transOpen: "true", patch: { toLang: "ja" } });
    expect(JSON.stringify(state)).not.toContain("sk-test");
  });

  // 🔒 patch 只從專用欄位讀：完整回覆（舊版頂層、或不認得 stateOnly）裡的規則再多欄位也不帶
  test("🔒 never builds a patch out of the full rule", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { ...TOP_REPLY.rule, toLang: "ja", textStyle: "dash_box" },
      setting: TOP_REPLY.setting,
    });

    const state = await dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME);

    expect(state).toEqual({ transOpen: "true" });
  });

  test.each([
    ["an empty patch", {}],
    ["only rejected fields", { selector: "script" }],
    ["not an object", "toLang=ja"],
    ["an array", [["toLang", "ja"]]],
  ])("leaves the patch out for %s", async (_label, patch) => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOpen: "true" },
      patch,
    });

    const state = await dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME);

    expect(state).toEqual({ transOpen: "true" });
    expect(Object.keys(state)).toEqual(["transOpen"]);
  });

  test("a valid translation-only flag alone is not enough without an on/off flag", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOnly: "true" },
      setting: {},
    });

    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toBeNull();
  });

  test("passes an off state through as well", async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      rule: { transOpen: "false" },
      setting: {},
    });

    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toEqual({ transOpen: "false" });
  });

  test.each([
    ["no reply", undefined],
    ["no rule", { setting: {} }],
    ["an inherit value", { rule: { transOpen: "*" } }],
    ["a boolean", { rule: { transOpen: true } }],
  ])("returns null for %s", async (_label, reply) => {
    browser.tabs.sendMessage.mockResolvedValue(reply);

    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toBeNull();
  });

  test("returns null when the top frame cannot be reached", async () => {
    browser.tabs.sendMessage.mockRejectedValue(
      new Error("Could not establish connection. Receiving end does not exist.")
    );

    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, CHAPTER_FRAME)
    ).resolves.toBeNull();
  });

  test("an iframe of a page still being prerendered does not copy the page on screen", async () => {
    // 預先轉譯中的頁面與目前顯示的頁面同一個分頁，frame 0 是目前顯示的那一頁，不是它自己的頂層
    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, {
        ...CHAPTER_FRAME,
        documentLifecycle: "prerender",
      })
    ).resolves.toBeNull();
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
  });

  test("an iframe of an active page still asks", async () => {
    await expect(
      dispatch(MSG_TRANS_TOP_STATE, undefined, {
        ...CHAPTER_FRAME,
        documentLifecycle: "active",
      })
    ).resolves.toEqual({ transOpen: "true" });
  });

  test.each([
    ["the top frame itself", { tab: { id: 7 }, frameId: 0 }],
    ["a sender without a frame id", { tab: { id: 7 } }],
    ["an extension page without a tab", { id: "ext", frameId: 5 }],
    ["a tab id of TAB_ID_NONE", { tab: { id: -1 }, frameId: 5 }],
    ["a missing sender", undefined],
  ])("ignores %s", async (_label, sender) => {
    await expect(
      mockListeners.onMessage({ action: MSG_TRANS_TOP_STATE }, sender)
    ).resolves.toBeNull();
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
  });
});

// Popup 與網頁內 Cocogo 面板的「填入金鑰」：直接打開設定頁的 API 設定
describe("opening the settings page", () => {
  test("opens the API settings when asked for that page", async () => {
    await dispatch(MSG_OPEN_OPTIONS, { path: "/apis" });

    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: "chrome-extension://cocogo/options.html#/apis",
    });
    expect(browser.runtime.openOptionsPage).not.toHaveBeenCalled();
  });

  test("selects the service that needs a key", async () => {
    await dispatch(MSG_OPEN_OPTIONS, { path: "/apis", apiSlug: "OpenAI" });

    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: "chrome-extension://cocogo/options.html#/apis?api=OpenAI",
    });
  });

  test.each([["../popup.html"], ["OpenAI&x=1"], ["a/b"], [42]])(
    "drops a malformed service id (%p)",
    async (apiSlug) => {
      await dispatch(MSG_OPEN_OPTIONS, { path: "/apis", apiSlug });

      expect(browser.tabs.create).toHaveBeenCalledWith({
        url: "chrome-extension://cocogo/options.html#/apis",
      });
    }
  );

  // 面板的「選字翻譯與 AI 字典」「YouTube 字幕」：直接打開那一頁，還可以標出某一格
  test("opens the lookup and subtitle pages, optionally pointing at a field", async () => {
    await dispatch(MSG_OPEN_OPTIONS, {
      path: "/tranbox",
      focus: "aiDictApiSlug",
    });
    await dispatch(MSG_OPEN_OPTIONS, { path: "/subtitle" });
    await dispatch(MSG_OPEN_OPTIONS, { path: "/tranbox", focus: "x&y=1" });

    expect(browser.tabs.create.mock.calls.map(([args]) => args.url)).toEqual([
      "chrome-extension://cocogo/options.html#/tranbox?focus=aiDictApiSlug",
      "chrome-extension://cocogo/options.html#/subtitle",
      "chrome-extension://cocogo/options.html#/tranbox",
    ]);
    expect(browser.runtime.openOptionsPage).not.toHaveBeenCalled();
  });

  test.each([
    [undefined],
    [{ path: "https://evil.example/" }],
    [{ path: "/apis/../../evil" }],
    [{ path: 42 }],
  ])("anything else just opens the settings page (%p)", async (args) => {
    await dispatch(MSG_OPEN_OPTIONS, args);

    expect(browser.runtime.openOptionsPage).toHaveBeenCalledTimes(1);
    expect(browser.tabs.create).not.toHaveBeenCalled();
  });
});
