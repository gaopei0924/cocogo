/**
 * 智慧上下文（useContext）：前幾批的原文與譯文以完整的回合帶進下一個請求。
 * 以前照訊息則數截斷，預設的 3 只留下 [回覆, 問題, 回覆]：紀錄開頭是一句沒有問題的回答，
 * Claude 這類系統提示不在 messages 裡的服務，第一則訊息就變成 assistant。
 */
import { handleTranslate } from "./trans";
import { clearMsgHistory } from "./history";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_GEMINI,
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

const settingOf = (apiType, update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  useStream: false,
  useBatchFetch: true,
  streamRenderMode: "disabled",
  key: "test-key",
  model: "test-model",
  fetchInterval: 0,
  fetchLimit: 1,
  httpTimeout: 1000,
  useContext: true,
  contextSize: 3,
  ...update,
});

const jsonOf = (texts) =>
  JSON.stringify({ translations: texts.map((text, id) => ({ id, text })) });
const openAiReply = (texts) => ({
  choices: [{ message: { role: "assistant", content: jsonOf(texts) } }],
});
const claudeReply = (texts) => ({
  role: "assistant",
  content: [{ type: "text", text: jsonOf(texts) }],
});
const geminiReply = (texts) => ({
  candidates: [
    { content: { role: "model", parts: [{ text: jsonOf(texts) }] } },
  ],
});

async function* streamOf(contents) {
  for (const content of contents) {
    yield JSON.stringify({ choices: [{ delta: { content } }] });
  }
}

const run = async (texts, apiSetting, extra = {}) => {
  const items = [];
  for await (const item of handleTranslate(texts, {
    from: "en",
    to: "zh-TW",
    fromLang: "English",
    toLang: "Traditional Chinese",
    langMap: () => "",
    glossary: "",
    apiSetting,
    usePool: false,
    ...extra,
  })) {
    items.push(item);
  }
  return items;
};

const bodyOf = (n) => JSON.parse(fetchData.mock.calls[n][1].body);
const SLUGS = [
  ...[OPT_TRANS_OPENAI, OPT_TRANS_CLAUDE, OPT_TRANS_GEMINI].map(
    (apiType) => settingOf(apiType).apiSlug
  ),
  "ctx_plain",
  "ctx_refresh",
];

afterEach(() => {
  jest.resetAllMocks();
  SLUGS.forEach((slug) => clearMsgHistory(slug));
});

