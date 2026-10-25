import {
  normalizeApiModelListUrls,
  OPT_LANGS_TO_CODE,
  OPT_LANGS_TO_SPEC,
  OPT_TRANS_CLOUDFLAREAI,
  OPT_TRANS_DEEPL,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GEMINI_2,
  OPT_TRANS_OPENAI,
} from "./api";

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
