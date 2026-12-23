// Jest 27 resolves the package's ESM entry for imports; requireActual selects
// its equivalent CommonJS export so these tests exercise the real parser.
jest.mock("@streamparser/json", () =>
  jest.requireActual("../../node_modules/@streamparser/json/dist/cjs/index.js")
);

const { TextDecoder, TextEncoder } = require("util");
global.TextEncoder = global.TextEncoder || TextEncoder;
global.TextDecoder = global.TextDecoder || TextDecoder;

import {
  createRealtimeStreamParser,
  createSSEParser,
  createStreamError,
  createStreamingSubtitleParser,
  getStreamDelta,
  getStreamError,
  parseStreamingSegments,
} from "./stream";
import { OPT_TRANS_EPHONEAI } from "../config";
import {
  extractProviderMessage,
  isQuotaExhausted,
  parseHttpError,
} from "./httpError";

describe("createRealtimeStreamParser", () => {
  test("streams partial text from wrapped JSON objects without duplicates", () => {
    const parser = createRealtimeStreamParser();

    expect(parser.write('{"translations":[{"id":0,"text":"你')).toEqual([
      { id: 0, partialText: "你", isComplete: false },
    ]);
    expect(parser.write("")).toEqual([]);
    expect(parser.write('好","sourceLanguage":"zh"}]}')).toEqual([
      { id: 0, partialText: "你好", isComplete: false },
    ]);
  });

  test("supports root arrays and keeps segment ids independent", () => {
    const parser = createRealtimeStreamParser();

    expect(parser.write('[{"id":0,"text":"One')).toEqual([
      { id: 0, partialText: "One", isComplete: false },
    ]);
    expect(parser.write('"},{"id":1,"text":"Two')).toEqual([
      { id: 1, partialText: "Two", isComplete: false },
    ]);
    expect(parser.write('"}]')).toEqual([]);
  });

  test("decodes escaped JSON text across chunks", () => {
    const parser = createRealtimeStreamParser();

    expect(
      parser.write('{"translations":[{"id":0,"text":"Quote: \\\"x')
    ).toEqual([{ id: 0, partialText: 'Quote: "x', isComplete: false }]);
    expect(parser.write('\\\"\\nPath C:\\\\Temp \\u4F60')).toEqual([
      {
        id: 0,
        partialText: 'Quote: "x"\nPath C:\\Temp 你',
        isComplete: false,
      },
    ]);
    expect(parser.write('\\u597D"}]}')).toEqual([
      {
        id: 0,
        partialText: 'Quote: "x"\nPath C:\\Temp 你好',
        isComplete: false,
      },
    ]);
  });

  test("waits for an explicit id before streaming JSON text", () => {
    const parser = createRealtimeStreamParser();

    expect(parser.write('{"translations":[{"text":"orphan')).toEqual([]);
    expect(parser.write('","id":0}]}')).toEqual([]);
  });
});

describe("createSSEParser", () => {
  test("parses data fields with or without a following space", () => {
    const parse = createSSEParser();

    expect([...parse("data: hello\n\n")]).toEqual(["hello"]);
    expect([...parse("data:world\n\n")]).toEqual(["world"]);
  });

  test("keeps incomplete frames until the blank-line boundary arrives", () => {
    const parse = createSSEParser();

    expect([...parse("data: partial")]).toEqual([]);
    expect([...parse("\n\n")]).toEqual(["partial"]);
  });

  test("supports CRLF and multi-line data frames", () => {
    const parse = createSSEParser();

    expect([...parse("data: one\r\ndata: two\r\n\r\n")]).toEqual(["one\ntwo"]);
  });

  test("filters DONE frames", () => {
    const parse = createSSEParser();

    expect([...parse("data: [DONE]\n\n")]).toEqual([]);
  });
});

describe("getStreamDelta", () => {
  test("extracts ePhoneAI as an OpenAI-compatible stream", () => {
    const chunk = {
      choices: [{ delta: { content: "hello" } }],
    };

    expect(getStreamDelta(chunk, OPT_TRANS_EPHONEAI)).toBe("hello");
  });
});

