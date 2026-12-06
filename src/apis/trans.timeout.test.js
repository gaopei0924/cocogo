/**
 * AI 回太慢時不再把同一批重送好幾次。
 *
 * 以前串流在時限內一個字都沒回時，會改用一般請求重送，請求池逾時後還會再重試兩次：
 * 同一批最多送出四次，每一次都可能計費，畫面轉圈將近兩分鐘才顯示失敗。
 * 現在：串流逾時而且還沒收到任何內容，就直接回報逾時；AI 服務的一般請求逾時也不重試。
 * 已經收到部分內容才斷掉的，照舊改走一般請求（整頁翻譯只重送還沒翻到的段落）。
 */
import {
  handleDict,
  handleSubtitle,
  handleSummarize,
  handleTranslate,
} from "./trans";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_OPENAI,
} from "../config";
import { fetchData, fetchStream } from "../libs/fetch";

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

const openAiSetting = (update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "test-key",
  model: "test-model",
  useBatchFetch: true,
  useStream: true,
  streamRenderMode: "disabled",
  fetchInterval: 0,
  fetchLimit: 1,
  httpTimeout: 1000,
  dictPrompt: "Explain {{text}}.",
  ...update,
});

// 背景頁經由 Port 轉回來的閒置逾時：一般的 Error，名稱還原成 TimeoutError
const idleTimeout = () =>
  Object.assign(new Error("Stream idle timeout"), { name: "TimeoutError" });

const frame = (content) =>
  JSON.stringify({ choices: [{ delta: { content } }] });
const chat = (content) => ({
  choices: [{ message: { role: "assistant", content } }],
});

async function* streamOf(contents, error) {
  for (const content of contents) {
    yield frame(content);
  }
  if (error) {
    throw error;
  }
}

const collect = async (generator) => {
  const items = [];
  for await (const item of generator) {
    items.push(item);
  }
  return items;
};

const translate = (texts, apiSetting) =>
  collect(
    handleTranslate(texts, {
      from: "English",
      to: "Traditional Chinese",
      fromLang: "en",
      toLang: "zh-TW",
      langMap: () => "",
      glossary: "",
      apiSetting,
      usePool: true,
    })
  );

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

const segment = (apiSetting, onSubtitleChunk = jest.fn()) =>
  handleSubtitle({
    events: [
      { start: 0, end: 1000, text: "hello" },
      { start: 1000, end: 2000, text: "world" },
    ],
    from: "en",
    to: "zh-TW",
    apiSetting,
    onSubtitleChunk,
  });

const dataOptions = (n = 0) => fetchData.mock.calls[n][2];

afterEach(() => {
  jest.resetAllMocks();
});

describe("handleTranslate when the stream times out", () => {
  test("before any output: reports the timeout and sends nothing else", async () => {
    const error = idleTimeout();
    fetchStream.mockReturnValueOnce(streamOf([], error));

    await expect(translate(["one", "two"], openAiSetting())).rejects.toBe(
      error
    );
    expect(fetchStream).toHaveBeenCalledTimes(1);
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("before any output, single paragraph: same", async () => {
    fetchStream.mockReturnValueOnce(streamOf([], idleTimeout()));

    await expect(
      translate(
        ["one"],
        openAiSetting({
          useBatchFetch: false,
          nobatchPrompt: "Translate {{text}}.",
        })
      )
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("after some segments: re-sends only the rest, once", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf(['{"translations":[{"id":0,"text":"一"},'], idleTimeout())
    );
    fetchData.mockResolvedValueOnce(
      chat(JSON.stringify({ translations: [{ id: 0, text: "二" }] }))
    );

    await expect(translate(["one", "two"], openAiSetting())).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
    ]);
    expect(fetchData).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchData.mock.calls[0][1].body);
    expect(JSON.parse(body.messages[1].content).segments).toEqual([
      { id: 0, text: "two" },
    ]);
  });

  test("after partial text but no finished paragraph: falls back once, as before", async () => {
    fetchStream.mockReturnValueOnce(streamOf(["半段"], idleTimeout()));
    fetchData.mockResolvedValueOnce(chat("完整譯文"));

    await expect(
      translate(
        ["one"],
        openAiSetting({
          useBatchFetch: false,
          nobatchPrompt: "Translate {{text}}.",
        })
      )
    ).resolves.toEqual([{ id: 0, result: ["完整譯文"] }]);
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  // 不是逾時的串流錯誤（連線中斷、5xx）照舊改走一般請求
  test("other stream errors before any output still fall back", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf([], new TypeError("Failed to fetch"))
    );
    fetchData.mockResolvedValueOnce(chat("你好"));

    await expect(translate(["hello"], openAiSetting())).resolves.toEqual([
      { id: 0, result: ["你好", ""] },
    ]);
    expect(fetchData).toHaveBeenCalledTimes(1);
  });
});

