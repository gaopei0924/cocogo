jest.mock("../libs/log", () => ({
  ...jest.requireActual("../libs/log"),
  kissLog: jest.fn(),
}));

import {
  API_TYPES_REQUIRING_KEY,
  adaptFallbackParams,
  adaptFallbackResult,
  apiDisplayName,
  getKeyFallbackInfo,
  hasApiKey,
  markKeyFallbackResult,
  needsKeyFallback,
  resolveKeyFallbackSetting,
} from "./keyFallback";
import { TEXT_FORMAT_HTML, TEXT_FORMAT_TEXT } from "./textFormat";
import { kissLog } from "../libs/log";
import {
  DEFAULT_API_LIST,
  DEFAULT_API_SETTING,
  OPT_TRANS_ALIYUNBAILIAN,
  OPT_TRANS_AZUREAI,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_CEREBRAS,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_CLOUDFLAREAI,
  OPT_TRANS_CUSTOMIZE,
  OPT_TRANS_DEEPL,
  OPT_TRANS_DEEPLFREE,
  OPT_TRANS_DEEPLX,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_EPHONEAI,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GEMINI_2,
  OPT_TRANS_GOOGLE,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENAI,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_OPENROUTER,
  OPT_TRANS_SILICONFLOW,
  OPT_TRANS_TENCENT,
  OPT_TRANS_VOLCENGINE,
  OPT_TRANS_XIAOMIMIMO,
  OPT_TRANS_ZAI,
} from "../config";

const builtin = (apiType, update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  ...update,
});

describe("API_TYPES_REQUIRING_KEY", () => {
  test("covers the AI services except local ones, plus paid engines", () => {
    expect(new Set(API_TYPES_REQUIRING_KEY)).toEqual(
      new Set([
        OPT_TRANS_EPHONEAI,
        OPT_TRANS_OPENAI,
        OPT_TRANS_DEEPSEEK,
        OPT_TRANS_OPENCODEGO,
        OPT_TRANS_SILICONFLOW,
        OPT_TRANS_XIAOMIMIMO,
        OPT_TRANS_ALIYUNBAILIAN,
        OPT_TRANS_CEREBRAS,
        OPT_TRANS_ZAI,
        OPT_TRANS_GEMINI,
        OPT_TRANS_GEMINI_2,
        OPT_TRANS_CLAUDE,
        OPT_TRANS_OPENROUTER,
        OPT_TRANS_DEEPL,
        OPT_TRANS_AZUREAI,
        OPT_TRANS_CLOUDFLAREAI,
      ])
    );
  });
});

