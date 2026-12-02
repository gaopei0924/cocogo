import {
  API_SPE_TYPES,
  DEFAULT_API_LIST,
  normalizeApiModelListUrls,
  OPT_ADDABLE_TRANS_TYPES,
  OPT_ALL_TRANS_TYPES,
  OPT_LANGS_TO_CODE,
  OPT_LANGS_TO_SPEC,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_CLOUDFLAREAI,
  OPT_TRANS_DEEPL,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_EPHONEAI,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GEMINI_2,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_OPENAI,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_SILICONFLOW,
  OPT_TRANS_TENCENT,
  THINKING_PARAM_MAP,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_DEEPLFREE,
  OPT_TRANS_GOOGLE,
} from "./api";

const defaultOf = (apiType) =>
  DEFAULT_API_LIST.find((api) => api.apiType === apiType);

describe("normalizeApiModelListUrls", () => {
  test("旧数据缺少 modelListUrl 时按接口类型补充默认模型列表 URL", () => {
    const transApis = [
      {
        apiSlug: "DeepSeek",
        apiType: OPT_TRANS_DEEPSEEK,
      },
    ];

    const nextApis = normalizeApiModelListUrls(transApis);

    expect(nextApis).not.toBe(transApis);
    expect(nextApis[0]).toEqual({
      apiSlug: "DeepSeek",
      apiType: OPT_TRANS_DEEPSEEK,
      modelListUrl: "https://api.deepseek.com/models",
    });
  });

  test("用户已明确保存为空字符串时不覆盖 modelListUrl", () => {
    const transApis = [
      {
        apiSlug: "OpenAI",
        apiType: OPT_TRANS_OPENAI,
        modelListUrl: "",
      },
    ];

    const nextApis = normalizeApiModelListUrls(transApis);

    expect(nextApis).toBe(transApis);
    expect(nextApis[0].modelListUrl).toBe("");
  });

  test("没有官方默认模型列表接口的旧数据补为空字符串", () => {
    const transApis = [
      {
        apiSlug: "CloudflareAI",
        apiType: OPT_TRANS_CLOUDFLAREAI,
      },
    ];

    const nextApis = normalizeApiModelListUrls(transApis);

    expect(nextApis).not.toBe(transApis);
    expect(nextApis[0].modelListUrl).toBe("");
  });

  test("没有需要补充的字段时保持原数组引用", () => {
    const transApis = [
      {
        apiSlug: "DeepSeek",
        apiType: OPT_TRANS_DEEPSEEK,
        modelListUrl: "https://custom.example.com/models",
      },
    ];

    expect(normalizeApiModelListUrls(transApis)).toBe(transApis);
  });

  test("Gemini 相容接口的舊版內建 URL 改成可用 Bearer 驗證的 OpenAI 相容端點", () => {
    const transApis = [
      {
        apiSlug: "Gemini2",
        apiType: OPT_TRANS_GEMINI_2,
        modelListUrl: "https://generativelanguage.googleapis.com/v1beta/models",
      },
    ];

    const nextApis = normalizeApiModelListUrls(transApis);

    expect(nextApis[0].modelListUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai/models"
    );
    expect(normalizeApiModelListUrls(nextApis)).toBe(nextApis);
  });

  test("Gemini 原生接口的同一個 URL 是正確的，不會被改動", () => {
    const transApis = [
      {
        apiSlug: "Gemini",
        apiType: OPT_TRANS_GEMINI,
        modelListUrl: "https://generativelanguage.googleapis.com/v1beta/models",
      },
    ];

    expect(normalizeApiModelListUrls(transApis)).toBe(transApis);
  });
});

describe("DeepL language codes", () => {
  test("Traditional Chinese targets ZH-HANT instead of the Simplified default", () => {
    expect(OPT_LANGS_TO_SPEC[OPT_TRANS_DEEPL].get("zh-TW")).toBe("ZH-HANT");
    expect(OPT_LANGS_TO_SPEC[OPT_TRANS_DEEPL].get("zh-CN")).toBe("ZH-HANS");
  });

  test("detected source codes map back, including the generic ZH", () => {
    const toCode = OPT_LANGS_TO_CODE[OPT_TRANS_DEEPL];
    expect(toCode.get("ZH-HANT")).toBe("zh-TW");
    expect(toCode.get("ZH-HANS")).toBe("zh-CN");
    expect(toCode.get("ZH")).toBe("zh-CN");
  });
});

