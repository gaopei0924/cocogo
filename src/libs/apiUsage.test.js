/**
 * 翻譯服務「被哪些地方選用」與「選單存著選單裡沒有的服務」的判斷。
 * 設定頁刪除服務前的提醒、各個翻譯服務選單與 Popup 都靠這裡，三邊才不會說法不一。
 */
import {
  API_USAGE_AI_DICT,
  API_USAGE_GLOBAL_RULE,
  API_USAGE_INPUT,
  API_USAGE_RULES,
  API_USAGE_SUBTITLE,
  API_USAGE_SUBTITLE_CONTEXT,
  API_USAGE_SUBTITLE_SEG,
  API_USAGE_TRANBOX,
  STALE_API_DISABLED,
  STALE_API_HIDDEN,
  STALE_API_MISSING,
  describeStaleApiValues,
  findApiUsages,
  findStaleApiValues,
  formatStaleApiLabel,
  hasTranslatingUsage,
} from "./apiUsage";

const i18n = (key) => key;

describe("findApiUsages", () => {
  const rules = [
    { pattern: "*", apiSlug: "OpenAI" },
    { pattern: "news.example", apiSlug: "OpenAI" },
    { pattern: "blog.example", apiSlug: "OpenAI" },
    { pattern: "other.example", apiSlug: "Gemini" },
    { pattern: "follow.example", apiSlug: "*" },
  ];
  const setting = {
    inputRule: { transOpen: true, apiSlug: "OpenAI" },
    subtitleSetting: {
      enabled: true,
      apiSlug: "OpenAI",
      segSlug: "OpenAI",
      aiContextSlug: "OpenAI",
    },
    tranboxSetting: {
      transOpen: true,
      apiSlugs: ["Google", "OpenAI"],
      aiDictApiSlug: "OpenAI",
    },
  };

  test("lists every place a service is used, in a fixed order", () => {
    expect(findApiUsages("OpenAI", { rules, setting })).toEqual([
      { type: API_USAGE_GLOBAL_RULE },
      { type: API_USAGE_RULES, patterns: ["news.example", "blog.example"] },
      { type: API_USAGE_INPUT },
      { type: API_USAGE_SUBTITLE },
      { type: API_USAGE_SUBTITLE_SEG },
      { type: API_USAGE_SUBTITLE_CONTEXT },
      { type: API_USAGE_TRANBOX },
      { type: API_USAGE_AI_DICT },
    ]);
  });

  test("a personal rule alone is reported with its pattern", () => {
    expect(findApiUsages("Gemini", { rules, setting })).toEqual([
      { type: API_USAGE_RULES, patterns: ["other.example"] },
    ]);
  });

  test("an unused service has no usages", () => {
    expect(findApiUsages("DeepL", { rules, setting })).toEqual([]);
  });

  test.each([
    ["the follow-global value *", "*"],
    ["the off value -", "-"],
    ["an empty slug", ""],
    ["a missing slug", undefined],
  ])("%s is never reported as a service in use", (_, slug) => {
    expect(
      findApiUsages(slug, {
        rules,
        setting: {
          subtitleSetting: { enabled: true, segSlug: "-", aiContextSlug: "-" },
          tranboxSetting: { transOpen: true, aiDictApiSlug: "-" },
        },
      })
    ).toEqual([]);
  });

  test("features that are switched off are not listed", () => {
    expect(
      findApiUsages("OpenAI", {
        rules: [],
        setting: {
          inputRule: { transOpen: false, apiSlug: "OpenAI" },
          subtitleSetting: { enabled: false, apiSlug: "OpenAI" },
          tranboxSetting: { transOpen: false, apiSlugs: ["OpenAI"] },
        },
      })
    ).toEqual([]);
  });

  test("tolerates missing or malformed rules and settings", () => {
    expect(findApiUsages("OpenAI")).toEqual([]);
    expect(
      findApiUsages("OpenAI", {
        rules: [null, "x", { pattern: 1, apiSlug: "OpenAI" }],
        setting: { tranboxSetting: { apiSlugs: "OpenAI" } },
      })
    ).toEqual([]);
  });
});

