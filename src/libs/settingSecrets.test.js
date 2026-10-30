import {
  SETTING_SECRET_KEYS,
  parseSettingImport,
  redactSettingSecrets,
  restoreApiSecrets,
  serializeSettingForExport,
} from "./settingSecrets";

const openai = {
  apiSlug: "OpenAI",
  apiType: "OpenAI",
  url: "https://api.openai.com/v1/chat/completions",
  key: "sk-openai-secret",
  model: "gpt",
  customHeader: '{"X-Org":"org-secret"}',
  customBody: '{"user":"me"}',
};
const claude = {
  apiSlug: "Claude",
  apiType: "Claude",
  url: "https://api.anthropic.com/v1/messages",
  key: "sk-ant-secret",
  model: "haiku",
  customHeader: "",
  customBody: "",
};

const makeSetting = () => ({
  uiLang: "zh_TW",
  transApis: [openai, claude],
  // 舊版（v1）設定曾把同步憑證放在頂層，升級後可能還留在儲存中
  syncUrl: "https://sync.example",
  syncKey: "legacy-sync-password",
  syncEncryptKey: "legacy-encrypt-pass",
});

describe("settingSecrets", () => {
  test("lists the legacy top-level sync credentials", () => {
    expect(SETTING_SECRET_KEYS).toEqual(["syncKey", "syncEncryptKey"]);
  });

  describe("redactSettingSecrets", () => {
    test("blanks API keys, custom headers and bodies, keeps everything else", () => {
      const redacted = redactSettingSecrets(makeSetting());

      expect(redacted.transApis).toEqual([
        { ...openai, key: "", customHeader: "", customBody: "" },
        { ...claude, key: "" },
      ]);
      expect(redacted.uiLang).toBe("zh_TW");
      expect(redacted.syncUrl).toBe("https://sync.example");
    });

    test("drops legacy sync credentials", () => {
      const redacted = redactSettingSecrets(makeSetting());
      SETTING_SECRET_KEYS.forEach((key) => {
        expect(redacted).not.toHaveProperty(key);
      });
    });

    test("does not mutate the original setting", () => {
      const setting = makeSetting();
      redactSettingSecrets(setting);
      expect(setting).toEqual(makeSetting());
    });

    test("tolerates missing or malformed transApis", () => {
      expect(redactSettingSecrets({ uiLang: "en" })).toEqual({ uiLang: "en" });
      expect(redactSettingSecrets({ transApis: "x" })).toEqual({
        transApis: "x",
      });
      expect(redactSettingSecrets({ transApis: [null, 1] })).toEqual({
        transApis: [null, 1],
      });
    });
  });

  describe("serializeSettingForExport", () => {
    test("excludes every secret by default", () => {
      const text = serializeSettingForExport(makeSetting());

      expect(text).not.toMatch(/secret/);
      expect(JSON.parse(text).transApis[0].key).toBe("");
    });

    test("includes secrets only when explicitly asked", () => {
      const text = serializeSettingForExport(makeSetting(), {
        includeSecrets: true,
      });

      expect(JSON.parse(text)).toEqual(makeSetting());
    });

    test("is pretty-printed JSON like the previous export", () => {
      expect(serializeSettingForExport({ a: 1 })).toBe('{\n  "a": 1\n}');
    });
  });

  describe("parseSettingImport", () => {
    test("parses a setting object", () => {
      expect(parseSettingImport('{"uiLang":"en"}')).toEqual({ uiLang: "en" });
    });

    test("rejects anything that is not a JSON object", () => {
      expect(() => parseSettingImport("not json")).toThrow();
      expect(() => parseSettingImport("[1,2]")).toThrow();
      expect(() => parseSettingImport("null")).toThrow();
      expect(() => parseSettingImport('"text"')).toThrow();
    });
  });

  describe("restoreApiSecrets", () => {
    test("a key-less import keeps the user's existing keys (matched by apiSlug)", () => {
      const imported = JSON.parse(serializeSettingForExport(makeSetting()));
      const current = makeSetting();

      const restored = restoreApiSecrets(imported, current);

      expect(restored.transApis).toEqual([openai, claude]);
    });

    test("matches by apiSlug, not by position", () => {
      const imported = {
        transApis: [
          { ...claude, key: "", model: "sonnet" },
          { ...openai, key: "", customHeader: "", customBody: "" },
        ],
      };

      const restored = restoreApiSecrets(imported, makeSetting());

      expect(restored.transApis[0]).toEqual({ ...claude, model: "sonnet" });
      expect(restored.transApis[1]).toEqual(openai);
    });

    test("keys present in the imported file win", () => {
      const imported = {
        transApis: [{ ...openai, key: "sk-from-file" }],
      };

      const restored = restoreApiSecrets(imported, makeSetting());

      expect(restored.transApis[0].key).toBe("sk-from-file");
    });

    test("APIs the user does not have stay key-less", () => {
      const imported = {
        transApis: [{ apiSlug: "Custom_1", key: "", customHeader: "" }],
      };

      const restored = restoreApiSecrets(imported, makeSetting());

      expect(restored.transApis).toEqual(imported.transApis);
    });

    test("does not mutate either input", () => {
      const imported = JSON.parse(serializeSettingForExport(makeSetting()));
      const importedCopy = JSON.parse(JSON.stringify(imported));
      const current = makeSetting();

      restoreApiSecrets(imported, current);

      expect(imported).toEqual(importedCopy);
      expect(current).toEqual(makeSetting());
    });

    test("leaves imports without transApis untouched", () => {
      const imported = { uiLang: "en" };
      expect(restoreApiSecrets(imported, makeSetting())).toEqual(imported);
      expect(restoreApiSecrets(imported, null)).toEqual(imported);
    });
  });
});
