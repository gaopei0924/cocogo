/**
 * 批次翻譯漏段時的補翻，以及串流中斷後只重送還沒翻到的段落。
 *
 * 模型偶爾會漏掉或合併批次裡的某一段，或輸出到一半被截斷。以前那幾段只能等讀者一段一段按重試；
 * 串流中途出錯時則是整批改用一般請求重送，已經顯示在畫面上的段落也重新計費一次。
 * 這裡檢查的重點：
 * - 正常的批次不能比以前多送任何請求；
 * - 補送的請求只有缺的段落，結果的 id 要換回這一批原本的 id（換錯會翻到別段底下、還會進快取）；
 * - 只補一次，補翻失敗不能把整批變成錯誤：已經有譯文的段落照常；暫時性的失敗（5xx、連不上、逾時）
 *   只落在還缺的段落上，讓它們顯示真正的原因；
 * - 補翻的問答不寫進上下文紀錄。
 */
import { handleTranslate } from "./trans";
import { clearMsgHistory } from "./history";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_CUSTOMIZE,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_OPENAI,
} from "../config";
import { fetchData, fetchStream } from "../libs/fetch";
import { MISSING_TRANSLATION_ERROR, parseHttpError } from "../libs/httpError";
import { getBatchQueue, clearAllBatchQueue } from "../libs/batchQueue";
import { isTransientTranslateError } from "../libs/pageErrorText";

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

const THREE = ["one", "two", "three"];
const FOUR = ["one", "two", "three", "four"];

const apiSettingOf = (apiType, update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  useStream: false,
  useBatchFetch: true,
  streamRenderMode: "disabled",
  key: "test-key",
  model: "test-model",
  fetchInterval: 0,
  fetchLimit: 1,
  httpTimeout: 1000,
  ...update,
});

const chat = (content) => ({
  choices: [{ message: { role: "assistant", content } }],
});
const jsonOf = (items) => JSON.stringify({ translations: items });
const frame = (content) =>
  JSON.stringify({ choices: [{ delta: { content } }] });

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

const run = (texts, update = {}, extra = {}) =>
  collect(
    handleTranslate(texts, {
      from: "en",
      to: "zh-TW",
      fromLang: "English",
      toLang: "Traditional Chinese",
      langMap: () => "",
      glossary: "",
      apiSetting: apiSettingOf(OPT_TRANS_OPENAI, update),
      usePool: false,
      ...extra,
    })
  );

// 第 n 次非串流請求的內容
const dataBody = (n) => JSON.parse(fetchData.mock.calls[n][1].body);
const segmentsOf = (body) =>
  JSON.parse(body.messages[body.messages.length - 1].content).segments;

afterEach(() => {
  jest.resetAllMocks();
});

