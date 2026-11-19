import {
  ALL_DEPRECATED_MODELS,
  MODEL_RETIREMENTS,
  MODEL_SUGGESTIONS,
  buildDeprecatedTable,
  getDeprecatedModels,
  migrateDeprecatedModel,
  migrateDeprecatedModels,
  normalizeTransApis,
  resolveModelReplacement,
} from "./models";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_ALIYUNBAILIAN,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_SILICONFLOW,
  OPT_TRANS_EPHONEAI,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GEMINI_2,
  OPT_TRANS_OPENAI,
  OPT_TRANS_OPENROUTER,
} from "./api";

const at = (date) => Date.parse(`${date}T12:00:00Z`);

const TABLE = {
  [OPT_TRANS_OPENAI]: {
    "gpt-old": "gpt-mid",
    "gpt-mid": "gpt-new",
    "gpt-gone": "gpt-new",
  },
  [OPT_TRANS_CLAUDE]: {
    "claude-old": "claude-new",
  },
};

describe("resolveModelReplacement", () => {
  test("returns null for models that are not deprecated", () => {
    expect(resolveModelReplacement(OPT_TRANS_OPENAI, "gpt-new", TABLE)).toBe(
      null
    );
  });

  test("follows replacement chains to the final model", () => {
    expect(resolveModelReplacement(OPT_TRANS_OPENAI, "gpt-old", TABLE)).toBe(
      "gpt-new"
    );
  });

  test("only consults the table of the matching apiType", () => {
    expect(resolveModelReplacement(OPT_TRANS_CLAUDE, "gpt-old", TABLE)).toBe(
      null
    );
  });

  test("ignores surrounding whitespace in the stored model", () => {
    expect(
      resolveModelReplacement(OPT_TRANS_OPENAI, "  gpt-gone ", TABLE)
    ).toBe("gpt-new");
  });

  test("does not loop forever on a cyclic table", () => {
    const cyclic = { [OPT_TRANS_OPENAI]: { a: "b", b: "a" } };
    expect(() =>
      resolveModelReplacement(OPT_TRANS_OPENAI, "a", cyclic)
    ).not.toThrow();
  });

  test("returns null for empty or non-string models", () => {
    expect(resolveModelReplacement(OPT_TRANS_OPENAI, "", TABLE)).toBe(null);
    expect(resolveModelReplacement(OPT_TRANS_OPENAI, undefined, TABLE)).toBe(
      null
    );
    expect(resolveModelReplacement(OPT_TRANS_OPENAI, 7, TABLE)).toBe(null);
  });
});

