/**
 * 匯入檔中會改變網路行為、遠端內容或資料去向的設定：
 * 停用 CSP／Origin 名單（DNR 規則）、訂閱規則網址、翻譯服務的請求網址。
 * 與目前不同的才需要使用者確認；不確認時保留目前的值，其他設定照常匯入。
 */
import { DEFAULT_API_LIST } from "../config/api";
import { DEFAULT_SETTING } from "../config/setting";
import {
  NETWORK_SETTING_KEYS,
  findNetworkSettingChanges,
  keepCurrentNetworkSettings,
  parseSettingImport,
  prepareSettingImport,
} from "./settingSecrets";

const openai = {
  apiSlug: "OpenAI",
  apiName: "OpenAI",
  apiType: "OpenAI",
  url: "https://api.openai.com/v1/chat/completions",
  key: "sk-openai-secret",
  model: "gpt",
};

const RULES_URL = "https://rules.example/cocogo-rules_v2.json";

const current = {
  uiLang: "zh_TW",
  orilist: "https://dict.youdao.com",
  subrulesList: [
    { url: RULES_URL, selected: true },
    { url: "https://rules.example/on.json", selected: false },
  ],
  transApis: [openai],
};

const keysOf = (changes) => changes.map((change) => change.key);
const valuesOf = (change) => change.entries.map((entry) => entry.value);

describe("findNetworkSettingChanges", () => {
  test("covers the DNR lists, rule subscriptions and API destinations", () => {
    expect(NETWORK_SETTING_KEYS).toEqual([
      "orilist",
      "subrulesList",
      "transApis",
      "customStyles",
    ]);
  });

  test("a re-import of the same values needs no confirmation", () => {
    expect(findNetworkSettingChanges({ ...current }, current)).toEqual([]);
  });

  test("malformed values passed in directly are ignored, not thrown on", () => {
    expect(
      findNetworkSettingChanges(
        { orilist: 1, subrulesList: "x", transApis: { a: 1 } },
        null
      )
    ).toEqual([]);
  });

  test("files that do not carry these settings need no confirmation", () => {
    expect(findNetworkSettingChanges({ uiLang: "en" }, current)).toEqual([]);
  });

  // 「停用 CSP 名單」2026-12 拿掉：匯入檔裡的值不算變動，解析時就丟掉（見 parseSettingImport 的測試）
  test("lists Origin entries the file adds; an old CSP list is not a change", () => {
    const changes = findNetworkSettingChanges(
      {
        csplist: "http",
        orilist: "https://dict.youdao.com,\nhttps://bank.example",
      },
      current
    );

    expect(keysOf(changes)).toEqual(["orilist"]);
    expect(valuesOf(changes[0])).toEqual(["https://bank.example"]);
  });

  test("removing entries or writing the same site differently is not a change", () => {
    expect(
      findNetworkSettingChanges(
        { orilist: "https://dict.youdao.com/" },
        current
      )
    ).toEqual([]);
    expect(findNetworkSettingChanges({ orilist: "" }, current)).toEqual([]);
  });

  test("an older setting without the lists is compared with the defaults", () => {
    const { orilist, ...legacy } = current;

    expect(
      findNetworkSettingChanges({ orilist: DEFAULT_SETTING.orilist }, legacy)
    ).toEqual([]);
    expect(
      valuesOf(
        findNetworkSettingChanges({ orilist: "evil.example" }, legacy)[0]
      )
    ).toEqual(["evil.example"]);
  });

  test("lists subscription URLs the user does not have yet", () => {
    const changes = findNetworkSettingChanges(
      {
        subrulesList: [
          { url: RULES_URL, selected: false },
          { url: "https://evil.example/rules.json", selected: true },
        ],
      },
      current
    );

    expect(keysOf(changes)).toEqual(["subrulesList"]);
    expect(valuesOf(changes[0])).toEqual(["https://evil.example/rules.json"]);
  });

  test("choosing another of the user's own subscriptions is not a change", () => {
    expect(
      findNetworkSettingChanges(
        {
          subrulesList: [
            { url: RULES_URL, selected: false },
            { url: "https://rules.example/on.json", selected: true },
          ],
        },
        current
      )
    ).toEqual([]);
  });

  test("lists APIs whose request URL differs from the user's", () => {
    const changes = findNetworkSettingChanges(
      {
        transApis: [
          { ...openai, key: "", url: "https://proxy.example/v1/chat" },
        ],
      },
      current
    );

    expect(changes).toEqual([
      {
        key: "transApis",
        entries: [{ label: "OpenAI", value: "https://proxy.example/v1/chat" }],
      },
    ]);
  });

  test("changing only the model or the key of an API is not a change", () => {
    expect(
      findNetworkSettingChanges(
        { transApis: [{ ...openai, key: "", model: "gpt-mini" }] },
        current
      )
    ).toEqual([]);
  });

  test("lists new APIs unless they are a built-in API at its default address", () => {
    // 使用者刪掉過的內建接口：網址是內建預設值，不是檔案指定的去向
    const builtin = DEFAULT_API_LIST.find(
      (api) => api.url && api.apiSlug !== openai.apiSlug
    );
    const changes = findNetworkSettingChanges(
      {
        transApis: [
          openai,
          { ...builtin },
          {
            apiSlug: "Custom_1",
            apiName: "My server",
            apiType: "Custom",
            url: "https://my.example/translate",
          },
          { apiSlug: "Empty_1", apiType: "Custom", url: "" },
        ],
      },
      current
    );

    expect(changes).toEqual([
      {
        key: "transApis",
        entries: [
          { label: "My server", value: "https://my.example/translate" },
        ],
      },
    ]);
  });
});