describe("request pool retries after a timeout", () => {
  test("AI page translation asks the pool not to retry a timeout", async () => {
    fetchData.mockResolvedValueOnce(chat("你好"));

    await translate(["hello"], openAiSetting({ useStream: false }));

    expect(dataOptions()).toMatchObject({
      usePool: true,
      retryOnTimeout: false,
    });
  });

  test("the fallback after a stream error does not retry a timeout either", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf([], new TypeError("Failed to fetch"))
    );
    fetchData.mockResolvedValueOnce(chat("你好"));

    await translate(["hello"], openAiSetting());

    expect(dataOptions().retryOnTimeout).toBe(false);
  });

  // Google、Microsoft、DeepL 這類引擎不照用量計費，回得也快，逾時多半是一時的網路問題
  test("non-AI engines keep the pool's timeout retries", async () => {
    fetchData.mockResolvedValueOnce([
      {
        translations: [{ text: "你好" }],
        detectedLanguage: { language: "en" },
      },
    ]);

    await translate(["hello"], {
      ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_MICROSOFT),
      useBatchFetch: true,
      fetchInterval: 0,
      fetchLimit: 1,
      httpTimeout: 1000,
    });

    expect(dataOptions().retryOnTimeout).toBe(true);
  });

  test("AI dictionary, subtitles and the video summary do not retry a timeout", async () => {
    fetchData.mockResolvedValueOnce(chat("**library** 圖書館"));
    await lookUp(openAiSetting({ useStream: false }));
    expect(dataOptions(0).retryOnTimeout).toBe(false);

    fetchData.mockResolvedValueOnce(
      chat('[{"s":0,"e":1,"o":"hello world","t":"哈囉，世界"}]')
    );
    await segment(openAiSetting({ useStream: false }), undefined);
    expect(dataOptions(1).retryOnTimeout).toBe(false);

    fetchData.mockResolvedValueOnce(chat("summary"));
    await handleSummarize({
      title: "t",
      description: "d",
      transcript: "hello world",
      apiSetting: openAiSetting(),
    });
    expect(dataOptions(2).retryOnTimeout).toBe(false);
  });
});

describe("handleDict when the stream times out", () => {
  test("before any output: reports the timeout without a second request", async () => {
    const error = idleTimeout();
    fetchStream.mockReturnValueOnce(streamOf([], error));

    await expect(lookUp(openAiSetting())).rejects.toBe(error);
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("after some output: still falls back once", async () => {
    fetchStream.mockReturnValueOnce(streamOf(["**libr"], idleTimeout()));
    fetchData.mockResolvedValueOnce(chat("**library** 圖書館"));

    await expect(lookUp(openAiSetting())).resolves.toBe("**library** 圖書館");
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(dataOptions().retryOnTimeout).toBe(false);
  });
});

describe("handleSubtitle when the stream times out", () => {
  test("before any output: reports the timeout without a second request", async () => {
    const error = idleTimeout();
    fetchStream.mockReturnValueOnce(streamOf([], error));

    await expect(segment(openAiSetting())).rejects.toBe(error);
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("after some output: still falls back once", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf(['[{"s":0,"e":0,"o":"hello","t":"哈'], idleTimeout())
    );
    fetchData.mockResolvedValueOnce(
      chat('[{"s":0,"e":1,"o":"hello world","t":"哈囉，世界"}]')
    );

    const subtitles = await segment(openAiSetting());

    expect(subtitles).toHaveLength(1);
    expect(subtitles[0].translation).toBe("哈囉，世界");
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(dataOptions().retryOnTimeout).toBe(false);
  });
});
