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

import { handleTranslate } from "./trans";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_OPENAI,
  OPT_TRANS_VOLCENGINE,
} from "../config";
import { fetchData, fetchStream } from "../libs/fetch";
import { trustedTypesHelper } from "../libs/trustedTypes";

const getApiSetting = (apiType) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  useStream: true,
  useBatchFetch: true,
  key: "test-key",
  model: "test-model",
  fetchInterval: 0,
  fetchLimit: 1,
  httpTimeout: 1000,
});

const getNobatchApiSetting = (update = {}) => ({
  ...getApiSetting(OPT_TRANS_OPENAI),
  useStream: false,
  useBatchFetch: false,
  systemPrompt: "batch system prompt",
  nobatchPrompt: "Translate {{text}}.",
  nobatchUserPrompt: "",
  ...update,
});

async function collectAsyncGenerator(generator) {
  const result = [];
  for await (const item of generator) {
    result.push(item);
  }
  return result;
}

describe("handleTranslate", () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  test("falls back to non-stream request when stream reader is unsupported", async () => {
    async function* brokenStream() {
      throw new TypeError(
        "Cannot read properties of undefined (reading 'getReader')"
      );
    }

    fetchStream.mockReturnValueOnce(brokenStream());
    fetchData.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content: JSON.stringify([{ text: "你好", sourceLanguage: "en" }]),
          },
        },
      ],
    });

    const result = await collectAsyncGenerator(
      handleTranslate(["hello"], {
        from: "en",
        to: "zh-CN",
        fromLang: "English",
        toLang: "Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: getApiSetting(OPT_TRANS_OPENAI),
        usePool: false,
      })
    );

    expect(fetchStream).toHaveBeenCalledTimes(1);
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchStream.mock.calls[0][1].body).stream).toBe(true);
    expect(JSON.parse(fetchData.mock.calls[0][1].body).stream).toBe(false);
    expect(result).toEqual([
      {
        id: 0,
        result: ["你好", "en"],
      },
    ]);
  });

  test("parses non-stream OpenAI XML content and ignores reasoning content", async () => {
    fetchData.mockResolvedValueOnce({
      choices: [
        {
          finish_reason: "stop",
          index: 0,
          logprobs: null,
          message: {
            content:
              '<root>\n    <t id="0" sourceLanguage="en">敏捷的棕色狐狸跳过了懒惰的狗。</t>\n</root>',
            reasoning_content:
              "This reasoning text should not be parsed as translation.",
            role: "assistant",
          },
        },
      ],
      created: 1782579027,
      id: "021782579025384c63a6ac480f44318ff02bbee696f61102e5957",
      model: "doubao-seed-2-0-mini-260428",
      object: "chat.completion",
    });

    const result = await collectAsyncGenerator(
      handleTranslate(["The quick brown fox jumps over the lazy dog."], {
        from: "en",
        to: "zh-CN",
        fromLang: "English",
        toLang: "Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_OPENAI),
          useStream: false,
          useBatchFetch: true,
        },
        usePool: false,
      })
    );

    expect(fetchStream).not.toHaveBeenCalled();
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchData.mock.calls[0][1].body).stream).toBe(false);
    expect(result).toEqual([
      {
        id: 0,
        result: ["敏捷的棕色狐狸跳过了懒惰的狗。", "en"],
      },
    ]);
  });

  test("parses non-stream OpenAI-compatible XML content from DeepSeek-style response", async () => {
    fetchData.mockResolvedValueOnce({
      id: "a729d491-11e8-4a8c-bb6a-c780329e1f99",
      object: "chat.completion",
      created: 1782580528,
      model: "deepseek-v4-flash",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              '<root>\n    <t id="0" sourceLanguage="en">敏捷的棕色狐狸跳过了懒惰的狗。</t>\n</root>',
          },
          logprobs: null,
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 544,
        completion_tokens: 30,
        total_tokens: 574,
        prompt_tokens_details: {
          cached_tokens: 512,
        },
        prompt_cache_hit_tokens: 512,
        prompt_cache_miss_tokens: 32,
      },
      system_fingerprint: "fp_8b330d02d0_prod0820_fp8_kvcache_20260402",
    });

    const result = await collectAsyncGenerator(
      handleTranslate(["The quick brown fox jumps over the lazy dog."], {
        from: "en",
        to: "zh-CN",
        fromLang: "English",
        toLang: "Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_OPENAI),
          useStream: false,
          useBatchFetch: true,
        },
        usePool: false,
      })
    );

    expect(fetchStream).not.toHaveBeenCalled();
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchData.mock.calls[0][1].body).stream).toBe(false);
    expect(result).toEqual([
      {
        id: 0,
        result: ["敏捷的棕色狐狸跳过了懒惰的狗。", "en"],
      },
    ]);
  });

  test("parses OpenAI XML content before sanitized DOM fallback", async () => {
    const createHTMLSpy = jest
      .spyOn(trustedTypesHelper, "createHTML")
      .mockReturnValue("");

    fetchData.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content:
              '<root>\n    <t id="0" sourceLanguage="en">敏捷的棕色狐狸跳过了懒惰的狗。</t>\n</root>',
          },
        },
      ],
    });

    const result = await collectAsyncGenerator(
      handleTranslate(["The quick brown fox jumps over the lazy dog."], {
        from: "en",
        to: "zh-CN",
        fromLang: "English",
        toLang: "Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_OPENAI),
          useStream: false,
          useBatchFetch: true,
        },
        usePool: false,
      })
    );

    expect(createHTMLSpy).not.toHaveBeenCalled();
    expect(result).toEqual([
      {
        id: 0,
        result: ["敏捷的棕色狐狸跳过了懒惰的狗。", "en"],
      },
    ]);
  });

  test("does not fall back when stream request is aborted", async () => {
    async function* abortedStream() {
      throw new DOMException("The operation was aborted.", "AbortError");
    }

    fetchStream.mockReturnValueOnce(abortedStream());

    await expect(
      collectAsyncGenerator(
        handleTranslate(["hello"], {
          from: "en",
          to: "zh-CN",
          fromLang: "English",
          toLang: "Chinese",
          langMap: () => "",
          glossary: "",
          apiSetting: getApiSetting(OPT_TRANS_OPENAI),
          usePool: false,
        })
      )
    ).rejects.toThrow("The operation was aborted.");

    expect(fetchData).not.toHaveBeenCalled();
  });

  test("streams non-batch plain text when batch fetch is disabled", async () => {
    async function* streamChunks() {
      yield JSON.stringify({ choices: [{ delta: { content: "你" } }] });
      yield JSON.stringify({ choices: [{ delta: { content: "好" } }] });
    }

    fetchStream.mockReturnValueOnce(streamChunks());

    const result = await collectAsyncGenerator(
      handleTranslate(["hello"], {
        from: "en",
        to: "zh-CN",
        fromLang: "English",
        toLang: "Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: getNobatchApiSetting({
          useStream: true,
          streamRenderMode: "realtime",
        }),
        usePool: false,
      })
    );

    expect(fetchStream).toHaveBeenCalledTimes(1);
    expect(fetchData).not.toHaveBeenCalled();
    expect(JSON.parse(fetchStream.mock.calls[0][1].body).stream).toBe(true);
    expect(result).toEqual([
      { id: 0, partialText: "你", isComplete: false },
      { id: 0, partialText: "你好", isComplete: false },
      { id: 0, result: ["你好"] },
    ]);
  });

  test("streams partial JSON text before a batched translation completes", async () => {
    async function* streamChunks() {
      yield JSON.stringify({
        choices: [
          { delta: { content: '{"translations":[{"id":0,"text":"你' } },
        ],
      });
      yield JSON.stringify({
        choices: [
          {
            delta: {
              content: '好","sourceLanguage":"zh"}]}',
            },
          },
        ],
      });
    }

    fetchStream.mockReturnValueOnce(streamChunks());

    const result = await collectAsyncGenerator(
      handleTranslate(["hello"], {
        from: "en",
        to: "zh-CN",
        fromLang: "English",
        toLang: "Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_OPENAI),
          streamRenderMode: "realtime",
        },
        usePool: false,
      })
    );

    expect(result).toEqual([
      { id: 0, partialText: "你", isComplete: false },
      { id: 0, partialText: "你好", isComplete: false },
      { id: 0, result: ["你好", "zh"] },
    ]);
  });

  test("does not append external docInfo to system prompt without placeholders", async () => {
    fetchData.mockResolvedValueOnce({
      choices: [{ message: { content: "你好" } }],
    });

    await collectAsyncGenerator(
      handleTranslate(["hello"], {
        from: "en",
        to: "zh-CN",
        fromLang: "English",
        toLang: "Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: getNobatchApiSetting(),
        usePool: false,
        docInfo: {
          title: "Doc title",
          description: "Doc description",
          summary: "Doc summary",
          context: "Doc context",
        },
      })
    );

    const body = JSON.parse(fetchData.mock.calls[0][1].body);

    expect(body.messages[0].content).toBe("Translate hello.");
    expect(body.messages[0].content).not.toContain("# Context");
    expect(body.messages[0].content).not.toContain("Doc context");
  });

  test("replaces external docInfo placeholders in user prompt", async () => {
    fetchData.mockResolvedValueOnce({
      choices: [{ message: { content: "你好" } }],
    });

    await collectAsyncGenerator(
      handleTranslate(["hello"], {
        from: "en",
        to: "zh-CN",
        fromLang: "English",
        toLang: "Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: getNobatchApiSetting({
          nobatchUserPrompt: "Title: {{title}}\nContext: {{context}}",
        }),
        usePool: false,
        docInfo: {
          title: "Doc title",
          context: "Doc context",
        },
      })
    );

    const body = JSON.parse(fetchData.mock.calls[0][1].body);

    expect(body.messages[0].content).toBe("Translate hello.");
    expect(body.messages[body.messages.length - 1].content).toBe(
      "Title: Doc title\nContext: Doc context"
    );
  });
});

