jest.mock("query-string", () => ({
  stringify: (obj) => new URLSearchParams(obj).toString(),
}));

jest.mock("@streamparser/json", () =>
  jest.requireActual("../../node_modules/@streamparser/json/dist/cjs/index.js")
);

const { TextDecoder, TextEncoder } = require("util");
global.TextEncoder = global.TextEncoder || TextEncoder;
global.TextDecoder = global.TextDecoder || TextDecoder;

jest.mock("../libs/fetch", () => ({
  fetchData: jest.fn(),
  fetchStream: jest.fn(),
}));

jest.mock("../libs/docInfo", () => ({
  getDocInfo: () => ({}),
}));

jest.mock("../libs/storage", () => ({
  getSettingWithDefault: jest.fn(() => Promise.resolve({ uiLang: "zh_TW" })),
}));

import { handleDict, handleSubtitle, handleTranslate } from "./trans";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_OPENAI,
} from "../config";
import { fetchData, fetchStream } from "../libs/fetch";

const FRIENDLY_MESSAGE =
  "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇";

const openAiSetting = (update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "test-key",
  model: "gpt-4",
  useBatchFetch: true,
  useStream: true,
  fetchInterval: 0,
  fetchLimit: 1,
  httpTimeout: 1000,
  dictPrompt: "Explain {{text}}.",
  ...update,
});

// 模擬請求層丟出的錯誤：串流與非串流現在都帶 status 與回應內容
const httpError = (status, response) =>
  new Error(JSON.stringify({ url: "", status, statusText: "", response }));

const modelGoneError = () =>
  httpError(404, {
    error: {
      message:
        "The model `gpt-4` does not exist or you do not have access to it.",
      code: "model_not_found",
    },
  });

async function* failingStream(error) {
  throw error;
}

const collect = async (generator) => {
  const items = [];
  for await (const item of generator) {
    items.push(item);
  }
  return items;
};

const translate = (apiSetting) =>
  collect(
    handleTranslate(["hello"], {
      from: "English",
      to: "Traditional Chinese",
      fromLang: "en",
      toLang: "zh-TW",
      langMap: () => "",
      glossary: "",
      apiSetting,
      usePool: false,
    })
  );

describe("handleTranslate retired-model errors", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  test("reports a retired model from the stream without a pointless retry", async () => {
    fetchStream.mockReturnValueOnce(failingStream(modelGoneError()));

    await expect(translate(openAiSetting())).rejects.toThrow(FRIENDLY_MESSAGE);
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("reports a retired model from a non-stream request", async () => {
    fetchData.mockRejectedValueOnce(modelGoneError());

    await expect(
      translate(openAiSetting({ useStream: false }))
    ).rejects.toThrow(FRIENDLY_MESSAGE);
  });

  test("still falls back to non-stream for other stream errors", async () => {
    fetchStream.mockReturnValueOnce(
      failingStream(httpError(500, "upstream exploded"))
    );
    fetchData.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content: JSON.stringify([{ text: "哈囉", sourceLanguage: "en" }]),
          },
        },
      ],
    });

    await expect(translate(openAiSetting())).resolves.toEqual([
      { id: 0, result: ["哈囉", "en"] },
    ]);
  });

  test("keeps other errors unchanged", async () => {
    const original = httpError(401, { error: { message: "Invalid API key" } });
    fetchData.mockRejectedValueOnce(original);

    await expect(translate(openAiSetting({ useStream: false }))).rejects.toBe(
      original
    );
  });
});

