import {
  APIKEY_NOTICE_STATE,
  APIKEY_NOTICE_STORAGE_KEY,
  dismissApiKeyNotice,
  getActiveApiSlug,
  hasConfiguredAiService,
  hasUserApiKey,
  isConfiguredApi,
  markApiKeyNoticePending,
  readApiKeyNoticeState,
  shouldShowApiKeyNotice,
} from "./apiKeyOnboarding";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_CUSTOMIZE,
  OPT_TRANS_DEEPLX,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENAI,
} from "../../config";
import {
  API_TYPES_REQUIRING_KEY,
  needsKeyFallback,
} from "../../apis/keyFallback";
import { kissLog } from "../../libs/log";

// 真的 libs/storage 會載入只能在擴充功能裡跑的 polyfill；這裡的測試都直接傳入 store
jest.mock("../../libs/storage", () => ({ storage: null }));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

const findDefault = (apiType) =>
  DEFAULT_API_LIST.find((api) => api.apiType === apiType);

function memoryStore(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get: jest.fn(async (key) => data[key]),
    set: jest.fn(async (key, val) => {
      data[key] = val;
    }),
  };
}

describe("hasConfiguredAiService", () => {
  test("is false for a fresh install with only built-in defaults", () => {
    expect(hasConfiguredAiService(DEFAULT_API_LIST)).toBe(false);
  });

  test("does not count the built-in Google key as a user key", () => {
    const google2 = findDefault(OPT_TRANS_GOOGLE_2);
    expect(google2.key).toBeTruthy();
    expect(hasConfiguredAiService([google2])).toBe(false);
  });

  test("is true once any enabled service has a key the user typed", () => {
    expect(
      hasConfiguredAiService([
        { apiType: "OpenAI", apiSlug: "OpenAI", key: "sk-test" },
      ])
    ).toBe(true);
    expect(
      hasConfiguredAiService([
        { apiType: "Custom", apiSlug: "my-proxy", key: " abc " },
      ])
    ).toBe(true);
  });

  test("ignores disabled services and blank keys", () => {
    expect(
      hasConfiguredAiService([
        { apiType: "OpenAI", key: "sk-test", isDisabled: true },
        { apiType: "Claude", key: "   " },
        { apiType: "Gemini" },
        null,
      ])
    ).toBe(false);
  });

  test("counts a local Ollama the user pointed at a model", () => {
    const ollama = findDefault(OPT_TRANS_OLLAMA);
    expect(hasConfiguredAiService([ollama])).toBe(false);
    expect(hasConfiguredAiService([{ ...ollama, model: "qwen3.5" }])).toBe(
      true
    );
    expect(
      hasConfiguredAiService([
        { ...ollama, url: "http://192.168.1.5:11434/v1/chat/completions" },
      ])
    ).toBe(true);
  });

  test("counts a Custom or DeepLX endpoint the user filled in", () => {
    const custom = findDefault(OPT_TRANS_CUSTOMIZE);
    const deeplx = findDefault(OPT_TRANS_DEEPLX);
    expect(hasConfiguredAiService([custom, deeplx])).toBe(false);
    expect(
      hasConfiguredAiService([{ ...custom, url: "https://my.proxy/translate" }])
    ).toBe(true);
    expect(
      hasConfiguredAiService([
        { ...deeplx, url: "https://deeplx.me/translate" },
      ])
    ).toBe(true);
  });

  test("does not count a changed model on a service that still needs a key", () => {
    const openai = DEFAULT_API_LIST.find((api) => api.apiType === "OpenAI");
    expect(hasConfiguredAiService([{ ...openai, model: "gpt-6-luna" }])).toBe(
      false
    );
  });

  test("counts a keyless AI service that is the active translator", () => {
    expect(
      hasConfiguredAiService(DEFAULT_API_LIST, {
        activeApiSlug: OPT_TRANS_BUILTINAI,
      })
    ).toBe(true);
    expect(
      hasConfiguredAiService(DEFAULT_API_LIST, {
        activeApiSlug: OPT_TRANS_GOOGLE_2,
      })
    ).toBe(false);
    const disabled = DEFAULT_API_LIST.map((api) =>
      api.apiType === OPT_TRANS_BUILTINAI ? { ...api, isDisabled: true } : api
    );
    expect(
      hasConfiguredAiService(disabled, { activeApiSlug: OPT_TRANS_BUILTINAI })
    ).toBe(false);
  });

  test("tolerates a missing list", () => {
    expect(hasConfiguredAiService(undefined)).toBe(false);
    expect(hasConfiguredAiService(null)).toBe(false);
  });
});