// 服務商在 HTTP 200 的串流裡夾帶錯誤（額度用完、限流、過載）時要認得出來
describe("getStreamError", () => {
  test.each([
    [
      "OpenAI 相容閘道的 error 物件",
      { error: { message: "Rate limit reached", type: "rate_limit" } },
      "Rate limit reached",
    ],
    ["Ollama 的 error 字串", { error: "model not loaded" }, "model not loaded"],
    [
      "Anthropic 的 error 事件",
      {
        type: "error",
        error: { type: "overloaded_error", message: "Overloaded" },
      },
      "Overloaded",
    ],
    [
      "OpenRouter 串流中途的 finish_reason error",
      {
        choices: [{ delta: { content: "" }, finish_reason: "error" }],
        error: { code: 502, message: "Upstream provider error" },
      },
      "Upstream provider error",
    ],
    [
      "Gemini 的 error 物件",
      {
        error: {
          code: 503,
          message: "The model is overloaded.",
          status: "UNAVAILABLE",
        },
      },
      "The model is overloaded.",
    ],
  ])("%s", (_, frame, message) => {
    expect(getStreamError(frame)).toBe(message);
  });

  test("沒有附說明時用預設訊息", () => {
    expect(
      getStreamError({ choices: [{ delta: {}, finish_reason: "error" }] })
    ).toBe("AI stream reported an error");
  });

  test.each([
    ["OpenAI 一般增量", { choices: [{ delta: { content: "hi" } }] }],
    ["error 是 null", { choices: [{ delta: { content: "hi" } }], error: null }],
    ["正常結束", { choices: [{ delta: {}, finish_reason: "stop" }] }],
    ["Claude 增量", { type: "content_block_delta", delta: { text: "hi" } }],
    ["Claude ping", { type: "ping" }],
    ["Gemini 增量", { candidates: [{ content: { parts: [{ text: "hi" }] } }] }],
    ["不是物件", "data"],
    ["null", null],
  ])("一般資料框回傳空字串：%s", (_, frame) => {
    expect(getStreamError(frame)).toBe("");
  });

  test("訊息壓成一行並截到 200 字", () => {
    const message = getStreamError({
      error: { message: `a\n${"x".repeat(500)}` },
    });
    expect(message).toHaveLength(200);
    expect(message.startsWith("a x")).toBe(true);
    expect(message.endsWith("…")).toBe(true);
  });

  // 🔒 錯誤訊息會顯示在網頁上，請求帶的金鑰要先遮掉
  test("遮掉這次請求帶的金鑰", () => {
    expect(
      getStreamError(
        { error: { message: "Invalid key sk-test-abcdef123456" } },
        { secrets: ["sk-test-abcdef123456"] }
      )
    ).toBe("Invalid key [REDACTED]");
  });
});

