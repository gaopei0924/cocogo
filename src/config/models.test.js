import {
  DEPRECATED_MODELS,
  MODEL_SUGGESTIONS,
  migrateDeprecatedModel,
  migrateDeprecatedModels,
  normalizeTransApis,
  resolveModelReplacement,
} from "./models";
import { DEFAULT_API_LIST, OPT_TRANS_CLAUDE, OPT_TRANS_OPENAI } from "./api";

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
  test("returns the same reference for already-normalised data", () => {
    const apis = DEFAULT_API_LIST.slice(0, 3);
    expect(normalizeTransApis(apis)).toBe(apis);
  });
});

// ---- 資料完整性：防止再次出現「建議了不存在的模型」或「遷移到未查證的模型」 ----
describe("model registry integrity", () => {
  test("every replacement target is a suggested model of the same apiType", () => {
    Object.entries(DEPRECATED_MODELS).forEach(([apiType, table]) => {
      const suggestions = MODEL_SUGGESTIONS[apiType] || [];
      Object.keys(table).forEach((oldId) => {
        const target = resolveModelReplacement(apiType, oldId);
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
      const table = DEPRECATED_MODELS[apiType] || {};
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
          deprecated: resolveModelReplacement(apiType, model) !== null,
          listed: suggestions.includes(model),
        }).toEqual({ apiType, model, deprecated: false, listed: true });
      }
    );
  });
});
