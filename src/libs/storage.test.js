import {
  STOKEY_SETTING,
  STOKEY_SETTING_BACKUP_V1_BEFORE_V2,
  SETTINGS_VERSION_V2,
} from "../config";
import { getSettingWithDefault, runDataMigration } from "./storage";

// webextension-polyfill 在非扩展环境被载入时会主动抛错（"should only be loaded in a
// browser extension"）。本测试走 localStorage / GM 路径，不需要真实的 browser API。
jest.mock("webextension-polyfill", () => ({}));

const readStoredJson = (key) => JSON.parse(window.localStorage.getItem(key));

function loadGmStorageModule() {
  let storageModule;
  jest.isolateModules(() => {
    jest.doMock("./client", () => ({
      isExt: false,
      isGm: true,
    }));
    storageModule = require("./storage");
  });
  jest.dontMock("./client");
  return storageModule;
}

describe("settings storage migration", () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete window.KISS_GM;
    delete globalThis.GM;
    delete globalThis.GM_setValue;
    delete globalThis.GM_getValue;
    delete globalThis.GM_deleteValue;
  });

  afterEach(() => {
    delete globalThis.GM;
    delete globalThis.GM_setValue;
    delete globalThis.GM_getValue;
    delete globalThis.GM_deleteValue;
  });

  test("runDataMigration backs up raw v1 settings and stores v2 with prompt slugs", async () => {
    const oldSetting = {
      uiLang: "zh-CN",
      transApis: [
        {
          apiSlug: "openai",
          apiName: "OpenAI",
          systemPrompt: "custom batch prompt",
        },
      ],
    };
    window.localStorage.setItem(STOKEY_SETTING, JSON.stringify(oldSetting));

    await runDataMigration();

    const backup = readStoredJson(STOKEY_SETTING_BACKUP_V1_BEFORE_V2);
    const stored = readStoredJson(STOKEY_SETTING);

    expect(backup).toEqual(oldSetting);
    expect(stored.version).toBe(SETTINGS_VERSION_V2);
    expect(stored.transApis[0].batchPromptSlug).toMatch(
      /^prompt_migrated_batch_/
    );
    expect(stored.transApis[0]).not.toHaveProperty("systemPrompt");
  });

  test("getSettingWithDefault returns migrated v2 settings for stored v1 data", async () => {
    const oldSetting = {
      uiLang: "zh",
      transApis: [
        {
          apiSlug: "openai",
          apiName: "OpenAI",
          systemPrompt: "custom batch prompt",
        },
      ],
    };
    window.localStorage.setItem(STOKEY_SETTING, JSON.stringify(oldSetting));

    const setting = await getSettingWithDefault();

    expect(setting.version).toBe(SETTINGS_VERSION_V2);
    expect(setting.transApis[0].batchPromptSlug).toMatch(
      /^prompt_migrated_batch_/
    );
    expect(setting.transApis[0]).not.toHaveProperty("systemPrompt");
  });

  test("GM storage reports a clear error when GM APIs are unavailable", async () => {
    const { storage } = loadGmStorageModule();

    // 期望值与 libs/gm.js 实际抛出的讯息一致（"GM API is not available: <method>"），
    // 上游最新版测试亦已改为此字串。此测试过去因 @streamparser/json 的 ESM 问题从未执行，故未发现不一致。
    await expect(storage.get("missing-gm")).rejects.toThrow(
      "GM API is not available"
    );
  });

  test("GM storage uses KISS_GM when it is available", async () => {
    const stored = new Map();
    window.KISS_GM = {
      setValue: jest.fn(async (key, value) => stored.set(key, value)),
      getValue: jest.fn(async (key) => stored.get(key)),
      deleteValue: jest.fn(async (key) => stored.delete(key)),
    };
    globalThis.GM = {
      setValue: jest.fn(),
      getValue: jest.fn(),
      deleteValue: jest.fn(),
    };
    const { storage } = loadGmStorageModule();

    await storage.setObj("gm-key", { local: true });
    await expect(storage.getObj("gm-key")).resolves.toEqual({ local: true });
    await storage.del("gm-key");

    expect(window.KISS_GM.setValue).toHaveBeenCalledWith(
      "gm-key",
      JSON.stringify({ local: true })
    );
    expect(window.KISS_GM.getValue).toHaveBeenCalledWith("gm-key");
    expect(window.KISS_GM.deleteValue).toHaveBeenCalledWith("gm-key");
    expect(globalThis.GM.setValue).not.toHaveBeenCalled();
    expect(globalThis.GM.getValue).not.toHaveBeenCalled();
    expect(globalThis.GM.deleteValue).not.toHaveBeenCalled();
    expect(stored.has("gm-key")).toBe(false);
  });

  test("GM storage uses native GM storage APIs without KISS_GM", async () => {
    const stored = new Map();
    globalThis.GM = {
      setValue: jest.fn(async (key, value) => stored.set(key, value)),
      getValue: jest.fn(async (key) => stored.get(key)),
      deleteValue: jest.fn(async (key) => stored.delete(key)),
    };
    globalThis.GM_setValue = jest.fn();
    globalThis.GM_getValue = jest.fn();
    globalThis.GM_deleteValue = jest.fn();
    const { storage } = loadGmStorageModule();

    await storage.setObj("native-gm-key", { ios: true });
    await expect(storage.getObj("native-gm-key")).resolves.toEqual({
      ios: true,
    });
    await storage.del("native-gm-key");

    expect(globalThis.GM.setValue).toHaveBeenCalledWith(
      "native-gm-key",
      JSON.stringify({ ios: true })
    );
    expect(globalThis.GM.getValue).toHaveBeenCalledWith("native-gm-key");
    expect(globalThis.GM.deleteValue).toHaveBeenCalledWith("native-gm-key");
    expect(globalThis.GM_setValue).not.toHaveBeenCalled();
    expect(globalThis.GM_getValue).not.toHaveBeenCalled();
    expect(globalThis.GM_deleteValue).not.toHaveBeenCalled();
    expect(stored.has("native-gm-key")).toBe(false);
  });

  test("GM storage falls back to legacy GM storage APIs", async () => {
    const stored = new Map();
    globalThis.GM = {};
    globalThis.GM_setValue = jest.fn(async (key, value) =>
      stored.set(key, value)
    );
    globalThis.GM_getValue = jest.fn(async (key) => stored.get(key));
    globalThis.GM_deleteValue = jest.fn(async (key) => stored.delete(key));
    const { storage } = loadGmStorageModule();

    await storage.setObj("legacy-gm-key", { ios: true });
    await expect(storage.getObj("legacy-gm-key")).resolves.toEqual({
      ios: true,
    });
    await storage.del("legacy-gm-key");

    expect(globalThis.GM_setValue).toHaveBeenCalledWith(
      "legacy-gm-key",
      JSON.stringify({ ios: true })
    );
    expect(globalThis.GM_getValue).toHaveBeenCalledWith("legacy-gm-key");
    expect(globalThis.GM_deleteValue).toHaveBeenCalledWith("legacy-gm-key");
    expect(stored.has("legacy-gm-key")).toBe(false);
  });
});

