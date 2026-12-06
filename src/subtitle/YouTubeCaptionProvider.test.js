/**
 * YouTube 字幕處理入口：只處理同一個視窗送出、格式正確的 timedtext 攔截訊息。
 * 其他視窗（例如嵌入的 iframe）或格式不對的訊息不能讓擴充功能去抓字幕、開始翻譯。
 */
import { YouTubeInitializer } from "./YouTubeCaptionProvider";
import { getCaptionTracks } from "./youtubeCaptionTracks.js";
import { MSG_XHR_DATA_YOUTUBE } from "../config";

// 頁面 UI、翻譯 API 與字幕面板都換成最小替身；CRA 的 resetMocks 會清掉 jest.fn 的實作，
// 所以工廠裡用普通函式與類別
jest.mock("../apis/index.js", () => ({
  apiSubtitle: () => Promise.resolve([]),
  apiSummarizeContext: () => Promise.resolve(""),
}));
jest.mock("../apis/history.js", () => ({ clearMsgHistory: () => {} }));
jest.mock("../libs/docInfo.js", () => ({ getDocInfo: () => ({}) }));
// 字幕框位置的儲存（會載入擴充功能 API）：這裡用不到，當作沒存過
jest.mock("../libs/storage.js", () => ({
  getSubtitlePos: () => Promise.resolve(null),
  debouncePutSubtitlePos: () => {},
}));
jest.mock("./BilingualSubtitleManager.js", () => ({
  BilingualSubtitleManager: class {},
}));
jest.mock("./YouTubeSubtitleList.js", () => ({
  YouTubeSubtitleList: class {},
}));
jest.mock("./youtubePlayerUi.js", () => ({
  CONTROLS_SELECTOR: ".ytp-right-controls",
  VIDEO_SELECTOR: "#container video",
  YT_AD_SELECTOR: ".video-ads",
  YT_SUBTITLE_BUTTON_SELECTOR: "button.ytp-subtitles-button",
  waitForElement: () => {},
  YouTubePlayerUi: class {
    showNotification() {}
    updateMenuProps() {}
    injectToggleButton() {}
  },
}));
jest.mock("./youtubeCaptionTracks.js", () => ({
  ...jest.requireActual("./youtubeCaptionTracks.js"),
  getCaptionTracks: jest.fn(),
}));

const VIDEO_ID = "abc123";
let langSeq = 0;

// 每次用不同語言，避免「同一條字幕軌處理中」的去重邏輯吃掉後面的訊息
const timedTextUrl = (host = "www.youtube.com") => {
  langSeq += 1;
  return `https://${host}/api/timedtext?v=${VIDEO_ID}&lang=l${langSeq}&fmt=json3`;
};

const postTimedText = (data, source = window) =>
  window.dispatchEvent(new MessageEvent("message", { data, source }));

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
};

beforeAll(async () => {
  window.history.replaceState({}, "", `/watch?v=${VIDEO_ID}`);
  await YouTubeInitializer({ uiLang: "en", toLang: "zh-TW" });
});

beforeEach(() => {
  getCaptionTracks.mockResolvedValue({
    captionTracks: [],
    fullDescription: "",
  });
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("YouTube timedtext messages", () => {
  test("a same-window timedtext message starts subtitle processing", async () => {
    postTimedText({
      type: MSG_XHR_DATA_YOUTUBE,
      url: timedTextUrl(),
      response: '{"events":[]}',
    });
    await flush();

    expect(getCaptionTracks).toHaveBeenCalledWith(VIDEO_ID);
  });

  test("messages from another window or without a source are ignored", async () => {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const data = () => ({
      type: MSG_XHR_DATA_YOUTUBE,
      url: timedTextUrl(),
      response: '{"events":[]}',
    });

    postTimedText(data(), frame.contentWindow);
    postTimedText(data(), null);
    await flush();

    expect(getCaptionTracks).not.toHaveBeenCalled();
  });

  test("malformed or oversized messages are ignored without throwing", async () => {
    [
      { type: MSG_XHR_DATA_YOUTUBE, url: "not a url", response: "{}" },
      {
        type: MSG_XHR_DATA_YOUTUBE,
        url: { href: timedTextUrl() },
        response: "{}",
      },
      {
        type: MSG_XHR_DATA_YOUTUBE,
        url: timedTextUrl("evil.example"),
        response: "{}",
      },
      { type: MSG_XHR_DATA_YOUTUBE, url: timedTextUrl(), response: 42 },
      {
        type: MSG_XHR_DATA_YOUTUBE,
        url: timedTextUrl(),
        response: "x".repeat(32 * 1024 * 1024 + 1),
      },
      null,
      MSG_XHR_DATA_YOUTUBE,
    ].forEach((data) => postTimedText(data));
    await flush();

    expect(getCaptionTracks).not.toHaveBeenCalled();
  });
});