describe("migrateDeprecatedModel", () => {
  test("replaces a deprecated model and keeps every other field", () => {
    const api = {
      apiSlug: "OpenAI",
      apiType: OPT_TRANS_OPENAI,
      model: "gpt-gone",
      key: "sk-secret",
      temperature: 0.3,
      thinkingMode: "enabled",
    };
    expect(migrateDeprecatedModel(api, TABLE)).toEqual({
      ...api,
      model: "gpt-new",
    });
  });

  test("does not mutate the original setting", () => {
    const api = { apiType: OPT_TRANS_OPENAI, model: "gpt-gone" };
    migrateDeprecatedModel(api, TABLE);
    expect(api.model).toBe("gpt-gone");
  });

  test("returns the same reference when nothing changes", () => {
    const api = { apiType: OPT_TRANS_OPENAI, model: "my-fine-tune" };
    expect(migrateDeprecatedModel(api, TABLE)).toBe(api);
  });

  test("migrates user-added copies that share the same apiType", () => {
    const copy = {
      apiSlug: "OpenAI-copy-1",
      apiType: OPT_TRANS_OPENAI,
      model: "gpt-old",
    };
    expect(migrateDeprecatedModel(copy, TABLE).model).toBe("gpt-new");
  });

  test("passes through invalid entries untouched", () => {
    expect(migrateDeprecatedModel(null, TABLE)).toBe(null);
    expect(migrateDeprecatedModel("x", TABLE)).toBe("x");
  });

  test("migrates settings that still point at the official endpoint", () => {
    const api = {
      apiType: OPT_TRANS_OPENAI,
      url: "https://api.openai.com/v1/chat/completions",
      model: "gpt-gone",
    };
    expect(migrateDeprecatedModel(api, TABLE).model).toBe("gpt-new");
  });

  test("treats the Gemini URL template with {{model}} as the official endpoint", () => {
    const gemini = DEFAULT_API_LIST.find(
      (api) => api.apiType === OPT_TRANS_GEMINI
    );
    const table = { [OPT_TRANS_GEMINI]: { "gemini-old": "gemini-new" } };
    expect(
      migrateDeprecatedModel({ ...gemini, model: "gemini-old" }, table).model
    ).toBe("gemini-new");
  });

  test("migrates ePhone settings on the ePhone endpoint", () => {
    const ephone = DEFAULT_API_LIST.find(
      (api) => api.apiType === OPT_TRANS_EPHONEAI
    );
    const table = { [OPT_TRANS_EPHONEAI]: { "old-id": "new-id" } };
    expect(
      migrateDeprecatedModel({ ...ephone, model: "old-id" }, table).model
    ).toBe("new-id");
  });

  test("leaves settings with an unparsable URL alone", () => {
    const api = {
      apiType: OPT_TRANS_OPENAI,
      url: "not a url",
      model: "gpt-gone",
    };
    expect(migrateDeprecatedModel(api, TABLE)).toBe(api);
  });

  const PIN_TABLE = {
    [OPT_TRANS_OPENAI]: {
      "gpt-4-0613": "gpt-new",
      "gpt-5.1": "gpt-new",
      o3: "gpt-new",
    },
    [OPT_TRANS_DEEPSEEK]: { "deepseek-v4-flash": "deepseek-flash" },
  };

  test.each([["auto"], [undefined]])(
    "a non-reasoning model on thinkingMode %s keeps reasoning off after migration",
    (thinkingMode) => {
      const api = {
        apiType: OPT_TRANS_OPENAI,
        model: "gpt-4-0613",
        thinkingMode,
      };
      expect(migrateDeprecatedModel(api, PIN_TABLE).thinkingMode).toBe(
        "disabled"
      );
    }
  );

  test("a model that defaulted to no reasoning also keeps it off", () => {
    const api = {
      apiType: OPT_TRANS_OPENAI,
      model: "gpt-5.1",
      thinkingMode: "auto",
    };
    expect(migrateDeprecatedModel(api, PIN_TABLE).thinkingMode).toBe(
      "disabled"
    );
  });

  test.each([
    [OPT_TRANS_OPENAI, "o3"],
    [OPT_TRANS_DEEPSEEK, "deepseek-v4-flash"],
  ])("%s %s already reasoned, so auto is left alone", (apiType, model) => {
    const api = { apiType, model, thinkingMode: "auto" };
    expect(migrateDeprecatedModel(api, PIN_TABLE).thinkingMode).toBe("auto");
  });

  test("an explicit thinking choice survives migration", () => {
    const api = {
      apiType: OPT_TRANS_OPENAI,
      model: "gpt-4-0613",
      thinkingMode: "enabled",
    };
    expect(migrateDeprecatedModel(api, PIN_TABLE).thinkingMode).toBe("enabled");
  });

  test("Aliyun workspace endpoints in the Beijing region count as official", () => {
    const api = {
      apiType: OPT_TRANS_ALIYUNBAILIAN,
      url: "https://ws-123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions",
      model: "qwen-old",
    };
    const table = { [OPT_TRANS_ALIYUNBAILIAN]: { "qwen-old": "qwen-new" } };
    expect(migrateDeprecatedModel(api, table).model).toBe("qwen-new");
  });

  test("leaves proxies and self-hosted endpoints alone", () => {
    const api = {
      apiType: OPT_TRANS_OPENAI,
      url: "https://my-proxy.example.com/v1/chat/completions",
      model: "gpt-gone",
    };
    expect(migrateDeprecatedModel(api, TABLE)).toBe(api);
  });
});

