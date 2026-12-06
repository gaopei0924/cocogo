import {
  aiSegment,
  createAiChunkScheduler,
  eventsToSubtitles,
  findChunkIndexForTime,
} from "./youtubeAiSegmentation";

jest.mock("../libs/log.js", () => ({
  LogLevel: {
    INFO: { value: "info" },
  },
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
  },
}));

/**
 * 创建一个可由测试主动 resolve/reject 的 Promise。
 *
 * @returns {{promise: Promise<unknown>, resolve: Function, reject: Function}} 可控 Promise。
 */
function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

const flatEvents = [
  { start: 0, end: 1000, text: "hello" },
  { start: 1000, end: 2000, text: "world" },
];

const subtitle = {
  start: 0,
  end: 2000,
  text: "hello world",
  translation: "你好世界",
  _si: 0,
  _ei: 1,
};

describe("eventsToSubtitles", () => {
  test("appends streamed first-chunk subtitles before full chunk resolves", async () => {
    const deferred = createDeferred();
    const apiSubtitle = jest.fn(({ onSubtitleChunk }) => {
      // 模拟字幕断句接口先按句输出，再等待完整 chunk 结束。
      onSubtitleChunk({ subtitles: [subtitle], isFinal: false });
      return deferred.promise;
    });
    const onAppendSubtitles = jest.fn();

    const resultPromise = eventsToSubtitles({
      videoId: "video-1",
      events: flatEvents,
      flatEvents,
      fromLang: "en",
      setting: {
        segSlug: "openai",
        apiSlug: "openai",
        transApis: [{ apiSlug: "openai" }],
        chunkLength: 1000,
        toLang: "zh-CN",
      },
      processingVersion: 1,
      isStaleProcessing: () => false,
      showNotification: jest.fn(),
      i18n: (key) => key,
      apiSubtitle,
      docInfo: {},
      builtinSegment: jest.fn(),
      formatSubtitles: jest.fn(() => []),
      onAppendSubtitles,
      getCurrentVideoId: () => "video-1",
    });

    await Promise.resolve();

    expect(onAppendSubtitles).toHaveBeenCalledWith({
      subtitles: [subtitle],
      progressed: 100,
      chunkNum: 1,
    });

    deferred.resolve([subtitle]);
    await expect(resultPromise).resolves.toEqual([[subtitle], 100]);
  });

  test("keeps AI translations by default when segmentation and translation APIs differ", async () => {
    const apiSubtitle = jest.fn(() => Promise.resolve([subtitle]));

    const [subtitles] = await eventsToSubtitles({
      videoId: "video-1",
      events: flatEvents,
      flatEvents,
      fromLang: "en",
      setting: {
        segSlug: "openai",
        apiSlug: "google",
        transApis: [{ apiSlug: "openai" }],
        chunkLength: 1000,
        toLang: "zh-CN",
      },
      processingVersion: 1,
      isStaleProcessing: () => false,
      showNotification: jest.fn(),
      i18n: (key) => key,
      apiSubtitle,
      docInfo: {},
      builtinSegment: jest.fn(),
      formatSubtitles: jest.fn(() => []),
      onAppendSubtitles: jest.fn(),
      getCurrentVideoId: () => "video-1",
    });

    expect(subtitles).toEqual([subtitle]);
    expect(subtitles[0]).not.toHaveProperty("_isDraftTranslation");
  });

  test("marks AI translations as draft when force re-translate is enabled", async () => {
    const apiSubtitle = jest.fn(() => Promise.resolve([subtitle]));

    const [subtitles] = await eventsToSubtitles({
      videoId: "video-1",
      events: flatEvents,
      flatEvents,
      fromLang: "en",
      setting: {
        segSlug: "openai",
        apiSlug: "google",
        forceSubtitleRetranslate: true,
        transApis: [{ apiSlug: "openai" }],
        chunkLength: 1000,
        toLang: "zh-CN",
      },
      processingVersion: 1,
      isStaleProcessing: () => false,
      showNotification: jest.fn(),
      i18n: (key) => key,
      apiSubtitle,
      docInfo: {},
      builtinSegment: jest.fn(),
      formatSubtitles: jest.fn(() => []),
      onAppendSubtitles: jest.fn(),
      getCurrentVideoId: () => "video-1",
    });

    expect(subtitles).toEqual([{ ...subtitle, _isDraftTranslation: true }]);
  });

  test("leaves missing AI translations empty so the manager can fill them later", async () => {
    const subtitleWithoutTranslation = {
      start: 0,
      end: 2000,
      text: "hello world",
      _si: 0,
      _ei: 1,
    };
    const apiSubtitle = jest.fn(() =>
      Promise.resolve([subtitleWithoutTranslation])
    );

    const [subtitles] = await eventsToSubtitles({
      videoId: "video-1",
      events: flatEvents,
      flatEvents,
      fromLang: "en",
      setting: {
        segSlug: "openai",
        apiSlug: "google",
        transApis: [{ apiSlug: "openai" }],
        chunkLength: 1000,
        toLang: "zh-CN",
      },
      processingVersion: 1,
      isStaleProcessing: () => false,
      showNotification: jest.fn(),
      i18n: (key) => key,
      apiSubtitle,
      docInfo: {},
      builtinSegment: jest.fn(),
      formatSubtitles: jest.fn(() => []),
      onAppendSubtitles: jest.fn(),
      getCurrentVideoId: () => "video-1",
    });

    expect(subtitles).toEqual([subtitleWithoutTranslation]);
    expect(subtitles[0]).not.toHaveProperty("translation");
    expect(subtitles[0]).not.toHaveProperty("_isDraftTranslation");
  });

  test("does not process remaining AI chunks until playback schedules them", async () => {
    const multiChunkEvents = [
      { start: 0, end: 1000, text: "first chunk." },
      { start: 1000, end: 2000, text: "second chunk." },
      { start: 120000, end: 121000, text: "third chunk." },
    ];
    const apiSubtitle = jest.fn(({ events }) =>
      Promise.resolve([
        {
          start: events[0].start,
          end: events[events.length - 1].end,
          text: events.map((event) => event.text).join(" "),
          translation: "translated",
        },
      ])
    );

    const [subtitles, progressed, scheduler] = await eventsToSubtitles({
      videoId: "video-1",
      events: multiChunkEvents,
      flatEvents: multiChunkEvents,
      fromLang: "en",
      setting: {
        segSlug: "openai",
        apiSlug: "openai",
        transApis: [{ apiSlug: "openai" }],
        chunkLength: 10,
        toLang: "zh-CN",
      },
      processingVersion: 1,
      isStaleProcessing: () => false,
      showNotification: jest.fn(),
      i18n: (key) => key,
      apiSubtitle,
      docInfo: {},
      builtinSegment: jest.fn(),
      formatSubtitles: jest.fn(() => []),
      onAppendSubtitles: jest.fn(),
      getCurrentVideoId: () => "video-1",
    });

    expect(subtitles).toHaveLength(1);
    expect(progressed).toBeLessThan(100);
    expect(scheduler).toEqual(
      expect.objectContaining({
        scheduleUntil: expect.any(Function),
      })
    );
    expect(apiSubtitle).toHaveBeenCalledTimes(1);
  });
});

