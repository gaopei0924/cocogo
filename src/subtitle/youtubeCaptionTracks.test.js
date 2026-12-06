import {
  buildTrackKey,
  extractPlayerResponse,
  findCaptionTrack,
  getCaptionTracks,
  getInterceptedSourceUrl,
  getSubtitleEvents,
  isChatCaptionTrack,
  isSameLang,
} from "./youtubeCaptionTracks.js";

jest.mock("../libs/log.js", () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
  },
}));

describe("youtubeCaptionTracks", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterAll(() => {
    if (originalFetch) {
      global.fetch = originalFetch;
    } else {
      delete global.fetch;
    }
  });

  test("matches language families by their leading language code", () => {
    expect(isSameLang("zh-CN", "zh-TW")).toBe(true);
    expect(isSameLang("en", "fr")).toBe(false);
  });

  test("builds a stable track key from timedtext query parameters", () => {
    const url = new URL(
      "https://example.test/api?v=video-1&lang=en&kind=asr&name=English&tlang=zh"
    );

    expect(buildTrackKey(url)).toBe("video-1|en|asr|English|zh");
  });

  test("detects live chat caption tracks", () => {
    expect(
      isChatCaptionTrack({ name: { simpleText: "Live Chat replay" } })
    ).toBe(true);
    expect(isChatCaptionTrack({ name: { simpleText: "English" } })).toBe(false);
  });

  test("prefers exact language and kind matches", () => {
    const exact = { languageCode: "en", kind: "asr" };
    const manual = { languageCode: "en" };

    expect(findCaptionTrack([manual, exact], "en", "asr")).toBe(exact);
  });

  test("falls back from ASR to a same-language manual track", () => {
    const asr = { languageCode: "en", kind: "asr" };
    const manual = { languageCode: "en-US" };

    expect(findCaptionTrack([asr, manual], "fr", null)).toBe(manual);
  });

  test("falls back away from chat tracks when possible", () => {
    const chat = { languageCode: "en", name: { simpleText: "Live chat" } };
    const normal = { languageCode: "en", name: { simpleText: "English" } };

    expect(findCaptionTrack([chat, normal], "en", null)).toBe(normal);
  });

  test("does not mutate tracks when using the fallback", () => {
    const tracks = [{ languageCode: "de" }];

    expect(findCaptionTrack(tracks, "en", null)).toEqual({
      languageCode: "de",
    });
    expect(tracks).toHaveLength(1);
  });

  test("reuses one page request for concurrent tracks of the same video", async () => {
    const playerResponse = {
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [{ languageCode: "en" }],
        },
      },
    };
    global.fetch.mockResolvedValue({
      text: async () =>
        `ytInitialPlayerResponse = ${JSON.stringify(playerResponse)};`,
    });

    const results = await Promise.all([
      getCaptionTracks("cache-video-1"),
      getCaptionTracks("cache-video-1"),
    ]);

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(results[0].captionTracks).toHaveLength(1);
    expect(results[1].captionTracks).toHaveLength(1);
  });

  test("fetches again when the video changes", async () => {
    global.fetch.mockResolvedValue({
      text: async () =>
        'ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"languageCode":"en"}]}}};',
    });

    await getCaptionTracks("cache-video-2");
    await getCaptionTracks("cache-video-3");

    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  test("allows a retry after invalid page metadata", async () => {
    global.fetch
      .mockResolvedValueOnce({ text: async () => "invalid response" })
      .mockResolvedValueOnce({
        text: async () =>
          'ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"languageCode":"en"}]}}};',
      });

    await getCaptionTracks("retry-video");
    const result = await getCaptionTracks("retry-video");

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(result.captionTracks).toHaveLength(1);
  });
});

// 下面兩組測試也要替換 fetch：每個測試換成新的替身，結束時還原
const useMockFetch = () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterAll(() => {
    if (originalFetch) {
      global.fetch = originalFetch;
    } else {
      delete global.fetch;
    }
  });
};