describe("dated retirement schedule", () => {
  const RULES = [
    { apiTypes: [OPT_TRANS_OPENAI], shutdown: null, models: { typo: "real" } },
    {
      apiTypes: [OPT_TRANS_OPENAI, OPT_TRANS_CLAUDE],
      shutdown: "2026-12-01",
      models: { "old-a": "new-a" },
    },
  ];

  test("ids that never existed are fixed immediately", () => {
    expect(buildDeprecatedTable(RULES, at("2020-01-01"))).toEqual({
      [OPT_TRANS_OPENAI]: { typo: "real" },
    });
  });

  test("a model keeps working until its shutdown date", () => {
    const before = buildDeprecatedTable(RULES, at("2026-11-30"));
    expect(before[OPT_TRANS_OPENAI]).not.toHaveProperty("old-a");
  });

  test("from the shutdown date on, every listed apiType migrates", () => {
    const after = buildDeprecatedTable(RULES, at("2026-12-01"));
    expect(after[OPT_TRANS_OPENAI]["old-a"]).toBe("new-a");
    expect(after[OPT_TRANS_CLAUDE]["old-a"]).toBe("new-a");
  });

  test("the bad gpt-5.5-mini suggestion is corrected right away", () => {
    expect(
      resolveModelReplacement(
        OPT_TRANS_OPENAI,
        "gpt-5.5-mini",
        getDeprecatedModels(at("2026-10-25"))
      )
    ).toBe("gpt-5.4-mini");
  });

  test("gpt-4o-mini is only replaced once OpenAI shuts it down", () => {
    const resolveOn = (date) =>
      resolveModelReplacement(
        OPT_TRANS_OPENAI,
        "gpt-4o-mini",
        getDeprecatedModels(at(date))
      );
    expect(resolveOn("2026-10-25")).toBe(null);
    expect(resolveOn("2027-01-14")).toBe("gpt-6-luna");
  });

  test.each([
    [OPT_TRANS_OPENAI, "o4-mini-2025-04-16", "gpt-5.6-terra"],
    [OPT_TRANS_OPENAI, "gpt-3.5-turbo-0125", "gpt-5.6-terra"],
    [OPT_TRANS_OPENAI, "o1-2024-12-17", "gpt-5.6-sol"],
    [OPT_TRANS_CLAUDE, "claude-3-5-sonnet-latest", "claude-sonnet-4-6"],
    [OPT_TRANS_CLAUDE, "claude-opus-4-1", "claude-opus-4-6"],
    [OPT_TRANS_OPENROUTER, "openai/gpt-3.5-turbo", "openai/gpt-5.6-terra"],
    [OPT_TRANS_GEMINI, "gemini-2.5-flash-preview-09-2025", "gemini-3.6-flash"],
    [OPT_TRANS_ALIYUNBAILIAN, "qwen3.6-max-preview", "qwen3.7-max"],
    [OPT_TRANS_ALIYUNBAILIAN, "qwen-plus-1220", "qwen3.7-plus"],
    [
      OPT_TRANS_SILICONFLOW,
      "zai-org/GLM-4.6",
      "deepseek-ai/DeepSeek-V4.1-Flash",
    ],
    [OPT_TRANS_DEEPSEEK, "deepseek-v4-flash", "deepseek-flash"],
  ])("already-retired %s %s moves to %s", (apiType, oldId, newId) => {
    expect(
      resolveModelReplacement(
        apiType,
        oldId,
        getDeprecatedModels(at("2026-10-25"))
      )
    ).toBe(newId);
  });

  test.each([
    [OPT_TRANS_OPENAI, "o3", "2026-12-11", "gpt-5.6-sol"],
    [OPT_TRANS_OPENAI, "gpt-5.1", "2027-04-01", "gpt-6-sol"],
    [OPT_TRANS_CLAUDE, "claude-sonnet-4-5", "2026-11-30", "claude-sonnet-4-6"],
    [
      OPT_TRANS_OPENROUTER,
      "openai/gpt-5.4-nano",
      "2027-04-01",
      "openai/gpt-6-luna",
    ],
    [
      OPT_TRANS_GEMINI_2,
      "gemini-3.1-flash-lite",
      "2027-05-07",
      "gemini-3.5-flash-lite",
    ],
  ])("%s %s keeps working until %s", (apiType, oldId, date, newId) => {
    const resolveOn = (day) =>
      resolveModelReplacement(apiType, oldId, getDeprecatedModels(at(day)));
    expect(resolveOn("2026-10-25")).toBe(null);
    expect(resolveOn(date)).toBe(newId);
  });

  test("dead Gemini 2.0 models move to a current model on both Gemini APIs", () => {
    const table = getDeprecatedModels(at("2026-10-25"));
    expect(
      resolveModelReplacement(OPT_TRANS_GEMINI_2, "gemini-2.0-flash", table)
    ).toBe("gemini-3.6-flash");
  });

  // Google 2026-12-01 停用 Gemini 2.5 Flash / Pro；明確傳時間點，不依賴 Date.now()
  describe("Gemini 2.5 Flash / Pro shutdown on 2026-12-01", () => {
    const SHUTDOWN = Date.parse("2026-12-01T00:00:00Z");
    const DAY_BEFORE = Date.parse("2026-11-30T00:00:00Z");

    test.each([OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2])(
      "%s maps gemini-2.5-flash to gemini-3.5-flash-lite from the shutdown day",
      (apiType) => {
        const table = buildDeprecatedTable(MODEL_RETIREMENTS, SHUTDOWN);
        expect(table[apiType]["gemini-2.5-flash"]).toBe(
          "gemini-3.5-flash-lite"
        );
        expect(table[apiType]["gemini-2.5-pro"]).toBe("gemini-3.8-flash");
      }
    );

    test("both models keep working the day before", () => {
      const table = buildDeprecatedTable(MODEL_RETIREMENTS, DAY_BEFORE);
      [OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2].forEach((apiType) => {
        expect(table[apiType]?.["gemini-2.5-flash"]).toBeUndefined();
        expect(table[apiType]?.["gemini-2.5-pro"]).toBeUndefined();
      });
    });

    test.each([OPT_TRANS_GEMINI, OPT_TRANS_GEMINI_2])(
      "a saved %s setting on the official endpoint is migrated",
      (apiType) => {
        const official = DEFAULT_API_LIST.find(
          (api) => api.apiType === apiType
        );
        const table = buildDeprecatedTable(MODEL_RETIREMENTS, SHUTDOWN);
        expect(
          migrateDeprecatedModel(
            { apiType, url: official.url, model: "gemini-2.5-pro" },
            table
          ).model
        ).toBe("gemini-3.8-flash");
        expect(
          migrateDeprecatedModel(
            { apiType, url: official.url, model: "gemini-2.5-flash" },
            table
          ).model
        ).toBe("gemini-3.5-flash-lite");
      }
    );

    test("gemini-2.5-flash is no longer offered in the dropdown", () => {
      expect(MODEL_SUGGESTIONS[OPT_TRANS_GEMINI]).not.toContain(
        "gemini-2.5-flash"
      );
      expect(MODEL_SUGGESTIONS[OPT_TRANS_GEMINI_2]).not.toContain(
        "gemini-2.5-flash"
      );
    });
  });
});