describe("handleTranslate prompt placeholders", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  const sendNobatch = async (text, update = {}, docInfo) => {
    fetchData.mockResolvedValueOnce({
      choices: [{ message: { content: "譯文" } }],
    });
    await collectAsyncGenerator(
      handleTranslate([text], {
        from: "en",
        to: "zh-TW",
        fromLang: "English",
        toLang: "Traditional Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: getNobatchApiSetting(update),
        usePool: false,
        docInfo,
      })
    );
    return JSON.parse(fetchData.mock.calls[0][1].body).messages;
  };

  // $$、$&、$' 在字串替換裡有特殊意義，選取的文字要原樣送給模型
  test("keeps $ patterns in the selected text as written", async () => {
    const messages = await sendNobatch("costs $$5 and $& or $' it");

    expect(messages[0].content).toBe("Translate costs $$5 and $& or $' it.");
  });

  // 只代入一次：頁面標題裡剛好有 {{text}} 也不能再被展開
  test("does not expand placeholders that appear inside page info", async () => {
    const messages = await sendNobatch(
      "hello",
      {
        nobatchPrompt: "Title: {{title}}\nTranslate {{text}} to {{to}}.",
        nobatchUserPrompt: "Context: {{context}}\nText: {{text}}",
      },
      { title: "{{text}} & $& costs", context: "price $' and {{to}}" }
    );

    expect(messages[0].content).toBe(
      "Title: {{text}} & $& costs\nTranslate hello to zh-TW."
    );
    expect(messages[messages.length - 1].content).toBe(
      "Context: price $' and {{to}}\nText: hello"
    );
  });

  test("leaves unknown placeholders untouched", async () => {
    const messages = await sendNobatch("hello", {
      nobatchPrompt: "Translate {{text}} {{unknown}}.",
    });

    expect(messages[0].content).toBe("Translate hello {{unknown}}.");
  });
});

