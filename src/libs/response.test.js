import { parseResponse } from "./response";

describe("parseResponse", () => {
  test("parses JSON responses by default", async () => {
    const response = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

    await expect(parseResponse(response)).resolves.toEqual({ ok: true });
  });

  test("returns text when JSON parsing fails", async () => {
    const response = new Response("plain text", {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });

    await expect(parseResponse(response)).resolves.toBe("plain text");
  });

  test("keeps explicit text expectation", async () => {
    const response = new Response("data: hello\n\n", {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });

    await expect(parseResponse(response, "text")).resolves.toBe(
      "data: hello\n\n"
    );
  });

  test("throws a clear error when non-stream path receives SSE", async () => {
    const response = new Response("data: hello\n\n", {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });

    await expect(parseResponse(response)).rejects.toThrow(
      "Received text/event-stream"
    );
  });

  test("extracts HTTP error body", async () => {
    const response = new Response(JSON.stringify({ error: "bad" }), {
      status: 400,
      statusText: "Bad Request",
      headers: { "Content-Type": "application/json" },
    });

    await expect(parseResponse(response)).rejects.toThrow('"status":400');
  });

  // 錯誤訊息會一路傳到網頁 DOM，請求帶的金鑰被服務商回顯時要先遮掉
  test("redacts request credentials echoed in the HTTP error body", async () => {
    const key = "sk-proj-ECHOEDKEY0123456789";
    const response = new Response(
      JSON.stringify({ error: { message: `Incorrect API key: ${key}` } }),
      {
        status: 401,
        statusText: "Unauthorized",
        headers: { "Content-Type": "application/json" },
      }
    );

    const error = await parseResponse(response, null, {
      input: "https://api.example.test/v1/chat/completions",
      init: { headers: { Authorization: `Bearer ${key}` } },
    }).catch((err) => err);

    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(401);
    expect(error.message).not.toContain(key);
    expect(error.message).toContain("[REDACTED]");
  });
});