describe("hasTranslatingUsage", () => {
  test.each([
    [API_USAGE_GLOBAL_RULE, true],
    [API_USAGE_RULES, true],
    [API_USAGE_SUBTITLE, true],
    [API_USAGE_INPUT, false],
    [API_USAGE_SUBTITLE_SEG, false],
    [API_USAGE_SUBTITLE_CONTEXT, false],
    [API_USAGE_TRANBOX, false],
    [API_USAGE_AI_DICT, false],
  ])("%s -> %s", (type, expected) => {
    expect(hasTranslatingUsage([{ type }])).toBe(expected);
  });

  test("no usages means nothing to fall back", () => {
    expect(hasTranslatingUsage([])).toBe(false);
    expect(hasTranslatingUsage(undefined)).toBe(false);
  });
});

describe("findStaleApiValues", () => {
  const transApis = [
    { apiSlug: "OpenAI", apiName: "OpenAI" },
    { apiSlug: "Gemini", apiName: "My Gemini", isDisabled: true },
    { apiSlug: "Google", apiName: "" },
  ];
  const options = [{ apiSlug: "OpenAI" }];

  test("a listed service is fine", () => {
    expect(findStaleApiValues("OpenAI", { options, transApis })).toEqual([]);
  });

  test("a deleted service is reported as missing", () => {
    expect(findStaleApiValues("Deleted", { options, transApis })).toEqual([
      { slug: "Deleted", status: STALE_API_MISSING, name: "" },
    ]);
  });

  test("a disabled service is reported with its name", () => {
    expect(findStaleApiValues("Gemini", { options, transApis })).toEqual([
      { slug: "Gemini", status: STALE_API_DISABLED, name: "My Gemini" },
    ]);
  });

  test("a service this menu does not offer is 'hidden', named by its slug when it has no name", () => {
    expect(findStaleApiValues("Google", { options, transApis })).toEqual([
      { slug: "Google", status: STALE_API_HIDDEN, name: "Google" },
    ]);
  });

  test.each([["*"], ["-"], [""], [undefined], [null]])(
    "the special value %p is not a service",
    (value) => {
      expect(findStaleApiValues(value, { options, transApis })).toEqual([]);
    }
  );

  test("multi-select: one entry per stale slug, without duplicates; options may be plain slugs", () => {
    expect(
      findStaleApiValues(["OpenAI", "Deleted", "Gemini", "Deleted"], {
        options: ["OpenAI"],
        transApis,
      })
    ).toEqual([
      { slug: "Deleted", status: STALE_API_MISSING, name: "" },
      { slug: "Gemini", status: STALE_API_DISABLED, name: "My Gemini" },
    ]);
  });

  test("without a service list everything unlisted counts as missing", () => {
    expect(findStaleApiValues("Gemini", { options })).toEqual([
      { slug: "Gemini", status: STALE_API_MISSING, name: "" },
    ]);
  });
});

describe("stale select labels", () => {
  test("labels say what happened to the service", () => {
    expect(
      formatStaleApiLabel(i18n, { status: STALE_API_MISSING, name: "" })
    ).toBe("api_option_missing");
    expect(
      formatStaleApiLabel(
        (key) => (key === "api_option_disabled" ? "{name} (off)" : key),
        {
          status: STALE_API_DISABLED,
          name: "My $& Gemini",
        }
      )
    ).toBe("My $& Gemini (off)");
    expect(
      formatStaleApiLabel(i18n, { status: STALE_API_HIDDEN, name: "Google" })
    ).toBe("Google");
  });

  test("a missing service is an error; a disabled one only gets a hint", () => {
    expect(
      describeStaleApiValues(i18n, [
        { status: STALE_API_DISABLED },
        { status: STALE_API_MISSING },
      ])
    ).toEqual({ error: true, helperText: "api_option_missing_helper" });
    expect(
      describeStaleApiValues(i18n, [{ status: STALE_API_DISABLED }])
    ).toEqual({ error: false, helperText: "api_option_disabled_helper" });
    expect(
      describeStaleApiValues(i18n, [{ status: STALE_API_HIDDEN }])
    ).toEqual({ error: false, helperText: "" });
    expect(describeStaleApiValues(i18n, [])).toEqual({
      error: false,
      helperText: "",
    });
  });
});