// 引導和翻譯引擎（apis/keyFallback.js）要用同一套標準判斷「這個服務能不能用」：
// 引擎直接使用的服務不能還提示「尚未設定」，引擎改用 Google 翻譯的也不能算已設定
describe("hasConfiguredAiService agrees with the translation engine", () => {
  const openai = findDefault(OPT_TRANS_OPENAI);

  test("counts a key-requiring service pointed at a custom proxy without a key", () => {
    expect(
      hasConfiguredAiService([
        {
          ...openai,
          key: "",
          url: "https://my-proxy.example/v1/chat/completions",
        },
      ])
    ).toBe(true);
  });

  test("counts a custom header that carries the credentials", () => {
    expect(
      hasConfiguredAiService([
        { ...openai, key: "", customHeader: '{"Authorization":"Bearer abc"}' },
      ])
    ).toBe(true);
  });

  // 請求 hook 不再執行（Sval 已移除），不能算是設定好了
  test("does not count a request hook left in an old setting", () => {
    expect(
      hasConfiguredAiService([
        { ...openai, key: "", reqHook: "async (args) => args.req" },
      ])
    ).toBe(false);
  });

  test.each([",\n", " , \n , ", "\n\n"])(
    "does not count a key made only of separators (%p)",
    (key) => {
      expect(hasConfiguredAiService([{ ...openai, key }])).toBe(false);
      expect(
        hasConfiguredAiService([{ ...findDefault(OPT_TRANS_CUSTOMIZE), key }])
      ).toBe(false);
    }
  );

  test("tolerates fields that are not strings", () => {
    expect(
      hasConfiguredAiService([
        { ...openai, key: 42, customHeader: 1, reqHook: {}, url: 7 },
      ])
    ).toBe(false);
  });

  const scenarios = [
    ["no key", { key: "" }],
    ["separators only", { key: ",\n" }],
    ["a key", { key: "sk-test" }],
    ["a proxy URL", { key: "", url: "https://proxy.example/v1" }],
    ["a custom header", { key: "", customHeader: '{"x-api-key":"k"}' }],
    ["a request hook", { key: "", reqHook: "async () => {}" }],
  ];
  const cases = Array.from(API_TYPES_REQUIRING_KEY).flatMap((apiType) =>
    scenarios.map(([label, update]) => [apiType, label, update])
  );

  // 有些服務預設是停用的；這裡比的是啟用後兩邊的判斷
  test.each(cases)(
    "%s with %s matches needsKeyFallback",
    (apiType, _, update) => {
      const api = { ...findDefault(apiType), isDisabled: false, ...update };
      expect(hasConfiguredAiService([api])).toBe(!needsKeyFallback(api));
    }
  );
});

// API 設定清單的「已填金鑰」標記
describe("hasUserApiKey", () => {
  test("is true only for a key the user typed", () => {
    expect(hasUserApiKey({ apiType: "OpenAI", key: "sk-test" })).toBe(true);
    expect(hasUserApiKey({ apiType: "OpenAI", key: "" })).toBe(false);
    expect(hasUserApiKey({ apiType: "OpenAI", key: " ,\n " })).toBe(false);
    expect(hasUserApiKey({ apiType: "OpenAI" })).toBe(false);
    expect(hasUserApiKey({ apiType: "OpenAI", key: 123 })).toBe(false);
    expect(hasUserApiKey(null)).toBe(false);
  });

  test("the built-in public key does not count, a replaced one does", () => {
    const google2 = findDefault(OPT_TRANS_GOOGLE_2);
    expect(google2.key).toBeTruthy();
    expect(hasUserApiKey(google2)).toBe(false);
    expect(hasUserApiKey({ ...google2, key: "my-own-key" })).toBe(true);
  });

  test("a disabled service with a key still counts as having one", () => {
    expect(
      hasUserApiKey({ apiType: "OpenAI", key: "sk-test", isDisabled: true })
    ).toBe(true);
  });
});

