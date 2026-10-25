/**
 * 新世代模型的請求參數相容性。
 *
 * 依據 2026-10-25 各家官方文件（研究後經獨立核對）：
 * - Claude Opus 4.7+ 與所有 5.x：送非預設 temperature 會回 400；4.6 以前開啟思考時也不能送
 * - Claude 4.5 以前只支援 thinking: { type: "enabled", budget_tokens }，送 adaptive 會回 400
 * - Claude 5.x 預設開啟思考：Haiku 5.5 / Opus 5 / Sonnet 5 可送 disabled，
 *   Sonnet 5.5 只能送 between_tools，Opus 5.5 / Fable 無法關閉
 * - Gemini 2.5 用 thinkingBudget；3.x 用 thinkingLevel，各型號最低等級不同
 * - Gemini OpenAI 相容接口只接受 none/minimal/low/medium/high
 * - 原版 gpt-5 / mini / nano 沒有 none（最低 minimal）且不接受 temperature；
 *   5.1 以後沒有 minimal；gpt-6.1-sol、gpt-6-astra 最低 low；非推理型號不接受 reasoning_effort
 * - OpenAI 推理型號只有在實際推理等級為 none 時才接受自訂 temperature
 * - gpt-oss 沒有 none，最低 low
 */
jest.mock("query-string", () => ({
  stringify: (obj) => new URLSearchParams(obj).toString(),
}));

jest.mock("../libs/docInfo", () => ({ getDocInfo: () => ({}) }));
jest.mock("../libs/fetch", () => ({
  fetchData: jest.fn(),
  fetchStream: jest.fn(),
}));

import { genTransReq } from "./trans";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_CEREBRAS,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_DEEPL,
  OPT_TRANS_EPHONEAI,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GEMINI_2,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENAI,
  OPT_TRANS_OPENROUTER,
} from "../config";

const bodyOf = async (apiType, overrides = {}) => {
  const api = {
    ...DEFAULT_API_LIST.find((item) => item.apiType === apiType),
    key: "test-key",
    ...overrides,
  };
  const [, init] = await genTransReq({
    ...api,
    texts: ["Hello world"],
    from: "en",
    to: "zh-TW",
    fromLang: "en",
    toLang: "zh-TW",
  });
  return JSON.parse(init.body);
};

describe("Claude request parameters", () => {
  test("legacy models keep temperature and send no thinking when disabled", async () => {
    const body = await bodyOf(OPT_TRANS_CLAUDE, {
      model: "claude-haiku-4-5-20251001",
      thinkingMode: "disabled",
    });
    expect(body.temperature).toBe(0);
    expect(body).not.toHaveProperty("thinking");
  });

  test.each([
    "claude-haiku-5-5",
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "claude-fable-5-1",
    "claude-sonnet-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
  ])("%s never receives temperature", async (model) => {
    const body = await bodyOf(OPT_TRANS_CLAUDE, {
      model,
      thinkingMode: "disabled",
    });
    expect(body).not.toHaveProperty("temperature");
  });

  test.each(["claude-opus-4-6", "claude-sonnet-4-6"])(
    "%s still receives temperature while thinking is off",
    async (model) => {
      const body = await bodyOf(OPT_TRANS_CLAUDE, {
        model,
        thinkingMode: "disabled",
      });
      expect(body.temperature).toBe(0);
    }
  );

  test.each([
    ["claude-haiku-5-5", { type: "disabled" }],
    ["claude-opus-5", { type: "disabled" }],
    ["claude-sonnet-5", { type: "disabled" }],
    ["claude-sonnet-5-5", { type: "between_tools" }],
  ])("%s turns thinking off with %o", async (model, thinking) => {
    const body = await bodyOf(OPT_TRANS_CLAUDE, {
      model,
      thinkingMode: "disabled",
    });
    expect(body.thinking).toEqual(thinking);
  });

  test.each(["claude-opus-5-5", "claude-fable-5-1"])(
    "%s cannot turn thinking off, so nothing is sent",
    async (model) => {
      const body = await bodyOf(OPT_TRANS_CLAUDE, {
        model,
        thinkingMode: "disabled",
      });
      expect(body).not.toHaveProperty("thinking");
    }
  );

  test("adaptive thinking on new models, without temperature", async () => {
    const body = await bodyOf(OPT_TRANS_CLAUDE, {
      model: "claude-haiku-5-5",
      thinkingMode: "enabled",
      thinkingEffort: "xhigh",
    });
    expect(body.thinking).toEqual({ type: "adaptive" });
    expect(body.output_config).toEqual({ effort: "xhigh" });
    expect(body).not.toHaveProperty("temperature");
  });

  test("4.6 models get adaptive thinking but no xhigh effort", async () => {
    const body = await bodyOf(OPT_TRANS_CLAUDE, {
      model: "claude-sonnet-4-6",
      thinkingMode: "enabled",
      thinkingEffort: "xhigh",
    });
    expect(body.thinking).toEqual({ type: "adaptive" });
    expect(body.output_config).toEqual({ effort: "high" });
    expect(body).not.toHaveProperty("temperature");
  });

  test("Haiku 4.5 uses a token budget instead of adaptive thinking", async () => {
    const body = await bodyOf(OPT_TRANS_CLAUDE, {
      model: "claude-haiku-4-5-20251001",
      thinkingMode: "enabled",
      thinkingEffort: "high",
      maxTokens: 20480,
    });
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 10240 });
    expect(body).not.toHaveProperty("output_config");
    expect(body).not.toHaveProperty("temperature");
  });

  test("the thinking budget always leaves room for the translation", async () => {
    const body = await bodyOf(OPT_TRANS_CLAUDE, {
      model: "claude-haiku-4-5",
      thinkingMode: "enabled",
      thinkingEffort: "low",
      maxTokens: 4096,
    });
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
    expect(body.max_tokens).toBe(4096);
  });

  test("too small an output limit skips thinking and keeps temperature", async () => {
    const body = await bodyOf(OPT_TRANS_CLAUDE, {
      model: "claude-haiku-4-5-20251001",
      thinkingMode: "enabled",
      maxTokens: 1500,
    });
    expect(body).not.toHaveProperty("thinking");
    expect(body.temperature).toBe(0);
  });
});