// 影片頁裡的 ytInitialPlayerResponse：以前抓到第一個「};」就停，影片說明裡有「};」時整部影片拿不到字幕軌清單
describe("reading ytInitialPlayerResponse from the watch page", () => {
  useMockFetch();

  const playerResponse = (description) => ({
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [
          {
            languageCode: "en",
            baseUrl: "https://www.youtube.com/api/timedtext?v=v1&lang=en",
          },
        ],
      },
    },
    videoDetails: { shortDescription: description },
  });

  const watchPage = (json) =>
    `<html><script>var ytInitialPlayerResponse = ${json};var meta = {"a":1};</script></html>`;

  // 說明裡貼了程式碼：有「};」、大括號、跳脫的引號與反斜線
  const CODE_DESCRIPTION =
    'Example:\nfunction f() { return "}"; };\nconst o = {a: "\\"};\n— "quoted" };';

  test("a description containing '};' no longer cuts the page data short", async () => {
    global.fetch.mockResolvedValue({
      text: async () =>
        watchPage(JSON.stringify(playerResponse(CODE_DESCRIPTION))),
    });

    const result = await getCaptionTracks("description-video-1");

    expect(result.captionTracks).toEqual([
      {
        languageCode: "en",
        baseUrl: "https://www.youtube.com/api/timedtext?v=v1&lang=en",
      },
    ]);
    expect(result.fullDescription).toBe(CODE_DESCRIPTION);
  });

  test("the same page with the old first-'};' rule would have failed", () => {
    // 守住這個測試的前提：舊的正規表示式在這份頁面上真的會截斷、解析失敗
    const html = watchPage(JSON.stringify(playerResponse(CODE_DESCRIPTION)));
    const oldMatch = html.match(/ytInitialPlayerResponse\s*=\s*(\{.*?\});/s);
    expect(() => JSON.parse(oldMatch[1])).toThrow();

    expect(extractPlayerResponse(html)?.videoDetails.shortDescription).toBe(
      CODE_DESCRIPTION
    );
  });

  test("reads the object right after the assignment, ignoring what follows", () => {
    const html = `ytInitialPlayerResponse={"a":{"b":"}{"}};if (x) { y(); }`;

    expect(extractPlayerResponse(html)).toEqual({ a: { b: "}{" } });
  });

  test("skips an earlier assignment that is not valid JSON and uses the next one", () => {
    const html = [
      "<script>window.ytInitialPlayerResponse = {broken: true};</script>",
      `<script>var ytInitialPlayerResponse = ${JSON.stringify(
        playerResponse("ok")
      )};</script>`,
    ].join("");

    expect(extractPlayerResponse(html)?.videoDetails.shortDescription).toBe(
      "ok"
    );
  });

  test("returns null for missing, truncated or non-text input", () => {
    expect(extractPlayerResponse("<html>no player data</html>")).toBeNull();
    expect(
      extractPlayerResponse('var ytInitialPlayerResponse = {"a":{"b":1}')
    ).toBeNull();
    expect(extractPlayerResponse(undefined)).toBeNull();
  });

  test("a truncated page still gives no metadata and a later request retries", async () => {
    global.fetch
      .mockResolvedValueOnce({
        text: async () => 'var ytInitialPlayerResponse = {"captions":{',
      })
      .mockResolvedValueOnce({
        text: async () => watchPage(JSON.stringify(playerResponse("x"))),
      });

    expect(await getCaptionTracks("truncated-video")).toEqual({});
    const result = await getCaptionTracks("truncated-video");

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(result.captionTracks).toHaveLength(1);
  });
});

// 拿不到字幕軌清單時，用攔截到的請求本身當作原文字幕軌
describe("using the intercepted request as the source track", () => {
  useMockFetch();

  const INTERCEPTED =
    "https://www.youtube.com/api/timedtext?v=v1&lang=en&kind=asr&name=English&tlang=zh-Hant&fmt=json3&pot=TOKEN";
  const EVENTS = [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "Hi" }] }];

  test("drops only tlang and name, and leaves the intercepted URL alone", () => {
    const potUrl = new URL(INTERCEPTED);

    const sourceUrl = getInterceptedSourceUrl(potUrl);

    expect(sourceUrl.origin + sourceUrl.pathname).toBe(
      "https://www.youtube.com/api/timedtext"
    );
    expect(Object.fromEntries(sourceUrl.searchParams)).toEqual({
      v: "v1",
      lang: "en",
      kind: "asr",
      fmt: "json3",
      pot: "TOKEN",
    });
    expect(potUrl.href).toBe(INTERCEPTED);
  });

  test("without tlang the response already in hand is used, nothing is fetched", async () => {
    const potUrl = new URL(
      "https://www.youtube.com/api/timedtext?v=v1&lang=en&kind=asr&name=English&fmt=json3"
    );

    const events = await getSubtitleEvents(
      getInterceptedSourceUrl(potUrl),
      potUrl,
      JSON.stringify({ events: EVENTS })
    );

    expect(events).toEqual(EVENTS);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("with tlang the same timedtext address is asked again for the original", async () => {
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ events: EVENTS }),
    });
    const potUrl = new URL(INTERCEPTED);

    const events = await getSubtitleEvents(
      getInterceptedSourceUrl(potUrl),
      potUrl,
      JSON.stringify({ events: [{ segs: [{ utf8: "translated" }] }] })
    );

    expect(events).toEqual(EVENTS);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const fetched = new URL(global.fetch.mock.calls[0][0]);
    expect(fetched.origin + fetched.pathname).toBe(
      "https://www.youtube.com/api/timedtext"
    );
    expect(Object.fromEntries(fetched.searchParams)).toEqual({
      v: "v1",
      lang: "en",
      kind: "asr",
      fmt: "json3",
      pot: "TOKEN",
    });
  });

  test("a failed request or unreadable response gives null", async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 403 });
    const potUrl = new URL(INTERCEPTED);
    expect(
      await getSubtitleEvents(getInterceptedSourceUrl(potUrl), potUrl, "")
    ).toBeNull();

    const plainUrl = new URL(
      "https://www.youtube.com/api/timedtext?v=v1&lang=en&fmt=json3"
    );
    expect(
      await getSubtitleEvents(
        getInterceptedSourceUrl(plainUrl),
        plainUrl,
        "not json"
      )
    ).toBeNull();
  });
});
