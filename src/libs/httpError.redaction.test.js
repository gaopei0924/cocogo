/**
 * 安全回歸測試：HTTP 錯誤物件裡不能帶金鑰。
 *
 * 背景：錯誤訊息會一路傳到內容腳本，再寫進網頁讀得到的 DOM（重試浮層、懸停氣泡）。
 * Gemini 舊版網址是 ...:generateContent?key={{key}}，任何 4xx/5xx 都會把完整金鑰
 * 放進錯誤的 url 欄位；有些服務商的 401 回應也會原樣回顯金鑰。
 */
import {
  REDACTED,
  collectRequestSecrets,
  createHttpError,
  extractProviderMessage,
  isModelUnavailableError,
  parseHttpError,
  redactSecrets,
  redactUrl,
} from "./httpError";

const GEMINI_KEY = "AIzaSyD-THIS-IS-A-FAKE-GEMINI-KEY-0123";
const OPENAI_KEY = "sk-proj-FAKEOPENAIKEY0123456789abcdef";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`;

// 模擬帶網址的 Fetch Response（new Response() 的 url 一律是空字串）
const fakeResponse = ({ url = "", status, statusText = "", body }) => ({
  url,
  status,
  statusText,
  text: () =>
    Promise.resolve(typeof body === "string" ? body : JSON.stringify(body)),
});

describe("redactUrl", () => {
  test.each([
    ["a Gemini ?key= URL", GEMINI_URL, GEMINI_URL.split("?")[0]],
    [
      "a fragment",
      "https://api.example.test/v1/chat#token=abc",
      "https://api.example.test/v1/chat",
    ],
    [
      "userinfo",
      "https://user:pa55word@api.example.test/v1?x=1",
      "https://api.example.test/v1",
    ],
    ["a bare origin", "https://api.example.test", "https://api.example.test"],
    ["a relative URL", "/v1/chat?key=abc#x", "/v1/chat"],
  ])("strips %s", (_, url, expected) => {
    expect(redactUrl(url)).toBe(expected);
  });

  test.each([undefined, null, "", 42])("returns '' for %p", (url) => {
    expect(redactUrl(url)).toBe("");
  });
});

describe("redactSecrets", () => {
  test("replaces every occurrence, longest secret first", () => {
    expect(
      redactSecrets("a sk-123456 b sk-123456789 c", [
        "sk-123456",
        "sk-123456789",
      ])
    ).toBe(`a ${REDACTED} b ${REDACTED} c`);
  });

  test("leaves text alone when there is nothing to redact", () => {
    expect(redactSecrets("hello", [])).toBe("hello");
    expect(redactSecrets(undefined, ["sk-123456"])).toBeUndefined();
  });

  test("ignores secrets that are too short to be credentials", () => {
    expect(redactSecrets("auto zh", ["auto", "zh"])).toBe("auto zh");
  });
});

describe("collectRequestSecrets", () => {
  test("reads auth headers from a plain object and drops the auth scheme", () => {
    const secrets = collectRequestSecrets({
      input: "https://api.openai.com/v1/chat/completions",
      init: {
        headers: {
          "Content-type": "application/json",
          Authorization: `Bearer ${OPENAI_KEY}`,
        },
      },
    });

    expect(secrets).toContain(OPENAI_KEY);
    expect(secrets).toContain(`Bearer ${OPENAI_KEY}`);
    expect(secrets).not.toContain("Bearer");
    expect(secrets).not.toContain("application/json");
  });

  test("reads Headers instances and header pairs", () => {
    expect(
      collectRequestSecrets({
        input: "https://example.test",
        init: { headers: new Headers({ "x-api-key": "claude-secret-1" }) },
      })
    ).toContain("claude-secret-1");
    expect(
      collectRequestSecrets({
        input: "https://example.test",
        init: { headers: [["x-goog-api-key", GEMINI_KEY]] },
      })
    ).toContain(GEMINI_KEY);
  });

  test("reads key-like query parameters and URL userinfo", () => {
    const secrets = collectRequestSecrets({
      input: `https://bob:hunter22@api.example.test/v1?key=${GEMINI_KEY}&alt=sse&q=hello%20world`,
    });

    expect(secrets).toEqual(expect.arrayContaining([GEMINI_KEY, "hunter22"]));
    expect(secrets).not.toContain("sse");
    expect(secrets).not.toContain("hello world");
  });

  test("reads key-like fields from JSON and form bodies", () => {
    expect(
      collectRequestSecrets({
        input: "https://example.test",
        init: {
          body: JSON.stringify({
            apikey: "niutrans-secret",
            nested: { access_token: "nested-token-1" },
            max_tokens: 1024,
            messages: [{ role: "user", content: "translate me" }],
          }),
        },
      })
    ).toEqual(expect.arrayContaining(["niutrans-secret", "nested-token-1"]));
    expect(
      collectRequestSecrets({
        input: "https://example.test",
        init: { body: "auth_key=deepl-secret-1&text=hello" },
      })
    ).toEqual(["deepl-secret-1"]);
  });

  test("survives missing or unusual input", () => {
    expect(collectRequestSecrets()).toEqual([]);
    expect(
      collectRequestSecrets({ input: "not a url", init: { body: {} } })
    ).toEqual([]);
  });
});