describe("Gemini native request parameters", () => {
  const thinkingOf = async (model, overrides = {}) =>
    (
      await bodyOf(OPT_TRANS_GEMINI, {
        model,
        thinkingMode: "disabled",
        ...overrides,
      })
    ).generationConfig.thinkingConfig;

  test.each(["gemini-2.5-flash", "gemini-2.5-flash-lite"])(
    "%s keeps the zero thinking budget",
    async (model) => {
      expect(await thinkingOf(model)).toEqual({ thinkingBudget: 0 });
    }
  );

  test("2.5 Pro cannot turn thinking off, so nothing is sent", async () => {
    expect(await thinkingOf("gemini-2.5-pro")).toBeUndefined();
  });

  test.each([
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.6-flash",
    "gemini-3-flash-preview",
  ])("%s uses the minimal thinking level", async (model) => {
    expect(await thinkingOf(model)).toEqual({ thinkingLevel: "minimal" });
  });

  test.each(["gemini-3.8-flash", "gemini-4-argon", "gemini-3.1-pro-preview"])(
    "%s uses its lowest level, low",
    async (model) => {
      expect(await thinkingOf(model)).toEqual({ thinkingLevel: "low" });
    }
  );

  test.each([
    ["gemini-3.5-flash", { thinkingLevel: "minimal" }],
    ["gemini-3.7-flash", { thinkingLevel: "low" }],
  ])("auto-routed %s uses its target's lowest level", async (model, config) => {
    expect(await thinkingOf(model)).toEqual(config);
  });

  test.each(["gemini-flash-latest", "gemini-2.0-flash"])(
    "%s has no reliable thinking data, so nothing is sent",
    async (model) => {
      expect(await thinkingOf(model)).toBeUndefined();
    }
  );

  test("an effort below the model floor is raised to the floor", async () => {
    expect(
      await thinkingOf("gemini-3.8-flash", {
        thinkingMode: "enabled",
        thinkingEffort: "minimal",
      })
    ).toEqual({ thinkingLevel: "low" });
  });

  test("2.5 models get a thinking budget, never thinkingLevel", async () => {
    expect(
      await thinkingOf("gemini-2.5-flash", {
        thinkingMode: "enabled",
        thinkingEffort: "medium",
      })
    ).toEqual({ thinkingBudget: 8192 });
  });
});