describe("needsKeyFallback", () => {
  test.each([
    OPT_TRANS_OPENAI,
    OPT_TRANS_CLAUDE,
    OPT_TRANS_GEMINI,
    OPT_TRANS_DEEPSEEK,
    OPT_TRANS_DEEPL,
    OPT_TRANS_AZUREAI,
  ])("is needed for %s without a key", (apiType) => {
    expect(needsKeyFallback(builtin(apiType, { key: "" }))).toBe(true);
  });

  test("treats separators and whitespace as an empty key", () => {
    expect(
      needsKeyFallback(builtin(OPT_TRANS_OPENAI, { key: " ,\n , " }))
    ).toBe(true);
  });

  test("treats a missing key field as empty", () => {
    expect(
      needsKeyFallback(builtin(OPT_TRANS_OPENAI, { key: undefined }))
    ).toBe(true);
  });

  test("is not needed once a key is filled in", () => {
    expect(
      needsKeyFallback(builtin(OPT_TRANS_OPENAI, { key: "sk-test" }))
    ).toBe(false);
  });

  test.each([
    OPT_TRANS_GOOGLE,
    OPT_TRANS_GOOGLE_2,
    OPT_TRANS_VOLCENGINE,
    OPT_TRANS_OLLAMA,
    OPT_TRANS_BUILTINAI,
    OPT_TRANS_CUSTOMIZE,
    OPT_TRANS_MICROSOFT,
    OPT_TRANS_DEEPLFREE,
    OPT_TRANS_DEEPLX,
    OPT_TRANS_TENCENT,
  ])("is never needed for %s", (apiType) => {
    expect(needsKeyFallback(builtin(apiType, { key: "" }))).toBe(false);
  });

  // 改過網址代表是自架或代理服務，可能本來就不需要金鑰
  test("respects a custom endpoint without a key", () => {
    expect(
      needsKeyFallback(
        builtin(OPT_TRANS_OPENAI, {
          key: "",
          url: "http://localhost:1234/v1/chat/completions",
        })
      )
    ).toBe(false);
  });

  test("still applies when the URL is left empty", () => {
    expect(
      needsKeyFallback(builtin(OPT_TRANS_OPENAI, { key: "", url: "" }))
    ).toBe(true);
  });

  test("respects a custom header that may carry credentials", () => {
    expect(
      needsKeyFallback(
        builtin(OPT_TRANS_OPENAI, {
          key: "",
          customHeader: '{"x-api-key":"abc"}',
        })
      )
    ).toBe(false);
  });

  // 請求 hook 2026-12 起不再執行（Sval 已移除），留在舊設定裡也帶不上金鑰
  test("a request hook left in an old setting no longer counts as credentials", () => {
    expect(
      needsKeyFallback(
        builtin(OPT_TRANS_OPENAI, {
          key: "",
          reqHook: "async (args) => args.req",
        })
      )
    ).toBe(true);
  });

  test("ignores a missing setting", () => {
    expect(needsKeyFallback(undefined)).toBe(false);
    expect(needsKeyFallback(null)).toBe(false);
  });

  // 匯入或同步來的設定可能帶著不是字串的欄位；設定頁的引導也會呼叫這裡，不能因此拋錯
  test.each([
    ["header", { customHeader: 123 }],
    ["hook", { reqHook: { run: true } }],
    ["url", { url: 42 }],
  ])("tolerates a non-string %s", (_, update) => {
    expect(() =>
      needsKeyFallback(builtin(OPT_TRANS_OPENAI, { key: "", ...update }))
    ).not.toThrow();
    expect(
      needsKeyFallback(builtin(OPT_TRANS_OPENAI, { key: "", ...update }))
    ).toBe(true);
  });
});

describe("hasApiKey", () => {
  test.each([
    ["sk-test", true],
    [" sk-a ,\n sk-b ", true],
    ["", false],
    ["   ", false],
    [",\n", false],
    [" , \n , ", false],
    [undefined, false],
    [null, false],
    [42, false],
  ])("treats %p as having a key: %p", (key, expected) => {
    expect(hasApiKey(key)).toBe(expected);
  });
});

describe("resolveKeyFallbackSetting", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  test("swaps a key-less service for the default free service", () => {
    const apiSetting = Object.freeze(
      builtin(OPT_TRANS_OPENAI, { apiSlug: "openai_nokey_a", key: "" })
    );

    expect(resolveKeyFallbackSetting(apiSetting)).toBe(DEFAULT_API_SETTING);
    expect(DEFAULT_API_SETTING.apiType).toBe(OPT_TRANS_GOOGLE_2);
  });

  test("returns the same setting when no fallback is needed", () => {
    const apiSetting = builtin(OPT_TRANS_OPENAI, { key: "sk-test" });

    expect(resolveKeyFallbackSetting(apiSetting)).toBe(apiSetting);
    expect(kissLog).not.toHaveBeenCalled();
  });

  test("logs only once per service", () => {
    const apiSetting = builtin(OPT_TRANS_CLAUDE, {
      apiSlug: "claude_nokey_once",
      key: "",
    });

    resolveKeyFallbackSetting(apiSetting);
    resolveKeyFallbackSetting(apiSetting);
    resolveKeyFallbackSetting({ ...apiSetting });

    expect(kissLog).toHaveBeenCalledTimes(1);
    expect(kissLog.mock.calls[0][0]).toContain("claude_nokey_once");
  });
});