describe("migrateDeprecatedModels", () => {
  test("returns the same array reference when no entry changes", () => {
    const apis = [{ apiType: OPT_TRANS_OPENAI, model: "gpt-new" }];
    expect(migrateDeprecatedModels(apis, TABLE)).toBe(apis);
  });

  test("returns a new array with only the deprecated entries replaced", () => {
    const keep = { apiType: OPT_TRANS_CLAUDE, model: "claude-new" };
    const apis = [keep, { apiType: OPT_TRANS_OPENAI, model: "gpt-old" }];
    const next = migrateDeprecatedModels(apis, TABLE);
    expect(next).not.toBe(apis);
    expect(next[0]).toBe(keep);
    expect(next[1].model).toBe("gpt-new");
  });

  test("is idempotent", () => {
    const apis = [{ apiType: OPT_TRANS_OPENAI, model: "gpt-old" }];
    const once = migrateDeprecatedModels(apis, TABLE);
    expect(migrateDeprecatedModels(once, TABLE)).toBe(once);
  });

  test("passes through non-array input", () => {
    expect(migrateDeprecatedModels(undefined, TABLE)).toBe(undefined);
  });
});

describe("normalizeTransApis", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test("returns the same reference for already-normalised data", () => {
    const apis = DEFAULT_API_LIST.slice(0, 3);
    expect(normalizeTransApis(apis)).toBe(apis);
  });

  test("the built-in defaults need no migration at all", () => {
    expect(normalizeTransApis(DEFAULT_API_LIST)).toBe(DEFAULT_API_LIST);
  });

  test("an old Gemini2 setting gets both a current model and a working list URL", () => {
    jest.useFakeTimers("modern");
    jest.setSystemTime(new Date("2026-10-25T12:00:00Z"));
    const gemini2 = DEFAULT_API_LIST.find(
      (api) => api.apiType === OPT_TRANS_GEMINI_2
    );
    const stored = {
      ...gemini2,
      model: "gemini-2.0-flash",
      modelListUrl: "https://generativelanguage.googleapis.com/v1beta/models",
    };

    const [next] = normalizeTransApis([stored]);

    expect(next.model).toBe("gemini-3.6-flash");
    expect(next.thinkingMode).toBe("disabled");
    expect(next.modelListUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai/models"
    );
  });
});