describe("Gemini OpenAI-compatible request parameters", () => {
  const effortOf = async (model, overrides = {}) =>
    (
      await bodyOf(OPT_TRANS_GEMINI_2, {
        model,
        thinkingMode: "disabled",
        ...overrides,
      })
    ).reasoning_effort;

  test("2.5 Flash keeps reasoning_effort none", async () => {
    expect(await effortOf("gemini-2.5-flash")).toBe("none");
  });

  test("2.5 Pro cannot turn reasoning off, so nothing is sent", async () => {
    expect(await effortOf("gemini-2.5-pro")).toBeUndefined();
  });

  test("3.5-flash-lite uses minimal", async () => {
    expect(await effortOf("gemini-3.5-flash-lite")).toBe("minimal");
  });

  test.each(["gemini-4-argon", "gemini-3.1-pro-preview"])(
    "%s uses low",
    async (model) => {
      expect(await effortOf(model)).toBe("low");
    }
  );

  test("models without reliable data get no reasoning_effort", async () => {
    expect(await effortOf("gemini-flash-latest")).toBeUndefined();
  });

  test("model ids from the list endpoint keep their models/ prefix working", async () => {
    expect(await effortOf("models/gemini-3.5-flash-lite")).toBe("minimal");
  });

  test("xhigh is not accepted by the endpoint and is lowered to high", async () => {
    expect(
      await effortOf("gemini-3.6-flash", {
        thinkingMode: "enabled",
        thinkingEffort: "xhigh",
      })
    ).toBe("high");
  });
});

describe("Cerebras and Ollama request parameters", () => {
  test("gpt-oss uses low because it has no none level", async () => {
    const body = await bodyOf(OPT_TRANS_CEREBRAS, {
      model: "gpt-oss-120b",
      thinkingMode: "disabled",
    });
    expect(body.reasoning_effort).toBe("low");
  });

  test("other models still send none", async () => {
    const body = await bodyOf(OPT_TRANS_CEREBRAS, {
      model: "qwen-3.8-27b",
      thinkingMode: "disabled",
    });
    expect(body.reasoning_effort).toBe("none");
  });

  test("gpt-oss on Ollama also uses low", async () => {
    const body = await bodyOf(OPT_TRANS_OLLAMA, {
      model: "gpt-oss:20b",
      thinkingMode: "disabled",
    });
    expect(body.reasoning_effort).toBe("low");
  });
});

describe("OpenAI request parameters", () => {
  const openAI = (overrides) => bodyOf(OPT_TRANS_OPENAI, overrides);

  test("gpt-5.5 with thinking disabled sends none and keeps temperature", async () => {
    const body = await openAI({ model: "gpt-5.5", thinkingMode: "disabled" });
    expect(body.reasoning_effort).toBe("none");
    expect(body.temperature).toBe(0);
  });

  test.each(["gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-mini-2025-08-07"])(
    "%s has no none level: minimal, and never temperature",
    async (model) => {
      const body = await openAI({ model, thinkingMode: "disabled" });
      expect(body.reasoning_effort).toBe("minimal");
      expect(body).not.toHaveProperty("temperature");
    }
  );

  test.each(["gpt-6.1-sol", "gpt-6-astra"])(
    "%s cannot reason at none: low, without temperature",
    async (model) => {
      const body = await openAI({ model, thinkingMode: "disabled" });
      expect(body.reasoning_effort).toBe("low");
      expect(body).not.toHaveProperty("temperature");
    }
  );

  test("o-series models get no effort and no temperature", async () => {
    const body = await openAI({ model: "o3", thinkingMode: "disabled" });
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body).not.toHaveProperty("temperature");
  });

  test.each(["gpt-4o-mini", "gpt-4.1"])(
    "non-reasoning %s gets no reasoning_effort",
    async (model) => {
      const body = await openAI({ model, thinkingMode: "disabled" });
      expect(body).not.toHaveProperty("reasoning_effort");
      expect(body.temperature).toBe(0);
    }
  );

  test("reasoning enabled with an effort drops temperature", async () => {
    const body = await openAI({
      model: "gpt-5.5",
      thinkingMode: "enabled",
      thinkingEffort: "high",
    });
    expect(body.reasoning_effort).toBe("high");
    expect(body).not.toHaveProperty("temperature");
  });

  test("minimal no longer exists after GPT-5 and becomes low", async () => {
    const body = await openAI({
      model: "gpt-5.5",
      thinkingMode: "enabled",
      thinkingEffort: "minimal",
    });
    expect(body.reasoning_effort).toBe("low");
  });

  test("xhigh is lowered to high where it does not exist", async () => {
    const body = await openAI({
      model: "gpt-5-mini",
      thinkingMode: "enabled",
      thinkingEffort: "xhigh",
    });
    expect(body.reasoning_effort).toBe("high");
  });

  test("auto mode on a model that reasons by default drops temperature", async () => {
    const body = await openAI({ model: "gpt-5.5", thinkingMode: "auto" });
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body).not.toHaveProperty("temperature");
  });

  test("auto mode on a model that defaults to none keeps temperature", async () => {
    const body = await openAI({ model: "gpt-5.4-mini", thinkingMode: "auto" });
    expect(body.temperature).toBe(0);
  });

  test("auto mode on a non-reasoning model keeps temperature", async () => {
    const body = await openAI({ model: "gpt-4.1-mini", thinkingMode: "auto" });
    expect(body.temperature).toBe(0);
  });

  test("ePhone follows the same OpenAI rules and keeps the old default for other models", async () => {
    const gpt = await bodyOf(OPT_TRANS_EPHONEAI, {
      model: "gpt-5-mini",
      thinkingMode: "disabled",
    });
    expect(gpt.reasoning_effort).toBe("minimal");
    expect(gpt).not.toHaveProperty("temperature");

    const qwen = await bodyOf(OPT_TRANS_EPHONEAI, {
      model: "qwen3.7-flash",
      thinkingMode: "disabled",
    });
    expect(qwen.reasoning_effort).toBe("none");
    expect(qwen.temperature).toBe(0);
  });
});