describe("handleTranslate top-up for skipped segments", () => {
  test("non-stream: re-sends only the skipped segment and maps its id back", async () => {
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 2, text: "三" },
          ])
        )
      )
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "二" }])));

    await expect(run(THREE)).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
      { id: 1, result: ["二", ""] },
    ]);

    expect(fetchData).toHaveBeenCalledTimes(2);
    expect(segmentsOf(dataBody(0))).toEqual([
      { id: 0, text: "one" },
      { id: 1, text: "two" },
      { id: 2, text: "three" },
    ]);
    expect(dataBody(1).stream).toBe(false);
    expect(segmentsOf(dataBody(1))).toEqual([{ id: 0, text: "two" }]);
  });

  test("non-stream: several skipped segments keep their own ids", async () => {
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 2, text: "三" },
          ])
        )
      )
      // 補翻的請求把 two、four 重排成 0、1；回覆順序顛倒也要對回 1 與 3
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 1, text: "四" },
            { id: 0, text: "二" },
          ])
        )
      );

    const items = await run(FOUR);

    expect(segmentsOf(dataBody(1))).toEqual([
      { id: 0, text: "two" },
      { id: 1, text: "four" },
    ]);
    expect(items.slice(0, 2)).toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
    ]);
    expect(items.slice(2)).toHaveLength(2);
    expect(items.slice(2)).toEqual(
      expect.arrayContaining([
        { id: 1, result: ["二", ""] },
        { id: 3, result: ["四", ""] },
      ])
    );
  });

  test("a single skipped segment answered in plain text still lands on the right paragraph", async () => {
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 1, text: "二" },
            { id: 3, text: "四" },
          ])
        )
      )
      .mockResolvedValueOnce(chat("三"));

    const items = await run(FOUR);

    expect(items[items.length - 1]).toEqual({ id: 2, result: ["三", ""] });
  });

  test("stream: a cleanly ended but truncated stream is topped up without streaming", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf(['{"translations":[{"id":0,"text":"一"},', '{"id":1,"text":"二'])
    );
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 0, text: "二" },
          { id: 1, text: "三" },
        ])
      )
    );

    await expect(run(THREE, { useStream: true })).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
      { id: 2, result: ["三", ""] },
    ]);

    expect(fetchStream).toHaveBeenCalledTimes(1);
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(dataBody(0).stream).toBe(false);
    expect(segmentsOf(dataBody(0))).toEqual([
      { id: 0, text: "two" },
      { id: 1, text: "three" },
    ]);
  });

  // 中間態（partialText）不是結果：只顯示到一半的段落仍然要補
  test("stream realtime: a paragraph that only got partial text is still topped up", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf(['{"translations":[{"id":0,"text":"一"},', '{"id":1,"text":"二'])
    );
    fetchData.mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "二" }])));

    const items = await run(["one", "two"], {
      useStream: true,
      streamRenderMode: "realtime",
    });

    expect(items.filter((item) => item.isComplete !== false)).toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
    ]);
    expect(segmentsOf(dataBody(0))).toEqual([{ id: 0, text: "two" }]);
  });

  test("tops up only once: what is still missing is left for the retry button", async () => {
    fetchData
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "一" }])))
      .mockResolvedValueOnce(chat(jsonOf([{ id: 1, text: "三" }])))
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "不該用到" }])));

    await expect(run(THREE)).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
    ]);
    expect(fetchData).toHaveBeenCalledTimes(2);
  });

  test("a top-up that returns nothing does not fail the batch", async () => {
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 2, text: "三" },
          ])
        )
      )
      .mockResolvedValueOnce(chat(jsonOf([])));

    await expect(run(THREE)).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
    ]);
    expect(fetchData).toHaveBeenCalledTimes(2);
  });

  test("a top-up that fails with a client error (4xx) does not fail the batch", async () => {
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 2, text: "三" },
          ])
        )
      )
      .mockRejectedValueOnce(
        new Error(JSON.stringify({ url: "", status: 400, response: "boom" }))
      );

    await expect(run(THREE)).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
    ]);
    expect(fetchData).toHaveBeenCalledTimes(2);
  });

  // 補翻時伺服器暫時出錯、斷線或逾時：先給的段落照常，錯誤照實丟出（只會落在還缺的段落上），
  // 那幾段才顯示真正的原因，整頁翻譯也才會照規則自動補送
  test.each([
    [
      "HTTP 500",
      () =>
        new Error(JSON.stringify({ url: "", status: 500, response: "boom" })),
      (error) => expect(parseHttpError(error)?.status).toBe(500),
    ],
    [
      "a network error",
      () => new TypeError("Failed to fetch"),
      (error) => expect(error.message).toBe("Failed to fetch"),
    ],
    [
      "a timeout",
      () => new DOMException("The operation timed out.", "TimeoutError"),
      (error) => expect(error.name).toBe("TimeoutError"),
    ],
  ])(
    "a top-up that fails with %s passes the error on after the finished segments",
    async (_label, makeError, checkError) => {
      fetchData
        .mockResolvedValueOnce(
          chat(
            jsonOf([
              { id: 0, text: "一" },
              { id: 2, text: "三" },
            ])
          )
        )
        .mockRejectedValueOnce(makeError());

      const items = [];
      let failure = null;
      try {
        for await (const item of handleTranslate(THREE, {
          from: "en",
          to: "zh-TW",
          fromLang: "English",
          toLang: "Traditional Chinese",
          langMap: () => "",
          glossary: "",
          apiSetting: apiSettingOf(OPT_TRANS_OPENAI),
          usePool: false,
        })) {
          items.push(item);
        }
      } catch (error) {
        failure = error;
      }

      expect(items).toEqual([
        { id: 0, result: ["一", ""] },
        { id: 2, result: ["三", ""] },
      ]);
      expect(failure).not.toBeNull();
      expect(isTransientTranslateError(failure)).toBe(true);
      checkError(failure);
      expect(fetchData).toHaveBeenCalledTimes(2);
    }
  );

  test("through the batch queue only the missing paragraph gets the top-up error", async () => {
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 2, text: "三" },
          ])
        )
      )
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const queue = getBatchQueue("topup-transient-test", handleTranslate, {
      batchInterval: 0,
      batchSize: 10,
      batchLength: 10000,
      maxConcurrent: 1,
    });
    const args = {
      from: "en",
      to: "zh-TW",
      fromLang: "English",
      toLang: "Traditional Chinese",
      langMap: () => "",
      glossary: "",
      apiSetting: apiSettingOf(OPT_TRANS_OPENAI),
      usePool: false,
    };
    try {
      const results = await Promise.allSettled(
        THREE.map((text) => queue.addTask(text, args))
      );

      expect(results[0]).toEqual({
        status: "fulfilled",
        value: ["一", ""],
      });
      expect(results[2]).toEqual({
        status: "fulfilled",
        value: ["三", ""],
      });
      expect(results[1].status).toBe("rejected");
      expect(results[1].reason.name).not.toBe(MISSING_TRANSLATION_ERROR);
      expect(isTransientTranslateError(results[1].reason)).toBe(true);
      expect(fetchData).toHaveBeenCalledTimes(2);
    } finally {
      clearAllBatchQueue();
    }
  });

  test("ignores top-up ids outside the re-sent segments", async () => {
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 2, text: "三" },
          ])
        )
      )
      // 只補送了一段（id 0）；id 2 對不到任何補送的段落，不能蓋到原本的第 3 段
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 2, text: "錯的" },
            { id: 0, text: "二" },
          ])
        )
      );

    const items = await run(THREE);

    expect(items).toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
      { id: 1, result: ["二", ""] },
    ]);
  });

  test("does not top up after the request was cancelled", async () => {
    const controller = new AbortController();
    fetchData.mockImplementationOnce(async () => {
      controller.abort();
      return chat(jsonOf([{ id: 0, text: "一" }]));
    });

    await expect(
      run(THREE, {}, { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  test("a cancelled top-up is reported as a cancellation, not swallowed", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError");
    fetchData
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "一" }])))
      .mockRejectedValueOnce(abort);

    await expect(run(THREE)).rejects.toBe(abort);
  });
});