// 驗證「已停用模型遷移」確實接在所有讀取點上。注入測試用對照表，
// 讓測試只驗接線，不依賴 config/models.js 中會隨時間更新的真實資料。
describe("deprecated model migration wiring", () => {
  const TEST_TABLE = { OpenAI: { "retired-model": "current-model" } };

  function loadStorageWithTestTable() {
    let storageModule;
    jest.isolateModules(() => {
      jest.doMock("../config/models", () => {
        const actual = jest.requireActual("../config/models");
        return {
          ...actual,
          normalizeTransApis: (apis) =>
            actual.migrateDeprecatedModels(apis, TEST_TABLE),
        };
      });
      storageModule = require("./storage");
    });
    jest.dontMock("../config/models");
    return storageModule;
  }

  const storedSetting = () => ({
    version: SETTINGS_VERSION_V2,
    transApis: [
      {
        apiSlug: "OpenAI",
        apiType: "OpenAI",
        model: "retired-model",
        key: "sk-test",
      },
      { apiSlug: "Claude", apiType: "Claude", model: "my-custom-model" },
    ],
  });

  beforeEach(() => {
    window.localStorage.clear();
  });

  test("getSettingWithDefault serves the replacement model without touching storage", async () => {
    window.localStorage.setItem(
      STOKEY_SETTING,
      JSON.stringify(storedSetting())
    );
    const storage = loadStorageWithTestTable();

    const setting = await storage.getSettingWithDefault();

    expect(setting.transApis[0].model).toBe("current-model");
    expect(setting.transApis[0].key).toBe("sk-test");
    expect(setting.transApis[1].model).toBe("my-custom-model");
    // 執行期只做記憶體內修正，寫回由 runDataMigration 負責
    expect(readStoredJson(STOKEY_SETTING).transApis[0].model).toBe(
      "retired-model"
    );
  });

  test("runDataMigration writes the replacement model back to storage", async () => {
    window.localStorage.setItem(
      STOKEY_SETTING,
      JSON.stringify(storedSetting())
    );
    const storage = loadStorageWithTestTable();

    await storage.runDataMigration();

    const stored = readStoredJson(STOKEY_SETTING);
    expect(stored.transApis[0].model).toBe("current-model");
    expect(stored.transApis[0].key).toBe("sk-test");
    expect(stored.transApis[1].model).toBe("my-custom-model");
  });

  test("runDataMigration leaves storage untouched when nothing is deprecated", async () => {
    const clean = {
      version: SETTINGS_VERSION_V2,
      transApis: [
        { apiSlug: "OpenAI", apiType: "OpenAI", model: "current-model" },
      ],
    };
    window.localStorage.setItem(STOKEY_SETTING, JSON.stringify(clean));
    const storage = loadStorageWithTestTable();
    const setItem = jest.spyOn(Storage.prototype, "setItem");

    await storage.runDataMigration();

    expect(setItem).not.toHaveBeenCalledWith(STOKEY_SETTING, expect.anything());
    setItem.mockRestore();
  });
});