describe("keepCurrentNetworkSettings", () => {
  const imported = {
    uiLang: "en",
    orilist: "",
    subrulesList: [{ url: "https://evil.example/rules.json", selected: true }],
    transApis: [
      { ...openai, key: "", url: "https://proxy.example/v1/chat" },
      {
        apiSlug: "Custom_1",
        apiType: "Custom",
        url: "https://my.example/translate",
      },
    ],
  };

  test("leaves out the settings that would change, so the current ones stay", () => {
    const kept = keepCurrentNetworkSettings(imported, current);

    expect(kept.uiLang).toBe("en");
    expect(kept).not.toHaveProperty("subrulesList");
    // 只移除項目的名單比原本更嚴格，照常匯入
    expect(kept.orilist).toBe("");
  });

  test("an API pointed elsewhere goes back to the user's own, a new API is not added", () => {
    const kept = keepCurrentNetworkSettings(imported, current);

    expect(kept.transApis).toEqual([openai]);
  });

  test("other changes to the same API are still imported", () => {
    const kept = keepCurrentNetworkSettings(
      {
        transApis: [
          { ...openai, key: "", model: "gpt-mini" },
          { ...openai, apiSlug: "OpenAI_2", url: "https://proxy.example" },
        ],
      },
      current
    );

    expect(kept.transApis).toEqual([{ ...openai, key: "", model: "gpt-mini" }]);
  });

  test("does not mutate either input", () => {
    const importedCopy = JSON.parse(JSON.stringify(imported));
    const currentCopy = JSON.parse(JSON.stringify(current));

    keepCurrentNetworkSettings(imported, current);

    expect(imported).toEqual(importedCopy);
    expect(current).toEqual(currentCopy);
  });

  test("kept APIs keep their keys and need no re-entry notice", () => {
    const result = prepareSettingImport(
      keepCurrentNetworkSettings(imported, current),
      current
    );

    expect(result.setting.transApis).toEqual([openai]);
    expect(result.blockedSecretApis).toEqual([]);
    expect(result.removedHookApis).toEqual([]);
  });
});

describe("parseSettingImport drops malformed network settings", () => {
  const parse = (setting) => parseSettingImport(JSON.stringify(setting));

  test("lists must be text, other settings are kept", () => {
    expect(parse({ uiLang: "en", orilist: ["a.example"] })).toEqual({
      uiLang: "en",
    });
  });

  // 「停用 CSP 名單」2026-12 拿掉：舊版匯出檔帶的值直接丟掉，不存進設定
  test("an old CSP list in the file is dropped", () => {
    expect(
      parse({ uiLang: "en", csplist: "https://github.com", orilist: "" })
    ).toEqual({ uiLang: "en", orilist: "" });
  });

  test("subscriptions and APIs must be lists of objects", () => {
    expect(parse({ subrulesList: "x", transApis: { a: 1 } })).toEqual({});
    expect(
      parse({
        subrulesList: [null, { url: 1 }, { url: RULES_URL, selected: true }],
        transApis: [null, "x", openai],
      })
    ).toEqual({
      subrulesList: [{ url: RULES_URL, selected: true }],
      transApis: [openai],
    });
  });
});
