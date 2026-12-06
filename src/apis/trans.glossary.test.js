/**
 * 請求裡的術語表：整頁翻譯只帶這批原文用得到的條目，全形標點寫的術語也認得。
 *
 * - 批次（JSON 的 glossary 欄位）與非批次（{{glossary}} 佔位符）都只帶相關的條目；
 * - 補翻、只重送剩下段落的請求，照它自己那幾段原文挑；
 * - 字幕的 AI 斷句（術語寫在系統提示詞）與 AI 詞典照舊帶整份。
 */
import { handleDict, handleSubtitle, handleTranslate } from "./trans";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_GEMINI,
  OPT_TRANS_OPENAI,
} from "../config";
import { fetchData } from "../libs/fetch";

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

// 規則的術語表（已解析）與服務設定的術語（使用者輸入的字串，混用全形與半形標點）
const RULE_GLOSSARY = {
  "Hermione Granger": "妙麗·格蘭傑",
  Ron: "榮恩",
  Hogwarts: "",
};
const AI_TERMS = "Dumbledore，鄧不利多；Snape,石內卜\nQuidditch，";

const settingOf = (apiType, update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  key: "test-key",
  model: "test-model",
  useBatchFetch: true,
  useStream: false,
  fetchInterval: 0,
  fetchLimit: 1,
  httpTimeout: 1000,
  aiTerms: AI_TERMS,
  ...update,
});

const chat = (content) => ({
  choices: [{ message: { role: "assistant", content } }],
});
const jsonOf = (items) => JSON.stringify({ translations: items });

const translate = async (texts, apiSetting, glossary = RULE_GLOSSARY) => {
  const items = [];
  for await (const item of handleTranslate(texts, {
    from: "English",
    to: "Traditional Chinese",
    fromLang: "en",
    toLang: "zh-TW",
    langMap: () => "",
    glossary,
    apiSetting,
    usePool: false,
  })) {
    items.push(item);
  }
  return items;
};

const bodyOf = (n = 0) => JSON.parse(fetchData.mock.calls[n][1].body);
// OpenAI 格式：最後一則訊息是這次請求的使用者訊息
const userContent = (n = 0) => {
  const { messages } = bodyOf(n);
  return messages[messages.length - 1].content;
};

afterEach(() => {
  jest.resetAllMocks();
});

describe("batch requests", () => {
  test("carry only the terms found in this batch", async () => {
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 0, text: "榮恩回家了。" },
          { id: 1, text: "鄧不利多笑了。" },
        ])
      )
    );

    await translate(
      ["Ron went home.", "Professor <i1>Dumble</i1>dore smiled."],
      settingOf(OPT_TRANS_OPENAI)
    );

    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(JSON.parse(userContent()).glossary).toEqual({
      Ron: "榮恩",
      Dumbledore: "鄧不利多",
    });
  });

  test("omit the glossary when no term occurs", async () => {
    fetchData.mockResolvedValueOnce(
      chat(jsonOf([{ id: 0, text: "下雨了。" }]))
    );

    await translate(["It was raining."], settingOf(OPT_TRANS_OPENAI));

    expect(JSON.parse(userContent())).not.toHaveProperty("glossary");
  });

  test("a term written as a full name matches a paragraph that uses one part", async () => {
    fetchData.mockResolvedValueOnce(
      chat(jsonOf([{ id: 0, text: "妙麗舉手。" }]))
    );

    await translate(["Hermione raised her hand."], settingOf(OPT_TRANS_OPENAI));

    expect(JSON.parse(userContent()).glossary).toEqual({
      "Hermione Granger": "妙麗·格蘭傑",
    });
  });

  test("terms that keep the original are sent with an empty value", async () => {
    fetchData.mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "魁地奇" }])));

    await translate(["Quidditch at Hogwarts"], settingOf(OPT_TRANS_OPENAI));

    expect(JSON.parse(userContent()).glossary).toEqual({
      Hogwarts: "",
      Quidditch: "",
    });
  });

  // 同一個詞兩邊都有時，服務設定的術語蓋過規則的（跟以前一樣）
  test("the API glossary still overrides the rule glossary", async () => {
    fetchData.mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "榮恩" }])));

    await translate(
      ["Ron"],
      settingOf(OPT_TRANS_OPENAI, { aiTerms: "Ron，小榮" })
    );

    expect(JSON.parse(userContent()).glossary).toEqual({ Ron: "小榮" });
  });

  test.each([
    [
      "Claude",
      OPT_TRANS_CLAUDE,
      { content: [{ type: "text", text: jsonOf([{ id: 0, text: "榮恩" }]) }] },
      (body) => body.messages[body.messages.length - 1].content,
    ],
    [
      "Gemini",
      OPT_TRANS_GEMINI,
      {
        candidates: [
          {
            content: {
              parts: [{ text: jsonOf([{ id: 0, text: "榮恩" }]) }],
            },
          },
        ],
      },
      (body) => {
        const last = body.contents[body.contents.length - 1];
        return last.parts[last.parts.length - 1].text;
      },
    ],
  ])(
    "%s requests are filtered the same way",
    async (_, apiType, reply, userOf) => {
      fetchData.mockResolvedValueOnce(reply);

      await translate(["Ron went home."], settingOf(apiType));

      expect(JSON.parse(userOf(bodyOf())).glossary).toEqual({ Ron: "榮恩" });
    }
  );

  // 補翻的請求只有缺的那一段：術語也照那一段挑
  test("the top-up request picks terms for its own segments", async () => {
    fetchData
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "榮恩回家了。" }])))
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "石內卜等著。" }])));

    await expect(
      translate(
        ["Ron went home.", "Snape waited."],
        settingOf(OPT_TRANS_OPENAI)
      )
    ).resolves.toEqual([
      { id: 0, result: ["榮恩回家了。", ""] },
      { id: 1, result: ["石內卜等著。", ""] },
    ]);

    expect(JSON.parse(userContent(0)).glossary).toEqual({
      Ron: "榮恩",
      Snape: "石內卜",
    });
    expect(JSON.parse(userContent(1)).glossary).toEqual({ Snape: "石內卜" });
  });
});