// ---- 資料完整性：防止再次出現「建議了不存在的模型」或「遷移到未查證的模型」 ----
describe("model registry integrity", () => {
  test("every shutdown date is null or an ISO date", () => {
    MODEL_RETIREMENTS.forEach(({ shutdown }) => {
      expect(shutdown === null || /^\d{4}-\d{2}-\d{2}$/.test(shutdown)).toBe(
        true
      );
    });
  });

  test("no model is scheduled twice for the same apiType", () => {
    const seen = new Set();
    MODEL_RETIREMENTS.forEach(({ apiTypes, models }) => {
      apiTypes.forEach((apiType) => {
        Object.keys(models).forEach((oldId) => {
          const key = `${apiType}:${oldId}`;
          expect(seen.has(key)).toBe(false);
          seen.add(key);
        });
      });
    });
  });

  test("every replacement target is a suggested model of the same apiType", () => {
    Object.entries(ALL_DEPRECATED_MODELS).forEach(([apiType, table]) => {
      const suggestions = MODEL_SUGGESTIONS[apiType] || [];
      Object.keys(table).forEach((oldId) => {
        const target = resolveModelReplacement(
          apiType,
          oldId,
          ALL_DEPRECATED_MODELS
        );
        expect({
          apiType,
          oldId,
          target,
          listed: suggestions.includes(target),
        }).toEqual({ apiType, oldId, target, listed: true });
      });
    });
  });

  test("no suggested model is marked as deprecated", () => {
    Object.entries(MODEL_SUGGESTIONS).forEach(([apiType, suggestions]) => {
      const table = ALL_DEPRECATED_MODELS[apiType] || {};
      suggestions.forEach((id) => {
        expect({ apiType, id, deprecated: id in table }).toEqual({
          apiType,
          id,
          deprecated: false,
        });
      });
    });
  });

  test("suggestion lists contain no duplicates", () => {
    Object.entries(MODEL_SUGGESTIONS).forEach(([apiType, suggestions]) => {
      expect({ apiType, size: new Set(suggestions).size }).toEqual({
        apiType,
        size: suggestions.length,
      });
    });
  });

  test("every built-in default model is current and offered in the dropdown", () => {
    DEFAULT_API_LIST.filter((api) => api.model).forEach(
      ({ apiType, model }) => {
        const suggestions = MODEL_SUGGESTIONS[apiType];
        if (!suggestions) return;
        expect({
          apiType,
          model,
          deprecated:
            resolveModelReplacement(apiType, model, ALL_DEPRECATED_MODELS) !==
            null,
          listed: suggestions.includes(model),
        }).toEqual({ apiType, model, deprecated: false, listed: true });
      }
    );
  });
});