describe("handleTranslate never spends more requests on a healthy batch", () => {
  test("non-stream: a complete reply is one request", async () => {
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 0, text: "一" },
          { id: 1, text: "二" },
          { id: 2, text: "三" },
        ])
      )
    );

    await expect(run(THREE)).resolves.toHaveLength(3);
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(fetchStream).not.toHaveBeenCalled();
  });

  test("stream: a complete reply is one request", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf([
        '{"translations":[{"id":0,"text":"一"},',
        '{"id":1,"text":"二"},{"id":2,"text":"三"}]}',
      ])
    );

    await expect(run(THREE, { useStream: true })).resolves.toHaveLength(3);
    expect(fetchStream).toHaveBeenCalledTimes(1);
    expect(fetchData).not.toHaveBeenCalled();
  });

  // 全部都沒有譯文多半是回覆格式整個不對，再送一次也一樣
  test("a reply with no usable segment is not re-sent", async () => {
    fetchData.mockResolvedValueOnce(chat(jsonOf([])));

    await expect(run(THREE)).rejects.toMatchObject({
      name: MISSING_TRANSLATION_ERROR,
      message: "translate got an unexpected result",
    });
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  test("an empty response is reported as a missing translation", async () => {
    fetchData.mockResolvedValueOnce(null);

    await expect(run(THREE)).rejects.toMatchObject({
      name: MISSING_TRANSLATION_ERROR,
      message: "translate got empty response",
    });
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  test("a single paragraph is never topped up", async () => {
    fetchStream.mockReturnValueOnce(streamOf([]));

    await expect(run(["one"], { useStream: true })).resolves.toEqual([]);
    expect(fetchData).not.toHaveBeenCalled();
  });

  // Microsoft、DeepL、Google 依位置對應：少一格不代表漏翻，不能每次都多送一個請求
  test("engines that align by position are not topped up", async () => {
    fetchData.mockResolvedValueOnce([
      { translations: [{ text: "一" }], detectedLanguage: { language: "en" } },
    ]);

    const items = await collect(
      handleTranslate(["one", "two"], {
        from: "en",
        to: "zh-Hant",
        fromLang: "en",
        toLang: "zh-TW",
        langMap: () => "",
        apiSetting: apiSettingOf(OPT_TRANS_MICROSOFT),
        usePool: false,
      })
    );

    expect(items).toEqual([{ id: 0, result: ["一", "en"] }]);
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  test("a custom API is not topped up", async () => {
    fetchData.mockResolvedValueOnce({
      translations: [{ text: "一", src: "en" }],
    });

    const items = await collect(
      handleTranslate(["one", "two"], {
        from: "en",
        to: "zh-TW",
        fromLang: "en",
        toLang: "zh-TW",
        langMap: () => "",
        apiSetting: apiSettingOf(OPT_TRANS_CUSTOMIZE, {
          url: "https://custom.example.test/translate",
        }),
        usePool: false,
      })
    );

    expect(items).toEqual([{ id: 0, result: ["一", "en"] }]);
    expect(fetchData).toHaveBeenCalledTimes(1);
  });
});

describe("handleTranslate stream failure after some segments arrived", () => {
  const dropped = () => new TypeError("network error");

  test("re-sends only the segments that were not translated yet", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf(
        ['{"translations":[{"id":0,"text":"一"},', '{"id":1,"text":"二"},'],
        dropped()
      )
    );
    fetchData.mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "三" }])));

    await expect(run(THREE, { useStream: true })).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 1, result: ["二", ""] },
      { id: 2, result: ["三", ""] },
    ]);

    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(dataBody(0).stream).toBe(false);
    expect(segmentsOf(dataBody(0))).toEqual([{ id: 0, text: "three" }]);
  });

  test("maps the re-sent segments back when the gap is in the middle", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf(
        ['{"translations":[{"id":0,"text":"一"},', '{"id":2,"text":"三"},'],
        dropped()
      )
    );
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 0, text: "二" },
          { id: 1, text: "四" },
        ])
      )
    );

    const items = await run(FOUR, { useStream: true });

    expect(segmentsOf(dataBody(0))).toEqual([
      { id: 0, text: "two" },
      { id: 1, text: "four" },
    ]);
    expect(items).toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
      { id: 1, result: ["二", ""] },
      { id: 3, result: ["四", ""] },
    ]);
  });

  test("sends nothing more when every segment had already arrived", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf(
        [
          '{"translations":[{"id":0,"text":"一"},',
          '{"id":1,"text":"二"},{"id":2,"text":"三"}',
        ],
        dropped()
      )
    );

    await expect(run(THREE, { useStream: true })).resolves.toHaveLength(3);
    expect(fetchData).not.toHaveBeenCalled();
  });

  // 重送缺的那幾段已經是這一批的第二個請求，不再補第三個
  test("the partial re-send is not followed by a top-up", async () => {
    fetchStream.mockReturnValueOnce(
      streamOf(['{"translations":[{"id":0,"text":"一"},'], dropped())
    );
    fetchData
      .mockResolvedValueOnce(chat(jsonOf([{ id: 1, text: "三" }])))
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "不該用到" }])));

    await expect(run(THREE, { useStream: true })).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
    ]);
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  test("a failed partial re-send still reports its own error", async () => {
    const serverError = new Error(
      JSON.stringify({ url: "", status: 500, response: "boom" })
    );
    fetchStream.mockReturnValueOnce(
      streamOf(['{"translations":[{"id":0,"text":"一"},'], dropped())
    );
    fetchData.mockRejectedValueOnce(serverError);

    await expect(run(THREE, { useStream: true })).rejects.toBe(serverError);
  });

  test("re-sends the whole batch when nothing had arrived, as before", async () => {
    fetchStream.mockReturnValueOnce(streamOf([], dropped()));
    fetchData.mockResolvedValueOnce(
      chat(
        jsonOf([
          { id: 0, text: "一" },
          { id: 1, text: "二" },
          { id: 2, text: "三" },
        ])
      )
    );

    await expect(run(THREE, { useStream: true })).resolves.toHaveLength(3);
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(segmentsOf(dataBody(0))).toHaveLength(3);
  });

  // 什麼都還沒收到就整批改送一般請求：這已經是這一批的第二個請求，後面不再補第三個
  test("the whole-batch re-send is not followed by a top-up", async () => {
    fetchStream.mockReturnValueOnce(streamOf([], dropped()));
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 2, text: "三" },
          ])
        )
      )
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "不該用到" }])));

    await expect(run(THREE, { useStream: true })).resolves.toEqual([
      { id: 0, result: ["一", ""] },
      { id: 2, result: ["三", ""] },
    ]);
    expect(fetchStream).toHaveBeenCalledTimes(1);
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  test("does not re-send after the request was cancelled", async () => {
    const controller = new AbortController();
    async function* cancelledMidway() {
      yield frame('{"translations":[{"id":0,"text":"一"},');
      controller.abort();
      throw dropped();
    }
    fetchStream.mockReturnValueOnce(cancelledMidway());

    await expect(
      run(THREE, { useStream: true }, { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchData).not.toHaveBeenCalled();
  });
});