// 「可以直接拿來翻譯網頁」：API 設定頁決定要不要建議改用這個服務
describe("isConfiguredApi", () => {
  test("a service that needs a key is ready once the key is there", () => {
    const openai = findDefault(OPT_TRANS_OPENAI);
    expect(isConfiguredApi(openai)).toBe(false);
    expect(isConfiguredApi({ ...openai, key: "sk-test" })).toBe(true);
  });

  test("agrees with the translation engine for every key-requiring type", () => {
    API_TYPES_REQUIRING_KEY.forEach((apiType) => {
      const api = { ...findDefault(apiType), key: "user-key" };
      expect([apiType, isConfiguredApi(api)]).toEqual([apiType, true]);
      expect(needsKeyFallback(api)).toBe(false);
    });
  });

  test("free engines have nothing to set up, so they are never suggested", () => {
    expect(isConfiguredApi(findDefault(OPT_TRANS_GOOGLE_2))).toBe(false);
    expect(isConfiguredApi(findDefault(OPT_TRANS_BUILTINAI))).toBe(false);
  });

  test("a local or custom service counts once the user set it up", () => {
    const ollama = findDefault(OPT_TRANS_OLLAMA);
    const custom = findDefault(OPT_TRANS_CUSTOMIZE);
    expect(isConfiguredApi(ollama)).toBe(false);
    expect(
      isConfiguredApi({
        ...ollama,
        url: "http://192.168.1.5:11434/v1/chat/completions",
      })
    ).toBe(true);
    expect(
      isConfiguredApi({ ...custom, url: "https://my.proxy/translate" })
    ).toBe(true);
  });

  test("tolerates a missing service", () => {
    expect(isConfiguredApi(null)).toBe(false);
    expect(isConfiguredApi(undefined)).toBe(false);
  });
});

describe("getActiveApiSlug", () => {
  test("reads the translator of the global rule", () => {
    expect(
      getActiveApiSlug([
        { pattern: "example.com", apiSlug: "OpenAI" },
        { pattern: "*", apiSlug: "BuiltinAI" },
      ])
    ).toBe("BuiltinAI");
  });

  test("is empty when there is no global rule", () => {
    expect(getActiveApiSlug([])).toBe("");
    expect(getActiveApiSlug(undefined)).toBe("");
  });
});

describe("notice state storage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("uses a Cocogo-prefixed key", () => {
    expect(APIKEY_NOTICE_STORAGE_KEY.startsWith("Cocogo_")).toBe(true);
  });

  test("an install marks the notice as pending; dismissing retires it", async () => {
    const store = memoryStore();
    expect(await readApiKeyNoticeState(store)).toBe(null);

    await markApiKeyNoticePending(store);
    expect(store.data[APIKEY_NOTICE_STORAGE_KEY]).toBe(
      APIKEY_NOTICE_STATE.PENDING
    );
    expect(await readApiKeyNoticeState(store)).toBe(
      APIKEY_NOTICE_STATE.PENDING
    );

    await dismissApiKeyNotice(store);
    expect(await readApiKeyNoticeState(store)).toBe(
      APIKEY_NOTICE_STATE.DISMISSED
    );
  });

  test("ignores unknown stored values", async () => {
    const store = memoryStore({ [APIKEY_NOTICE_STORAGE_KEY]: "1" });
    expect(await readApiKeyNoticeState(store)).toBe(null);
  });

  test("never throws when storage is unavailable", async () => {
    const err = new Error("denied");
    const broken = {
      get: jest.fn(async () => {
        throw err;
      }),
      set: jest.fn(async () => {
        throw err;
      }),
    };
    expect(await readApiKeyNoticeState(broken)).toBe(null);
    await expect(markApiKeyNoticePending(broken)).resolves.toBeUndefined();
    await expect(dismissApiKeyNotice(broken)).resolves.toBeUndefined();
    expect(kissLog).toHaveBeenCalledWith("read apikey notice", err);
    expect(kissLog).toHaveBeenCalledWith("write apikey notice", err);

    expect(await readApiKeyNoticeState(null)).toBe(null);
    await expect(markApiKeyNoticePending(null)).resolves.toBeUndefined();
  });
});

describe("shouldShowApiKeyNotice", () => {
  const base = {
    noticeState: APIKEY_NOTICE_STATE.PENDING,
    pathname: "/",
    transApis: DEFAULT_API_LIST,
    activeApiSlug: OPT_TRANS_GOOGLE_2,
  };

  test("shows for a new install that has not set up an AI service", () => {
    expect(shouldShowApiKeyNotice(base)).toBe(true);
  });

  test("never shows for existing users (no install record) or after dismissal", () => {
    expect(shouldShowApiKeyNotice({ ...base, noticeState: null })).toBe(false);
    expect(
      shouldShowApiKeyNotice({
        ...base,
        noticeState: APIKEY_NOTICE_STATE.DISMISSED,
      })
    ).toBe(false);
  });

  test("hides on the API page and once a service is configured", () => {
    expect(shouldShowApiKeyNotice({ ...base, pathname: "/apis" })).toBe(false);
    expect(
      shouldShowApiKeyNotice({ ...base, activeApiSlug: OPT_TRANS_BUILTINAI })
    ).toBe(false);
  });
});