// 接著上次的進度看、從帶時間的連結點進來：先處理正在看的那一塊，不是固定從影片開頭
describe("eventsToSubtitles starting at the playback position", () => {
  // chunkLength 10 時一句一塊，共三塊
  const threeChunkEvents = [
    { start: 0, end: 1000, text: "first chunk." },
    { start: 60000, end: 61000, text: "second chunk." },
    { start: 120000, end: 121000, text: "third chunk." },
  ];
  const echoSubtitle = ({ events }) =>
    Promise.resolve([
      {
        start: events[0].start,
        end: events[events.length - 1].end,
        text: events.map((event) => event.text).join(" "),
        translation: "translated",
      },
    ]);

  const run = (overrides = {}) =>
    eventsToSubtitles({
      videoId: "video-1",
      events: threeChunkEvents,
      flatEvents: threeChunkEvents,
      fromLang: "en",
      setting: {
        segSlug: "openai",
        apiSlug: "openai",
        transApis: [{ apiSlug: "openai" }],
        chunkLength: 10,
        toLang: "zh-TW",
      },
      processingVersion: 1,
      isStaleProcessing: () => false,
      showNotification: jest.fn(),
      i18n: (key) => key,
      apiSubtitle: jest.fn(echoSubtitle),
      docInfo: {},
      builtinSegment: jest.fn(),
      formatSubtitles: jest.fn(() => []),
      onAppendSubtitles: jest.fn(),
      getCurrentVideoId: () => "video-1",
      ...overrides,
    });

  test("sends the chunk being watched first, with the chunk before it as context", async () => {
    const apiSubtitle = jest.fn(echoSubtitle);

    const [subtitles, progressed, scheduler] = await run({
      apiSubtitle,
      getCurrentTimeMs: () => 60500,
    });

    expect(apiSubtitle).toHaveBeenCalledTimes(1);
    expect(apiSubtitle.mock.calls[0][0].events).toEqual([threeChunkEvents[1]]);
    expect(apiSubtitle.mock.calls[0][0].prevContext).toBe("first chunk.");
    expect(apiSubtitle.mock.calls[0][0].nextContext).toBe("third chunk.");
    // 區塊怎麼切不變，快取鍵（chunkSign）跟從頭處理時一樣
    expect(apiSubtitle.mock.calls[0][0].chunkSign).toBe("60000 --> 61000");
    expect(subtitles).toEqual([
      expect.objectContaining({ start: 60000, text: "second chunk." }),
    ]);
    expect(progressed).toBe(33);
    expect(scheduler.isSettledAt(60500)).toBe(true);
    expect(scheduler.isSettledAt(500)).toBe(false);
  });

  test("the opening chunk is only requested once playback goes back to it", async () => {
    const apiSubtitle = jest.fn(echoSubtitle);
    const [, , scheduler] = await run({
      apiSubtitle,
      getCurrentTimeMs: () => 60500,
    });

    // 繼續往下看：已經處理過的那一塊不會再送，開頭也不會送
    await scheduler.scheduleUntil(60500, 30);
    expect(apiSubtitle).toHaveBeenCalledTimes(1);

    await scheduler.scheduleUntil(60500, 90);
    expect(apiSubtitle).toHaveBeenCalledTimes(2);
    expect(apiSubtitle.mock.calls[1][0].events).toEqual([threeChunkEvents[2]]);

    // 拖回開頭才處理第一塊
    await scheduler.scheduleUntil(0, 5);
    expect(apiSubtitle).toHaveBeenCalledTimes(3);
    expect(apiSubtitle.mock.calls[2][0].events).toEqual([threeChunkEvents[0]]);
  });

  test("streamed sentences of that chunk report its real chunk number", async () => {
    const onAppendSubtitles = jest.fn();
    const streamed = { start: 60000, end: 61000, text: "second chunk." };
    const apiSubtitle = jest.fn(({ onSubtitleChunk }) => {
      onSubtitleChunk({ subtitles: [streamed] });
      return Promise.resolve([streamed]);
    });

    await run({
      apiSubtitle,
      onAppendSubtitles,
      getCurrentTimeMs: () => 60500,
    });

    expect(onAppendSubtitles).toHaveBeenCalledWith({
      subtitles: [streamed],
      progressed: 33,
      chunkNum: 2,
    });
  });

  test.each([
    ["between two chunks: the one coming up", 30000, 1],
    ["exactly at the end of a chunk: still that chunk", 1000, 0],
    ["past the end of the video: the last chunk", 999000, 2],
    ["at the very start", 0, 0],
    ["an unreadable time", NaN, 0],
    ["a negative time", -5, 0],
  ])("%s", async (_, timeMs, expectedIndex) => {
    const apiSubtitle = jest.fn(echoSubtitle);

    await run({ apiSubtitle, getCurrentTimeMs: () => timeMs });

    expect(apiSubtitle.mock.calls[0][0].events).toEqual([
      threeChunkEvents[expectedIndex],
    ]);
  });

  test("without a time reader it starts from the opening chunk as before", async () => {
    const apiSubtitle = jest.fn(echoSubtitle);

    const [, , scheduler] = await run({ apiSubtitle });

    expect(apiSubtitle.mock.calls[0][0].events).toEqual([threeChunkEvents[0]]);
    expect(apiSubtitle.mock.calls[0][0].prevContext).toBe("");
    expect(scheduler.isSettledAt(500)).toBe(true);
  });

  test("reads the time only when it picks the chunk, not earlier", async () => {
    const getCurrentTimeMs = jest.fn(() => 120500);
    const apiSubtitle = jest.fn(echoSubtitle);

    await run({ apiSubtitle, getCurrentTimeMs });

    expect(getCurrentTimeMs).toHaveBeenCalledTimes(1);
    expect(apiSubtitle.mock.calls[0][0].events).toEqual([threeChunkEvents[2]]);
  });

  // 第一塊失敗時整部改用內建斷句：從中間開始也一樣
  test("still falls back to built-in segmentation for the whole video when that chunk yields nothing", async () => {
    const builtin = [{ start: 0, end: 121000, text: "built-in" }];
    const builtinSegment = jest.fn(() => builtin);

    const [subtitles, progressed, scheduler] = await run({
      apiSubtitle: jest.fn(() => Promise.reject(new Error("failed"))),
      builtinSegment,
      getCurrentTimeMs: () => 60500,
    });

    expect(builtinSegment).toHaveBeenCalledTimes(1);
    expect(subtitles).toBe(builtin);
    expect(progressed).toBe(100);
    expect(scheduler).toBeUndefined();
  });

  test("a video with a single chunk is unaffected by the playback position", async () => {
    const apiSubtitle = jest.fn(() => Promise.resolve([subtitle]));

    const result = await run({
      events: flatEvents,
      flatEvents,
      apiSubtitle,
      setting: {
        segSlug: "openai",
        apiSlug: "openai",
        transApis: [{ apiSlug: "openai" }],
        chunkLength: 1000,
        toLang: "zh-TW",
      },
      getCurrentTimeMs: () => 500000,
    });

    expect(result).toEqual([[subtitle], 100]);
  });
});