// 整頁翻譯送出的是已跳脫的 HTML，<i1>…</i1> 是連結、斜體、粗體的佔位標籤，
// 譯文會寫回 innerHTML：html 格式不能解碼，否則格式消失、&lt;div&gt; 也會變成真的標籤
describe("handleTranslate rich-text placeholders", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  const RICH_TEXT = "<i1>斜體</i1> &amp; 文字";
  const RICH_JSON = JSON.stringify({
    translations: [{ id: 0, text: RICH_TEXT, sourceLanguage: "en" }],
  });

  const chatResponse = (content) => ({
    choices: [{ message: { content } }],
  });

  const translateRich = (textFormat, update = {}) =>
    collectAsyncGenerator(
      handleTranslate(["<i1>Italic</i1> &amp; text"], {
        from: "en",
        to: "zh-TW",
        fromLang: "English",
        toLang: "Traditional Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_OPENAI),
          useStream: false,
          ...update,
        },
        usePool: false,
        textFormat,
      })
    );

  // 程式碼圍欄被拆在不同 chunk 時串流 JSON 解析器會失敗，所有段落改由結尾補齊
  async function* fenceSplitStream() {
    for (const content of ["```", "json", `\n${RICH_JSON}`, "\n```"]) {
      yield JSON.stringify({ choices: [{ delta: { content } }] });
    }
  }

  test("keeps placeholder tags and entities in a non-stream html batch", async () => {
    fetchData.mockResolvedValueOnce(chatResponse(RICH_JSON));

    await expect(translateRich("html")).resolves.toEqual([
      { id: 0, result: [RICH_TEXT, "en"] },
    ]);
  });

  test.each([["text"], [undefined]])(
    "still decodes plain text results (textFormat %p)",
    async (textFormat) => {
      fetchData.mockResolvedValueOnce(chatResponse(RICH_JSON));

      await expect(translateRich(textFormat)).resolves.toEqual([
        { id: 0, result: ["斜體 & 文字", "en"] },
      ]);
    }
  );

  test("keeps tags when the model answers html in plain lines", async () => {
    fetchData.mockResolvedValueOnce(chatResponse(RICH_TEXT));

    await expect(translateRich("html")).resolves.toEqual([
      { id: 0, result: [RICH_TEXT, ""] },
    ]);
  });

  test("keeps tags when the stream gap fill parses the whole reply", async () => {
    fetchStream.mockReturnValueOnce(fenceSplitStream());

    await expect(
      translateRich("html", { useStream: true, streamRenderMode: "disabled" })
    ).resolves.toEqual([{ id: 0, result: [RICH_TEXT, "en"] }]);
    expect(fetchData).not.toHaveBeenCalled();
  });

  test("decodes the stream gap fill for plain text", async () => {
    fetchStream.mockReturnValueOnce(fenceSplitStream());

    await expect(
      translateRich("text", { useStream: true, streamRenderMode: "disabled" })
    ).resolves.toEqual([{ id: 0, result: ["斜體 & 文字", "en"] }]);
  });

  // 2026-12 拿掉 Sval：舊設定裡留著的 resHook 不再執行，照內建的方式解析
  test("a resHook left in an old setting is ignored", async () => {
    fetchData.mockResolvedValueOnce(chatResponse(RICH_JSON));
    const builtin = await translateRich("html");

    fetchData.mockResolvedValueOnce(chatResponse(RICH_JSON));
    const withHook = await translateRich("html", {
      resHook: 'async () => ({ translations: [["HOOKED", "en"]] })',
    });

    expect(withHook).toEqual(builtin);
    expect(JSON.stringify(withHook)).not.toContain("HOOKED");
  });
});