// 劃詞翻譯框要標出實際翻譯的服務，否則使用者不知道文字其實送到了 Google
describe("markKeyFallbackResult", () => {
  const selected = builtin(OPT_TRANS_OPENAI, {
    apiSlug: "openai_work",
    apiName: "公司 OpenAI",
    key: "",
  });

  test("records the service the user picked and the one that translated", () => {
    const result = Object.freeze({
      trText: "你好",
      srLang: "en",
      isSame: false,
    });

    expect(
      markKeyFallbackResult(result, selected, DEFAULT_API_SETTING)
    ).toEqual({
      trText: "你好",
      srLang: "en",
      isSame: false,
      keyFallback: {
        fromApiSlug: "openai_work",
        fromApiName: "公司 OpenAI",
        apiSlug: DEFAULT_API_SETTING.apiSlug,
        apiName: DEFAULT_API_SETTING.apiName,
      },
    });
    expect(result).not.toHaveProperty("keyFallback");
  });

  test("uses the slug when a service has no display name", () => {
    const marked = markKeyFallbackResult(
      { trText: "x" },
      { ...selected, apiName: "  " },
      { ...DEFAULT_API_SETTING, apiName: "" }
    );

    expect(marked.keyFallback.fromApiName).toBe("openai_work");
    expect(marked.keyFallback.apiName).toBe(DEFAULT_API_SETTING.apiSlug);
  });

  test("tolerates a non-string display name from imported settings", () => {
    const marked = markKeyFallbackResult(
      { trText: "x" },
      { ...selected, apiName: 42 },
      DEFAULT_API_SETTING
    );

    expect(marked.keyFallback.fromApiName).toBe("openai_work");
  });
});

// 劃詞翻譯框在送出前就要知道文字會不會改送 Google，載入中與翻譯失敗時才標得對
describe("getKeyFallbackInfo", () => {
  const selected = builtin(OPT_TRANS_OPENAI, {
    apiSlug: "openai_work",
    apiName: "公司 OpenAI",
    key: "",
  });

  test("describes the switch the same way apiTranslate reports it", () => {
    expect(getKeyFallbackInfo(selected)).toEqual(
      markKeyFallbackResult({}, selected, DEFAULT_API_SETTING).keyFallback
    );
  });

  test("is null when the switch is off", () => {
    expect(getKeyFallbackInfo(selected, false)).toBeNull();
  });

  test.each([
    ["a service with a key", { ...selected, key: "sk-test" }],
    ["a keyless service", builtin(OPT_TRANS_GOOGLE_2)],
    ["a missing service", undefined],
  ])("is null for %s", (_, apiSetting) => {
    expect(getKeyFallbackInfo(apiSetting)).toBeNull();
  });

  test("does not log, since nothing is sent yet", () => {
    kissLog.mockClear();
    getKeyFallbackInfo({ ...selected, apiSlug: "openai_label_only" });
    expect(kissLog).not.toHaveBeenCalled();
  });
});

describe("apiDisplayName", () => {
  test.each([
    [{ apiName: " 公司 OpenAI ", apiSlug: "openai_work" }, "公司 OpenAI"],
    [{ apiName: "  ", apiSlug: "openai_work" }, "openai_work"],
    [{ apiName: 42, apiSlug: "openai_work" }, "openai_work"],
    [{ apiName: { zh: "x" }, apiSlug: "openai_work" }, "openai_work"],
    [{ apiSlug: "openai_work" }, "openai_work"],
  ])("shows %p as %p", (apiSetting, expected) => {
    expect(apiDisplayName(apiSetting)).toBe(expected);
  });
});

