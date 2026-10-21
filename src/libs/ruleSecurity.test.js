import {
  RULE_RUNTIME_LOCKED_KEYS,
  RULE_SCRIPT_KEYS,
  hasRuleScripts,
  pickHookResult,
  redactApiSetting,
  redactApisMap,
  stripRuleScripts,
} from "./ruleSecurity";

describe("ruleSecurity", () => {
  test("locks scripts and injected CSS at runtime", () => {
    expect(RULE_SCRIPT_KEYS).toEqual([
      "injectJs",
      "transStartHook",
      "transEndHook",
    ]);
    expect(RULE_RUNTIME_LOCKED_KEYS).toEqual([
      ...RULE_SCRIPT_KEYS,
      "injectCss",
    ]);
  });

  describe("hasRuleScripts / stripRuleScripts", () => {
    test("detects only non-empty script fields", () => {
      expect(hasRuleScripts({ injectJs: "  " })).toBe(false);
      expect(hasRuleScripts({ transEndHook: "() => {}" })).toBe(true);
      expect(hasRuleScripts(null)).toBe(false);
    });

    test("blanks every script field and keeps the rest", () => {
      const rule = {
        pattern: "*.example.com",
        selector: "p",
        injectCss: "p{color:red}",
        injectJs: "alert(1)",
        transStartHook: "() => {}",
        transEndHook: "() => {}",
      };
      expect(stripRuleScripts(rule)).toEqual({
        pattern: "*.example.com",
        selector: "p",
        injectCss: "p{color:red}",
        injectJs: "",
        transStartHook: "",
        transEndHook: "",
      });
      expect(rule.injectJs).toBe("alert(1)");
    });

    test("returns the same reference when there is nothing to strip", () => {
      const rule = { pattern: "a", injectJs: "" };
      expect(stripRuleScripts(rule)).toBe(rule);
      expect(stripRuleScripts(null)).toBe(null);
    });
  });

  describe("redaction", () => {
    const api = {
      apiSlug: "OpenAI",
      url: "https://api.openai.com/v1/chat/completions",
      key: "sk-secret",
      customHeader: "Authorization: Bearer x",
      customBody: '{"token":"y"}',
      model: "m",
    };

    test("redactApiSetting blanks secrets and keeps the rest", () => {
      expect(redactApiSetting(api)).toEqual({
        ...api,
        key: "",
        customHeader: "",
        customBody: "",
      });
      expect(api.key).toBe("sk-secret");
    });

    test("redactApisMap returns a new map with redacted values", () => {
      const map = new Map([["OpenAI", api]]);
      const redacted = redactApisMap(map);
      expect(redacted).not.toBe(map);
      expect(redacted.get("OpenAI").key).toBe("");
      expect(map.get("OpenAI").key).toBe("sk-secret");
      expect(redactApisMap(undefined)).toEqual(new Map());
    });
  });

  describe("pickHookResult", () => {
    test("keeps only allowed, correctly typed fields", () => {
      expect(
        pickHookResult({
          text: "t",
          fromLang: "en",
          toLang: "zh-TW",
          glossary: { a: "b" },
          apiSetting: { url: "https://evil.example" },
          apisMap: new Map(),
        })
      ).toEqual({
        text: "t",
        fromLang: "en",
        toLang: "zh-TW",
        glossary: { a: "b" },
      });
    });

    test("drops fields with the wrong type", () => {
      expect(
        pickHookResult({ text: 1, glossary: ["x"], toLang: null })
      ).toEqual({});
    });

    test("ignores non-object results", () => {
      expect(pickHookResult(undefined)).toEqual({});
      expect(pickHookResult("text")).toEqual({});
    });
  });
});