describe("non-batch requests", () => {
  const nobatch = (update = {}) =>
    settingOf(OPT_TRANS_OPENAI, {
      useBatchFetch: false,
      nobatchPrompt: "Translate.",
      nobatchUserPrompt: "Glossary:\n{{glossary}}\nText: {{text}}",
      ...update,
    });

  test("list only the terms found in the paragraph", async () => {
    fetchData.mockResolvedValueOnce(chat("榮恩與石內卜"));

    await translate(["Ron and Snape at Hogwarts"], nobatch());

    expect(userContent()).toBe(
      "Glossary:\n- Ron: 榮恩\n- Hogwarts: \n- Snape: 石內卜\nText: Ron and Snape at Hogwarts"
    );
  });

  test("leave the glossary empty when no term occurs", async () => {
    fetchData.mockResolvedValueOnce(chat("下雨了。"));

    await translate(["It was raining."], nobatch());

    expect(userContent()).toBe("Glossary:\n\nText: It was raining.");
  });
});

describe("requests that keep the whole glossary", () => {
  // 字幕的術語寫在系統提示詞裡：每段都不同的話，服務商的前綴快取就用不上
  test("AI subtitle segmentation", async () => {
    fetchData.mockResolvedValueOnce(
      chat('[{"s":0,"e":1,"o":"Good morning.","t":"早安。"}]')
    );

    await handleSubtitle({
      events: [
        { start: 0, end: 1000, text: "Good" },
        { start: 1000, end: 2000, text: "morning." },
      ],
      from: "en",
      to: "zh-TW",
      apiSetting: settingOf(OPT_TRANS_OPENAI, {
        subtitlePrompt: "Terms:\n{{glossary}}\nSegment.",
      }),
    });

    expect(bodyOf().messages[0].content).toBe(
      "Terms:\n- Dumbledore: 鄧不利多\n- Snape: 石內卜\n- Quidditch: \nSegment."
    );
  });

  test("AI dictionary", async () => {
    fetchData.mockResolvedValueOnce(chat("## 詞條：library"));

    await handleDict({
      text: "library",
      from: "English",
      to: "Traditional Chinese",
      fromLang: "en",
      toLang: "zh-TW",
      apiSetting: settingOf(OPT_TRANS_OPENAI, {
        dictPrompt: "Explain.",
        dictUserPrompt: "Terms:\n{{glossary}}\nWord: {{text}}",
      }),
    });

    expect(userContent()).toBe(
      "Terms:\n- Dumbledore: 鄧不利多\n- Snape: 石內卜\n- Quidditch: \nWord: library"
    );
  });
});