describe("Google 2 plain-text adaptation", () => {
  test("escapes markup and keeps line breaks in the request", () => {
    const onStreamChunk = jest.fn();
    const params = adaptFallbackParams(
      { text: "a < b & c\nnext", toLang: "zh-TW", onStreamChunk },
      DEFAULT_API_SETTING
    );

    expect(params.text).toBe("a &lt; b &amp; c<br>next");
    expect(params.apiSetting).toBe(DEFAULT_API_SETTING);
    expect(params.toLang).toBe("zh-TW");
  });

  test("decodes stream chunks before handing them to the caller", () => {
    const onStreamChunk = jest.fn();
    const params = adaptFallbackParams(
      { text: "hi", onStreamChunk },
      DEFAULT_API_SETTING
    );

    params.onStreamChunk({
      id: 0,
      text: ["它&#39;s<br>好", "en"],
      isComplete: true,
    });
    params.onStreamChunk({ id: 0, text: "部分&amp;", isComplete: false });

    expect(onStreamChunk).toHaveBeenNthCalledWith(1, {
      id: 0,
      text: ["它's\n好", "en"],
      isComplete: true,
    });
    expect(onStreamChunk).toHaveBeenNthCalledWith(2, {
      id: 0,
      text: "部分&",
      isComplete: false,
    });
  });

  test("leaves a missing stream callback missing", () => {
    expect(
      adaptFallbackParams({ text: "hi" }, DEFAULT_API_SETTING).onStreamChunk
    ).toBeUndefined();
  });

  test("leaves empty text for the translator to reject", () => {
    expect(adaptFallbackParams({ text: "" }, DEFAULT_API_SETTING).text).toBe(
      ""
    );
  });

  test("decodes the translated text in the result", () => {
    expect(
      adaptFallbackResult(
        { trText: "&quot;你好&quot;<br>世界", srLang: "en", isSame: false },
        DEFAULT_API_SETTING
      )
    ).toEqual({ trText: '"你好"\n世界', srLang: "en", isSame: false });
  });
});

// 整頁翻譯送來的是已序列化的 HTML（文字已跳脫、標籤換成佔位符），譯文會寫回 innerHTML。
// 這時再跳脫一次，Google 只會還原一層，解碼後網頁上原本是文字的 <b> 就變成真的標籤。
describe("Google 2 adaptation for serialized HTML", () => {
  const serialized = "Use &lt;b&gt;bold&lt;/b&gt; tags in <i1>this</i1> post.";

  test("sends serialized HTML as is", () => {
    const params = adaptFallbackParams(
      { text: serialized, toLang: "zh-TW" },
      DEFAULT_API_SETTING,
      TEXT_FORMAT_HTML
    );

    expect(params.text).toBe(serialized);
    expect(params.apiSetting).toBe(DEFAULT_API_SETTING);
  });

  test("keeps escaped tags escaped in the result", () => {
    expect(
      adaptFallbackResult(
        { trText: "使用 &lt;b&gt;粗體&lt;/b&gt; 標籤", srLang: "en" },
        DEFAULT_API_SETTING,
        TEXT_FORMAT_HTML
      )
    ).toEqual({ trText: "使用 &lt;b&gt;粗體&lt;/b&gt; 標籤", srLang: "en" });
  });

  test("keeps escaped tags escaped in stream chunks", () => {
    const onStreamChunk = jest.fn();
    const params = adaptFallbackParams(
      { text: serialized, onStreamChunk },
      DEFAULT_API_SETTING,
      TEXT_FORMAT_HTML
    );

    params.onStreamChunk({
      id: 0,
      text: ["&lt;y 之後", "en"],
      isComplete: true,
    });

    expect(onStreamChunk).toHaveBeenCalledWith({
      id: 0,
      text: ["&lt;y 之後", "en"],
      isComplete: true,
    });
  });

  test("still converts plain text when asked explicitly", () => {
    expect(
      adaptFallbackParams(
        { text: "x<y" },
        DEFAULT_API_SETTING,
        TEXT_FORMAT_TEXT
      ).text
    ).toBe("x&lt;y");
    expect(
      adaptFallbackResult(
        { trText: "x&lt;y" },
        DEFAULT_API_SETTING,
        TEXT_FORMAT_TEXT
      ).trText
    ).toBe("x<y");
  });
});
