import {
  PROVIDER_MESSAGE_MAX_LENGTH,
  createHttpError,
  extractProviderMessage,
  isModelUnavailableError,
  parseHttpError,
} from "./httpError";

const jsonResponse = (body, status, statusText = "") =>
  new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { "Content-Type": "application/json" },
  });

describe("createHttpError", () => {
  test("keeps status and the parsed JSON body in the message", async () => {
    const error = await createHttpError(
      jsonResponse({ error: { code: "model_not_found" } }, 404, "Not Found")
    );

    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(404);
    expect(JSON.parse(error.message)).toEqual({
      url: "",
      status: 404,
      statusText: "Not Found",
      response: { error: { code: "model_not_found" } },
    });
  });

  test("keeps a plain-text body as text", async () => {
    const error = await createHttpError(
      new Response("upstream exploded", { status: 502 })
    );

    expect(JSON.parse(error.message).response).toBe("upstream exploded");
  });

  test("survives a body that cannot be read", async () => {
    const error = await createHttpError({
      url: "https://api.example.test",
      status: 500,
      statusText: "Server Error",
      text: () => Promise.reject(new Error("stream locked")),
    });

    expect(JSON.parse(error.message)).toEqual({
      url: "https://api.example.test",
      status: 500,
      statusText: "Server Error",
      response: "Unable to read error body",
    });
  });
});

describe("parseHttpError", () => {
  test("reads the JSON message thrown by the request layer", () => {
    const error = new Error(
      JSON.stringify({ url: "", status: 400, response: { message: "bad" } })
    );

    expect(parseHttpError(error)).toEqual({
      status: 400,
      response: { message: "bad" },
    });
  });

  test("reads the legacy stream message without a body", () => {
    expect(parseHttpError(new Error("HTTP error! status: 404"))).toEqual({
      status: 404,
      response: "",
    });
  });

  test("accepts a raw message string", () => {
    expect(parseHttpError('{"status":404,"response":"x"}')).toEqual({
      status: 404,
      response: "x",
    });
  });

  test.each([
    new Error("translate got empty response"),
    new Error('{"foo":1}'),
    null,
    undefined,
    {},
  ])("returns null for a non-HTTP error (%p)", (error) => {
    expect(parseHttpError(error)).toBeNull();
  });
});

describe("isModelUnavailableError", () => {
  // 以各家實際回傳的停用／不存在模型錯誤為樣本
  test.each([
    [
      "OpenAI",
      404,
      {
        error: {
          message:
            "The model `gpt-4` does not exist or you do not have access to it.",
          type: "invalid_request_error",
          code: "model_not_found",
        },
      },
    ],
    [
      "Anthropic",
      404,
      {
        type: "error",
        error: {
          type: "not_found_error",
          message: "model: claude-3-haiku-20240307",
        },
      },
    ],
    [
      "Gemini",
      404,
      {
        error: {
          code: 404,
          message:
            "models/gemini-2.0-flash is not found for API version v1beta, or is not supported for generateContent.",
          status: "NOT_FOUND",
        },
      },
    ],
    [
      "SiliconFlow",
      400,
      {
        code: 20012,
        message: "Model does not exist. Please check it carefully.",
        data: null,
      },
    ],
    [
      "OpenRouter",
      400,
      { error: { message: "openai/gpt-4 is not a valid model ID", code: 400 } },
    ],
    [
      "Zhipu",
      400,
      { error: { code: "1211", message: "模型不存在，请检查模型代码。" } },
    ],
    [
      "Ollama",
      404,
      { error: 'model "llama3.1" not found, try pulling it first' },
    ],
    [
      "DeepSeek",
      400,
      { error: { message: "Model Not Exist", type: "invalid_request_error" } },
    ],
  ])("recognises the %s retired-model error", (_, status, response) => {
    expect(isModelUnavailableError({ status, response })).toBe(true);
  });

  test("accepts a plain-text body", () => {
    expect(
      isModelUnavailableError({
        status: 404,
        response: "The model gpt-4 has been deprecated",
      })
    ).toBe(true);
  });

  test.each([
    [
      "a parameter rejected by an existing model",
      400,
      {
        error: {
          message:
            "Unsupported parameter: 'temperature' is not supported with this model.",
        },
      },
    ],
    ["a 404 without any model mention", 404, "Not Found"],
    // OpenRouter：帳號隱私設定擋掉免費模型，要去設定頁調整，不是模型停用
    [
      "an OpenRouter data-policy block",
      404,
      {
        error: {
          message:
            "No endpoints found matching your data policy (Free model publication). Configure: https://openrouter.ai/settings/privacy",
          code: 404,
        },
      },
    ],
    // OpenRouter：供應商路由排除了所有供應商
    [
      "an OpenRouter provider-routing miss",
      404,
      {
        error: {
          message: "No allowed providers are available for the selected model.",
          code: 404,
        },
      },
    ],
    [
      "an Anthropic 404 for a wrong endpoint",
      404,
      {
        type: "error",
        error: { type: "not_found_error", message: "Not Found" },
      },
    ],
    [
      "a 404 that only mentions models in passing",
      404,
      {
        error: {
          message: "Route /v2/chat is not available for this model tier",
        },
      },
    ],
    [
      "an invalid key that mentions the model",
      401,
      { error: { code: "model_not_found", message: "Invalid API key" } },
    ],
    ["a server error", 500, { error: { code: "model_not_found" } }],
    ["a rate limit", 429, { error: { message: "model is overloaded" } }],
  ])("ignores %s", (_, status, response) => {
    expect(isModelUnavailableError({ status, response })).toBe(false);
  });

  test("ignores a missing error detail", () => {
    expect(isModelUnavailableError(null)).toBe(false);
    expect(isModelUnavailableError(undefined)).toBe(false);
  });
});

describe("extractProviderMessage", () => {
  test.each([
    [
      "OpenAI-style error.message",
      { error: { message: "The model `gpt-5.5` does not exist", code: "x" } },
      "The model `gpt-5.5` does not exist",
    ],
    [
      "a top-level message",
      { code: 20012, message: "Model does not exist." },
      "Model does not exist.",
    ],
    [
      "a string error field",
      { error: 'model "llama3.1" not found' },
      'model "llama3.1" not found',
    ],
    ["a plain-text body", "  upstream\n  exploded ", "upstream exploded"],
  ])("reads %s", (_, response, expected) => {
    expect(extractProviderMessage(response)).toBe(expected);
  });

  test.each([
    ["an empty body", ""],
    ["a missing body", undefined],
    ["a body without a message", { error: { code: 404 } }],
    ["a non-string message", { error: { message: { nested: true } } }],
  ])("returns an empty string for %s", (_, response) => {
    expect(extractProviderMessage(response)).toBe("");
  });

  test("cuts a long message to a readable length", () => {
    const message = extractProviderMessage({
      error: { message: "x".repeat(500) },
    });

    expect(message).toHaveLength(PROVIDER_MESSAGE_MAX_LENGTH);
    expect(message.endsWith("…")).toBe(true);
  });
});