describe("handleDict retired-model errors", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  const lookUp = (apiSetting) =>
    handleDict({
      text: "library",
      from: "English",
      to: "Traditional Chinese",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting,
      onStreamChunk: jest.fn(),
    });

  test("reports a retired model from the stream without a retry", async () => {
    fetchStream.mockReturnValueOnce(failingStream(modelGoneError()));

    await expect(lookUp(openAiSetting())).rejects.toThrow(FRIENDLY_MESSAGE);
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("reports a retired model from a non-stream request", async () => {
    fetchData.mockRejectedValueOnce(modelGoneError());

    await expect(lookUp(openAiSetting({ useStream: false }))).rejects.toThrow(
      FRIENDLY_MESSAGE
    );
  });
});

describe("handleSubtitle retired-model errors", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  const segment = (apiSetting, onSubtitleChunk) =>
    handleSubtitle({
      events: [{ start: 0, end: 1000, text: "hello" }],
      from: "en",
      to: "zh-TW",
      apiSetting,
      onSubtitleChunk,
    });

  test("reports a retired model from the stream without a retry", async () => {
    fetchStream.mockReturnValueOnce(failingStream(modelGoneError()));

    await expect(segment(openAiSetting(), jest.fn())).rejects.toThrow(
      FRIENDLY_MESSAGE
    );
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("reports a retired model from a non-stream request", async () => {
    fetchData.mockRejectedValueOnce(modelGoneError());

    await expect(segment(openAiSetting({ useStream: false }))).rejects.toThrow(
      FRIENDLY_MESSAGE
    );
  });
});

// 服務商在 HTTP 200 的串流或回應裡夾帶錯誤時，要顯示服務商的說明，
// 不能讓整批以「No response for item at index N」或半段譯文結束
describe("provider errors inside a successful response", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  async function* frames(...items) {
    for (const item of items) {
      yield JSON.stringify(item);
    }
  }

  const delta = (content) => ({ choices: [{ delta: { content } }] });
  const rateLimited = { error: { message: "Rate limit reached for gpt-4" } };
  const modelGoneFrame = {
    error: {
      code: 404,
      message:
        "The model `gpt-4` does not exist or you do not have access to it.",
      type: "invalid_request_error",
    },
  };

  describe("handleTranslate", () => {
    test("rejects with the provider message from a stream error frame", async () => {
      fetchStream.mockReturnValueOnce(frames(rateLimited));
      fetchData.mockResolvedValueOnce(rateLimited);

      await expect(translate(openAiSetting())).rejects.toThrow(
        "Rate limit reached for gpt-4"
      );
      expect(fetchData).toHaveBeenCalledTimes(1);
    });

    test("reads Anthropic error events", async () => {
      const overloaded = {
        type: "error",
        error: { type: "overloaded_error", message: "Overloaded" },
      };
      fetchStream.mockReturnValueOnce(frames(overloaded));
      fetchData.mockResolvedValueOnce(overloaded);

      await expect(
        translate({
          ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_CLAUDE),
          key: "test-key",
          model: "claude-test",
          useStream: true,
          fetchInterval: 0,
          fetchLimit: 1,
          httpTimeout: 1000,
        })
      ).rejects.toThrow("Overloaded");
    });

    test("rejects with the provider message from a non-stream body", async () => {
      fetchData.mockResolvedValueOnce({
        error: { message: "You exceeded your current quota" },
      });

      await expect(
        translate(openAiSetting({ useStream: false }))
      ).rejects.toThrow("You exceeded your current quota");
    });

    // 半段譯文不能當成完整譯文（也不能寫進快取），要改走非串流重拿一次
    test("discards partial stream output and falls back after an error frame", async () => {
      fetchStream.mockReturnValueOnce(frames(delta("半段"), rateLimited));
      fetchData.mockResolvedValueOnce({
        choices: [{ message: { content: "完整譯文" } }],
      });

      await expect(
        translate(
          openAiSetting({
            useBatchFetch: false,
            nobatchPrompt: "Translate {{text}}.",
            streamRenderMode: "disabled",
          })
        )
      ).resolves.toEqual([{ id: 0, result: ["完整譯文"] }]);
      expect(fetchData).toHaveBeenCalledTimes(1);
    });

    test("reports a retired model from an error frame without a retry", async () => {
      fetchStream.mockReturnValueOnce(frames(modelGoneFrame));

      await expect(translate(openAiSetting())).rejects.toThrow(
        FRIENDLY_MESSAGE
      );
      expect(fetchData).not.toHaveBeenCalled();
    });

    // 串流關掉時，回應內容裡的「模型已停用」也要顯示同樣可操作的提示
    test("reports a retired model from a non-stream body", async () => {
      fetchData.mockResolvedValueOnce(modelGoneFrame);

      await expect(
        translate(openAiSetting({ useStream: false }))
      ).rejects.toThrow(FRIENDLY_MESSAGE);
    });

    test("a normal stream still yields its segments", async () => {
      fetchStream.mockReturnValueOnce(
        frames(
          delta('{"translations":[{"id":0,'),
          delta('"text":"哈囉","sourceLanguage":"en"}]}'),
          { choices: [{ delta: {}, finish_reason: "stop" }], error: null }
        )
      );

      await expect(
        translate(openAiSetting({ streamRenderMode: "disabled" }))
      ).resolves.toEqual([{ id: 0, result: ["哈囉", "en"] }]);
      expect(fetchData).not.toHaveBeenCalled();
    });
  });

  describe("handleDict", () => {
    const lookUp = (apiSetting) =>
      handleDict({
        text: "library",
        from: "English",
        to: "Traditional Chinese",
        fromLang: "en",
        toLang: "zh-TW",
        apiSetting,
        onStreamChunk: jest.fn(),
      });

    test("rejects with the provider message from a stream error frame", async () => {
      fetchStream.mockReturnValueOnce(frames(rateLimited));
      fetchData.mockResolvedValueOnce(rateLimited);

      await expect(lookUp(openAiSetting())).rejects.toThrow(
        "Rate limit reached for gpt-4"
      );
    });

    test("does not return partial markdown when the stream reports an error", async () => {
      fetchStream.mockReturnValueOnce(frames(delta("## lib"), rateLimited));
      fetchData.mockResolvedValueOnce({
        choices: [{ message: { content: "## library\nA place for books." } }],
      });

      await expect(lookUp(openAiSetting())).resolves.toBe(
        "## library\nA place for books."
      );
      expect(fetchData).toHaveBeenCalledTimes(1);
    });

    test("rejects with the provider message from a non-stream body", async () => {
      fetchData.mockResolvedValueOnce({
        error: { message: "You exceeded your current quota" },
      });

      await expect(lookUp(openAiSetting({ useStream: false }))).rejects.toThrow(
        "You exceeded your current quota"
      );
    });

    test("reports a retired model from an error frame without a retry", async () => {
      fetchStream.mockReturnValueOnce(frames(modelGoneFrame));

      await expect(lookUp(openAiSetting())).rejects.toThrow(FRIENDLY_MESSAGE);
      expect(fetchData).not.toHaveBeenCalled();
    });

    test("reports a retired model from a non-stream body", async () => {
      fetchData.mockResolvedValueOnce(modelGoneFrame);

      await expect(lookUp(openAiSetting({ useStream: false }))).rejects.toThrow(
        FRIENDLY_MESSAGE
      );
    });
  });

  describe("handleSubtitle", () => {
    const events = [
      { start: 0, end: 1000, text: "hello" },
      { start: 1000, end: 2000, text: "world" },
    ];
    const segment = (onSubtitleChunk, update = {}) =>
      handleSubtitle({
        events,
        from: "en",
        to: "zh-TW",
        apiSetting: openAiSetting(update),
        onSubtitleChunk,
      });

    // 串流回報錯誤後改走非串流，非串流也拿到同樣的錯誤時要丟出服務商的說明，不能默默回傳空字幕
    test("rejects with the provider message when the fallback body is also an error", async () => {
      fetchStream.mockReturnValueOnce(frames(rateLimited));
      fetchData.mockResolvedValueOnce(rateLimited);

      await expect(segment(jest.fn())).rejects.toThrow(
        "Rate limit reached for gpt-4"
      );
      expect(fetchData).toHaveBeenCalledTimes(1);
    });

    test("reports a retired model from a non-stream body", async () => {
      fetchData.mockResolvedValueOnce(modelGoneFrame);

      await expect(segment(undefined, { useStream: false })).rejects.toThrow(
        FRIENDLY_MESSAGE
      );
    });

    // 沒有錯誤、只是解析不到字幕時維持原本的空陣列
    test("still returns no subtitles for an empty non-error body", async () => {
      fetchData.mockResolvedValueOnce({
        choices: [{ message: { content: "" } }],
      });

      await expect(segment(undefined, { useStream: false })).resolves.toEqual(
        []
      );
    });

    test("falls back to non-stream instead of keeping half the subtitles", async () => {
      fetchStream.mockReturnValueOnce(
        frames(delta('[{"s":0,"e":0,"o":"hello","t":"你好"}'), rateLimited)
      );
      fetchData.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: JSON.stringify([
                { s: 0, e: 1, o: "hello world", t: "你好世界" },
              ]),
            },
          },
        ],
      });

      const result = await segment(jest.fn());

      expect(fetchData).toHaveBeenCalledTimes(1);
      expect(result).toEqual([
        expect.objectContaining({
          start: 0,
          end: 2000,
          translation: "你好世界",
        }),
      ]);
    });

    test("reports a retired model from an error frame without a retry", async () => {
      fetchStream.mockReturnValueOnce(frames(modelGoneFrame));

      await expect(segment(jest.fn())).rejects.toThrow(FRIENDLY_MESSAGE);
      expect(fetchData).not.toHaveBeenCalled();
    });
  });
});