describe("collectRequestSecrets with an empty key", () => {
  // 金鑰沒填時標頭只剩「Bearer 」，不能把 Bearer 這個字當成金鑰，否則服務商的提示會被改壞
  test("does not treat a bare auth scheme as a secret", () => {
    expect(
      collectRequestSecrets({
        input: "https://api.openai.com/v1/chat/completions",
        init: {
          headers: {
            Authorization: "Bearer ",
            "x-goog-api-key": "",
            Auth: "DeepL-Auth-Key ",
          },
        },
      })
    ).toEqual([]);
  });

  test("keeps the provider hint readable", async () => {
    const hint =
      "You need to provide your API key in an Authorization header using Bearer auth (i.e. Authorization: Bearer YOUR_KEY).";
    const error = await createHttpError(
      fakeResponse({ status: 401, body: { error: { message: hint } } }),
      {
        secrets: collectRequestSecrets({
          init: { headers: { Authorization: "Bearer " } },
        }),
      }
    );

    expect(parseHttpError(error).response.error.message).toBe(hint);
  });
});

describe("createHttpError redaction", () => {
  test("drops the Gemini ?key= query string from the error URL", async () => {
    const error = await createHttpError(
      fakeResponse({
        url: GEMINI_URL,
        status: 400,
        statusText: "Bad Request",
        body: { error: { code: 400, message: "API key not valid." } },
      })
    );

    expect(error.message).not.toContain(GEMINI_KEY);
    expect(JSON.parse(error.message)).toEqual({
      url: GEMINI_URL.split("?")[0],
      status: 400,
      statusText: "Bad Request",
      response: { error: { code: 400, message: "API key not valid." } },
    });
  });

  test("redacts a key that the 401 body echoes back", async () => {
    const error = await createHttpError(
      fakeResponse({
        url: "https://api.example.test/v1/chat/completions",
        status: 401,
        body: {
          error: {
            message: `Incorrect API key provided: ${OPENAI_KEY}.`,
            echo: [OPENAI_KEY],
          },
        },
      }),
      { secrets: [OPENAI_KEY] }
    );

    expect(error.message).not.toContain(OPENAI_KEY);
    expect(parseHttpError(error)).toEqual({
      status: 401,
      response: {
        error: {
          message: `Incorrect API key provided: ${REDACTED}.`,
          echo: [REDACTED],
        },
      },
    });
    expect(error.status).toBe(401);
  });

  test("redacts a key echoed in a plain-text body", async () => {
    const error = await createHttpError(
      fakeResponse({ status: 403, body: `bad key ${OPENAI_KEY}` }),
      { secrets: [OPENAI_KEY] }
    );

    expect(parseHttpError(error).response).toBe(`bad key ${REDACTED}`);
  });

  test("redacts a key taken from the final URL even without request secrets", async () => {
    const error = await createHttpError(
      fakeResponse({
        url: GEMINI_URL,
        status: 403,
        body: `key ${GEMINI_KEY} is suspended`,
      })
    );

    expect(error.message).not.toContain(GEMINI_KEY);
  });

  test("redacts a key placed in the URL path", async () => {
    const error = await createHttpError(
      fakeResponse({
        url: `https://proxy.example.test/${GEMINI_KEY}/v1beta/models`,
        status: 500,
        body: "oops",
      }),
      { secrets: [GEMINI_KEY] }
    );

    expect(error.message).not.toContain(GEMINI_KEY);
    expect(JSON.parse(error.message).url).toBe(
      `https://proxy.example.test/${REDACTED}/v1beta/models`
    );
  });
});