describe("findChunkIndexForTime", () => {
  const chunks = [
    [
      { start: 0, end: 1000 },
      { start: 1000, end: 5000 },
    ],
    [{ start: 60000, end: 61000 }],
    [{ start: 120000, end: 121000 }],
  ];

  test.each([
    [0, 0],
    [4999, 0],
    [5000, 0],
    [5001, 1],
    [60500, 1],
    [61001, 2],
    [121001, 2],
    [undefined, 0],
    [null, 0],
    [Infinity, 0],
  ])("time %p picks chunk %p", (timeMs, expected) => {
    expect(findChunkIndexForTime(chunks, timeMs)).toBe(expected);
  });

  test("an empty list falls back to the first index", () => {
    expect(findChunkIndexForTime([], 5000)).toBe(0);
    expect(findChunkIndexForTime(undefined, 5000)).toBe(0);
  });
});

describe("createAiChunkScheduler", () => {
  const chunks = [
    [{ start: 0, end: 1000, text: "first chunk." }],
    [{ start: 10000, end: 11000, text: "second chunk." }],
    [{ start: 120000, end: 121000, text: "third chunk." }],
  ];

  const createScheduler = (overrides = {}) => {
    const apiSubtitle =
      overrides.apiSubtitle ||
      jest.fn(({ events }) =>
        Promise.resolve([
          {
            start: events[0].start,
            end: events[events.length - 1].end,
            text: events.map((event) => event.text).join(" "),
            translation: "translated",
          },
        ])
      );
    const onAppendSubtitles = jest.fn();
    const formatSubtitles =
      overrides.formatSubtitles ||
      jest.fn((events) => [
        {
          start: events[0].start,
          end: events[events.length - 1].end,
          text: events.map((event) => event.text).join(" "),
        },
      ]);
    const scheduler = createAiChunkScheduler({
      chunks,
      firstDoneIndex: 0,
      videoId: "video-1",
      fromLang: "en",
      toLang: "zh-CN",
      segApiSetting: { apiSlug: "openai" },
      setting: {
        apiSlug: "openai",
        toLang: "zh-CN",
      },
      processingVersion: 1,
      isStaleProcessing: () => false,
      apiSubtitle,
      docInfo: {},
      formatSubtitles,
      clearSegmentTranslation: false,
      onAppendSubtitles,
      onSegmentError: overrides.onSegmentError,
      getCurrentVideoId: () => "video-1",
    });

    return { scheduler, apiSubtitle, onAppendSubtitles, formatSubtitles };
  };

  test("processes only chunks inside the playback lookahead window", async () => {
    const { scheduler, apiSubtitle } = createScheduler();

    await scheduler.scheduleUntil(0, 5);
    expect(apiSubtitle).not.toHaveBeenCalled();

    await scheduler.scheduleUntil(0, 15);
    expect(apiSubtitle).toHaveBeenCalledTimes(1);
    expect(apiSubtitle.mock.calls[0][0].events).toEqual(chunks[1]);
  });

  test("prioritizes a seeked window without processing skipped chunks", async () => {
    const { scheduler, apiSubtitle } = createScheduler();

    await scheduler.scheduleUntil(120000, 5);

    expect(apiSubtitle).toHaveBeenCalledTimes(1);
    expect(apiSubtitle.mock.calls[0][0].events).toEqual(chunks[2]);
  });

  test("does not request the same chunk more than once", async () => {
    const { scheduler, apiSubtitle } = createScheduler();

    await scheduler.scheduleUntil(0, 15);
    await scheduler.scheduleUntil(0, 15);

    expect(apiSubtitle).toHaveBeenCalledTimes(1);
  });

  test("falls back to built-in segmentation when an AI chunk fails", async () => {
    const apiSubtitle = jest.fn(() => Promise.reject(new Error("failed")));
    const { scheduler, onAppendSubtitles, formatSubtitles } = createScheduler({
      apiSubtitle,
    });

    await scheduler.scheduleUntil(0, 15);

    expect(formatSubtitles).toHaveBeenCalledWith(chunks[1], "en");
    expect(onAppendSubtitles).toHaveBeenCalledWith({
      subtitles: [
        {
          start: 10000,
          end: 11000,
          text: "second chunk.",
        },
      ],
      progressed: 66,
      chunkNum: 2,
    });
  });

  // 失敗的區塊會自動改用內建斷句；要讓 provider 有機會告訴使用者原因
  test("reports a failed AI chunk once and still appends built-in subtitles", async () => {
    const error = new Error("failed");
    const apiSubtitle = jest.fn(() => Promise.reject(error));
    const onSegmentError = jest.fn();
    const { scheduler, onAppendSubtitles } = createScheduler({
      apiSubtitle,
      onSegmentError,
    });

    await scheduler.scheduleUntil(0, 15);

    expect(onSegmentError).toHaveBeenCalledTimes(1);
    expect(onSegmentError).toHaveBeenCalledWith(error);
    expect(onAppendSubtitles).toHaveBeenCalledWith(
      expect.objectContaining({
        subtitles: [{ start: 10000, end: 11000, text: "second chunk." }],
      })
    );
  });

  // provider 靠這個決定播放位置要不要先顯示暫時的原文
  describe("isSettledAt", () => {
    test("is true inside the chunk that was done up front, false for chunks not processed yet", () => {
      const { scheduler } = createScheduler();

      expect(scheduler.isSettledAt(0)).toBe(true);
      expect(scheduler.isSettledAt(1000)).toBe(true);
      expect(scheduler.isSettledAt(10500)).toBe(false);
      expect(scheduler.isSettledAt(120500)).toBe(false);
    });

    test("is false between chunks and outside the track", () => {
      const { scheduler } = createScheduler();

      expect(scheduler.isSettledAt(5000)).toBe(false);
      expect(scheduler.isSettledAt(-1)).toBe(false);
      expect(scheduler.isSettledAt(999999)).toBe(false);
    });

    test("stays false while a chunk is being processed and turns true when it is done", async () => {
      let resolveSubtitle;
      const apiSubtitle = jest.fn(
        () =>
          new Promise((resolve) => {
            resolveSubtitle = resolve;
          })
      );
      const { scheduler } = createScheduler({ apiSubtitle });

      const pumping = scheduler.scheduleUntil(0, 15);
      expect(apiSubtitle).toHaveBeenCalledTimes(1);
      expect(scheduler.isSettledAt(10500)).toBe(false);

      resolveSubtitle([
        {
          start: 10000,
          end: 11000,
          text: "second chunk.",
          translation: "translated",
        },
      ]);
      await pumping;

      expect(scheduler.isSettledAt(10500)).toBe(true);
      expect(scheduler.isSettledAt(120500)).toBe(false);
    });

    test("is true for a chunk that fell back to built-in segmentation", async () => {
      const { scheduler } = createScheduler({
        apiSubtitle: jest.fn(() => Promise.reject(new Error("failed"))),
      });

      await scheduler.scheduleUntil(0, 15);

      expect(scheduler.isSettledAt(10500)).toBe(true);
    });
  });

  // 句子快速鍵靠這個判斷：中間夾著還沒處理的區塊就不跳
  describe("isSettledBetween", () => {
    test("is true when every chunk in the span is done, ignoring gaps between chunks", () => {
      const { scheduler } = createScheduler();

      expect(scheduler.isSettledBetween(0, 1000)).toBe(true);
      expect(scheduler.isSettledBetween(500, 5000)).toBe(true);
      // 碰到還沒處理的區塊的邊界不算夾著
      expect(scheduler.isSettledBetween(1000, 10000)).toBe(true);
    });

    test("is false when an unprocessed chunk lies in the span", () => {
      const { scheduler } = createScheduler();

      expect(scheduler.isSettledBetween(500, 10500)).toBe(false);
      expect(scheduler.isSettledBetween(5000, 120500)).toBe(false);
    });

    test("turns true once the chunks in between are processed", async () => {
      const { scheduler } = createScheduler();

      await scheduler.scheduleUntil(0, 15);

      expect(scheduler.isSettledBetween(500, 10500)).toBe(true);
      expect(scheduler.isSettledBetween(500, 120500)).toBe(false);
    });
  });
});