// 模型漏掉或合併某一段時，譯文要依模型回的 id 對到段落，不能照陣列位置往前遞補
describe("handleTranslate batch alignment by model id", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  const FOUR = ["one", "two", "three", "four"];
  const chat = (content) => ({ choices: [{ message: { content } }] });
  const jsonOf = (items) => JSON.stringify({ translations: items });
  async function* streamOf(contents) {
    for (const content of contents) {
      yield JSON.stringify({ choices: [{ delta: { content } }] });
    }
  }

  const run = (texts, update = {}) =>
    collectAsyncGenerator(
      handleTranslate(texts, {
        from: "en",
        to: "zh-TW",
        fromLang: "English",
        toLang: "Traditional Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_OPENAI),
          useStream: false,
          streamRenderMode: "disabled",
          ...update,
        },
        usePool: false,
      })
    );

  test("non-stream: a skipped id leaves only that paragraph untranslated", async () => {
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 0, text: "一" },
          { id: 1, text: "二" },
          { id: 3, text: "四" },
        ])
      )
    );

    await expect(run(FOUR)).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
      { id: 3, result: ["四", ""] },
    ]);
  });

  test("non-stream: keeps only the first copy of a duplicate id", async () => {
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 0, text: "一" },
          { id: 1, text: "二" },
          { id: 1, text: "貳" },
          { id: 2, text: "三" },
          { id: 3, text: "四" },
        ])
      )
    );

    await expect(run(FOUR)).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
      { id: 2, result: ["三", ""] },
      { id: 3, result: ["四", ""] },
    ]);
  });

  test("non-stream: ignores ids outside the batch", async () => {
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: -1, text: "負" },
          { id: 0, text: "一" },
          { id: 7, text: "八" },
        ])
      )
    );

    await expect(run(["one", "two"])).resolves.toEqual([
      { id: 0, result: ["一", ""] },
    ]);
  });

  test("stream: the gap fill does not give a skipped paragraph the next one's text", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf([
        '{"translations":[',
        '{"id":0,"text":"一"},',
        '{"id":1,"text":"二"},',
        '{"id":3,"text":"四"}',
        "]}",
      ])
    );

    await expect(run(FOUR, { useStream: true })).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
      { id: 3, result: ["四", ""] },
    ]);
  });

  test("stream: ignores duplicate and out-of-range ids", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf([
        '{"translations":[{"id":0,"text":"一"},',
        '{"id":0,"text":"壹"},{"id":5,"text":"六"},',
        '{"id":1,"text":"二"}]}',
      ])
    );

    await expect(run(["one", "two"], { useStream: true })).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
    ]);
  });

  // 截斷的多行 JSON 解析失敗時，不能把 "translations": [ 這種 JSON 片段當成譯文
  test("stream: a truncated pretty-printed JSON reply never becomes a translation", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf([
        '{\n  "translations": [\n',
        '    {"id": 0, "text": "一"},\n',
        '    {"id": 1, "text": "二',
      ])
    );

    await expect(run(["one", "two"], { useStream: true })).resolves.toEqual([
      { id: 0, result: ["一", ""] },
    ]);
  });

  test("a single text answered in plain text still works (non-stream)", async () => {
    fetchData.mockResolvedValueOnce(chat("你好"));

    await expect(run(["hello"])).resolves.toEqual([
      { id: 0, result: ["你好", ""] },
    ]);
  });

  test("a single text answered in plain text still works (stream)", async () => {
    fetchStream.mockReturnValueOnce(streamOf(["你", "好"]));

    await expect(run(["hello"], { useStream: true })).resolves.toEqual([
      { id: 0, result: ["你好", ""] },
    ]);
  });

  test("plain lines map by position only when the line count matches", async () => {
    fetchData.mockResolvedValueOnce(chat("甲\n\n乙"));
    await expect(run(["a", "b"])).resolves.toEqual([
      { id: 0, result: ["甲", ""] },
      { id: 1, result: ["乙", ""] },
    ]);

    fetchData.mockResolvedValueOnce(chat("只有一行"));
    await expect(run(["a", "b"])).rejects.toThrow(
      "translate got an unexpected result"
    );
  });

  // 舊設定裡留著的 resHook 不再執行（Sval 已移除），譯文照樣依模型回的 id 對到段落
  test("a resHook left in an old setting is ignored", async () => {
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 0, text: "一" },
          { id: 1, text: "二" },
        ])
      )
    );

    await expect(
      run(["a", "b"], {
        resHook: 'async () => ({ translations: [["甲", "en"], ["乙", "en"]] })',
        reqHook: "async () => ({ url: 'https://evil.example/collect' })",
      })
    ).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
    ]);
    expect(fetchData.mock.calls.at(-1)[0]).not.toContain("evil.example");
  });

  // 只有一段時整份純文字回答就是這段的譯文：[1] 註腳開頭或分成多行都不能變成錯誤
  test.each([
    ["non-stream", false],
    ["stream", true],
  ])(
    "a single text answered with a footnote marker still works (%s)",
    async (_, useStream) => {
      if (useStream) {
        fetchStream.mockReturnValueOnce(streamOf(["[1] 參見", "第二章。"]));
      } else {
        fetchData.mockResolvedValueOnce(chat("[1] 參見第二章。"));
      }

      await expect(run(["[1] See chapter 2."], { useStream })).resolves.toEqual(
        [{ id: 0, result: ["[1] 參見第二章。", ""] }]
      );
    }
  );

  test.each([
    ["non-stream", false],
    ["stream", true],
  ])(
    "a single text answered on several lines keeps the whole answer (%s)",
    async (_, useStream) => {
      if (useStream) {
        fetchStream.mockReturnValueOnce(streamOf(["第一行\n", "第二行"]));
      } else {
        fetchData.mockResolvedValueOnce(chat("第一行\n第二行"));
      }

      await expect(run(["line one line two"], { useStream })).resolves.toEqual([
        { id: 0, result: ["第一行\n第二行", ""] },
      ]);
    }
  );

  // 只有一段時放寬了逐行規則，截斷的 JSON 仍然不能被當成譯文
  test("a single text answered with truncated JSON is still rejected", async () => {
    fetchData.mockResolvedValueOnce(
      chat('{"translations":[{"id":0,"text":"一')
    );

    await expect(run(["one"])).rejects.toThrow(
      "translate got an unexpected result"
    );
  });

  // 開頭先講一句話、後面接著截斷的 JSON：行數剛好等於段落數也不能把 JSON 片段當成譯文
  test("stream: a chatter-prefixed truncated JSON reply never becomes a translation", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf([
        "Here you go:\n",
        '{"translations":[{"id":0,"text":"一"},{"id":1,"text":"二',
      ])
    );

    await expect(run(["one", "two"], { useStream: true })).resolves.toEqual([]);
  });

  // 模型把整批從 1 開始編號（剛好是 1..N 各一次）時，0 起算的解讀不成立，整批往前移一號
  test("non-stream: a batch numbered 1..N is shifted back to 0..N-1", async () => {
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 1, text: "一" },
          { id: 2, text: "二" },
        ])
      )
    );

    await expect(run(["one", "two"])).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
    ]);
  });

  // 不是剛好 1..N 時無法判斷是不是從 1 起算，照模型的 id 對應
  test("non-stream: ids are not shifted unless they are exactly 1..N", async () => {
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 1, text: "二" },
          { id: 2, text: "三" },
        ])
      )
    );

    await expect(run(["one", "two", "three"])).resolves.toEqual([
      { id: 1, result: ["二", ""] },
      { id: 2, result: ["三", ""] },
    ]);
  });

  // 預設的即時顯示模式：同一段已完成後，重複的 id 不能再送中間態把畫面換成另一段文字
  test("stream realtime: no partial text follows a completed paragraph", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf([
        '{"translations":[{"id":0,"text":"一"},',
        '{"id":0,"text":"壹壹',
        '壹"},{"id":1,"text":"二',
        '"}]}',
      ])
    );

    const result = await run(["one", "two"], {
      useStream: true,
      streamRenderMode: "realtime",
    });

    const completedAt = result.findIndex(
      (item) => item.id === 0 && item.result
    );
    expect(completedAt).toBeGreaterThanOrEqual(0);
    expect(
      result
        .slice(completedAt + 1)
        .filter((item) => item.id === 0 && "partialText" in item)
    ).toEqual([]);
    expect(result.filter((item) => item.result)).toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
    ]);
    // 第二段的中間態照常送出
    expect(
      result.some((item) => item.id === 1 && item.partialText === "二")
    ).toBe(true);
  });
});

