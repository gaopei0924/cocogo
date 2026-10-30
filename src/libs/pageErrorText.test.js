/**
 * 翻譯失敗時寫進網頁 DOM 的錯誤文字：網頁腳本讀得到，所以只能有狀態碼、
 * 一句說明與服務商的簡短訊息；網址、原始回應與堆疊只能進 kissLog。
 */
import {
  collectConfiguredKeys,
  formatErrorLogText,
  formatPageErrorText,
} from "./pageErrorText";
import { MODEL_UNAVAILABLE_ERROR, REDACTED } from "./httpError";

const GEMINI_KEY = "AIzaSyD-FAKE-PAGE-KEY-0123456789abc";
const OPENAI_KEY = "sk-proj-FAKEPAGEKEY0123456789";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`;

// 模擬舊版（未遮掉）的請求層錯誤：message 是含網址與完整回應的 JSON
const legacyHttpError = (status, response, url = GEMINI_URL) =>
  new Error(JSON.stringify({ url, status, statusText: "", response }));

const modelUnavailable = () =>
  Object.assign(
    new Error(
      "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇（服務商訊息：The model `gpt-4` does not exist）"
    ),
    { name: MODEL_UNAVAILABLE_ERROR, cause: legacyHttpError(404, "gone") }
  );

describe("formatPageErrorText", () => {
  test("shows only the status and the provider message for an HTTP error", () => {
    const text = formatPageErrorText(
      legacyHttpError(400, {
        error: {
          code: 400,
          message: "API key not valid. Please pass a valid API key.",
        },
      }),
      { uiLang: "zh_TW" }
    );

    expect(text).toBe(
      "翻譯失敗（HTTP 400）\n服務商訊息：API key not valid. Please pass a valid API key."
    );
    expect(text).not.toContain(GEMINI_KEY);
    expect(text).not.toContain("generativelanguage");
  });

  test.each([
    ["zh", "翻译失败（HTTP 500）"],
    ["en", "Translation failed (HTTP 500)"],
    ["ja", "翻訳に失敗しました（HTTP 500）"],
    ["ko", "번역에 실패했습니다 (HTTP 500)"],
  ])("formats the %s status line", (uiLang, expected) => {
    expect(formatPageErrorText(legacyHttpError(500, ""), { uiLang })).toBe(
      expected
    );
  });

  test("redacts a configured key that a 401 body echoes back", () => {
    const text = formatPageErrorText(
      legacyHttpError(
        401,
        { error: { message: `Incorrect API key provided: ${OPENAI_KEY}.` } },
        "https://api.openai.com/v1/chat/completions"
      ),
      { uiLang: "en", secrets: [OPENAI_KEY] }
    );

    expect(text).toBe(
      `Translation failed (HTTP 401)\nProvider message: Incorrect API key provided: ${REDACTED}.`
    );
  });

  // 先截短再遮金鑰的話，被截斷的金鑰前半段就對不上、會漏出來
  test("redacts a configured key before cutting the provider message", () => {
    const text = formatPageErrorText(
      legacyHttpError(401, {
        error: { message: `${"x".repeat(185)} ${OPENAI_KEY}` },
      }),
      { uiLang: "en", secrets: [OPENAI_KEY] }
    );

    expect(text).not.toContain(OPENAI_KEY.slice(0, 10));
    expect(text).toContain(REDACTED);
  });

  test("redacts a configured key before cutting a non-HTTP message", () => {
    const text = formatPageErrorText(
      new Error(`${"y".repeat(185)} ${OPENAI_KEY}`),
      { uiLang: "en", secrets: [OPENAI_KEY] }
    );

    expect(text).not.toContain(OPENAI_KEY.slice(0, 10));
    expect(text).toContain(REDACTED);
  });

  test("never shows a raw HTML error page", () => {
    const text = formatPageErrorText(
      legacyHttpError(
        502,
        "<html><body><h1>502 Bad Gateway</h1></body></html>"
      ),
      { uiLang: "en" }
    );

    expect(text).toBe("Translation failed (HTTP 502)");
  });

  test("keeps the friendly model-unavailable message as is, without name or stack", () => {
    const error = modelUnavailable();

    expect(formatPageErrorText(error, { uiLang: "zh_TW" })).toBe(error.message);
  });

  test("shows a short one-line message for a non-HTTP error", () => {
    const error = new Error("translate got empty response");

    const text = formatPageErrorText(error, { uiLang: "zh_TW" });

    expect(text).toBe("翻譯失敗\ntranslate got empty response");
    expect(text).not.toContain("at ");
  });

  test("strips query strings and configured keys from non-HTTP messages", () => {
    const text = formatPageErrorText(
      new Error(`Failed to fetch ${GEMINI_URL}\nwith ${OPENAI_KEY}`),
      { uiLang: "en", secrets: [OPENAI_KEY] }
    );

    expect(text).toBe(
      `Translation failed\nFailed to fetch ${GEMINI_URL.split("?")[0]} with ${REDACTED}`
    );
  });

  test("drops a JSON message that is not an HTTP error", () => {
    expect(
      formatPageErrorText(new Error('{"finalUrl":"https://x.test/?key=1"}'), {
        uiLang: "en",
      })
    ).toBe("Translation failed");
  });

  test("cuts a long message", () => {
    const text = formatPageErrorText(new Error("x".repeat(500)), {
      uiLang: "en",
    });
    const [, detail] = text.split("\n");

    expect(detail).toHaveLength(200);
    expect(detail.endsWith("…")).toBe(true);
  });

  test.each([
    ["a thrown string", "boom", "Translation failed\nboom"],
    // 油猴 onerror 丟的是事件物件，裡面的 finalUrl 可能帶金鑰
    [
      "a GM error event",
      { finalUrl: GEMINI_URL, status: 0, error: "x" },
      "Translation failed",
    ],
    ["null", null, "Translation failed"],
    ["an empty error", new Error(""), "Translation failed"],
  ])("handles %s", (_, error, expected) => {
    expect(formatPageErrorText(error, { uiLang: "en" })).toBe(expected);
  });

  test("falls back to Traditional Chinese for an unknown UI language", () => {
    expect(formatPageErrorText(null, { uiLang: "xx" })).toBe("翻譯失敗");
    expect(formatPageErrorText(null)).toBe("翻譯失敗");
  });
});

describe("formatErrorLogText", () => {
  test("keeps name, message and stack, with the cause, but no secrets", () => {
    const cause = legacyHttpError(404, {
      error: { message: `bad ${OPENAI_KEY}` },
    });
    const error = Object.assign(new Error("friendly"), {
      name: MODEL_UNAVAILABLE_ERROR,
      cause,
    });

    const text = formatErrorLogText(error, { secrets: [OPENAI_KEY] });

    expect(text).toContain(`[${MODEL_UNAVAILABLE_ERROR}] friendly`);
    expect(text).toContain(error.stack.split("\n")[1].trim());
    expect(text).toContain("Caused by: [Error]");
    expect(text).toContain("generativelanguage.googleapis.com");
    expect(text).not.toContain(GEMINI_KEY);
    expect(text).not.toContain(OPENAI_KEY);
  });

  test("stringifies non-Error values and strips their URLs", () => {
    const text = formatErrorLogText({ finalUrl: GEMINI_URL, status: 0 });

    expect(text).toContain("generativelanguage.googleapis.com");
    expect(text).not.toContain(GEMINI_KEY);
  });

  test.each([
    ["a string", "boom", "boom"],
    ["undefined", undefined, "undefined"],
  ])("handles %s", (_, error, expected) => {
    expect(formatErrorLogText(error)).toBe(expected);
  });
});

describe("collectConfiguredKeys", () => {
  test("splits multi-key settings and skips services without a key", () => {
    expect(
      collectConfiguredKeys([
        {
          apiSlug: "OpenAI",
          key: `${OPENAI_KEY}, sk-second-key-123\nsk-third-key-456`,
        },
        { apiSlug: "Google2", key: "" },
        { apiSlug: "Gemini", key: GEMINI_KEY },
        null,
      ])
    ).toEqual([
      OPENAI_KEY,
      "sk-second-key-123",
      "sk-third-key-456",
      GEMINI_KEY,
    ]);
  });

  test("accepts any iterable such as Map values", () => {
    const map = new Map([["Gemini", { key: GEMINI_KEY }]]);

    expect(collectConfiguredKeys(map.values())).toEqual([GEMINI_KEY]);
    expect(collectConfiguredKeys(undefined)).toEqual([]);
  });
});
