import {
  RULE_RUNTIME_LOCKED_KEYS,
  RULE_RUNTIME_PATCH_KEYS,
  RULE_SCRIPT_KEYS,
  hasRuleScripts,
  pickFrameInheritPatch,
  pickHookResult,
  pickRuntimeRulePatch,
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
  describe("pickRuntimeRulePatch (runtime rule allow-list)", () => {
    test("allows exactly the fields the extension's own UI sends", () => {
      // Popup 的開關與選單（PopupCont.js handleChange），加上 toggleTransOnly / toggleStyle
      expect([...RULE_RUNTIME_PATCH_KEYS].sort()).toEqual(
        [
          "apiSlug",
          "autoScan",
          "fromLang",
          "hasRichText",
          "isPlainText",
          "scanAll",
          "textStyle",
          "toLang",
          "transOnly",
          "transOnlyRevert",
        ].sort()
      );
    });

    // 「隱藏原文」底下的「滑鼠停留時顯示原文」：只收 "true" / "false"，延遲秒數不收
    test("the hover-to-show-original switch accepts only the two flag strings", () => {
      expect(pickRuntimeRulePatch({ transOnlyRevert: "true" })).toEqual({
        transOnlyRevert: "true",
      });
      expect(pickRuntimeRulePatch({ transOnlyRevert: "false" })).toEqual({
        transOnlyRevert: "false",
      });
      [true, "yes", "*", "", 1, null, { toString: () => "true" }].forEach(
        (value) => {
          expect(pickRuntimeRulePatch({ transOnlyRevert: value })).toEqual({});
        }
      );
      expect(pickRuntimeRulePatch({ transOnlyRevertDelay: "0" })).toEqual({});
      // 之後才建立的章節 iframe 也沿用（見 libs/frameState.js）
      expect(
        pickFrameInheritPatch({ transOnlyRevert: "true", transOnly: "true" })
      ).toEqual({ transOnlyRevert: "true" });
    });

    test("never allows a locked (script / CSS) field", () => {
      RULE_RUNTIME_LOCKED_KEYS.forEach((key) => {
        expect(RULE_RUNTIME_PATCH_KEYS).not.toContain(key);
      });
    });

    test("keeps allowed fields with valid values", () => {
      const patch = {
        fromLang: "en",
        toLang: "zh-TW",
        apiSlug: "OpenAI",
        textStyle: "underline",
        transOnly: "true",
        autoScan: "false",
        scanAll: "true",
        hasRichText: "false",
        isPlainText: true,
      };
      expect(pickRuntimeRulePatch(patch)).toEqual(patch);
    });

    test("drops script, CSS, selector and unknown fields", () => {
      expect(
        pickRuntimeRulePatch({
          toLang: "ja",
          transStartHook: "() => {}",
          transEndHook: "() => {}",
          injectJs: "alert(1)",
          injectCss: "body{display:none}",
          selector: "body",
          rootsSelector: "html",
          keepSelector: "*",
          ignoreSelector: "",
          blockSelector: "p",
          hasShadowroot: "true",
          transTag: "script",
          selectStyle: "background:url(https://evil.example)",
          transOpen: "true",
          pattern: "*",
          somethingElse: "x",
        })
      ).toEqual({ toLang: "ja" });
    });

    test("drops values with the wrong type or an unexpected flag value", () => {
      expect(
        pickRuntimeRulePatch({
          toLang: { toString: () => "ja" },
          fromLang: ["en"],
          apiSlug: 1,
          textStyle: null,
          transOnly: true,
          autoScan: "yes",
          isPlainText: "true",
        })
      ).toEqual({});
    });

    test("drops over-long strings", () => {
      expect(pickRuntimeRulePatch({ toLang: "x".repeat(1000) })).toEqual({});
    });

    test("ignores inherited properties and non-object input", () => {
      const inherited = Object.create({ toLang: "ja" });
      expect(pickRuntimeRulePatch(inherited)).toEqual({});
      expect(pickRuntimeRulePatch(null)).toEqual({});
      expect(pickRuntimeRulePatch("toLang")).toEqual({});
      expect(pickRuntimeRulePatch(["ja"])).toEqual({});
    });

    test("returns a new object", () => {
      const patch = { toLang: "ja" };
      const picked = pickRuntimeRulePatch(patch);
      expect(picked).not.toBe(patch);
    });
  });
});