describe("aiSegment error reporting", () => {
  const chunkEvents = [
    { start: 0, end: 1000, text: "hello" },
    { start: 1000, end: 2000, text: "world." },
    { start: 2000, end: 3000, text: "more" },
    { start: 3000, end: 4000, text: "words." },
  ];
  const builtin = [{ start: 0, end: 4000, text: "built-in result" }];

  const segment = (overrides = {}) =>
    aiSegment({
      videoId: "video-1",
      fromLang: "en",
      toLang: "zh-TW",
      chunkEvents,
      segApiSetting: { apiSlug: "openai" },
      docInfo: {},
      formatSubtitles: jest.fn(() => builtin),
      clearSegmentTranslation: false,
      setting: {},
      ...overrides,
    });

  test("tells the caller why segmentation failed and returns built-in subtitles", async () => {
    const error = new Error(
      JSON.stringify({ url: "https://api.example.com", status: 401 })
    );
    const onSegmentError = jest.fn();

    const result = await segment({
      apiSubtitle: jest.fn(() => Promise.reject(error)),
      onSegmentError,
    });

    expect(onSegmentError).toHaveBeenCalledTimes(1);
    expect(onSegmentError).toHaveBeenCalledWith(error);
    expect(result).toEqual(builtin);
  });

  test("works without a callback", async () => {
    await expect(
      segment({ apiSubtitle: jest.fn(() => Promise.reject(new Error("x"))) })
    ).resolves.toEqual(builtin);
  });

  // 換影片、換字幕軌時舊請求會被中止，不是斷句失敗
  test.each([
    [
      "an AbortError",
      () => Object.assign(new Error("aborted"), { name: "AbortError" }),
      undefined,
    ],
    [
      "any error after the signal was aborted",
      () => new Error("network"),
      { aborted: true },
    ],
  ])("does not report %s", async (_, makeError, signal) => {
    const onSegmentError = jest.fn();

    await segment({
      apiSubtitle: jest.fn(() => Promise.reject(makeError())),
      onSegmentError,
      signal,
    });

    expect(onSegmentError).not.toHaveBeenCalled();
  });

  // 補尾巴的第二次請求失敗時，前面 AI 斷好的句子照用，只有尾巴改用內建斷句：不算整塊失敗
  test("does not report a failed tail retry", async () => {
    const onSegmentError = jest.fn();
    const apiSubtitle = jest
      .fn()
      .mockResolvedValueOnce([
        { start: 0, end: 3000, text: "hello world. more", _si: 0, _ei: 2 },
      ])
      .mockRejectedValueOnce(new Error("tail failed"));

    const result = await segment({ apiSubtitle, onSegmentError });

    expect(apiSubtitle).toHaveBeenCalledTimes(2);
    expect(onSegmentError).not.toHaveBeenCalled();
    expect(result[0].text).toBe("hello world. more");
  });

  test("a clean result reports nothing", async () => {
    const onSegmentError = jest.fn();

    await segment({
      apiSubtitle: jest.fn(() =>
        Promise.resolve([
          { start: 0, end: 4000, text: "hello world. more words.", _ei: 3 },
        ])
      ),
      onSegmentError,
    });

    expect(onSegmentError).not.toHaveBeenCalled();
  });
});

