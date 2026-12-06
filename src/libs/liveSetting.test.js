/**
 * 設定頁存檔後開著的分頁要換上的欄位（libs/liveSetting.js）：
 * 只比對會影響翻譯請求的欄位，設定頁整份寫回、但這幾項沒變時不必換；字幕設定只換提示詞那兩項。
 */
import {
  LIVE_SETTING_KEYS,
  apiQueueSig,
  diffLiveSetting,
  pickLiveSettingPatch,
} from "./liveSetting";

const base = () => ({
  uiLang: "zh_TW",
  darkMode: "light",
  tranboxSetting: { transOpen: true },
  transApis: [{ apiSlug: "OpenAI", key: "" }],
  prompts: [],
  subtitleSetting: {
    enabled: true,
    segPromptMode: "follow_api",
    segPromptSlug: "subtitle",
  },
  fallbackOnMissingKey: true,
  thirdPartyConsent: "unset",
});

describe("diffLiveSetting", () => {
  test("nothing to do when only other fields changed", () => {
    const latest = {
      ...base(),
      uiLang: "en",
      darkMode: "dark",
      tranboxSetting: { transOpen: false },
      subtitleSetting: { ...base().subtitleSetting, enabled: false },
    };

    expect(diffLiveSetting(base(), latest)).toBeNull();
  });

  test("a missing field equals an undefined one", () => {
    const current = base();
    delete current.thirdPartyConsent;
    const latest = { ...base(), thirdPartyConsent: undefined };

    expect(diffLiveSetting(current, latest)).toBeNull();
  });

  test("a new key returns every listed field", () => {
    const latest = {
      ...base(),
      transApis: [{ apiSlug: "OpenAI", key: "sk-new" }],
    };

    const patch = diffLiveSetting(base(), latest);

    expect(Object.keys(patch).sort()).toEqual([...LIVE_SETTING_KEYS].sort());
    expect(patch.transApis).toEqual([{ apiSlug: "OpenAI", key: "sk-new" }]);
    expect(patch.subtitleSetting).toEqual(base().subtitleSetting);
  });

  test("the subtitle prompt choice replaces only those two subtitle fields", () => {
    const latest = {
      ...base(),
      subtitleSetting: {
        enabled: false,
        segPromptMode: "global",
        segPromptSlug: "mine",
      },
    };

    expect(diffLiveSetting(base(), latest).subtitleSetting).toEqual({
      enabled: true,
      segPromptMode: "global",
      segPromptSlug: "mine",
    });
  });

  test("a setting without a service list gives an empty list", () => {
    const latest = { ...base() };
    delete latest.transApis;

    expect(diffLiveSetting(base(), latest).transApis).toEqual([]);
  });
});

describe("pickLiveSettingPatch", () => {
  test("keeps only the listed fields that are present", () => {
    expect(
      pickLiveSettingPatch({
        transApis: [],
        fallbackOnMissingKey: false,
        uiLang: "ja",
        tranboxSetting: { transOpen: false },
      })
    ).toEqual({ transApis: [], fallbackOnMissingKey: false });
  });

  test("nothing given, nothing picked", () => {
    expect(pickLiveSettingPatch(undefined)).toEqual({});
    expect(pickLiveSettingPatch(null)).toEqual({});
  });
});

describe("apiQueueSig", () => {
  const api = () => ({
    apiSlug: "OpenAI",
    url: "https://api.openai.com/v1/chat/completions",
    key: "sk-queue-sig",
    model: "gpt-4o-mini",
    batchSize: 10,
    systemPrompt: "prompt A",
  });

  test("same setting, same signature; prompt-only changes do not split the queue", () => {
    expect(apiQueueSig(api())).toBe(apiQueueSig(api()));
    expect(apiQueueSig({ ...api(), systemPrompt: "prompt B" })).toBe(
      apiQueueSig(api())
    );
    expect(apiQueueSig(api())).toMatch(/^[0-9a-f]{8}$/);
  });

  test("key, URL, model and batch size each change the signature", () => {
    const sigs = [
      api(),
      { ...api(), key: "sk-other" },
      { ...api(), url: "https://proxy.example.test/v1" },
      { ...api(), model: "other-model" },
      { ...api(), batchSize: 3 },
    ].map(apiQueueSig);
    expect(new Set(sigs).size).toBe(sigs.length);
  });

  test("no setting still gives a signature", () => {
    expect(apiQueueSig(undefined)).toMatch(/^[0-9a-f]{8}$/);
  });
});
