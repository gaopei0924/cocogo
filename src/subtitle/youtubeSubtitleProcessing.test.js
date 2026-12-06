import {
  cleanTimedText,
  findCueAtTime,
  formatSubtitles,
  genFlatEvents,
  hasOverlappingCue,
  normalizeTimedTextEvents,
  splitEventsIntoChunks,
} from "./youtubeSubtitleProcessing.js";

jest.mock("../config", () => ({
  OPT_LANGS_SPEC_DEFAULT: new Map(),
  OPT_LANGS_TO_CODE: {
    microsoft: new Map(),
  },
  OPT_TRANS_MICROSOFT: "microsoft",
}));

jest.mock("../libs/log.js", () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
  },
}));

describe("youtubeSubtitleProcessing", () => {
  test("cleans timedtext html, U+200B and duplicate whitespace", () => {
    expect(cleanTimedText(" <b>Hello</b>\u200B   world ")).toBe("Hello world");
  });

  test("keeps YouTube line-break control events during normalization", () => {
    const lineBreak = {
      aAppend: 1,
      tStartMs: 1000,
      dDurationMs: 0,
      segs: [{ utf8: "\n" }],
    };

    expect(normalizeTimedTextEvents([lineBreak])).toEqual([lineBreak]);
  });

  test("deduplicates repeated visible timedtext events", () => {
    const event = {
      tStartMs: 1000,
      dDurationMs: 500,
      segs: [{ utf8: "hello" }],
    };

    expect(normalizeTimedTextEvents([event, { ...event }])).toHaveLength(1);
  });

  test("generates flat events with start and end timestamps", () => {
    const events = [
      {
        tStartMs: 1000,
        dDurationMs: 1000,
        segs: [
          { utf8: "hello", tOffsetMs: 0 },
          { utf8: "world", tOffsetMs: 500 },
        ],
      },
    ];

    expect(genFlatEvents(events)).toEqual([
      { text: "hello", start: 1000, end: 1500 },
      { text: "world", start: 1500, end: 2000 },
    ]);
  });

  test("splits chunks on sentence boundary after target length", () => {
    const chunks = splitEventsIntoChunks(
      [
        { text: "hello", start: 0, end: 100 },
        { text: "world.", start: 100, end: 200 },
        { text: "again", start: 200, end: 300 },
      ],
      10
    );

    expect(chunks).toHaveLength(2);
    expect(chunks[0].map((item) => item.text)).toEqual(["hello", "world."]);
  });

  test("reprocesses overlong space-separated subtitles with pause rules", () => {
    const flatEvents = Array.from({ length: 18 }, (_, index) => ({
      text: index === 0 ? "First," : `word${index}`,
      start: index * 100,
      end: index * 100 + 80,
    }));

    const subtitles = formatSubtitles(flatEvents, "en", {
      longSentenceThreshold: 20,
    });

    expect(subtitles.length).toBeGreaterThan(1);
    expect(subtitles[0].text).toContain("First,");
  });

  // AI 斷句還沒處理到的區段，暫時顯示內建斷句原文時用的兩個查找
  describe("cue lookups", () => {
    const cues = [
      { start: 0, end: 1000, text: "a" },
      { start: 1500, end: 2500, text: "b" },
      { start: 2500, end: 4000, text: "c" },
      { start: 10000, end: 11000, text: "d" },
    ];

    test.each([
      [0, "a"],
      [1000, "a"],
      [1200, null],
      [1500, "b"],
      [2500, "c"],
      [3999, "c"],
      [5000, null],
      [10500, "d"],
      [11001, null],
      [-1, null],
    ])("findCueAtTime(%s) -> %s", (timeMs, text) => {
      expect(findCueAtTime(cues, timeMs)?.text ?? null).toBe(text);
    });

    test("findCueAtTime handles empty or missing input", () => {
      expect(findCueAtTime([], 100)).toBeNull();
      expect(findCueAtTime(null, 100)).toBeNull();
      expect(findCueAtTime(cues, NaN)).toBeNull();
    });

    test.each([
      // 完全落在空檔裡
      [1000, 1500, false],
      [4000, 10000, false],
      [11000, 20000, false],
      // 邊界剛好相接不算重疊
      [4000, 4500, false],
      // 部分或完全重疊
      [900, 1200, true],
      [1200, 1600, true],
      [3000, 3500, true],
      [5000, 10001, true],
      [0, 20000, true],
    ])("hasOverlappingCue(%s, %s) -> %s", (start, end, expected) => {
      expect(hasOverlappingCue(cues, start, end)).toBe(expected);
    });

    test("hasOverlappingCue sees a long earlier cue that covers the range", () => {
      const withLongCue = [
        { start: 0, end: 9000, text: "long" },
        { start: 100, end: 200, text: "x" },
        { start: 300, end: 400, text: "y" },
      ];

      expect(hasOverlappingCue(withLongCue, 5000, 6000)).toBe(true);
    });

    test("hasOverlappingCue handles empty or missing input", () => {
      expect(hasOverlappingCue([], 0, 1000)).toBe(false);
      expect(hasOverlappingCue(undefined, 0, 1000)).toBe(false);
    });
  });
});