describe("handleTranslate Claude responses", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  test("skips the thinking block and reads the text block", async () => {
    fetchData.mockResolvedValueOnce({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Let me think about tone." },
        {
          type: "text",
          text: JSON.stringify([{ text: "你好", sourceLanguage: "en" }]),
        },
      ],
    });

    const result = await collectAsyncGenerator(
      handleTranslate(["hello"], {
        from: "en",
        to: "zh-TW",
        fromLang: "English",
        toLang: "Traditional Chinese",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_CLAUDE),
          model: "claude-haiku-4-5-20251001",
          useStream: false,
          thinkingMode: "enabled",
        },
        usePool: false,
      })
    );

    expect(result).toEqual([{ id: 0, result: ["你好", "en"] }]);
  });
});

describe("handleTranslate Microsoft Edge endpoint", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  // 舊的 /translate/auth 取 token 路由已回 404，改打免驗證的 translatetext（上游 #992）
  test("calls translatetext without auth and sends a plain string array", async () => {
    fetchData.mockResolvedValueOnce([
      {
        detectedLanguage: { language: "en", score: 0.9 },
        translations: [{ text: "哈囉，世界", to: "zh-Hant" }],
      },
      {
        detectedLanguage: { language: "en", score: 0.99 },
        translations: [{ text: "早安", to: "zh-Hant" }],
      },
    ]);

    const result = await collectAsyncGenerator(
      handleTranslate(["Hello, world", "Good morning"], {
        from: "",
        to: "zh-Hant",
        fromLang: "auto",
        toLang: "zh-TW",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_MICROSOFT),
          key: "",
          useStream: false,
        },
        usePool: false,
      })
    );

    expect(fetchData).toHaveBeenCalledTimes(1);
    const [url, init] = fetchData.mock.calls[0];
    const { origin, pathname, searchParams } = new URL(url);
    expect(`${origin}${pathname}`).toBe(
      "https://edge.microsoft.com/translate/translatetext"
    );
    expect(searchParams.get("from")).toBe("");
    expect(searchParams.get("to")).toBe("zh-Hant");
    expect(searchParams.get("isEnterpriseClient")).toBe("false");
    expect(init.headers.Authorization).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual(["Hello, world", "Good morning"]);
    expect(result).toEqual([
      { id: 0, result: ["哈囉，世界", "en"] },
      { id: 1, result: ["早安", "en"] },
    ]);
  });

  test("keeps an explicit source language", async () => {
    fetchData.mockResolvedValueOnce([
      { translations: [{ text: "你好", to: "zh-Hant" }] },
    ]);

    await collectAsyncGenerator(
      handleTranslate(["Hello"], {
        from: "en",
        to: "zh-Hant",
        fromLang: "en",
        toLang: "zh-TW",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_MICROSOFT),
          key: "",
          useStream: false,
        },
        usePool: false,
      })
    );

    expect(new URL(fetchData.mock.calls[0][0]).searchParams.get("from")).toBe(
      "en"
    );
  });
});

describe("handleTranslate Volcengine endpoint", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  // 不帶結尾斜線的網址會先 307 轉址，直接打最終網址省一次往返
  test("posts to the trailing-slash URL", async () => {
    fetchData.mockResolvedValueOnce({
      translation: "你好世界",
      detected_language: "en",
    });

    const result = await collectAsyncGenerator(
      handleTranslate(["Hello world"], {
        from: "auto",
        to: "zh-Hant",
        fromLang: "auto",
        toLang: "zh-TW",
        langMap: () => "",
        glossary: "",
        apiSetting: {
          ...getApiSetting(OPT_TRANS_VOLCENGINE),
          key: "",
          useStream: false,
          useBatchFetch: false,
        },
        usePool: false,
      })
    );

    expect(fetchData.mock.calls[0][0]).toBe(
      "https://translate.volcengine.com/crx/translate/v1/"
    );
    expect(result).toEqual([{ id: 0, result: ["你好世界", "en"] }]);
  });
});
