import {
  canFetchModelList,
  createModelListRequest,
  parseModelListResponse,
} from "./modelList";
import {
  OPT_TRANS_CEREBRAS,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_GEMINI,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENAI,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_OPENROUTER,
} from "../config/api";

describe("modelList", () => {
  test("parses OpenAI-compatible model lists", () => {
    expect(
      parseModelListResponse({
        data: [
          { id: "gpt-4o" },
          { id: "gpt-4o" },
          { id: "deepseek-chat" },
          { id: "" },
        ],
      })
    ).toEqual(["gpt-4o", "deepseek-chat"]);
  });

  test("parses Gemini model lists", () => {
    expect(
      parseModelListResponse({
        models: [
          { name: "models/gemini-2.5-flash" },
          { baseModelId: "gemini-2.5-pro" },
        ],
      })
    ).toEqual(["gemini-2.5-flash", "gemini-2.5-pro"]);
  });

  test("parses Ollama-style model lists", () => {
    expect(
      parseModelListResponse({
        models: [{ name: "llama3.1" }, { name: "qwen2.5:7b" }],
      })
    ).toEqual(["llama3.1", "qwen2.5:7b"]);
  });

  test("keeps only the id when a public list also carries a display name", () => {
    // Cerebras 公開清單與 OpenRouter 的實際格式：name 是顯示名稱，不是模型 ID
    expect(
      parseModelListResponse({
        data: [
          { id: "gpt-oss-120b", name: "OpenAI GPT OSS" },
          { id: "openai/gpt-6-luna", name: "OpenAI: GPT-6 Luna" },
        ],
      })
    ).toEqual(["gpt-oss-120b", "openai/gpt-6-luna"]);
  });

  test("takes one identifier per Gemini or Ollama entry", () => {
    expect(
      parseModelListResponse({
        models: [
          {
            name: "models/gemini-2.5-flash-001",
            baseModelId: "gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
          },
          { name: "qwen2.5:7b", model: "qwen2.5:7b" },
        ],
      })
    ).toEqual(["gemini-2.5-flash-001", "qwen2.5:7b"]);
  });

  test("returns an empty list for invalid responses", () => {
    expect(parseModelListResponse(null)).toEqual([]);
    expect(parseModelListResponse({ data: "invalid" })).toEqual([]);
  });

  test("builds bearer auth requests by default", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_OPENAI,
        modelListUrl: "https://api.openai.com/v1/models",
        key: "sk-test",
      })
    ).toEqual({
      input: "https://api.openai.com/v1/models",
      init: {
        method: "GET",
        headers: {
          Authorization: "Bearer sk-test",
        },
      },
    });
  });

  test("sends the Gemini key in a header, never in the URL", () => {
    const request = createModelListRequest({
      apiType: OPT_TRANS_GEMINI,
      modelListUrl: "https://generativelanguage.googleapis.com/v1beta/models",
      key: "gemini-key",
    });

    expect(request).toEqual({
      input: "https://generativelanguage.googleapis.com/v1beta/models",
      init: {
        method: "GET",
        headers: {
          "x-goog-api-key": "gemini-key",
        },
      },
    });
    expect(request.input).not.toContain("gemini-key");
  });

  test("only the first of several Gemini keys goes into the header", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_GEMINI,
        modelListUrl: "https://generativelanguage.googleapis.com/v1beta/models",
        key: "first-key\nsecond-key",
      }).init.headers
    ).toEqual({ "x-goog-api-key": "first-key" });
  });

  test("uses key placeholder without extra authorization", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_OPENAI,
        modelListUrl: "https://example.com/models?api_key={{key}}",
        key: "key with space",
      })
    ).toEqual({
      input: "https://example.com/models?api_key=key%20with%20space",
      init: {
        method: "GET",
      },
    });
  });

  test("uses only the first key when several keys are configured", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_DEEPSEEK,
        modelListUrl: "https://api.deepseek.com/models",
        key: " sk-first \nsk-second,sk-third",
      })
    ).toEqual({
      input: "https://api.deepseek.com/models",
      init: {
        method: "GET",
        headers: {
          Authorization: "Bearer sk-first",
        },
      },
    });
  });

  test("sends the Anthropic headers instead of a bearer token for Claude", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_CLAUDE,
        modelListUrl: "https://api.anthropic.com/v1/models?limit=1000",
        key: "sk-ant-test",
      })
    ).toEqual({
      input: "https://api.anthropic.com/v1/models?limit=1000",
      init: {
        method: "GET",
        headers: {
          "x-api-key": "sk-ant-test",
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
      },
    });
  });

  test.each([
    [OPT_TRANS_OLLAMA, "http://localhost:11434/v1/models"],
    [OPT_TRANS_OPENROUTER, "https://openrouter.ai/api/v1/models"],
    [OPT_TRANS_OPENCODEGO, "https://opencode.ai/inference/go/v1/models"],
  ])("fetches the public %s list without a key", (apiType, modelListUrl) => {
    expect(
      createModelListRequest({ apiType, modelListUrl, key: "  " })
    ).toEqual({
      input: modelListUrl,
      init: {
        method: "GET",
      },
    });
  });

  test("still sends the key to a public list when one is configured", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_OPENROUTER,
        modelListUrl: "https://openrouter.ai/api/v1/models",
        key: "sk-or-test",
      }).init.headers
    ).toEqual({ Authorization: "Bearer sk-or-test" });
  });

  test("switches Cerebras to its public list when no key is set", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_CEREBRAS,
        modelListUrl: "https://api.cerebras.ai/v1/models",
        key: "",
      })
    ).toEqual({
      input: "https://api.cerebras.ai/public/v1/models",
      init: {
        method: "GET",
      },
    });
  });

  test("does not guess a public list for a custom Cerebras URL without a key", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_CEREBRAS,
        modelListUrl: "https://proxy.example.com/v1/models",
        key: "",
      })
    ).toBeNull();
  });

  test("needs a key for lists that are not public", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_OPENAI,
        modelListUrl: "https://api.openai.com/v1/models",
        key: "",
      })
    ).toBeNull();
  });

  test("does not send an unfilled key placeholder", () => {
    expect(
      createModelListRequest({
        apiType: OPT_TRANS_OLLAMA,
        modelListUrl: "http://localhost:11434/v1/models?key={{key}}",
        key: "",
      })
    ).toBeNull();
  });

  test("canFetchModelList mirrors whether a request can be built", () => {
    expect(
      canFetchModelList({
        apiType: OPT_TRANS_OLLAMA,
        modelListUrl: "http://localhost:11434/v1/models",
        key: "",
      })
    ).toBe(true);
    expect(
      canFetchModelList({
        apiType: OPT_TRANS_OPENAI,
        modelListUrl: "https://api.openai.com/v1/models",
        key: "",
      })
    ).toBe(false);
    expect(
      canFetchModelList({
        apiType: OPT_TRANS_OPENAI,
        modelListUrl: "",
        key: "sk-test",
      })
    ).toBe(false);
  });
});