describe("handleTranslate with the context option on", () => {
  test("OpenAI: sends whole rounds in order after the system prompt", async () => {
    const setting = settingOf(OPT_TRANS_OPENAI);
    for (let n = 1; n <= 5; n += 1) {
      fetchData.mockResolvedValueOnce(openAiReply([`譯${n}`]));
      await run([`text ${n}`], setting);
    }

    // 第 1 個請求沒有上下文；第 3 個帶前兩回合
    expect(bodyOf(0).messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(bodyOf(2).messages.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);

    // 第 5 個請求帶最近 3 回合（第 2、3、4 批），每一回合的問題和回答成對
    const fifth = bodyOf(4).messages;
    expect(fifth.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    const sourceOf = (message) => JSON.parse(message.content).segments[0].text;
    expect([1, 3, 5, 7].map((i) => sourceOf(fifth[i]))).toEqual([
      "text 2",
      "text 3",
      "text 4",
      "text 5",
    ]);
    expect([2, 4, 6].map((i) => fifth[i].content)).toEqual([
      jsonOf(["譯2"]),
      jsonOf(["譯3"]),
      jsonOf(["譯4"]),
    ]);
  });

  test("Claude: the first message is always a user turn", async () => {
    const setting = settingOf(OPT_TRANS_CLAUDE);
    for (let n = 1; n <= 4; n += 1) {
      fetchData.mockResolvedValueOnce(claudeReply([`譯${n}`]));
      await run([`text ${n}`], setting);
    }

    for (let n = 0; n < 4; n += 1) {
      const roles = bodyOf(n).messages.map((m) => m.role);
      expect(roles[0]).toBe("user");
      expect(roles.length % 2).toBe(1);
      roles.forEach((role, index) => {
        expect(role).toBe(index % 2 === 0 ? "user" : "assistant");
      });
    }
    expect(bodyOf(3).messages).toHaveLength(7);
  });

  test("Gemini: history turns alternate user and model", async () => {
    const setting = settingOf(OPT_TRANS_GEMINI, { contextSize: 1 });
    for (let n = 1; n <= 3; n += 1) {
      fetchData.mockResolvedValueOnce(geminiReply([`譯${n}`]));
      await run([`text ${n}`], setting);
    }

    // contents[0] 是放系統提示的 model 訊息，後面是一回合的紀錄加這次的問題
    expect(bodyOf(2).contents.map((m) => m.role)).toEqual([
      "model",
      "user",
      "model",
      "user",
    ]);
    expect(bodyOf(2).contents[1].parts[0].text).toContain("text 2");
  });

  test("size 1 sends the previous round, not a lone reply", async () => {
    const setting = settingOf(OPT_TRANS_OPENAI, { contextSize: 1 });
    for (let n = 1; n <= 3; n += 1) {
      fetchData.mockResolvedValueOnce(openAiReply([`譯${n}`]));
      await run([`text ${n}`], setting);
    }

    expect(bodyOf(2).messages.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(bodyOf(2).messages[2].content).toBe(jsonOf(["譯2"]));
  });

  test("a changed size applies to the next request without a reload", async () => {
    for (let n = 1; n <= 3; n += 1) {
      fetchData.mockResolvedValueOnce(openAiReply([`譯${n}`]));
      await run([`text ${n}`], settingOf(OPT_TRANS_OPENAI, { contextSize: 3 }));
    }

    fetchData.mockResolvedValueOnce(openAiReply(["譯4"]));
    await run(["text 4"], settingOf(OPT_TRANS_OPENAI, { contextSize: 1 }));

    expect(bodyOf(3).messages).toHaveLength(4);
    expect(bodyOf(3).messages[2].content).toBe(jsonOf(["譯3"]));
  });

  test("stream: a finished reply becomes a round, an empty one does not", async () => {
    const setting = settingOf(OPT_TRANS_OPENAI, { useStream: true });

    fetchStream.mockReturnValueOnce(streamOf([jsonOf(["譯1"])]));
    await run(["text 1"], setting);
    // 串流正常結束但沒有任何內容：不佔回合
    fetchStream.mockReturnValueOnce(streamOf([]));
    await run(["text 2"], setting);

    fetchStream.mockReturnValueOnce(streamOf([jsonOf(["譯3"])]));
    await run(["text 3"], setting);

    const third = JSON.parse(fetchStream.mock.calls[2][1].body).messages;
    expect(third.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(third[2].content).toBe(jsonOf(["譯1"]));
  });

  // 一般請求收到沒有文字的回覆（只有思考內容、被長度上限截斷）：不佔回合。
  // 空的回合會跟著之後每個請求送出去，服務拒絕的話這個頁框之後每一批都失敗。
  test.each([
    [
      "OpenAI: content is null",
      OPT_TRANS_OPENAI,
      openAiReply,
      { choices: [{ message: { role: "assistant", content: null } }] },
    ],
    [
      "OpenAI: content is blank",
      OPT_TRANS_OPENAI,
      openAiReply,
      { choices: [{ message: { role: "assistant", content: " \n" } }] },
    ],
    [
      "Claude: only a thinking block",
      OPT_TRANS_CLAUDE,
      claudeReply,
      {
        role: "assistant",
        content: [{ type: "thinking", thinking: "…" }],
      },
    ],
    [
      "Gemini: content without parts",
      OPT_TRANS_GEMINI,
      geminiReply,
      { candidates: [{ content: { role: "model" } }] },
    ],
    [
      "Gemini: only a thought part",
      OPT_TRANS_GEMINI,
      geminiReply,
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ thought: true, text: "thinking" }],
            },
          },
        ],
      },
    ],
  ])(
    "non-stream: an empty reply does not become a round (%s)",
    async (_name, apiType, replyOf, emptyReply) => {
      const setting = settingOf(apiType);

      fetchData.mockResolvedValueOnce(replyOf(["譯1"]));
      await run(["text 1"], setting);
      fetchData.mockResolvedValueOnce(emptyReply);
      await run(["text 2"], setting).catch(() => {});
      fetchData.mockResolvedValueOnce(replyOf(["譯3"]));
      await run(["text 3"], setting);

      expect(fetchData).toHaveBeenCalledTimes(3);
      // 第三個請求只帶第一回合：系統提示（Claude 不在訊息裡）＋一問一答＋這次的問題
      const third = bodyOf(2);
      const sent = third.messages || third.contents;
      const history = apiType === OPT_TRANS_CLAUDE ? sent : sent.slice(1);
      expect(history).toHaveLength(3);
      expect(JSON.stringify(history[0])).toContain("text 1");
      expect(JSON.stringify(history[1])).toContain("譯1");
      expect(JSON.stringify(history[2])).toContain("text 3");
      expect(JSON.stringify(sent)).not.toContain("text 2");
    }
  );

  test("with the option off no history is sent", async () => {
    const setting = settingOf(OPT_TRANS_OPENAI, { useContext: false });
    for (let n = 1; n <= 3; n += 1) {
      fetchData.mockResolvedValueOnce(openAiReply([`譯${n}`]));
      await run([`text ${n}`], setting);
    }

    expect(bodyOf(2).messages.map((m) => m.role)).toEqual(["system", "user"]);
  });
});