describe("eventsToSubtitles error reporting", () => {
  test("passes a first-chunk failure to onSegmentError before falling back", async () => {
    const error = new Error("first chunk failed");
    const onSegmentError = jest.fn();
    const builtinSubtitles = [{ start: 0, end: 2000, text: "hello world" }];

    const [subtitles, progressed, scheduler] = await eventsToSubtitles({
      videoId: "video-1",
      events: flatEvents,
      flatEvents,
      fromLang: "en",
      setting: {
        segSlug: "openai",
        apiSlug: "openai",
        transApis: [{ apiSlug: "openai" }],
        chunkLength: 1000,
        toLang: "zh-TW",
      },
      processingVersion: 1,
      isStaleProcessing: () => false,
      showNotification: jest.fn(),
      i18n: (key) => key,
      apiSubtitle: jest.fn(() => Promise.reject(error)),
      docInfo: {},
      builtinSegment: jest.fn(),
      formatSubtitles: jest.fn(() => builtinSubtitles),
      onAppendSubtitles: jest.fn(),
      onSegmentError,
      getCurrentVideoId: () => "video-1",
    });

    expect(onSegmentError).toHaveBeenCalledTimes(1);
    expect(onSegmentError).toHaveBeenCalledWith(error);
    expect(subtitles).toEqual(builtinSubtitles);
    expect(progressed).toBe(100);
    expect(scheduler).toBeUndefined();
  });
});
