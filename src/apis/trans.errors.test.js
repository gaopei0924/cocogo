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
import { DEFAULT_API_LIST, OPT_TRANS_OPENAI } from "../config";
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