describe("createStreamError", () => {
  test("不是錯誤框時回傳 null", () => {
    expect(createStreamError({ choices: [{ delta: { content: "hi" } }] })).toBe(
      null
    );
  });

  test("沒有 HTTP 狀態碼時訊息就是服務商的說明", () => {
    const error = createStreamError({
      type: "error",
      error: { type: "overloaded_error", message: "Overloaded" },
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("Overloaded");
    expect(error.status).toBeUndefined();
    expect(error.isAIStreamTerminal).toBe(true);
  });

  // 有 HTTP 範圍的錯誤碼時用與 HTTP 錯誤相同的格式，「模型已停用」的判斷與網頁錯誤文字才讀得到
  test("把 HTTP 範圍的錯誤碼放進 status", () => {
    const error = createStreamError({
      error: {
        code: 404,
        message: "The model `x` does not exist",
        type: "invalid_request_error",
      },
    });

    expect(error.status).toBe(404);
    expect(JSON.parse(error.message)).toEqual({
      url: "",
      status: 404,
      statusText: "",
      response: {
        error: {
          message: "The model `x` does not exist",
          code: 404,
          type: "invalid_request_error",
        },
      },
    });
  });

  test("Gemini 的 status 字串保留在回應內容", () => {
    const error = createStreamError({
      error: { code: 503, message: "Overloaded", status: "UNAVAILABLE" },
    });

    expect(error.status).toBe(503);
    expect(JSON.parse(error.message).response.error.status).toBe("UNAVAILABLE");
  });

  // OpenAI 相容服務把「額度用完」夾帶在 HTTP 200 裡：當成 429，後面才不會再送一次、會請讀者去儲值
  test.each([
    ["code", "insufficient_quota"],
    ["type", "insufficient_quota"],
    ["code", "billing_not_active"],
    ["code", "billing_hard_limit_reached"],
  ])(
    "額度用完或還沒付款（error.%s 是 %s）沒附狀態碼時當成 429",
    (field, value) => {
      const error = createStreamError({
        error: {
          message: "You exceeded your current quota.",
          [field]: value,
        },
      });

      const detail = parseHttpError(error);
      expect(error.status).toBe(429);
      expect(isQuotaExhausted(detail)).toBe(true);
      expect(extractProviderMessage(detail.response)).toBe(
        "You exceeded your current quota."
      );
      expect(error.isAIStreamTerminal).toBe(true);
    }
  );

  test("業務代碼不當成 HTTP 狀態碼", () => {
    const error = createStreamError({
      error: { code: 1301, message: "內容含有不安全資訊" },
    });

    expect(error.status).toBeUndefined();
    expect(error.message).toBe("內容含有不安全資訊");
  });
});

describe("parseStreamingSegments", () => {
  test("parses XML segments and skips processed ids", () => {
    const processedIds = new Set([0]);
    const result = [
      ...parseStreamingSegments(
        '<root><t id="0" sourceLanguage="en">你好</t><t id="1" sourceLanguage="en">世界</t></root>',
        processedIds
      ),
    ];

    expect(result).toEqual([{ id: 1, translation: ["世界", "en"] }]);
  });

  test("parses complete LINE segments only", () => {
    const result = [
      ...parseStreamingSegments("0 | 第一行<br>第二行\n1 | 未完成", new Set()),
    ];

    expect(result).toEqual([{ id: 0, translation: ["第一行\n第二行", ""] }]);
  });
});

describe("createStreamingSubtitleParser", () => {
  const events = [
    { start: 0, end: 1000, text: "hello" },
    { start: 1000, end: 2000, text: "world" },
    { start: 2000, end: 3000, text: "again" },
  ];

  test("maps completed subtitle objects to cue timestamps", () => {
    const parser = createStreamingSubtitleParser(events);

    expect(
      parser.write('[{"s":0,"e":1,"o":"hello world","t":"你好世界"}')
    ).toEqual([
      {
        start: 0,
        end: 2000,
        text: "hello world",
        translation: "你好世界",
        _si: 0,
        _ei: 1,
      },
    ]);
  });

  test("keeps incomplete subtitle object until it is closed", () => {
    const parser = createStreamingSubtitleParser(events);

    expect(parser.write('[{"s":0,"e":')).toEqual([]);
    expect(parser.write('0,"o":"hello","t":"你好"}')).toEqual([
      {
        start: 0,
        end: 1000,
        text: "hello",
        translation: "你好",
        _si: 0,
        _ei: 0,
      },
    ]);
  });

  test("skips markdown fence and parses multiple objects", () => {
    const parser = createStreamingSubtitleParser(events);

    expect(
      parser.write(
        '```json\n[{"s":0,"e":0,"o":"hello","t":"你好"},{"s":1,"e":2,"o":"world again","t":"世界又来了"}]'
      )
    ).toEqual([
      {
        start: 0,
        end: 1000,
        text: "hello",
        translation: "你好",
        _si: 0,
        _ei: 0,
      },
      {
        start: 1000,
        end: 3000,
        text: "world again",
        translation: "世界又来了",
        _si: 1,
        _ei: 2,
      },
    ]);
  });

  test("deduplicates repeated objects by source index range", () => {
    const parser = createStreamingSubtitleParser(events);

    expect(
      parser.write(
        '[{"s":0,"e":0,"o":"hello","t":"你好"},{"s":0,"e":0,"o":"hello","t":"你好"}]'
      )
    ).toHaveLength(1);
    expect(parser.end()).toEqual([]);
  });

  describe("index realignment", () => {
    const driftEvents = Array.from({ length: 10 }, (_, i) => ({
      start: i * 1000,
      end: i * 1000 + 1000,
      text: `w${i}`,
    }));

    test("corrects drifted s/e times while _si/_ei keep raw values", () => {
      const parser = createStreamingSubtitleParser(driftEvents);

      expect(parser.write('[{"s":4,"e":6,"o":"w1 w2 w3","t":"译文"}]')).toEqual(
        [
          {
            start: 1000,
            end: 4000,
            text: "w1 w2 w3",
            translation: "译文",
            _si: 4,
            _ei: 6,
          },
        ]
      );
    });

    test("still deduplicates by raw s/e after realignment", () => {
      const parser = createStreamingSubtitleParser(driftEvents);

      expect(
        parser.write(
          '[{"s":4,"e":6,"o":"w1 w2 w3","t":"译文"},{"s":4,"e":6,"o":"w1 w2 w3","t":"译文"}]'
        )
      ).toHaveLength(1);
    });
  });
});
