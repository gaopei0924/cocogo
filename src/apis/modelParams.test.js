import {
  geminiRetryWithoutThinkingHelps,
  openAIReasoningOff,
  openRouterReasoningOff,
  rejectsClaudeTemperature,
  splitVendorModel,
} from "./modelParams";

describe("splitVendorModel", () => {
  test("strips OpenRouter's ~ alias marker and :variant suffix", () => {
    expect(splitVendorModel("~anthropic/claude-sonnet-latest")).toEqual({
      vendor: "anthropic",
      name: "claude-sonnet-latest",
    });
    expect(splitVendorModel("openai/gpt-5-mini:floor")).toEqual({
      vendor: "openai",
      name: "gpt-5-mini",
    });
  });

  test("names without a vendor keep their full id", () => {
    expect(splitVendorModel("gpt-oss:20b")).toEqual({
      vendor: "",
      name: "gpt-oss:20b",
    });
  });
});

describe("openRouterReasoningOff", () => {
  test.each([
    ["openai/gpt-6-luna", "none"],
    ["openai/gpt-6-luna:nitro", "none"],
    ["openai/gpt-5.4-mini", "none"],
    ["openai/gpt-5-mini:floor", "minimal"],
    ["openai/gpt-6.1-sol", "low"],
    ["openai/gpt-oss-120b", "low"],
  ])("%s → %s", (model, effort) => {
    expect(openRouterReasoningOff(model)).toBe(effort);
  });

  test.each([
    "openai/gpt-5.5-pro",
    "openai/gpt-5.4-pro",
    "openai/gpt-5.1-codex-mini",
    "openai/gpt-5.2-codex",
    "openai/gpt-5-image",
    "openai/o3:nitro",
    "openai/some-future-model",
    "deepseek/deepseek-v4-pro",
  ])("%s gets nothing, because none could be rejected", (model) => {
    expect(openRouterReasoningOff(model)).toBe(null);
  });
});

describe("openAIReasoningOff", () => {
  test.each(["gpt-5.5-pro", "gpt-5.1-codex", "gpt-5-image-mini"])(
    "%s reasons mandatorily, so nothing is sent",
    (model) => {
      expect(openAIReasoningOff(model)).toBe(null);
    }
  );
});

describe("rejectsClaudeTemperature", () => {
  test("OpenRouter's -latest aliases point at the newest family", () => {
    expect(rejectsClaudeTemperature("claude-sonnet-latest")).toBe(true);
  });

  test("dated 3.x aliases are old models", () => {
    expect(rejectsClaudeTemperature("claude-3-5-sonnet-latest")).toBe(false);
  });
});

describe("geminiRetryWithoutThinkingHelps", () => {
  test.each([
    ["gemini-2.5-flash", "low", true],
    ["gemini-3.8-flash", "high", true],
    ["gemini-3.8-flash", "_default", true],
    ["gemini-3.8-flash", "low", false],
    ["gemini-3.6-flash", "minimal", false],
    ["gemini-2.5-pro", "low", false],
    ["gemini-flash-latest", "high", false],
  ])("%s at %s → %s", (model, effort, helps) => {
    expect(geminiRetryWithoutThinkingHelps(model, effort)).toBe(helps);
  });
});