// Ollama、LM Studio、llama.cpp 的文件要使用者隨便填一個「金鑰」（ollama、lm-studio……），
// 那不是秘密；遮掉的話主機名稱與「ollama pull」這類排錯指令也會一起被蓋掉
describe("placeholder keys of local model servers", () => {
  const OLLAMA_URL = "http://ollama:11434/v1/chat/completions";
  const OLLAMA_HINT =
    "model 'llama3' not found, try pulling it first. ollama pull llama3";

  test.each([
    "Bearer ollama",
    "Bearer lm-studio",
    "Bearer LM-Studio",
    "Bearer sk-no-key-required",
    "Bearer not-needed",
  ])("does not collect %p as a secret", (authorization) => {
    expect(
      collectRequestSecrets({
        input: OLLAMA_URL,
        init: { headers: { Authorization: authorization } },
      })
    ).toEqual([]);
  });

  test("redactSecrets leaves a placeholder key alone", () => {
    expect(redactSecrets(`run: ${OLLAMA_HINT}`, ["ollama"])).toBe(
      `run: ${OLLAMA_HINT}`
    );
  });

  test("keeps the Ollama host and pull command in the error", async () => {
    const error = await createHttpError(
      fakeResponse({
        url: OLLAMA_URL,
        status: 404,
        statusText: "Not Found",
        body: { error: { message: OLLAMA_HINT } },
      }),
      {
        secrets: collectRequestSecrets({
          input: OLLAMA_URL,
          init: { headers: { Authorization: "Bearer ollama" } },
        }),
      }
    );
    const detail = JSON.parse(error.message);

    expect(detail.url).toBe(OLLAMA_URL);
    expect(detail.response.error.message).toBe(OLLAMA_HINT);
    expect(isModelUnavailableError(parseHttpError(error))).toBe(true);
  });

  test("still redacts a real key that only looks similar", async () => {
    const error = await createHttpError(
      fakeResponse({ status: 401, body: "bad key ollama-7f3c9a21e5" }),
      { secrets: ["ollama-7f3c9a21e5"] }
    );

    expect(parseHttpError(error).response).toBe(`bad key ${REDACTED}`);
  });
});

describe("createHttpError keeps the URL origin readable", () => {
  // 主機名稱不是憑證：金鑰剛好和主機名稱的一段相同時，只遮路徑，排錯時還看得出連到哪台伺服器
  test("redacts a secret in the path but not in the host", async () => {
    const secret = "myrelay-host";
    const error = await createHttpError(
      fakeResponse({
        url: `https://${secret}.example.test:8443/${secret}/translate?x=1`,
        status: 502,
        body: "bad gateway",
      }),
      { secrets: [secret] }
    );

    expect(JSON.parse(error.message).url).toBe(
      `https://${secret}.example.test:8443/${REDACTED}/translate`
    );
  });

  test("still redacts a relative URL's path", async () => {
    const error = await createHttpError(
      fakeResponse({ url: `/proxy/${GEMINI_KEY}/v1`, status: 500, body: "" }),
      { secrets: [GEMINI_KEY] }
    );

    expect(JSON.parse(error.message).url).toBe(`/proxy/${REDACTED}/v1`);
  });
});

describe("extractProviderMessage on HTML error pages", () => {
  // 反向代理或 CDN 的錯誤頁是整份 HTML，不是給人看的一句話，不能塞進提示
  test("returns an empty string for an HTML body", () => {
    expect(
      extractProviderMessage(
        "<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head></html>"
      )
    ).toBe("");
    expect(
      extractProviderMessage({ error: "<html><body>x</body></html>" })
    ).toBe("");
  });

  test("keeps a message that only mentions a tag in passing", () => {
    expect(extractProviderMessage({ message: "Use <model> as the name" })).toBe(
      "Use <model> as the name"
    );
  });
});