describe("model list URLs", () => {
  test.each([
    [OPT_TRANS_OPENCODEGO, "https://opencode.ai/inference/go/v1/models"],
    [OPT_TRANS_EPHONEAI, "https://api.ephone.ai/v1/models"],
    [
      OPT_TRANS_SILICONFLOW,
      "https://api.siliconflow.cn/v1/models?sub_type=chat",
    ],
    [OPT_TRANS_CLAUDE, "https://api.anthropic.com/v1/models?limit=1000"],
  ])("%s defaults to %s", (apiType, url) => {
    expect(defaultOf(apiType).modelListUrl).toBe(url);
  });

  test.each([
    [
      OPT_TRANS_CLAUDE,
      "https://api.anthropic.com/v1/models",
      "https://api.anthropic.com/v1/models?limit=1000",
    ],
    [
      OPT_TRANS_SILICONFLOW,
      "https://api.siliconflow.cn/v1/models",
      "https://api.siliconflow.cn/v1/models?sub_type=chat",
    ],
  ])(
    "the old built-in %s list URL is upgraded once",
    (apiType, oldUrl, newUrl) => {
      const transApis = [{ apiSlug: apiType, apiType, modelListUrl: oldUrl }];

      const nextApis = normalizeApiModelListUrls(transApis);

      expect(nextApis[0].modelListUrl).toBe(newUrl);
      expect(normalizeApiModelListUrls(nextApis)).toBe(nextApis);
    }
  );

  test("a stale URL of one service is not rewritten on another service", () => {
    const transApis = [
      {
        apiSlug: "Custom-anthropic",
        apiType: OPT_TRANS_OPENAI,
        modelListUrl: "https://api.anthropic.com/v1/models",
      },
    ];

    expect(normalizeApiModelListUrls(transApis)).toBe(transApis);
  });

  test("old ePhone data without the field gets the new default list URL", () => {
    const [next] = normalizeApiModelListUrls([
      { apiSlug: "ePhoneAI", apiType: OPT_TRANS_EPHONEAI },
    ]);

    expect(next.modelListUrl).toBe("https://api.ephone.ai/v1/models");
  });

  // 這兩個服務舊版的內建值就是空字串（#854 起存進每位使用者的設定），
  // 不是使用者自己清空的，所以要升級一次
  test.each([
    [OPT_TRANS_EPHONEAI, "https://api.ephone.ai/v1/models"],
    [OPT_TRANS_OPENCODEGO, "https://opencode.ai/inference/go/v1/models"],
  ])("the old empty built-in %s list URL is upgraded once", (apiType, url) => {
    const transApis = [{ apiSlug: apiType, apiType, modelListUrl: "" }];

    const nextApis = normalizeApiModelListUrls(transApis);

    expect(nextApis[0].modelListUrl).toBe(url);
    expect(normalizeApiModelListUrls(nextApis)).toBe(nextApis);
  });

  test("clearing the ePhone list URL after the upgrade is respected", () => {
    const [upgraded] = normalizeApiModelListUrls([
      { apiSlug: "ePhoneAI", apiType: OPT_TRANS_EPHONEAI, modelListUrl: "" },
    ]);
    const cleared = [{ ...upgraded, modelListUrl: "" }];

    expect(normalizeApiModelListUrls(cleared)).toBe(cleared);
  });

  test("clearing a filled-in old ePhone entry is respected too", () => {
    const [filled] = normalizeApiModelListUrls([
      { apiSlug: "ePhoneAI", apiType: OPT_TRANS_EPHONEAI },
    ]);
    const cleared = [{ ...filled, modelListUrl: "" }];

    expect(normalizeApiModelListUrls(cleared)).toBe(cleared);
  });

  test("a custom ePhone list URL is kept, and clearing it later stays cleared", () => {
    const custom = "https://proxy.example.com/v1/models";
    const [kept] = normalizeApiModelListUrls([
      {
        apiSlug: "ePhoneAI",
        apiType: OPT_TRANS_EPHONEAI,
        modelListUrl: custom,
      },
    ]);
    expect(kept.modelListUrl).toBe(custom);

    const cleared = [{ ...kept, modelListUrl: "" }];
    expect(normalizeApiModelListUrls(cleared)).toBe(cleared);
  });

  test("other services with an empty list URL are not touched", () => {
    const transApis = [
      { apiSlug: "Custom", apiType: OPT_TRANS_CLOUDFLAREAI, modelListUrl: "" },
    ];

    expect(normalizeApiModelListUrls(transApis)).toBe(transApis);
  });

  test("fresh defaults need no migration", () => {
    expect(normalizeApiModelListUrls(DEFAULT_API_LIST)).toBe(DEFAULT_API_LIST);
  });
});

describe("THINKING_PARAM_MAP", () => {
  test("DeepSeek offers the documented low effort after max and high", () => {
    expect(
      THINKING_PARAM_MAP[OPT_TRANS_DEEPSEEK].efforts.map(({ value }) => value)
    ).toEqual(["max", "high", "low"]);
  });
});

// 2026-12 起微軟（Edge 翻譯，取 token 的路徑已 404）、DeepL 免費介面與 Google 舊版介面（非官方端點）
// 也列為無法使用：上架 Chrome 線上應用程式商店。Google 翻譯備援用的 Google 2 不受影響
const UNAVAILABLE = [
  OPT_TRANS_TENCENT,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_DEEPLFREE,
  OPT_TRANS_GOOGLE,
];

describe("unavailable engines", () => {
  test.each(UNAVAILABLE)(
    "%s is marked unavailable and cannot be added",
    (apiType) => {
      expect(API_SPE_TYPES.unavailable.has(apiType)).toBe(true);
      expect(OPT_ADDABLE_TRANS_TYPES).not.toContain(apiType);
    }
  );

  test("every other engine can still be added, in the original order", () => {
    expect(OPT_ADDABLE_TRANS_TYPES).toEqual(
      OPT_ALL_TRANS_TYPES.filter((apiType) => !UNAVAILABLE.includes(apiType))
    );
  });

  test("built-in defaults keep the entries so stored settings still resolve", () => {
    expect(defaultOf(OPT_TRANS_TENCENT)).toBeDefined();
    expect(defaultOf(OPT_TRANS_OPENCODEGO).url).toBe(
      "https://opencode.ai/zen/go/v1/chat/completions"
    );
  });

  test.each(UNAVAILABLE)(
    "a new install starts with %s disabled at the bottom",
    (apiType) => {
      expect(defaultOf(apiType)).toEqual(
        expect.objectContaining({ isDisabled: true, sortOrder: 999 })
      );
    }
  );

  test("working engines stay enabled by default", () => {
    expect(defaultOf(OPT_TRANS_GOOGLE_2).isDisabled).toBe(false);
    expect(defaultOf(OPT_TRANS_OPENAI).isDisabled).toBe(false);
  });
});