// 金鑰錯誤、需要付款、限流或額度用完時，改用非串流重送只會再失敗一次、多用一次額度
describe("stream errors that a non-stream retry cannot fix", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  const invalidKey = () =>
    httpError(401, { error: { message: "Incorrect API key provided" } });

  test.each([
    [
      "an invalid key",
      401,
      { error: { message: "Incorrect API key provided" } },
    ],
    [
      "a payment requirement",
      402,
      { error: { message: "Insufficient credits" } },
    ],
    ["a forbidden request", 403, { error: { message: "Forbidden" } }],
    [
      "an exhausted quota",
      429,
      {
        error: {
          message: "You exceeded your current quota",
          code: "insufficient_quota",
        },
      },
    ],
    [
      "an account that is not active yet",
      429,
      { error: { message: "Not active", code: "billing_not_active" } },
    ],
    [
      "a reached spending limit",
      400,
      { error: { message: "Reached", code: "billing_hard_limit_reached" } },
    ],
    [
      "a 400 about the API key",
      400,
      { error: { message: "API key not valid. Please pass a valid API key." } },
    ],
  ])(
    "handleTranslate does not resend after %s",
    async (_, status, response) => {
      const original = httpError(status, response);
      fetchStream.mockReturnValueOnce(failingStream(original));

      await expect(translate(openAiSetting())).rejects.toBe(original);
      expect(fetchStream).toHaveBeenCalledTimes(1);
      expect(fetchData).not.toHaveBeenCalled();
    }
  );

  // 一般限流照舊改走一般請求：請求池會照 Retry-After 等一下再送，限流過了就能翻完
  test("handleTranslate still falls back after a temporary rate limit", async () => {
    fetchStream.mockReturnValueOnce(
      failingStream(
        httpError(429, { error: { message: "Rate limit reached" } })
      )
    );
    fetchData.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content: JSON.stringify([{ text: "哈囉", sourceLanguage: "en" }]),
          },
        },
      ],
    });

    await expect(translate(openAiSetting())).resolves.toEqual([
      { id: 0, result: ["哈囉", "en"] },
    ]);
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  test("handleTranslate does not resend after an error frame with 402", async () => {
    async function* creditsFrame() {
      yield JSON.stringify({
        error: {
          code: 402,
          message: "Insufficient credits. Add more using the billing page.",
        },
      });
    }
    fetchStream.mockReturnValueOnce(creditsFrame());

    await expect(
      translate(
        openAiSetting({
          useBatchFetch: false,
          nobatchPrompt: "Translate {{text}}.",
          streamRenderMode: "disabled",
        })
      )
    ).rejects.toThrow("Insufficient credits");
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("handleDict does not resend after an invalid key", async () => {
    const original = invalidKey();
    fetchStream.mockReturnValueOnce(failingStream(original));

    await expect(
      handleDict({
        text: "library",
        from: "English",
        to: "Traditional Chinese",
        fromLang: "en",
        toLang: "zh-TW",
        apiSetting: openAiSetting(),
        onStreamChunk: jest.fn(),
      })
    ).rejects.toBe(original);
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("handleSubtitle does not resend after an invalid key", async () => {
    const original = invalidKey();
    fetchStream.mockReturnValueOnce(failingStream(original));

    await expect(
      handleSubtitle({
        events: [{ start: 0, end: 1000, text: "hello" }],
        from: "en",
        to: "zh-TW",
        apiSetting: openAiSetting(),
        onSubtitleChunk: jest.fn(),
      })
    ).rejects.toBe(original);
    expect(fetchData).not.toHaveBeenCalled();
  });
});
