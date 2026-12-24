import {
  canFetchModelList,
  createModelListRequest,
  parseModelListResponse,
  resolveModelListUrl,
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
  OPT_TRANS_SILICONFLOW,
  DEFAULT_API_LIST,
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

// 金鑰只能送給「API 網址」那一家：新增服務時「模型清單網址」已經填好那個類型的預設值，
// 只把「API 網址」改成別家、沒動它的話，照著它讀就會把別家的金鑰送給原本那一家
describe("resolveModelListUrl", () => {
  const defaultsOf = (apiType) =>
    DEFAULT_API_LIST.find((api) => api.apiType === apiType);

  // 「模型清單網址」留著預設值，只改「API 網址」
  const withApiUrl = (apiType, url) =>
    resolveModelListUrl({
      apiType,
      url,
      modelListUrl: defaultsOf(apiType).modelListUrl,
    });

  const listTypes = DEFAULT_API_LIST.filter((api) => api.modelListUrl).map(
    (api) => api.apiType
  );

  test.each(listTypes)("%s 的預設設定照用預設的清單網址", (apiType) => {
    const { url, modelListUrl } = defaultsOf(apiType);
    expect(withApiUrl(apiType, url)).toBe(modelListUrl);
  });

  test.each([
    ["大小寫與預設的連接埠", "HTTPS://API.OPENAI.COM:443/v1/chat/completions"],
    ["同一家的別的路徑", "https://api.openai.com/v1/responses"],
    ["前後有空白", " https://api.openai.com/v1/chat/completions\n"],
  ])("還是同一家（%s）：照用預設的清單網址", (_label, url) => {
    expect(withApiUrl(OPT_TRANS_OPENAI, url)).toBe(
      "https://api.openai.com/v1/models"
    );
  });

  test.each([
    [
      OPT_TRANS_OPENAI,
      "https://api.groq.com/openai/v1/chat/completions",
      "https://api.groq.com/openai/v1/models",
    ],
    [
      OPT_TRANS_OPENAI,
      " https://gateway.example/v1/chat/completions/?api-version=1#x ",
      "https://gateway.example/v1/models",
    ],
    [
      OPT_TRANS_OLLAMA,
      "http://192.168.1.5:11434/v1/chat/completions",
      "http://192.168.1.5:11434/v1/models",
    ],
    [
      OPT_TRANS_CLAUDE,
      "https://claude.example/v1/messages",
      "https://claude.example/v1/models?limit=1000",
    ],
    [
      OPT_TRANS_SILICONFLOW,
      "https://api.siliconflow.com/v1/chat/completions",
      "https://api.siliconflow.com/v1/models?sub_type=chat",
    ],
    [
      OPT_TRANS_GEMINI,
      "https://gemini.example/v1beta/models/{{model}}:generateContent",
      "https://gemini.example/v1beta/models",
    ],
    [
      OPT_TRANS_GEMINI,
      "https://gemini.example/{{key}}/v1beta/models/gemini-x:generateContent",
      "https://gemini.example/{{key}}/v1beta/models",
    ],
  ])("%s 的 API 網址換成別家：改用那一家的清單（%s）", (apiType, url, list) => {
    expect(withApiUrl(apiType, url)).toBe(list);
  });

  test.each([
    ["認不得的結尾", "https://gateway.example/translate"],
    ["只填到版本號", "https://gateway.example/v1"],
    ["模型寫在前面的路徑裡", "https://g.example/{{model}}/chat/completions"],
    ["不是網址", "gateway.example/v1/chat/completions"],
    ["別的協定", "ftp://gateway.example/v1/chat/completions"],
    ["空白", ""],
    ["沒有這個欄位", undefined],
  ])("推算不出那一家的清單在哪裡（%s）：不讀", (_label, url) => {
    expect(withApiUrl(OPT_TRANS_OPENAI, url)).toBe("");
  });

  test("自己填的模型清單網址照用，不管 API 網址是哪一家", () => {
    expect(
      resolveModelListUrl({
        apiType: OPT_TRANS_OPENAI,
        url: "https://api.groq.com/openai/v1/chat/completions",
        modelListUrl: " https://my-list.example/models ",
      })
    ).toBe("https://my-list.example/models");
  });

  test("清空了就不讀，類型不認得時照填的用", () => {
    const url = "https://api.groq.com/openai/v1/chat/completions";
    expect(
      resolveModelListUrl({ apiType: OPT_TRANS_OPENAI, url, modelListUrl: "" })
    ).toBe("");
    expect(resolveModelListUrl({ apiType: OPT_TRANS_OPENAI, url })).toBe("");
    expect(
      resolveModelListUrl({
        apiType: "SomethingElse",
        url,
        modelListUrl: "https://my-list.example/models",
      })
    ).toBe("https://my-list.example/models");
  });
});