describe("OpenRouter request parameters", () => {
  const openRouter = (overrides) => bodyOf(OPT_TRANS_OPENROUTER, overrides);

  test("disabled turns off reasoning on OpenAI models that reason by default", async () => {
    const body = await openRouter({
      model: "openai/gpt-6-luna",
      thinkingMode: "disabled",
    });
    expect(body.reasoning).toEqual({ effort: "none" });
  });

  test("mandatory-reasoning models get their lowest effort instead", async () => {
    const body = await openRouter({
      model: "openai/gpt-5-mini",
      thinkingMode: "disabled",
    });
    expect(body.reasoning).toEqual({ effort: "minimal" });
  });

  test("a stored effort is not sent while thinking is disabled", async () => {
    const body = await openRouter({
      model: "deepseek/deepseek-v4-pro",
      thinkingMode: "disabled",
      thinkingEffort: "high",
    });
    expect(body).not.toHaveProperty("reasoning");
  });

  test("enabled with an effort is passed through", async () => {
    const body = await openRouter({
      model: "deepseek/deepseek-v4-pro",
      thinkingMode: "enabled",
      thinkingEffort: "high",
    });
    expect(body.reasoning).toEqual({ effort: "high" });
  });

  test("OpenAI reasoning models never receive temperature", async () => {
    const body = await openRouter({
      model: "openai/gpt-5.4-mini",
      thinkingMode: "disabled",
    });
    expect(body).not.toHaveProperty("temperature");
  });

  test("Claude 5.x via OpenRouter never receives temperature", async () => {
    const body = await openRouter({
      model: "anthropic/claude-haiku-5.5",
      thinkingMode: "disabled",
    });
    expect(body).not.toHaveProperty("temperature");
  });

  test("Claude -latest aliases resolve to 5.5 and never receive temperature", async () => {
    const body = await openRouter({
      model: "~anthropic/claude-sonnet-latest",
      thinkingMode: "disabled",
    });
    expect(body).not.toHaveProperty("temperature");
  });

  test("older Claude with reasoning enabled drops temperature", async () => {
    const body = await openRouter({
      model: "anthropic/claude-sonnet-4.6",
      thinkingMode: "enabled",
      thinkingEffort: "high",
    });
    expect(body.reasoning).toEqual({ effort: "high" });
    expect(body).not.toHaveProperty("temperature");
  });

  test("unrecognised mandatory-reasoning OpenAI models get no reasoning field", async () => {
    const body = await openRouter({
      model: "openai/gpt-5.5-pro",
      thinkingMode: "disabled",
    });
    expect(body).not.toHaveProperty("reasoning");
  });

  test("older Claude keeps temperature", async () => {
    const claude = await openRouter({
      model: "anthropic/claude-sonnet-4.6",
      thinkingMode: "disabled",
    });
    expect(claude.temperature).toBe(0);
  });
});

describe("DeepL request parameters", () => {
  test("source_lang collapses the Chinese variants to ZH", async () => {
    const api = {
      ...DEFAULT_API_LIST.find((item) => item.apiType === OPT_TRANS_DEEPL),
      key: "test-key",
    };
    const [, init] = await genTransReq({
      ...api,
      texts: ["你好"],
      from: "ZH-HANT",
      to: "EN-US",
    });
    const body = JSON.parse(init.body);
    expect(body.source_lang).toBe("ZH");
    expect(body.target_lang).toBe("EN-US");
  });
});