/**
 * 「重新翻譯畫面上的段落」開著智慧上下文時：上下文紀錄裡原文含有重送段落的回合不帶
 * （那一回合裡就是上次的譯文，模型看到會照抄）。只拿掉回合，不新增、不調換；
 * 不是重新翻譯的請求帶的紀錄和以前一模一樣，請求的其他欄位也都不變。
 */
describe("handleTranslate: refreshing paragraphs with the context option on", () => {
  const ROUNDS = [
    { texts: ["Alpha", "Bravo"], reply: ["甲", "乙"] },
    { texts: ["Charlie"], reply: ["丙"] },
    { texts: ["Delta", "Echo"], reply: ["丁", "戊"] },
  ];

  // 兩個服務代號各自累積一模一樣的三回合，一個送一般請求、一個送重新翻譯，比較兩個請求的內容
  const buildHistory = async (setting, { stream = false } = {}) => {
    for (const { texts, reply } of ROUNDS) {
      if (stream) {
        fetchStream.mockReturnValueOnce(streamOf([jsonOf(reply)]));
      } else {
        fetchData.mockResolvedValueOnce(openAiReply(reply));
      }
      await run(texts, setting);
    }
  };

  const compare = async (texts, refreshIds, { stream = false } = {}) => {
    const plainSetting = settingOf(OPT_TRANS_OPENAI, {
      apiSlug: "ctx_plain",
      useStream: stream,
    });
    const refreshSetting = settingOf(OPT_TRANS_OPENAI, {
      apiSlug: "ctx_refresh",
      useStream: stream,
    });
    await buildHistory(plainSetting, { stream });
    await buildHistory(refreshSetting, { stream });
    fetchData.mockReset();

    const reply = openAiReply(texts.map((_, i) => `新${i}`));
    fetchData.mockResolvedValueOnce(reply);
    await run(texts, { ...plainSetting, useStream: false });
    fetchData.mockResolvedValueOnce(reply);
    const items = await run(
      texts,
      { ...refreshSetting, useStream: false },
      { refreshIds }
    );
    expect(items.map((item) => item.result[0])).toEqual(
      texts.map((_, i) => `新${i}`)
    );
    expect(fetchData).toHaveBeenCalledTimes(2);
    return { plain: bodyOf(0), refresh: bodyOf(1) };
  };

  // messages：[system, 第1回合問, 第1回合答, 第2回合問, 第2回合答, 第3回合問, 第3回合答, 這次的問題]
  const ROUND_MESSAGES = [
    [1, 2],
    [3, 4],
    [5, 6],
  ];
  const withoutRounds = (body, dropped) => {
    const drop = new Set(dropped.flatMap((round) => ROUND_MESSAGES[round]));
    return {
      ...body,
      messages: body.messages.filter((_, index) => !drop.has(index)),
    };
  };

  test("a refresh leaves out exactly the rounds that contain the re-sent paragraph", async () => {
    const { plain, refresh } = await compare(["Bravo", "Golf"], [0]);

    // 一般請求照舊帶全部三回合
    expect(plain.messages).toHaveLength(8);
    // 重新翻譯只少了第 1 回合（原文有 Bravo），其他欄位、其餘回合與先後都不變
    expect(refresh).toEqual(withoutRounds(plain, [0]));
    expect(JSON.stringify(refresh.messages)).not.toContain("乙");
  });

  test("every round containing any of the re-sent paragraphs is left out", async () => {
    const { plain, refresh } = await compare(["Alpha", "Golf", "Echo"], [0, 2]);
    expect(refresh).toEqual(withoutRounds(plain, [0, 2]));
    expect(refresh.messages).toHaveLength(4);
  });

  test("a re-sent paragraph that no round contains leaves the context as it is", async () => {
    const { plain, refresh } = await compare(["Golf"], [0]);
    expect(refresh).toEqual(plain);
  });

  test("a request that is not a refresh sends exactly the same context as before", async () => {
    const { plain, refresh } = await compare(["Bravo", "Golf"], []);
    expect(refresh).toEqual(plain);
    expect(plain.messages).toHaveLength(8);
  });

  test("rounds recorded from a stream are left out the same way", async () => {
    const { plain, refresh } = await compare(["Charlie"], [0], {
      stream: true,
    });
    expect(plain.messages).toHaveLength(8);
    expect(refresh).toEqual(withoutRounds(plain, [1]));
  });
});