describe("handleTranslate top-up and the context history", () => {
  const contextSetting = { useContext: true, contextSize: 3 };

  afterEach(() => {
    clearMsgHistory(apiSettingOf(OPT_TRANS_OPENAI).apiSlug);
  });

  test("the top-up carries the history but is not added to it", async () => {
    const full = (texts) =>
      chat(jsonOf(texts.map((text, id) => ({ id, text }))));

    // 第一批：完整，寫進上下文
    fetchData.mockResolvedValueOnce(full(["甲", "乙"]));
    await run(["a", "b"], contextSetting);

    // 第二批：漏掉第 2 段，補翻一次
    fetchData
      .mockResolvedValueOnce(
        chat(
          jsonOf([
            { id: 0, text: "一" },
            { id: 2, text: "三" },
          ])
        )
      )
      .mockResolvedValueOnce(chat(jsonOf([{ id: 0, text: "二" }])));
    await run(THREE, contextSetting);

    // 補翻的請求帶著跟主請求一樣的上下文（第一批）
    const topUp = dataBody(2);
    expect(topUp.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(segmentsOf(topUp)).toEqual([{ id: 0, text: "two" }]);

    // 第三批：上下文裡只有第一、二批的主請求，沒有補翻那一次
    fetchData.mockResolvedValueOnce(full(["丙"]));
    await run(["c"], contextSetting);

    const third = dataBody(3);
    expect(third.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(JSON.parse(third.messages[1].content).segments).toHaveLength(2);
    expect(JSON.parse(third.messages[3].content).segments).toHaveLength(3);
  });
});
