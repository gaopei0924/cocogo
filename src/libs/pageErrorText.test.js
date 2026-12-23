/**
 * 翻譯失敗時寫進網頁 DOM 的錯誤文字：網頁腳本讀得到，所以只能有狀態碼、
 * 一句說明與服務商的簡短訊息；網址、原始回應與堆疊只能進 kissLog。
 */
import {
  URL_PLACEHOLDER,
  collectConfiguredKeys,
  formatErrorLogText,
  formatPageErrorText,
  formatServiceErrorLog,
  formatServiceErrorText,
} from "./pageErrorText";
import { MODEL_UNAVAILABLE_ERROR, REDACTED } from "./httpError";
import { newI18n } from "../config";
import { createMissingApiKeyError } from "../apis/keyFallback";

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
  test.each([
    [
      402,
      "帳號額度用完，或還沒付款。請到服務商網站儲值或調高用量上限，再回來重新翻譯。",
    ],
    [
      403,
      "服務商拒絕了這次請求。可能是金鑰、帳號或地區沒有權限，請到設定頁的「API 設定」檢查。",
    ],
    [404, "找不到服務網址或模型，請到設定頁的「API 設定」檢查網址與模型名稱。"],
    [503, "服務商暫時無法處理，請稍候再試。"],
  ])("adds a next-step hint for HTTP %s", (status, hint) => {
    expect(
      formatPageErrorText(legacyHttpError(status, ""), { uiLang: "zh_TW" })
    ).toBe(`翻譯失敗（HTTP ${status}）\n${hint}`);
  });

  // OpenAI 額度用完和一般限流都回 429，只有錯誤代碼不同：等再久也不會好，要請讀者去儲值
  test.each([["code"], ["type"]])(
    "a used-up quota (error.%s) asks the reader to top up instead of waiting",
    (field) => {
      const text = formatPageErrorText(
        legacyHttpError(429, {
          error: {
            message: "You exceeded your current quota.",
            [field]: "insufficient_quota",
          },
        }),
        { uiLang: "zh_TW" }
      );
      expect(text).toBe(
        "翻譯失敗（HTTP 429）\n帳號額度用完，或還沒付款。請到服務商網站儲值或調高用量上限，再回來重新翻譯。\n服務商訊息：You exceeded your current quota."
      );
    }
  );

  // 都要讀者去服務商網站處理：以前前一種叫人稍候再試，後一種只有一句英文
  test.each([
    [
      "帳號還沒付款",
      429,
      "billing_not_active",
      "Your account is not active, please check your billing details on our website.",
    ],
    [
      "用到自己設的上限",
      400,
      "billing_hard_limit_reached",
      "Billing hard limit has been reached",
    ],
  ])(
    "%s（HTTP %i 的 %s）也請讀者去儲值或調高上限",
    (_, status, code, message) => {
      expect(
        formatPageErrorText(
          legacyHttpError(status, { error: { message, code } }),
          { uiLang: "zh_TW" }
        ).split("\n")
      ).toEqual([
        `翻譯失敗（HTTP ${status}）`,
        "帳號額度用完，或還沒付款。請到服務商網站儲值或調高用量上限，再回來重新翻譯。",
        `服務商訊息：${message}`,
      ]);
    }
  );

  // 說成金鑰不對的話，讀者會去換一把一樣不能用的金鑰。真正的原因在服務商訊息裡，說明不能和它矛盾
  describe("403 與 401 不一定是金鑰不對", () => {
    const REFUSED =
      "服務商拒絕了這次請求。可能是金鑰、帳號或地區沒有權限，請到設定頁的「API 設定」檢查。";
    const linesOf = (status, error) =>
      formatPageErrorText(legacyHttpError(status, { error }), {
        uiLang: "zh_TW",
      }).split("\n");

    test("這把金鑰的專案不能用這個模型（OpenAI）：請讀者檢查模型名稱", () => {
      const message = "Project `proj_x` does not have access to model `gpt-x`";
      expect(linesOf(403, { message, code: "model_not_found" })).toEqual([
        "翻譯失敗（HTTP 403）",
        "找不到服務網址或模型，請到設定頁的「API 設定」檢查網址與模型名稱。",
        `服務商訊息：${message}`,
      ]);
    });

    test("沒有附代碼、訊息說模型不存在的 403 也一樣", () => {
      expect(
        linesOf(403, { message: "The model `gpt-x` does not exist" })[1]
      ).toContain("找不到服務網址或模型");
    });

    test("所在的地區不能用：不說金鑰不對，原因照服務商寫的", () => {
      const message = "Country, region, or territory not supported";
      expect(
        linesOf(403, { message, code: "unsupported_country_region_territory" })
      ).toEqual(["翻譯失敗（HTTP 403）", REFUSED, `服務商訊息：${message}`]);
    });

    test.each([
      "You have insufficient permissions for this operation. Missing scopes: model.request.",
      "Insufficient permission to call this endpoint.",
    ])("金鑰沒有開這項權限的 401：%s", (message) => {
      expect(linesOf(401, { message })[1]).toBe(REFUSED);
    });

    test("金鑰真的不對的 401 照舊", () => {
      expect(
        linesOf(401, {
          message: "Incorrect API key provided",
          code: "invalid_api_key",
        })[1]
      ).toBe("API 金鑰不正確或已失效，請到設定頁的「API 設定」檢查。");
    });
  });

  // Gemini 每分鐘的限流訊息也寫「exceeded your current quota」，過一會兒就會好
  test("a per-minute limit that only mentions the quota still says to wait", () => {
    const text = formatPageErrorText(
      legacyHttpError(429, {
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message: "You exceeded your current quota. Please retry in 21s.",
        },
      }),
      { uiLang: "zh_TW" }
    );
    expect(text).toContain("短時間內送出太多請求，請過一會兒再試");
    expect(text).not.toContain("儲值");
  });

  test("no hint for statuses without a clear next step", () => {
    expect(
      formatPageErrorText(legacyHttpError(400, "bad request"), {
        uiLang: "zh_TW",
      })
    ).not.toContain("API 金鑰");
  });

  test("a timeout says the service took too long", () => {
    const error = new DOMException("signal timed out", "TimeoutError");
    expect(formatPageErrorText(error, { uiLang: "zh_TW" })).toBe(
      "翻譯失敗\n翻譯服務太久沒有回應，請稍候再試；也可以到設定頁調高逾時時間。\nsignal timed out"
    );
  });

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

    // Gemini 的金鑰錯誤是 400，從服務商訊息認出來，一樣提示去檢查金鑰
    expect(text).toBe(
      "翻譯失敗（HTTP 400）\nAPI 金鑰不正確或已失效，請到設定頁的「API 設定」檢查。\n服務商訊息：API key not valid. Please pass a valid API key."
    );
    expect(text).not.toContain(GEMINI_KEY);
    expect(text).not.toContain("generativelanguage");
  });

  test.each([
    ["zh", "翻译失败（HTTP 500）\n服务商暂时无法处理，请稍后再试。"],
    [
      "en",
      "Translation failed (HTTP 500)\nThe provider can't handle the request right now. Please try again later.",
    ],
    [
      "ja",
      "翻訳に失敗しました（HTTP 500）\nプロバイダーが一時的に処理できません。しばらくしてからもう一度お試しください。",
    ],
    [
      "ko",
      "번역에 실패했습니다 (HTTP 500)\n제공업체가 지금 요청을 처리할 수 없습니다. 잠시 후 다시 시도하세요.",
    ],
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
      `Translation failed (HTTP 401)\nThe API key is wrong or no longer valid. Check it under “API Settings” on the options page.\nProvider message: Incorrect API key provided: ${REDACTED}.`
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

    expect(text).toBe(
      "Translation failed (HTTP 502)\nThe provider can't handle the request right now. Please try again later."
    );
  });

  test("keeps the friendly model-unavailable message as is, without name or stack", () => {
    const error = modelUnavailable();

    expect(formatPageErrorText(error, { uiLang: "zh_TW" })).toBe(error.message);
  });

  // 沒有金鑰、又不准改用 Google 時，送出前就停下（apis/keyFallback.js 的 createMissingApiKeyError）
  test("tells the reader where to add the missing key, in their language", () => {
    const error = createMissingApiKeyError({
      apiSlug: "OpenAI",
      apiName: "我的 OpenAI",
    });

    const zh = formatPageErrorText(error, { uiLang: "zh_TW" });
    expect(zh).toBe(
      "「我的 OpenAI」還沒設定 API 金鑰，文字沒有送出。請到設定頁填入金鑰；或在「基本設定」同時打開「使用第三方服務」與「沒有 API 金鑰時改用 Google 翻譯」。"
    );
    expect(zh).not.toMatch(/MissingApiKeyError|has no API key/);
    const i18n = newI18n("zh_TW");
    expect(i18n("third_party_consent_switch")).toMatch(/^使用第三方服務/);
    expect(zh).toContain(`「${i18n("key_fallback_switch")}」`);
    expect(formatPageErrorText(error, { uiLang: "en" })).toMatch(
      /^"我的 OpenAI" has no API key, so nothing was sent\./
    );
  });

  // AI 詞典、AI 斷句、上下文增強不能改用 Google：只請使用者填金鑰，不提那兩個開關
  test("features that cannot use Google only ask for a key", () => {
    const error = createMissingApiKeyError(
      { apiSlug: "openai", apiName: "我的 OpenAI" },
      { canFallback: false }
    );
    const zh = formatPageErrorText(error, { uiLang: "zh_TW" });

    expect(zh).toBe(
      "「我的 OpenAI」還沒設定 API 金鑰，文字沒有送出。請到設定頁填入金鑰。"
    );
    expect(zh).not.toMatch(/Google|第三方/);
    expect(formatPageErrorText(error, { uiLang: "en" })).toBe(
      '"我的 OpenAI" has no API key, so nothing was sent. Add a key in Settings.'
    );
  });

  test("names the service by its slug when it has no name", () => {
    const error = createMissingApiKeyError({ apiSlug: "Claude", apiName: "" });
    expect(formatPageErrorText(error, { uiLang: "zh_TW" })).toMatch(
      /^「Claude」還沒設定 API 金鑰/
    );
  });

  test("shows a short one-line message for a non-HTTP error", () => {
    const error = new Error("translate got empty response");

    const text = formatPageErrorText(error, { uiLang: "zh_TW" });

    expect(text).toBe("翻譯失敗\ntranslate got empty response");
    expect(text).not.toContain("at ");
  });

  test("replaces URLs and configured keys in non-HTTP messages", () => {
    const text = formatPageErrorText(
      new Error(`Failed to fetch ${GEMINI_URL}\nwith ${OPENAI_KEY}`),
      { uiLang: "en", secrets: [OPENAI_KEY] }
    );

    expect(text).toBe(
      `Translation failed\nCan't reach the translation service. Check your internet connection.\nFailed to fetch ${URL_PLACEHOLDER} with ${REDACTED}`
    );
  });

  // 金鑰放在路徑裡、又沒填在金鑰欄位（例如 DeepLX 中繼站）時，沒有東西知道那段是金鑰，
  // 所以網頁上的訊息連主機與路徑都不能留
  test("hides a URL whose path carries an unconfigured token", () => {
    const text = formatPageErrorText(
      new TypeError(
        "Failed to execute 'fetch' on 'ServiceWorkerGlobalScope': Failed to parse URL from https://api.deeplx.org/TOKEN123456 /translate"
      ),
      { uiLang: "en" }
    );

    expect(text).toBe(
      `Translation failed\nFailed to execute 'fetch' on 'ServiceWorkerGlobalScope': Failed to parse URL from ${URL_PLACEHOLDER} /translate`
    );
    expect(text).not.toContain("TOKEN123456");
    expect(text).not.toContain("deeplx");
  });

  test("hides a URL glued to a long word", () => {
    const text = formatPageErrorText(
      new Error(`${"x".repeat(40)}https://relay.test/TOKEN987654/translate`),
      { uiLang: "en" }
    );

    expect(text).not.toContain("TOKEN987654");
    expect(text).not.toContain("relay.test");
  });

  test("keeps placeholder keys of local model servers readable", () => {
    const text = formatPageErrorText(
      legacyHttpError(
        404,
        {
          error:
            "model 'llama3' not found, try pulling it first. ollama pull llama3",
        },
        "http://ollama:11434/v1/chat/completions"
      ),
      { uiLang: "en", secrets: collectConfiguredKeys([{ key: "ollama" }]) }
    );

    expect(text).toContain("ollama pull llama3");
    expect(text).not.toContain(REDACTED);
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

  // 油猴腳本沒有 background，GM.xmlHttpRequest 失敗時直接丟出原始事件物件，
  // finalUrl、responseText 都可能帶金鑰，網頁上不能出現
  describe("userscript (GM) rejections", () => {
    test("shows only the generic line for a full GM error event", () => {
      const text = formatPageErrorText(
        {
          error: "x",
          finalUrl: `https://g.test/v1/translate?key=${OPENAI_KEY}`,
          status: 0,
          readyState: 4,
          responseHeaders: "",
          responseText: `{"error":"bad key ${OPENAI_KEY}"}`,
        },
        { uiLang: "en", secrets: [OPENAI_KEY] }
      );

      expect(text).toBe("Translation failed");
    });

    test("keeps a GM event's own message but hides its URL", () => {
      const text = formatPageErrorText(
        {
          message: `Request to https://g.test/v1/translate?key=${OPENAI_KEY} was blocked`,
          finalUrl: `https://g.test/v1/translate?key=${OPENAI_KEY}`,
          status: 0,
        },
        { uiLang: "en" }
      );

      expect(text).toBe(
        `Translation failed\nRequest to ${URL_PLACEHOLDER} was blocked`
      );
    });

    test("hides a URL in a plain string rejection", () => {
      const text = formatPageErrorText(
        "GM request to https://relay.test/PATHTOKEN42/translate failed",
        { uiLang: "en" }
      );

      expect(text).toBe(
        `Translation failed\nGM request to ${URL_PLACEHOLDER} failed`
      );
    });

    test("keeps a GM event's URL path in the log but redacts its key", () => {
      const text = formatErrorLogText(
        {
          error: "x",
          finalUrl: `https://g.test/v1/translate?key=${OPENAI_KEY}`,
          responseText: `bad key ${OPENAI_KEY}`,
        },
        { secrets: [OPENAI_KEY] }
      );

      expect(text).toContain("g.test/v1/translate");
      expect(text).not.toContain(OPENAI_KEY);
    });
  });

  test("uses the given i18n function over uiLang", () => {
    const messages = { page_error_http: "HTTP {status} failed" };
    const i18n = (key, defaultText = "") => messages[key] ?? defaultText;

    expect(
      formatPageErrorText(legacyHttpError(503, ""), { uiLang: "ja", i18n })
    ).toBe("HTTP 503 failed");
  });

  test("falls back to Traditional Chinese for an unknown UI language", () => {
    expect(formatPageErrorText(null, { uiLang: "xx" })).toBe("翻譯失敗");
    expect(formatPageErrorText(null)).toBe("翻譯失敗");
  });

  // 擴充功能重新載入或更新後，舊分頁要重新整理；英文原文讀者看不懂，改成一句說明
  test("asks the reader to reload the tab when the extension context is gone", () => {
    const text = formatPageErrorText(
      new Error("Extension context invalidated."),
      { uiLang: "zh_TW" }
    );

    expect(text).toBe(
      "安裝或更新擴充功能之前就開著的分頁，要重新整理後才能翻譯。"
    );
    expect(text).not.toContain("Extension context invalidated");
  });

  test.each([
    [
      "en",
      new Error(
        "Failed to connect to background: Extension context invalidated."
      ),
      "Tabs that were already open when the extension was installed or updated need to be reloaded before they can be translated.",
    ],
    [
      "zh",
      "Extension context invalidated.",
      "安装或更新扩展前就已打开的标签页，需要刷新后才能翻译。",
    ],
  ])("uses the %s reload sentence", (uiLang, error, expected) => {
    expect(formatPageErrorText(error, { uiLang })).toBe(expected);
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

  test("strips the query of a URL glued to a long word", () => {
    const text = formatErrorLogText(
      new Error(`${"x".repeat(40)}https://g.test/v1?key=${OPENAI_KEY}`)
    );

    expect(text).toContain("g.test/v1");
    expect(text).not.toContain(OPENAI_KEY);
  });

  // 失敗回應的內容沒有長度上限；掃網址的寫法若是平方時間，幾百 KB 的回應就會卡住分頁
  test("scans a large provider body in linear time", () => {
    const body = "a.".repeat(100000);
    const started = Date.now();

    const logText = formatErrorLogText(legacyHttpError(500, body));
    const pageText = formatPageErrorText(new Error(body), { uiLang: "en" });

    expect(Date.now() - started).toBeLessThan(1000);
    expect(logText).toContain(body);
    expect(pageText.startsWith("Translation failed\na.a.")).toBe(true);
  });
});

describe("translation service errors in React views", () => {
  const relayError = () =>
    legacyHttpError(
      429,
      { message: `slow down ${OPENAI_KEY}` },
      "https://relay.test/PATHTOKEN42/translate"
    );
  const apiSetting = {
    apiSlug: "relay",
    key: ` ${OPENAI_KEY} ,sk-other-key-1`,
  };

  test("formats page text with the view's i18n and the service's keys", () => {
    const text = formatServiceErrorText(relayError(), {
      i18n: newI18n("zh_TW"),
      apiSetting,
    });

    expect(text).toBe(
      `翻譯失敗（HTTP 429）\n短時間內送出太多請求，請過一會兒再試。如果一直這樣，可能是額度用完了。\n服務商訊息：slow down ${REDACTED}`
    );
    expect(text).not.toContain("PATHTOKEN42");
  });

  test("falls back to uiLang and survives a missing setting", () => {
    expect(formatServiceErrorText(null, { uiLang: "en" })).toBe(
      "Translation failed"
    );
    expect(formatServiceErrorText("boom")).toBe("翻譯失敗\nboom");
  });

  test("shows the reload sentence in the selection box too", () => {
    expect(
      formatServiceErrorText(new Error("Extension context invalidated."), {
        i18n: newI18n("zh_TW"),
        apiSetting,
      })
    ).toBe("安裝或更新擴充功能之前就開著的分頁，要重新整理後才能翻譯。");
  });

  test("formats the log detail with the service's keys redacted", () => {
    const text = formatServiceErrorLog(relayError(), { apiSetting });

    expect(text).toContain("relay.test");
    expect(text).not.toContain(OPENAI_KEY);
    expect(formatServiceErrorLog("boom")).toBe("boom");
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
