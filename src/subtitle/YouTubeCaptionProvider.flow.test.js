/**
 * YouTube 字幕 provider 的整段流程：攔截到字幕 → 斷句 → 啟動字幕管理器與字幕清單。
 * 字幕管理器（BilingualSubtitleManager）與斷句流程用真的；播放器 UI、字幕清單與對外的 API 換成替身。
 * 真的 YouTube 會擋自動化瀏覽器；E2E 第 21 組用仿 YouTube 的頁面測字幕請求的時機（CC 一開頁就開著、
 * 站內換影片），provider 其餘的流程只有這裡檢查。
 */
import { DEFAULT_API_LIST, OPT_TRANS_OPENAI, newI18n } from "../config";
import { MSG_XHR_DATA_YOUTUBE, MSG_XHR_REPLAY_YOUTUBE } from "../config";
import { formatPageErrorText } from "../libs/pageErrorText";
import { XMLHttpRequestInjector } from "../injectors/xmlhttp";
import { moveMouseOnto } from "./mouse.testUtils";

// CRA 的 resetMocks 會清掉 jest.fn 的實作，所以替身工廠裡用普通函式與類別，
// 對外 API 的行為由每個測試設定下面這幾個變數
let mockUi;
let mockLists;
let mockApiTranslate;
let mockApiSubtitle;
let mockApiSummarizeContext;
let mockProvisionalBuilds;
let mockReadSubtitlePos;
let mockSavedSubtitlePos;
let mockCaptionTracksError;
// 影片頁的字幕軌清單；undefined 時用預設的一條英文字幕軌
let mockCaptionTracksResult;

jest.mock("../apis/index.js", () => ({
  apiTranslate: (params) => mockApiTranslate(params),
  apiSubtitle: (params) => mockApiSubtitle(params),
  apiSummarizeContext: (params) => mockApiSummarizeContext(params),
  apiMicrosoftDict: () => Promise.resolve(null),
}));
jest.mock("../apis/history.js", () => ({ clearMsgHistory: () => {} }));
// jsdom 無法把事件設成 isTrusted：帶 mockTrusted 標記的按鍵、滑鼠移動視為使用者真的做的（句子快速鍵、停在字幕上用）
jest.mock("../libs/trustedEvent.js", () => {
  const actual = jest.requireActual("../libs/trustedEvent.js");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});
// 字幕框位置的儲存（真的模組會載入擴充功能 API）：讀到什麼、存了什麼由下面兩個變數控制與記錄
jest.mock("../libs/storage.js", () => ({
  getSubtitlePos: () => mockReadSubtitlePos(),
  debouncePutSubtitlePos: (pos) => mockSavedSubtitlePos.push(pos),
  putSubtitlePos: (pos) => {
    mockSavedSubtitlePos.push({ ...pos, savedAtOnce: true });
    return Promise.resolve();
  },
}));
jest.mock("../libs/docInfo.js", () => ({
  getDocInfo: () => ({ title: "title", description: "description" }),
}));
jest.mock("./YouTubeSubtitleList.js", () => ({
  YouTubeSubtitleList: class {
    constructor(videoEl, i18n, options) {
      this.options = options;
      this.hidden = options.hidden === true;
      this.calls = [];
      this.updates = [];
      mockLists.push(this);
    }

    initialize(subtitles) {
      this.subtitles = subtitles;
      this.calls.push("initialize");
    }

    setBilingualSubtitles(subtitles) {
      this.subtitles = subtitles;
    }

    updateSingleSubtitle(update) {
      this.updates.push(update);
    }

    turnOnAutoSub() {}

    hide() {
      this.hidden = true;
      this.calls.push("hide");
    }

    show() {
      this.hidden = false;
      this.calls.push("show");
    }

    destroy() {
      this.calls.push("destroy");
    }
  },
}));
jest.mock("./youtubePlayerUi.js", () => ({
  CONTROLS_SELECTOR: ".ytp-right-controls",
  VIDEO_SELECTOR: "#container video",
  YT_AD_SELECTOR: ".video-ads",
  YT_SUBTITLE_BUTTON_SELECTOR: "button.ytp-subtitles-button",
  // 元素已經在頁面上就直接回呼（測試裡的 CC 按鈕），否則不等
  waitForElement: (selector, callback) => {
    const element = global.document.querySelector(selector);
    if (element) callback(element);
  },
  YouTubePlayerUi: class {
    constructor({ getMenuProps, i18n }) {
      this.getMenuProps = getMenuProps;
      this.i18n = i18n;
      this.notifications = [];
      this.hiddenAt = [];
      this.menuUpdates = 0;
      this.ytCaptionHidden = false; // YouTube 自己的字幕有沒有被藏起來
      mockUi = this;
    }

    showNotification(message, duration, options) {
      this.notifications.push({ message, duration, options });
    }

    // 記下收起通知時已經顯示過幾則，測試才看得出收的是哪一則
    hideNotification() {
      this.hiddenAt.push(this.notifications.length);
    }

    updateMenuProps() {
      this.menuUpdates += 1;
    }

    injectToggleButton() {}

    hideYtCaption() {
      this.ytCaptionHidden = true;
    }

    showYtCaption() {
      this.ytCaptionHidden = false;
    }
  },
}));
jest.mock("./youtubeCaptionTracks.js", () => ({
  ...jest.requireActual("./youtubeCaptionTracks.js"),
  getCaptionTracks: () =>
    mockCaptionTracksError
      ? Promise.reject(mockCaptionTracksError)
      : Promise.resolve(
          mockCaptionTracksResult ?? {
            captionTracks: [
              {
                languageCode: "en",
                baseUrl:
                  "https://www.youtube.com/api/timedtext?v=abc123&lang=en",
              },
            ],
            fullDescription: "",
          }
        ),
}));
// 只包住 provider 直接呼叫的 formatSubtitles（暫時顯示用的內建斷句、AI 失敗時的降級），
// 記下它被拿整份字幕去算了幾次；模組內部自己的呼叫不經過這裡
jest.mock("./youtubeSubtitleProcessing.js", () => {
  const actual = jest.requireActual("./youtubeSubtitleProcessing.js");
  return {
    ...actual,
    formatSubtitles: (events, ...rest) => {
      mockProvisionalBuilds.push(events.length);
      return actual.formatSubtitles(events, ...rest);
    },
  };
});

const VIDEO_ID = "abc123";
const API_KEY = "sk-test-SECRET-123456";
const i18n = newI18n("zh_TW");

const openai = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  apiSlug: "openai",
  apiName: "OpenAI",
  key: API_KEY,
};

const baseSetting = {
  uiLang: "zh_TW",
  toLang: "zh-TW",
  apiSlug: "openai",
  apiSetting: openai,
  transApis: [openai],
  segSlug: "-",
  aiContextSlug: "-",
  chunkLength: 20,
  preTrans: 90,
  throttleTrans: 30,
  isBilingual: true,
  showList: "on",
  hoverLookupMode: "off",
  fallbackOnMissingKey: false,
  windowStyle: "",
  originStyle: "",
  translationStyle: "",
};

// 兩句相連、後面隔很遠還有兩句：chunkLength 20 時 AI 斷句會切成兩塊
const LINES = [
  [0, 2000, "Hello world."],
  [2000, 2000, "Second line."],
  [100000, 2000, "Far away line here."],
  [102000, 2000, "Another one."],
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// 請求層丟出的 HTTP 錯誤：message 是 JSON（見 libs/httpError.js 的 createHttpError）
function httpError(status, response = {}) {
  return new Error(
    JSON.stringify({
      url: "https://api.example.com/v1/chat/completions",
      status,
      statusText: "",
      response,
    })
  );
}

const flush = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

// 跳轉後要在同一個位置停一下才會送翻譯（BilingualSubtitleManager 的 SEEK_SETTLE_MS = 500），這裡等到超過
const waitForSeekSettle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 560));
  await flush();
};

function setupPlayerDom({ withCcButton = false, ccOn = true } = {}) {
  document.body.innerHTML = `
    <div id="container">
      <div class="html5-video-player">
        <div class="html5-video-container"><video></video></div>
        ${
          withCcButton
            ? `<div class="ytp-right-controls"><button class="ytp-subtitles-button" aria-pressed="${ccOn}"></button></div>`
            : ""
        }
      </div>
    </div>`;
  const video = document.querySelector("video");
  Object.defineProperty(video, "currentTime", {
    value: 0,
    writable: true,
    configurable: true,
  });
  return video;
}

/**
 * 建立一個新的 provider（YouTubeInitializer 每個模組只會初始化一次，所以每次用隔離的模組）。
 *
 * @param {Object} [setting] 覆寫 subtitle.js 傳給 provider 的設定
 * @returns {Promise<{ui: Object, formData: Function, updateSetting: Function}>}
 */
async function startProvider(setting = {}) {
  let initialize;
  jest.isolateModules(() => {
    ({ YouTubeInitializer: initialize } = require("./YouTubeCaptionProvider"));
  });
  await initialize({ ...baseSetting, ...setting });
  const ui = mockUi;
  return {
    ui,
    formData: () => ui.getMenuProps().formData,
    updateSetting: (name, value) =>
      ui.getMenuProps().updateSetting({ name, value }),
  };
}

function postTimedText(lines = LINES, videoId = VIDEO_ID) {
  const response = JSON.stringify({
    events: lines.map(([tStartMs, dDurationMs, utf8]) => ({
      tStartMs,
      dDurationMs,
      segs: [{ utf8 }],
    })),
  });
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: MSG_XHR_DATA_YOUTUBE,
        url: `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&fmt=json3`,
        response,
      },
      source: window,
    })
  );
}

function seek(video, seconds) {
  video.currentTime = seconds;
  video.dispatchEvent(new Event("timeupdate"));
}

const getCaptionLines = () =>
  Array.from(document.querySelectorAll(".kiss-caption-window p")).map(
    (node) => node.textContent
  );
const getPaperDisplay = () =>
  document.querySelector(".kiss-caption-paper")?.style.display;
const errorNotices = (ui) =>
  ui.notifications.filter((item) => item.options?.isError);
const translatedTexts = () =>
  mockApiTranslate.mock.calls.map(([params]) => params.text);

let windowListeners;

beforeEach(() => {
  window.history.replaceState({}, "", `/watch?v=${VIDEO_ID}`);
  mockUi = null;
  mockLists = [];
  mockProvisionalBuilds = [];
  mockReadSubtitlePos = () => Promise.resolve(null);
  mockSavedSubtitlePos = [];
  mockCaptionTracksError = null;
  mockCaptionTracksResult = undefined;
  mockApiTranslate = jest.fn(() => createDeferred().promise);
  mockApiSubtitle = jest.fn(() => Promise.resolve([]));
  mockApiSummarizeContext = jest.fn(() => Promise.resolve(""));

  // provider 註冊在 window 上的監聽不會自己移除，記下來在測試結束時拆掉，
  // 否則前一個測試的 provider 也會處理後面測試的字幕訊息
  windowListeners = [];
  const addEventListener = window.addEventListener.bind(window);
  jest
    .spyOn(window, "addEventListener")
    .mockImplementation((type, listener, options) => {
      windowListeners.push([type, listener, options]);
      addEventListener(type, listener, options);
    });
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.spyOn(console, "debug").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  windowListeners.forEach(([type, listener, options]) =>
    window.removeEventListener(type, listener, options)
  );
  document.body.innerHTML = "";
});

// 使用者按 YouTube 的字幕按鈕
function setCc(on) {
  document
    .querySelector("button.ytp-subtitles-button")
    .setAttribute("aria-pressed", String(on));
}

// 站內換頁：網址先換，YouTube 再送出 yt-navigate-finish
function navigateTo(path) {
  window.history.replaceState({}, "", path);
  window.dispatchEvent(new Event("yt-navigate-finish"));
}

// 滑鼠停在縮圖上時，YouTube 的預覽播放器不管 CC 有沒有開都會要字幕；點進影片後那一份會再送過來。
// 使用者沒開字幕，Cocogo 就不該處理，更不該把字幕送去 AI 斷句、產生上下文
describe("captions that arrive while YouTube's CC is off", () => {
  const AI_SETTING = { segSlug: "openai", aiContextSlug: "openai" };
  const notices = (ui) => ui.notifications.map((item) => item.message);

  test("are left alone: no AI request, no notice, no captions", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const { ui } = await startProvider(AI_SETTING);

    postTimedText();
    await flush();

    expect(mockApiSubtitle).not.toHaveBeenCalled();
    expect(mockApiSummarizeContext).not.toHaveBeenCalled();
    expect(mockApiTranslate).not.toHaveBeenCalled();
    expect(ui.notifications).toEqual([]);
    expect(getCaptionLines()).toEqual([]);
  });

  test("are shown once CC is turned on, without asking YouTube again", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const { ui } = await startProvider();
    postTimedText();
    await flush();

    setCc(true);
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    // 字幕已經在手上，不該先說「等待字幕中」
    expect(notices(ui)).toEqual([
      i18n("starting_to_process_subtitle"),
      i18n("subtitle_load_succeed"),
    ]);
  });

  test("are only kept for the video being watched, not for a preview of another one", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    await startProvider();
    postTimedText();
    postTimedText([[0, 2000, "Preview of another video."]], "xyz789");
    await flush();

    setCc(true);
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
  });

  test("are dropped when moving to another video", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const { ui } = await startProvider();
    postTimedText();
    await flush();

    navigateTo("/watch?v=xyz789");
    setCc(true);
    await flush();

    expect(getCaptionLines()).toEqual([]);
    expect(notices(ui)).toEqual([i18n("waitting_for_subtitle")]);
  });

  test("are still noticed after YouTube replaced its CC button", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    await startProvider();
    const oldButton = document.querySelector("button.ytp-subtitles-button");
    oldButton.replaceWith(oldButton.cloneNode());

    postTimedText();
    await flush();
    expect(getCaptionLines()).toEqual([]);
    setCc(true);
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
  });

  test("do not disturb captions that were already processed before CC was turned off", async () => {
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider();
    postTimedText();
    await flush();
    setCc(false);
    await flush();

    postTimedText();
    await flush();
    expect(getCaptionLines()).toEqual([]);
    setCc(true);
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    expect(
      notices(ui).filter((m) => m === i18n("starting_to_process_subtitle"))
    ).toHaveLength(1);
  });

  // 內容分析還在跑的時候改 AI 選項，原本那一輪就作廢了。「處理中」的記號沒有跟著清掉的話，
  // 之後打開 CC 會以為還在處理，雙語字幕不出來
  test.each(["aiContextSlug", "segSlug"])(
    "come back after quick CC switches when %s was changed while the video was being analysed",
    async (name) => {
      const analysis = createDeferred();
      mockApiSummarizeContext = jest.fn(() => analysis.promise);
      // 內容分析至少要 200 個字的逐字稿才會啟動
      const lines = [
        [0, 2000, "Hello world."],
        [2000, 2000, `${"word ".repeat(60)}end.`],
      ];
      setupPlayerDom({ withCcButton: true });
      const { updateSetting } = await startProvider(AI_SETTING);
      postTimedText(lines);
      await flush();
      expect(mockApiSummarizeContext).toHaveBeenCalledTimes(1);

      updateSetting(name, "-");
      analysis.resolve("summary");
      await flush();
      setCc(false);
      await flush();
      // 打開 CC，播放器去要字幕；還沒回來就又關掉，所以回來時 CC 是關著的
      setCc(true);
      setCc(false);
      await flush();
      postTimedText(lines);
      await flush();
      setCc(true);
      await flush();

      expect(getCaptionLines()[0]).toBe("Hello world.");
    }
  );
});

// 選單最下面那一行拿到的狀況。以前不管為什麼沒有雙語字幕，選單都寫「等待字幕中 [0%]」
describe("字幕選單知道現在有沒有雙語字幕、為什麼沒有", () => {
  const status = (ui) => ui.getMenuProps().captionStatus;
  const getCcButton = () =>
    document.querySelector("button.ytp-subtitles-button");

  // 影片沒有字幕時 YouTube 把 CC 的圖示畫淡，按鈕本身和 CC 關著時一樣（2026-12 在真的 YouTube 上看到的）
  function dimCcIcon(dimmed) {
    getCcButton().innerHTML = dimmed
      ? '<div class="ytp-subtitles-button-icon"><svg fill-opacity="0.3"></svg></div>'
      : '<div class="ytp-subtitles-button-icon" fill-opacity="1"><svg></svg></div>';
  }

  // 按 YouTube 的 CC 按鈕會打開或關掉字幕；回傳按了幾次的記錄
  function makeCcClickable() {
    const clicks = jest.fn(() =>
      setCc(getCcButton().getAttribute("aria-pressed") !== "true")
    );
    getCcButton().addEventListener("click", clicks);
    return clicks;
  }

  const postResponse = (response, lang = "en") =>
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: MSG_XHR_DATA_YOUTUBE,
          url: `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=${lang}&fmt=json3`,
          response,
        },
        source: window,
      })
    );

  test("CC 關著：說 CC 沒開，不會自己打開；使用者按了才去按 YouTube 的 CC 按鈕，字幕就出來", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const { ui } = await startProvider();
    const clicks = makeCcClickable();
    postTimedText();
    await flush();
    expect(status(ui)).toEqual({ kind: "cc_off" });
    expect(ui.getMenuProps().uiLang).toBe("zh_TW"); // 說明用哪一種語言寫的，換行要看它
    expect(clicks).not.toHaveBeenCalled();
    const menuUpdates = ui.menuUpdates;

    ui.getMenuProps().onTurnOnCc();
    await flush();

    expect(clicks).toHaveBeenCalledTimes(1);
    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    expect(status(ui)).toEqual({ kind: "ready" });
    expect(ui.menuUpdates).toBeGreaterThan(menuUpdates);
  });

  test("連按兩下「按這裡打開」不會又把 CC 關掉", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const { ui } = await startProvider();
    const clicks = makeCcClickable();
    const { onTurnOnCc } = ui.getMenuProps();

    onTurnOnCc();
    onTurnOnCc();

    expect(clicks).toHaveBeenCalledTimes(1);
    expect(getCcButton().getAttribute("aria-pressed")).toBe("true");
  });

  test("YouTube 換過 CC 按鈕之後，從選單打開一樣會出現字幕", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const { ui } = await startProvider();
    postTimedText();
    await flush();
    getCcButton().replaceWith(getCcButton().cloneNode());
    makeCcClickable();

    ui.getMenuProps().onTurnOnCc();
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
  });

  test("使用者自己開關 CC 時，選單跟著換說法", async () => {
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider();
    expect(status(ui)).toEqual({ kind: "waiting" });
    postTimedText();
    await flush();
    expect(status(ui)).toEqual({ kind: "ready" });

    const menuUpdates = ui.menuUpdates;
    setCc(false);
    await flush();
    expect(status(ui)).toEqual({ kind: "cc_off" });
    expect(ui.menuUpdates).toBeGreaterThan(menuUpdates);

    setCc(true);
    await flush();
    expect(status(ui)).toEqual({ kind: "ready" });
  });

  test("影片沒有字幕：說沒有字幕，不叫人去打開 CC；換到有字幕的影片就改說 CC 沒開", async () => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const clicks = makeCcClickable();
    dimCcIcon(true);
    const { ui } = await startProvider();

    expect(status(ui)).toEqual({ kind: "no_captions" });
    ui.getMenuProps().onTurnOnCc();
    expect(clicks).not.toHaveBeenCalled();

    dimCcIcon(false);
    expect(status(ui)).toEqual({ kind: "cc_off" });
  });

  // 看不出來的時候寧可說「等待字幕中」，也不要說錯
  test.each([
    ["找不到 CC 按鈕", () => getCcButton().remove()],
    ["CC 按鈕藏起來", () => (getCcButton().style.display = "none")],
    ["CC 按鈕停用", () => (getCcButton().disabled = true)],
    [
      "CC 按鈕標成停用",
      () => getCcButton().setAttribute("aria-disabled", "true"),
    ],
    [
      "CC 按鈕沒有寫開著還是關著",
      () => getCcButton().removeAttribute("aria-pressed"),
    ],
    [
      // 播廣告時按鈕是廣告的狀態：圖示一律變淡、沒有按下去
      "正在播廣告",
      () => {
        dimCcIcon(true);
        document
          .querySelector(".html5-video-player")
          .classList.add("ad-showing");
      },
    ],
  ])("%s時維持「等待字幕中」", async (_, change) => {
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const { ui } = await startProvider();

    change();

    expect(status(ui)).toEqual({ kind: "waiting" });
  });

  test("處理中：從收到字幕開始，到 AI 斷句完成為止", async () => {
    const segmented = createDeferred();
    mockApiSubtitle = jest.fn(() => segmented.promise);
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider({
      segSlug: "openai",
      chunkLength: 2000,
    });

    postTimedText();
    await flush();
    expect(status(ui)).toEqual({ kind: "processing" });

    segmented.resolve([
      {
        start: 0,
        end: 4000,
        text: "Hello world. Second line.",
        translation: "",
      },
    ]);
    await flush();
    expect(status(ui)).toEqual({ kind: "ready" });
  });

  test("影片內容分析還沒好也算處理中；換掉 AI 設定重新處理時也是", async () => {
    const analysis = createDeferred();
    mockApiSummarizeContext = jest.fn(() => analysis.promise);
    setupPlayerDom({ withCcButton: true });
    const { ui, updateSetting } = await startProvider({
      aiContextSlug: "openai",
    });

    postTimedText([
      [0, 2000, "Hello world."],
      [2000, 2000, `${"word ".repeat(60)}end.`],
    ]);
    await flush();
    expect(mockApiSummarizeContext).toHaveBeenCalledTimes(1);
    expect(status(ui)).toEqual({ kind: "processing" });

    analysis.resolve("summary");
    await flush();
    expect(status(ui)).toEqual({ kind: "ready" });

    const segmented = createDeferred();
    mockApiSubtitle = jest.fn(() => segmented.promise);
    updateSetting("segSlug", "openai");
    await flush();
    expect(status(ui)).toEqual({ kind: "processing" });
  });

  // 關掉「字幕載入通知」的人只剩選單看得到原因
  test.each([true, false])(
    "字幕已經是目標語言：說出是哪一種語言（載入通知開著：%s）",
    async (showLoadNotification) => {
      setupPlayerDom({ withCcButton: true });
      const { ui } = await startProvider({
        toLang: "en",
        showLoadNotification,
      });
      const menuUpdates = ui.menuUpdates;

      postTimedText();
      await flush();

      expect(status(ui)).toEqual({
        kind: "same_lang",
        lang: "英文",
        hasOtherLang: false,
      });
      expect(ui.menuUpdates).toBeGreaterThan(menuUpdates);
    }
  );

  // 影片本來就講中文、只有中文字幕時，以前也叫人「改選原文」：原文就是現在選的
  test.each([
    ["只有同一種語言的幾軌", [{ languageCode: "en-GB" }], false],
    [
      "另外一軌是聊天室",
      [{ languageCode: "ja", name: { simpleText: "Live chat" } }],
      false,
    ],
    ["還有日文字幕", [{ languageCode: "ja" }], true],
  ])("字幕已經是目標語言，%s", async (_, others, hasOtherLang) => {
    mockCaptionTracksResult = {
      captionTracks: [
        {
          languageCode: "en",
          baseUrl: "https://www.youtube.com/api/timedtext?v=abc123&lang=en",
        },
        ...others,
      ],
    };
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider({ toLang: "en" });

    postTimedText();
    await flush();

    expect(status(ui)).toMatchObject({ kind: "same_lang", hasOtherLang });
  });

  // 播放器上的通知停 8 秒就收掉、整部影片只說一次：錯過的人以前打開選單，看到的是「字幕已就緒」
  describe("金鑰、額度這類錯誤，字幕翻譯停了", () => {
    const reason = [
      i18n("page_error_hint_auth"),
      "已停止翻譯這部影片的字幕。問題解決後請重新整理頁面。",
    ];
    const startAndFail = async () => {
      mockApiTranslate = jest.fn(() =>
        Promise.reject(
          httpError(401, { error: { message: `Incorrect key ${API_KEY}` } })
        )
      );
      setupPlayerDom({ withCcButton: true });
      const provider = await startProvider();
      postTimedText();
      await flush();
      return provider;
    };

    test("選單上也寫著原因，看不到金鑰", async () => {
      const { ui } = await startAndFail();

      expect(status(ui)).toEqual({ kind: "stopped", lines: reason });
      expect(ui.menuUpdates).toBeGreaterThan(0);
    });

    test("沒有提示可以給的時候，寫的是標題", async () => {
      mockApiTranslate = jest.fn(() =>
        Promise.reject(
          Object.assign(new Error('"OpenAI" has no API key'), {
            name: "MissingApiKeyError",
            apiName: "OpenAI",
            canFallback: true,
          })
        )
      );
      setupPlayerDom({ withCcButton: true });
      const { ui } = await startProvider();

      postTimedText();
      await flush();

      expect(status(ui).lines).toEqual([
        i18n("page_error_missing_key").replace("{name}", "OpenAI"),
        reason[1],
      ]);
    });

    test("只是這一句失敗、還會再翻：不說停了", async () => {
      mockApiTranslate = jest.fn(() => Promise.reject(httpError(503)));
      setupPlayerDom({ withCcButton: true });
      const { ui } = await startProvider();

      postTimedText();
      await flush();

      expect(errorNotices(ui)).toHaveLength(1);
      expect(status(ui)).toEqual({ kind: "ready" });
    });

    test("關掉再打開 CC 會重新試：這次翻得出來，原因就不見了", async () => {
      const { ui } = await startAndFail();
      mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));

      setCc(false);
      await flush();
      setCc(true);
      await flush();

      expect(getCaptionLines()).toEqual(["Hello world.", "譯文"]);
      expect(status(ui)).toEqual({ kind: "ready" });
    });

    test("關掉再打開 CC 又失敗：通知不再跳，選單上還是寫著原因", async () => {
      const { ui } = await startAndFail();

      setCc(false);
      await flush();
      setCc(true);
      await flush();

      expect(errorNotices(ui)).toHaveLength(1);
      expect(status(ui)).toEqual({ kind: "stopped", lines: reason });
    });

    test("換影片就不說了", async () => {
      const { ui } = await startAndFail();

      navigateTo("/watch?v=xyz789");

      expect(status(ui)).toEqual({ kind: "waiting" });
    });
  });

  test.each([
    ["not json", "subtitle_load_failed_no_data", true],
    ["not json", "subtitle_load_failed_no_data", false],
    ['{"events":[]}', "subtitle_load_failed_empty", true],
    ['{"events":[]}', "subtitle_load_failed_empty", false],
  ])(
    "載入失敗：記下原因（回應是 %s、原因是 %s、載入通知開著：%s）",
    async (response, reasonKey, showLoadNotification) => {
      setupPlayerDom({ withCcButton: true });
      const { ui } = await startProvider({ showLoadNotification });
      const menuUpdates = ui.menuUpdates;

      postResponse(response);
      await flush();

      expect(status(ui)).toEqual({ kind: "failed", reasonKey });
      expect(ui.menuUpdates).toBeGreaterThan(menuUpdates);
    }
  );

  test("讀字幕軌清單時出錯也說載入失敗", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockCaptionTracksError = new Error("network down");
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider();

    postTimedText();
    await flush();

    expect(status(ui)).toEqual({ kind: "failed" });
  });

  test("字幕處理好了、接上播放器時出錯，一樣說載入失敗", async () => {
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider();
    ui.hideYtCaption = () => {
      throw new Error("player changed");
    };

    postTimedText();
    await flush();

    expect(status(ui)).toEqual({ kind: "failed" });
  });

  test("之後收到能用的字幕，舊的原因就不見了", async () => {
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider();
    postResponse('{"events":[]}');
    await flush();
    expect(status(ui).kind).toBe("failed");

    postTimedText();
    await flush();

    expect(status(ui)).toEqual({ kind: "ready" });
  });

  test("換影片時清掉上一部的原因，上一部晚回來的結果也不會寫到新影片上", async () => {
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider({ toLang: "en" });
    postTimedText();
    await flush();
    expect(status(ui).kind).toBe("same_lang");

    navigateTo("/watch?v=xyz789");
    expect(status(ui)).toEqual({ kind: "waiting" });

    // 第二部的字幕還在處理時又換到第三部
    const tracks = createDeferred();
    mockCaptionTracksResult = tracks.promise;
    postTimedText(LINES, "xyz789");
    await flush();
    expect(status(ui)).toEqual({ kind: "processing" });
    navigateTo("/watch?v=third");
    tracks.reject(new Error("late"));
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await flush();

    expect(status(ui)).toEqual({ kind: "waiting" });
  });
});

// 廣告播完時 Cocogo 會再把 YouTube 自己的字幕藏起來，免得和雙語字幕疊在一起
describe("YouTube's own captions after an ad", () => {
  async function startWithAds(setting) {
    setupPlayerDom({ withCcButton: true });
    const ads = document.createElement("div");
    ads.className = "video-ads";
    document.querySelector(".html5-video-player").append(ads);
    const provider = await startProvider(setting);
    postTimedText();
    await flush();
    return provider;
  }

  async function playAd() {
    const layout = document.createElement("div");
    layout.className = "ytp-ad-player-overlay-layout";
    document.querySelector(".video-ads").append(layout);
    await flush();
    layout.remove();
    await flush();
  }

  test("are hidden again while Cocogo shows its own", async () => {
    const { ui } = await startWithAds();
    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    ui.ytCaptionHidden = false; // YouTube 播廣告時重建了字幕，位置回到原處

    await playAd();

    expect(ui.ytCaptionHidden).toBe(true);
  });

  test("stay on screen when Cocogo has none to show (the video is already in the target language)", async () => {
    const { ui } = await startWithAds({ toLang: "en" });
    expect(getCaptionLines()).toEqual([]);

    await playAd();

    expect(ui.ytCaptionHidden).toBe(false);
  });
});

// 滑鼠停在字幕上時影片會暫停，方便查單字。換影片時字幕框直接拿掉、等不到滑鼠離開，
// 以前新影片就停在開頭不播
describe("moving on while the mouse rests on the captions", () => {
  async function hoverCaptions() {
    const video = setupPlayerDom();
    let paused = false;
    Object.defineProperty(video, "paused", {
      get: () => paused,
      configurable: true,
    });
    video.pause = jest.fn(() => {
      paused = true;
    });
    video.play = jest.fn(() => {
      paused = false;
      return Promise.resolve();
    });
    await startProvider({
      hoverLookupMode: "on",
      allowThirdPartyLookups: true,
    });
    postTimedText();
    await flush();
    moveMouseOnto(document.querySelector(".kiss-caption-window"));
    expect(video.paused).toBe(true);
    return video;
  }

  test("to another video plays it", async () => {
    const video = await hoverCaptions();

    navigateTo("/watch?v=xyz789");

    expect(video.play).toHaveBeenCalledTimes(1);
    expect(video.paused).toBe(false);
  });

  // 離開影片頁時播放器還沒清掉，這時播放只會聽到聲音
  test("to a page without a video does not start playing", async () => {
    const video = await hoverCaptions();

    navigateTo("/results?search_query=harbor");

    expect(video.play).not.toHaveBeenCalled();
  });
});

describe("a line that is being translated", () => {
  // AI 斷句先一句一句流回來，整塊完成時同樣的句子會再來一次
  test("stays the same object when the finished AI chunk repeats it, so its translation still shows up", async () => {
    const chunkDone = createDeferred();
    const translation = createDeferred();
    const sentence = { start: 0, end: 2000, text: "Hello world.", _ei: 0 };
    mockApiSubtitle = jest.fn(({ onSubtitleChunk }) => {
      onSubtitleChunk({ subtitles: [{ ...sentence }] });
      return chunkDone.promise;
    });
    mockApiTranslate = jest.fn(() => translation.promise);
    setupPlayerDom();
    await startProvider({ segSlug: "openai" });

    postTimedText([[0, 2000, "Hello world."]]);
    await flush();
    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    expect(mockApiTranslate).toHaveBeenCalledTimes(1);
    const [listed] = mockLists[0].subtitles;

    // 整塊完成：同一個時間軸的句子再來一次
    chunkDone.resolve([{ ...sentence }]);
    await flush();
    expect(mockLists[0].subtitles).toHaveLength(1);
    expect(mockLists[0].subtitles[0]).toBe(listed);

    translation.resolve({ trText: "你好，世界。" });
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "你好，世界。"]);
    expect(listed.translation).toBe("你好，世界。");
    expect(listed.isTranslating).toBe(false);
    expect(mockApiTranslate).toHaveBeenCalledTimes(1);
  });

  test("is translated again after switching 'show original subtitles' on and off", async () => {
    setupPlayerDom();
    const { updateSetting } = await startProvider();
    postTimedText();
    await flush();
    // 前兩句在預翻譯範圍內，已送出、還沒回來
    expect(translatedTexts()).toEqual(["Hello world.", "Second line."]);

    updateSetting("showOrigin", true);
    expect(document.querySelector(".kiss-caption-window")).toBeNull();

    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    updateSetting("showOrigin", false);
    await flush();

    expect(translatedTexts()).toEqual(["Hello world.", "Second line."]);
    expect(getCaptionLines()).toEqual(["Hello world.", "譯文"]);
  });

  test("is translated again after turning YouTube's CC button off and on", async () => {
    setupPlayerDom({ withCcButton: true });
    await startProvider();
    postTimedText();
    await flush();
    expect(translatedTexts()).toEqual(["Hello world.", "Second line."]);
    const ccButton = document.querySelector("button.ytp-subtitles-button");

    ccButton.setAttribute("aria-pressed", "false");
    await flush();
    expect(document.querySelector(".kiss-caption-window")).toBeNull();

    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    ccButton.setAttribute("aria-pressed", "true");
    await flush();

    expect(translatedTexts()).toEqual(["Hello world.", "Second line."]);
    expect(getCaptionLines()).toEqual(["Hello world.", "譯文"]);
  });
});

describe("subtitle list switch", () => {
  test("the list starts visible when the options enable it, and the menu shows that", async () => {
    setupPlayerDom();
    const { formData } = await startProvider();
    postTimedText();
    await flush();

    expect(mockLists).toHaveLength(1);
    expect(mockLists[0].options.hidden).toBe(false);
    expect(mockLists[0].calls).toEqual(["initialize"]);
    expect(formData().listVisible).toBe(true);
  });

  test("the menu switch hides and shows the list without destroying it", async () => {
    setupPlayerDom();
    const { formData, updateSetting, ui } = await startProvider();
    postTimedText();
    await flush();
    const menuUpdates = ui.menuUpdates;

    updateSetting("listVisible", false);
    expect(mockLists[0].calls).toEqual(["initialize", "hide"]);
    expect(formData().listVisible).toBe(false);
    expect(ui.menuUpdates).toBeGreaterThan(menuUpdates);

    updateSetting("listVisible", true);
    expect(mockLists[0].calls).toEqual(["initialize", "hide", "show"]);
    expect(formData().listVisible).toBe(true);
    expect(mockLists).toHaveLength(1);
  });

  test("closing the list with its × button turns the menu switch off", async () => {
    setupPlayerDom();
    const { formData, updateSetting, ui } = await startProvider();
    postTimedText();
    await flush();
    const menuUpdates = ui.menuUpdates;

    // 清單自己已經收起來，再通知 provider
    mockLists[0].hide();
    mockLists[0].options.onClose();

    expect(formData().listVisible).toBe(false);
    expect(ui.menuUpdates).toBeGreaterThan(menuUpdates);

    updateSetting("listVisible", true);
    expect(mockLists[0].calls).toEqual(["initialize", "hide", "show"]);
  });

  test("a closed list stays closed when the subtitles restart or the video changes", async () => {
    setupPlayerDom();
    const { formData, updateSetting } = await startProvider();
    postTimedText();
    await flush();
    mockLists[0].options.onClose();

    // 切換「顯示原字幕」會銷毀管理器與清單，再建新的
    updateSetting("showOrigin", true);
    updateSetting("showOrigin", false);

    expect(mockLists).toHaveLength(2);
    expect(mockLists[0].calls).toContain("destroy");
    expect(mockLists[1].options.hidden).toBe(true);

    // 站內換頁（換影片）後也一樣
    window.dispatchEvent(new Event("yt-navigate-finish"));
    postTimedText();
    await flush();

    expect(mockLists).toHaveLength(3);
    expect(mockLists[2].options.hidden).toBe(true);
    expect(formData().listVisible).toBe(false);
  });

  test("with the list disabled in the options, the switch creates it on demand", async () => {
    const translation = createDeferred();
    mockApiTranslate = jest.fn(() => translation.promise);
    setupPlayerDom();
    const { formData, updateSetting } = await startProvider({
      showList: "off",
    });
    postTimedText([[0, 2000, "Hello world."]]);
    await flush();
    expect(mockLists).toHaveLength(0);
    expect(formData().listVisible).toBe(false);

    updateSetting("listVisible", true);

    expect(mockLists).toHaveLength(1);
    expect(mockLists[0].options.hidden).toBe(false);
    expect(mockLists[0].subtitles.map((sub) => sub.text)).toEqual([
      "Hello world.",
    ]);
    expect(formData().listVisible).toBe(true);

    // 後來才建立的清單也收得到譯文更新
    translation.resolve({ trText: "你好，世界。" });
    await flush();
    expect(mockLists[0].updates).toContainEqual(
      expect.objectContaining({ start: 0, translation: "你好，世界。" })
    );
  });

  test("switching it on before any subtitles exist takes effect once they start", async () => {
    setupPlayerDom();
    const { updateSetting } = await startProvider({ showList: "off" });

    updateSetting("listVisible", true);
    expect(mockLists).toHaveLength(0);

    postTimedText();
    await flush();

    expect(mockLists).toHaveLength(1);
    expect(mockLists[0].options.hidden).toBe(false);
  });

  test("the switch is not stored as a subtitle setting", async () => {
    setupPlayerDom();
    const { updateSetting, formData } = await startProvider();

    updateSetting("listVisible", false);
    updateSetting("listVisible", false);

    expect(formData().listVisible).toBe(false);
    expect(formData()).not.toHaveProperty("showList");
  });
});

describe("failure notices on the player", () => {
  test("a wrong key is explained once, in plain language, without leaking the key", async () => {
    const error = httpError(401, {
      error: {
        message: `Incorrect API key provided: ${API_KEY}. See https://example.com/keys?token=abc`,
      },
    });
    mockApiTranslate = jest.fn(() => Promise.reject(error));
    setupPlayerDom();
    const { ui } = await startProvider();

    postTimedText();
    await flush();

    // 兩句都失敗，只說一次
    expect(mockApiTranslate).toHaveBeenCalledTimes(2);
    const notices = errorNotices(ui);
    expect(notices).toHaveLength(1);
    expect(notices[0].duration).toBe(8000);
    // 標題、一句提示，最後說明字幕翻譯已經停了、之後要怎麼恢復
    expect(notices[0].message).toBe(
      [
        i18n("page_error_http").replace("{status}", "401"),
        i18n("page_error_hint_auth"),
        "已停止翻譯這部影片的字幕。問題解決後請重新整理頁面。",
      ].join("\n")
    );
    // 前兩行就是共用的錯誤說明的前兩行
    expect(notices[0].message.split("\n").slice(0, 2)).toEqual(
      formatPageErrorText(error, { i18n, secrets: [API_KEY] })
        .split("\n")
        .slice(0, 2)
    );
    expect(notices[0].message).not.toContain(API_KEY);
    expect(notices[0].message).not.toContain("example.com");
    expect(getCaptionLines()).toEqual(["Hello world.", "（這一句翻譯失敗）"]);
  });

  test("one dead key out of two does not stop the rest of the video", async () => {
    // 兩把金鑰輪流用，第一個請求輪到壞的那一把
    let calls = 0;
    mockApiTranslate = jest.fn(({ text }) => {
      calls += 1;
      return calls === 1
        ? Promise.reject(httpError(401))
        : Promise.resolve({ trText: `譯:${text}` });
    });
    const video = setupPlayerDom();
    const twoKeys = { ...openai, key: `${API_KEY},sk-test-OTHER-654321` };
    const { ui } = await startProvider({
      apiSetting: twoKeys,
      transApis: [twoKeys],
    });

    postTimedText();
    await flush();
    expect(getCaptionLines()).toEqual(["Hello world.", "（這一句翻譯失敗）"]);

    // 原因照樣說明，但不說「已停止」，兩把金鑰都看不到
    const notices = errorNotices(ui);
    expect(notices).toHaveLength(1);
    expect(notices[0].message).toBe(
      `${i18n("page_error_http").replace("{status}", "401")}\n${i18n(
        "page_error_hint_auth"
      )}`
    );
    expect(notices[0].message).not.toContain("sk-test");

    // 拖到後面（停下來一會兒就會觸發預翻譯）：還沒送過的句子照常送出並翻好
    video.currentTime = 100.5;
    video.dispatchEvent(new Event("seeked"));
    await waitForSeekSettle();
    expect(getCaptionLines()).toEqual([
      "Far away line here.",
      "譯:Far away line here.",
    ]);
  });

  test("a provider message shown for lack of a hint has the key and URLs removed", async () => {
    mockApiTranslate = jest.fn(() =>
      Promise.reject(
        httpError(400, {
          error: {
            message: `Bad request for ${API_KEY} at https://example.com/v1?x=1`,
          },
        })
      )
    );
    setupPlayerDom();
    const { ui } = await startProvider();

    postTimedText();
    await flush();

    const [notice] = errorNotices(ui);
    expect(notice.message).toContain("HTTP 400");
    expect(notice.message).toContain("[REDACTED]");
    expect(notice.message).not.toContain(API_KEY);
    expect(notice.message).not.toContain("x=1");
  });

  test("a missing key is explained once per video, also after the subtitles restart", async () => {
    setupPlayerDom();
    mockApiTranslate = jest.fn(() =>
      Promise.reject(
        Object.assign(new Error('"OpenAI" has no API key'), {
          name: "MissingApiKeyError",
          apiName: "OpenAI",
          canFallback: true,
        })
      )
    );
    const { ui, updateSetting } = await startProvider();

    postTimedText();
    await flush();

    expect(errorNotices(ui).map((item) => item.message)).toEqual([
      `${i18n("page_error_missing_key").replace("{name}", "OpenAI")}\n${i18n(
        "subtitle_translate_stopped"
      )}`,
    ]);

    // 新的管理器會再失敗一次，但同一部影片不再重複通知
    updateSetting("showOrigin", true);
    updateSetting("showOrigin", false);
    await flush();
    expect(mockApiTranslate.mock.calls.length).toBeGreaterThan(2);
    expect(errorNotices(ui)).toHaveLength(1);

    // 換了影片就再說一次
    window.dispatchEvent(new Event("yt-navigate-finish"));
    postTimedText();
    await flush();
    expect(errorNotices(ui)).toHaveLength(2);
  });

  test("a temporary failure is explained at most once a minute", async () => {
    let now = 1700000000000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    mockApiTranslate = jest.fn(() => Promise.reject(httpError(503)));
    const video = setupPlayerDom();
    const { ui } = await startProvider();

    postTimedText();
    await flush();
    expect(mockApiTranslate).toHaveBeenCalledTimes(2);
    expect(errorNotices(ui)).toHaveLength(1);
    expect(errorNotices(ui)[0].message).toBe(
      `${i18n("page_error_http").replace("{status}", "503")}\n${i18n(
        "page_error_hint_server"
      )}`
    );

    // 30 秒後重試又失敗：離上次通知不到一分鐘，不再跳
    now += 31000;
    seek(video, 0.5);
    await flush();
    expect(mockApiTranslate).toHaveBeenCalledTimes(4);
    expect(errorNotices(ui)).toHaveLength(1);
  });

  test("the same temporary failure is explained again after a minute", async () => {
    let now = 1700000000000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    mockApiTranslate = jest.fn(() => Promise.reject(httpError(503)));
    const video = setupPlayerDom();
    const { ui } = await startProvider();

    postTimedText();
    await flush();
    expect(errorNotices(ui)).toHaveLength(1);

    now += 61000;
    seek(video, 0.5);
    await flush();
    expect(errorNotices(ui)).toHaveLength(2);
  });

  test("a failed AI segmentation says so, gives the reason, and still shows built-in subtitles", async () => {
    mockApiSubtitle = jest.fn(() => Promise.reject(httpError(401)));
    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    setupPlayerDom();
    const { ui } = await startProvider({ segSlug: "openai" });

    postTimedText();
    await flush();

    expect(errorNotices(ui).map((item) => item.message)).toEqual([
      `${i18n("subtitle_ai_segment_failed")}\n${i18n("page_error_hint_auth")}`,
    ]);
    expect(errorNotices(ui)[0].message).toContain(
      "AI 斷句失敗，這一段改用內建斷句。"
    );
    expect(getCaptionLines()).toEqual(["Hello world.", "譯文"]);
  });

  test("a segmentation service without a key is named in the notice", async () => {
    mockApiSubtitle = jest.fn(() =>
      Promise.reject(
        Object.assign(new Error('"OpenAI" has no API key'), {
          name: "MissingApiKeyError",
          apiName: "OpenAI",
          canFallback: false,
        })
      )
    );
    setupPlayerDom();
    const { ui } = await startProvider({ segSlug: "openai" });

    postTimedText();
    await flush();

    expect(errorNotices(ui).map((item) => item.message)).toEqual([
      `${i18n("subtitle_ai_segment_failed")}\n${i18n(
        "page_error_missing_key_only"
      ).replace("{name}", "OpenAI")}`,
    ]);
  });

  test("a segmentation failure with nothing useful to add shows only the first line", async () => {
    mockApiSubtitle = jest.fn(() => Promise.reject(new Error("")));
    setupPlayerDom();
    const { ui } = await startProvider({ segSlug: "openai" });

    postTimedText();
    await flush();

    expect(errorNotices(ui).map((item) => item.message)).toEqual([
      i18n("subtitle_ai_segment_failed"),
    ]);
  });

  test("a failed video-context analysis is reported and the subtitles still load", async () => {
    mockApiSummarizeContext = jest.fn(() => Promise.reject(httpError(402)));
    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    setupPlayerDom();
    const { ui } = await startProvider({ aiContextSlug: "openai" });

    // 內容分析至少要 200 個字的逐字稿才會啟動
    postTimedText([
      [0, 2000, "Hello world."],
      [2000, 2000, `${"word ".repeat(60)}end.`],
    ]);
    await flush();

    expect(mockApiSummarizeContext).toHaveBeenCalledTimes(1);
    expect(errorNotices(ui).map((item) => item.message)).toEqual([
      `${i18n("subtitle_ai_context_failed")}\n${i18n(
        "page_error_hint_billing"
      )}`,
    ]);
    expect(getCaptionLines()).toEqual(["Hello world.", "譯文"]);
  });

  test("switching to another segmentation service that also fails is explained again", async () => {
    mockApiSubtitle = jest.fn(() => Promise.reject(httpError(401)));
    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    setupPlayerDom();
    const other = { ...openai, apiSlug: "other", apiName: "Other" };
    const { ui, updateSetting } = await startProvider({
      segSlug: "openai",
      transApis: [openai, other],
    });

    postTimedText();
    await flush();
    expect(errorNotices(ui)).toHaveLength(1);

    updateSetting("segSlug", "other");
    await flush();

    expect(mockApiSubtitle).toHaveBeenCalledTimes(2);
    expect(errorNotices(ui).map((item) => item.message)).toEqual(
      Array(2).fill(
        `${i18n("subtitle_ai_segment_failed")}\n${i18n("page_error_hint_auth")}`
      )
    );
  });

  test("switching to another context service that also fails is explained again", async () => {
    mockApiSummarizeContext = jest.fn(() => Promise.reject(httpError(402)));
    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    setupPlayerDom();
    const other = { ...openai, apiSlug: "other", apiName: "Other" };
    const { ui, updateSetting } = await startProvider({
      aiContextSlug: "openai",
      transApis: [openai, other],
    });

    postTimedText([
      [0, 2000, "Hello world."],
      [2000, 2000, `${"word ".repeat(60)}end.`],
    ]);
    await flush();
    expect(errorNotices(ui)).toHaveLength(1);

    updateSetting("aiContextSlug", "other");
    await flush();

    expect(mockApiSummarizeContext).toHaveBeenCalledTimes(2);
    expect(errorNotices(ui).map((item) => item.message)).toEqual(
      Array(2).fill(
        `${i18n("subtitle_ai_context_failed")}\n${i18n(
          "page_error_hint_billing"
        )}`
      )
    );
  });

  test("nothing is reported when everything works", async () => {
    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    setupPlayerDom();
    const { ui } = await startProvider();

    postTimedText();
    await flush();

    expect(errorNotices(ui)).toEqual([]);
    expect(getCaptionLines()).toEqual(["Hello world.", "譯文"]);
  });
});

// 「雙語字幕載入失敗」原本只停 2 秒，常常還沒看到就不見了
describe("the 'subtitles failed to load' notice", () => {
  const loadFailedNotices = (ui) =>
    ui.notifications.filter(
      (item) => item.message === i18n("subtitle_load_failed")
    );

  test("stays for six seconds when the caption tracks cannot be read", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockCaptionTracksError = new Error("network down");
    setupPlayerDom();
    const { ui } = await startProvider();

    postTimedText();
    await flush();

    expect(loadFailedNotices(ui)).toHaveLength(1);
    expect(loadFailedNotices(ui)[0].duration).toBe(6000);
  });

  test("stays for six seconds when starting the captions fails", async () => {
    setupPlayerDom();
    const { ui } = await startProvider();
    // 字幕都處理好了，最後接上播放器時出錯
    ui.hideYtCaption = () => {
      throw new Error("player changed");
    };

    postTimedText();
    await flush();

    expect(loadFailedNotices(ui)).toHaveLength(1);
    expect(loadFailedNotices(ui)[0].duration).toBe(6000);
  });

  test("the player button gets the wording for its screen-reader name", async () => {
    setupPlayerDom();
    const { ui } = await startProvider();

    expect(ui.i18n("subtitle_menu_button")).toBe(i18n("subtitle_menu_button"));
    expect(i18n("subtitle_menu_button")).toBe("字幕設定");
  });
});

// 以前讀不到字幕軌清單、字幕是空的或拿不到時，只閃過「開始處理字幕資料...」就沒有下文。
// 現在能用手上的字幕就直接用；真的不行時在播放器上說「載入失敗」並接一句原因
describe("when the watch page's track list or the subtitle data is missing", () => {
  const TIMEDTEXT = `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}`;
  const eventsJson = (lines = LINES) =>
    JSON.stringify({
      events: lines.map(([tStartMs, dDurationMs, utf8]) => ({
        tStartMs,
        dDurationMs,
        segs: [{ utf8 }],
      })),
    });
  const noDataNotice = [
    i18n("subtitle_load_failed"),
    i18n("subtitle_load_failed_no_data"),
  ].join("\n");
  const emptyNotice = [
    i18n("subtitle_load_failed"),
    i18n("subtitle_load_failed_empty"),
  ].join("\n");

  const postRaw = (query, response) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: MSG_XHR_DATA_YOUTUBE,
          url: `${TIMEDTEXT}&${query}`,
          response,
        },
        source: window,
      })
    );

  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn(() => Promise.resolve({ ok: false, status: 403 }));
  });

  afterEach(() => {
    if (originalFetch) {
      global.fetch = originalFetch;
    } else {
      delete global.fetch;
    }
  });

  test("the wording of the two reasons", () => {
    expect(noDataNotice).toBe("雙語字幕載入失敗！\n無法取得這條字幕的內容。");
    expect(emptyNotice).toBe("雙語字幕載入失敗！\n這條字幕沒有任何文字。");
  });

  test("without the track list, the subtitles already received are used and nothing is fetched", async () => {
    mockCaptionTracksResult = {};
    setupPlayerDom();
    const { ui } = await startProvider();

    postRaw("lang=en&fmt=json3", eventsJson());
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    expect(translatedTexts()).toEqual(["Hello world.", "Second line."]);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(errorNotices(ui)).toEqual([]);
  });

  test("a track without a usable address in the list counts as no list", async () => {
    mockCaptionTracksResult = {
      captionTracks: [{ languageCode: "en" }],
      fullDescription: "",
    };
    setupPlayerDom();
    const { ui } = await startProvider();

    postRaw("lang=en&fmt=json3", eventsJson());
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(ui.notifications.map((item) => item.message)).not.toContain(
      i18n("subtitle_load_failed")
    );
  });

  test("for YouTube's auto-translated captions, the original is asked from the same timedtext address", async () => {
    mockCaptionTracksResult = {};
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => JSON.parse(eventsJson()) })
    );
    setupPlayerDom();
    await startProvider();

    postRaw(
      "lang=en&kind=asr&name=English&tlang=zh-Hant&fmt=json3&pot=TOKEN",
      eventsJson([[0, 2000, "（YouTube 自動翻譯的字）"]])
    );
    await flush();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const fetched = new URL(global.fetch.mock.calls[0][0]);
    expect(fetched.origin + fetched.pathname).toBe(
      "https://www.youtube.com/api/timedtext"
    );
    expect(Object.fromEntries(fetched.searchParams)).toEqual({
      v: VIDEO_ID,
      lang: "en",
      kind: "asr",
      fmt: "json3",
      pot: "TOKEN",
    });
    // 用的是要回來的原文，不是 YouTube 翻好的那一份
    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
  });

  test("if that request fails, the player says so, and the next attempt says it again", async () => {
    mockCaptionTracksResult = {};
    setupPlayerDom();
    const { ui } = await startProvider();
    const query = "lang=en&kind=asr&tlang=zh-Hant&fmt=json3";

    postRaw(query, eventsJson());
    await flush();

    expect(errorNotices(ui)).toEqual([
      { message: noDataNotice, duration: 8000, options: { isError: true } },
    ]);
    expect(document.querySelector(".kiss-caption-window")).toBeNull();

    // 同一條字幕再送來一次（例如使用者重開字幕）：會再試一次，失敗也會再說一次
    postRaw(query, eventsJson());
    await flush();

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(errorNotices(ui)).toHaveLength(2);
  });

  test("data that cannot be read is explained", async () => {
    mockCaptionTracksResult = {};
    setupPlayerDom();
    const { ui } = await startProvider();

    postRaw("lang=en&fmt=srv3", "<timedtext><body></body></timedtext>");
    await flush();

    expect(errorNotices(ui).map((item) => item.message)).toEqual([
      noDataNotice,
    ]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("with the track list, a failed request for the chosen track is explained too", async () => {
    setupPlayerDom();
    const { ui } = await startProvider();

    // 清單只有英文字幕：法文的請求會改抓英文那一條
    postRaw("lang=fr&fmt=json3", eventsJson());
    await flush();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(errorNotices(ui).map((item) => item.message)).toEqual([
      noDataNotice,
    ]);
  });

  test("a track with no lines is explained as empty", async () => {
    setupPlayerDom();
    const { ui } = await startProvider();

    postRaw("lang=en&fmt=json3", '{"events":[]}');
    await flush();

    expect(errorNotices(ui).map((item) => item.message)).toEqual([emptyNotice]);
  });

  test("a track whose lines have no visible text is explained as empty", async () => {
    setupPlayerDom();
    const { ui } = await startProvider();

    postRaw(
      "lang=en&fmt=json3",
      JSON.stringify({
        events: [
          { tStartMs: 0, dDurationMs: 1000 },
          { tStartMs: 1000, dDurationMs: 1000, segs: [{ utf8: "\u200B " }] },
        ],
      })
    );
    await flush();

    expect(errorNotices(ui).map((item) => item.message)).toEqual([emptyNotice]);
    expect(document.querySelector(".kiss-caption-window")).toBeNull();
  });

  test("nothing is shown when the viewer turned off subtitle load notifications", async () => {
    mockCaptionTracksResult = {};
    setupPlayerDom();
    const { ui } = await startProvider({ showLoadNotification: false });

    // 分兩次送：同時送的話，前一則還沒讀完字幕軌清單就被後一則取代，根本走不到通知
    postRaw("lang=en&fmt=json3", "not json");
    await flush();
    postRaw("lang=de&fmt=json3", '{"events":[]}');
    await flush();

    expect(global.fetch).not.toHaveBeenCalled();
    expect(errorNotices(ui)).toEqual([]);
  });

  test("a retry that works takes the failure notice down, so the success notice shows", async () => {
    mockCaptionTracksResult = {};
    setupPlayerDom();
    const { ui } = await startProvider();
    const query = "lang=en&kind=asr&tlang=zh-Hant&fmt=json3";

    postRaw(query, eventsJson());
    await flush();
    expect(errorNotices(ui).map((item) => item.message)).toEqual([
      noDataNotice,
    ]);
    expect(ui.hiddenAt).toEqual([]);
    const shownBeforeRetry = ui.notifications.length;

    // 失敗說明還在畫面上（8 秒內）時，同一條字幕又送來，這次拿得到
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => JSON.parse(eventsJson()) })
    );
    postRaw(query, eventsJson());
    await flush();

    // 先收掉失敗說明，再顯示「開始處理字幕資料...」，最後是「載入成功」
    expect(ui.hiddenAt).toEqual([shownBeforeRetry]);
    const after = ui.notifications
      .slice(shownBeforeRetry)
      .map((item) => item.message);
    expect(after[0]).toBe(i18n("starting_to_process_subtitle"));
    expect(after).toContain(i18n("subtitle_load_succeed"));
    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
  });

  test("once the failure notice has gone by itself, a new load does not hide anything", async () => {
    const realNow = Date.now();
    const now = jest.spyOn(Date, "now").mockReturnValue(realNow);
    setupPlayerDom();
    const { ui } = await startProvider();

    postRaw("lang=en&fmt=json3", '{"events":[]}');
    await flush();
    expect(errorNotices(ui)).toHaveLength(1);

    // 8 秒過了，說明已經自己消失：這時畫面上可能是別的通知，不能亂收
    now.mockReturnValue(realNow + 8001);
    postRaw("lang=de&fmt=json3", '{"events":[]}');
    await flush();

    expect(ui.hiddenAt).toEqual([]);
    expect(errorNotices(ui)).toHaveLength(2);
  });

  test("a failure that comes back after the viewer moved to another video is not shown", async () => {
    mockCaptionTracksResult = {};
    const response = createDeferred();
    global.fetch = jest.fn(() => response.promise);
    setupPlayerDom();
    const { ui } = await startProvider();

    postRaw("lang=en&tlang=zh-Hant&fmt=json3", eventsJson());
    await flush();
    expect(global.fetch).toHaveBeenCalledTimes(1);

    window.history.replaceState({}, "", "/watch?v=other");
    window.dispatchEvent(new Event("yt-navigate-finish"));
    response.resolve({ ok: false, status: 403 });
    await flush();

    expect(errorNotices(ui)).toEqual([]);
  });
});

describe("parts AI segmentation has not reached yet", () => {
  // 第一塊（前兩句）AI 已經斷好，第二塊（100 秒之後）要等播放位置靠近才處理
  const firstChunk = [
    {
      start: 0,
      end: 1500,
      text: "Hello world.",
      translation: "你好，世界。",
      _ei: 0,
    },
    {
      start: 2000,
      end: 4000,
      text: "Second line.",
      translation: "第二句。",
      _ei: 1,
    },
  ];
  const secondChunk = [
    {
      start: 100000,
      end: 104000,
      text: "Far away line here. Another one.",
      translation: "遠方的句子。",
      _ei: 1,
    },
  ];

  async function startWithAiSegmentation(setting = {}) {
    const second = createDeferred();
    mockApiSubtitle = jest
      .fn()
      .mockImplementationOnce(() => Promise.resolve(firstChunk))
      .mockImplementationOnce(() => second.promise);
    const video = setupPlayerDom();
    const provider = await startProvider({ segSlug: "openai", ...setting });
    postTimedText();
    await flush();
    return { video, second, ...provider };
  }

  test("show the built-in original instead of a blank box, and never send it for translation", async () => {
    const { video } = await startWithAiSegmentation();
    expect(getCaptionLines()).toEqual(["Hello world.", "你好，世界。"]);
    expect(mockApiSubtitle).toHaveBeenCalledTimes(1);

    seek(video, 101);

    expect(getPaperDisplay()).toBe("block");
    expect(getCaptionLines()).toEqual(["Far away line here.", "..."]);
    // 第二塊這時才送去 AI 斷句；暫時顯示的原文不進清單、不送翻譯
    expect(mockApiSubtitle).toHaveBeenCalledTimes(2);
    expect(mockLists[0].subtitles.map((sub) => sub.text)).toEqual([
      "Hello world.",
      "Second line.",
    ]);
    expect(mockApiTranslate).not.toHaveBeenCalled();

    seek(video, 103);
    expect(getCaptionLines()).toEqual(["Another one.", "..."]);
  });

  test("the AI result replaces the provisional line when it arrives", async () => {
    const { video, second } = await startWithAiSegmentation();
    seek(video, 101);
    expect(getCaptionLines()).toEqual(["Far away line here.", "..."]);

    second.resolve(secondChunk);
    await flush();

    expect(getCaptionLines()).toEqual([
      "Far away line here. Another one.",
      "遠方的句子。",
    ]);
    seek(video, 103);
    expect(getCaptionLines()).toEqual([
      "Far away line here. Another one.",
      "遠方的句子。",
    ]);
  });

  test("gaps between sentences in a finished part stay empty", async () => {
    const { video } = await startWithAiSegmentation();

    // 1.5～2 秒之間 AI 的句子已經結束，內建斷句的那一句還沒：不能閃出沒翻譯的原文
    seek(video, 1.7);

    expect(getPaperDisplay()).toBe("none");
  });

  test("translation-only mode shows the provisional original too", async () => {
    const { video } = await startWithAiSegmentation({ isBilingual: false });
    expect(getCaptionLines()).toEqual(["你好，世界。"]);

    seek(video, 101);

    expect(getCaptionLines()).toEqual(["Far away line here."]);
  });

  test("the built-in lines are computed once per track, only when needed", async () => {
    const { video } = await startWithAiSegmentation();
    expect(mockProvisionalBuilds).toEqual([]);

    seek(video, 101);
    seek(video, 103);
    seek(video, 50);
    seek(video, 101.5);

    // 整份字幕（4 個片段）只算一次
    expect(mockProvisionalBuilds).toEqual([4]);
  });

  test("a new video starts without the previous video's provisional lines", async () => {
    const { video } = await startWithAiSegmentation();
    seek(video, 101);
    expect(getCaptionLines()).toEqual(["Far away line here.", "..."]);

    window.dispatchEvent(new Event("yt-navigate-finish"));
    // 換影片時 YouTube 會從頭播放；AI 斷句從播放位置所在的那一塊開始，所以這裡也要回到開頭
    video.currentTime = 0;
    mockApiSubtitle = jest
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve([
          {
            start: 0,
            end: 2000,
            text: "New video line one.",
            translation: "新影片第一句。",
            _ei: 0,
          },
          {
            start: 2000,
            end: 4000,
            text: "And line number two.",
            translation: "第二句。",
            _ei: 1,
          },
        ])
      )
      .mockImplementation(() => createDeferred().promise);
    postTimedText([
      [0, 2000, "New video line one."],
      [2000, 2000, "And line number two."],
      [200000, 2000, "Much later in the new video."],
    ]);
    await flush();

    // 回到上一部影片顯示過暫時原文的 101 秒：新影片在這裡沒有字幕，不能冒出上一部的句子
    seek(video, 101);
    expect(getPaperDisplay()).toBe("none");

    seek(video, 201);
    expect(getCaptionLines()).toEqual(["Much later in the new video.", "..."]);
    // 上一部（4 個片段）與這一部（3 個片段）各算一次
    expect(mockProvisionalBuilds).toEqual([4, 3]);
  });

  test("built-in segmentation never computes provisional lines", async () => {
    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    const video = setupPlayerDom();
    await startProvider();
    postTimedText();
    await flush();
    expect(getCaptionLines()).toEqual(["Hello world.", "譯文"]);

    seek(video, 50);

    expect(getPaperDisplay()).toBe("none");
    expect(mockProvisionalBuilds).toEqual([]);
  });

  test("a single-chunk video needs no provisional lines once the chunk is done", async () => {
    mockApiSubtitle = jest.fn(() =>
      Promise.resolve([
        {
          start: 0,
          end: 1000,
          text: "Hello world.",
          translation: "你好，世界。",
          _ei: 1,
        },
      ])
    );
    const video = setupPlayerDom();
    await startProvider({ segSlug: "openai", chunkLength: 2000 });
    postTimedText([
      [0, 2000, "Hello world."],
      [5000, 2000, "Dropped by the AI."],
    ]);
    await flush();

    seek(video, 6);

    expect(getPaperDisplay()).toBe("none");
    expect(mockProvisionalBuilds).toEqual([]);
  });

  test("while the first chunk is still streaming, lines it has not reached show the built-in original", async () => {
    // 第一塊只流回第一句，整塊還沒完成
    mockApiSubtitle = jest.fn(({ onSubtitleChunk }) => {
      onSubtitleChunk({
        subtitles: [
          {
            start: 0,
            end: 1500,
            text: "Hello world.",
            translation: "你好，世界。",
            _ei: 0,
          },
        ],
      });
      return createDeferred().promise;
    });
    const video = setupPlayerDom();
    await startProvider({ segSlug: "openai" });
    postTimedText();
    await flush();
    expect(getCaptionLines()).toEqual(["Hello world.", "你好，世界。"]);

    // 第一句已經有正式字幕，它後面的空檔不補原文
    seek(video, 1.7);
    expect(getPaperDisplay()).toBe("none");

    // 第二句 AI 還沒斷到：先顯示內建斷句的原文
    seek(video, 2.5);
    expect(getCaptionLines()).toEqual(["Second line.", "..."]);
    expect(mockApiTranslate).not.toHaveBeenCalled();
  });

  test("a line the AI left out of a finished part does not come back as a stuck original", async () => {
    // 第一塊有兩個片段，AI 只回了涵蓋第一個片段時間的一句；第二塊（100 秒之後）還沒處理
    mockApiSubtitle = jest
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve([
          {
            start: 0,
            end: 1000,
            text: "Hello world.",
            translation: "你好，世界。",
            _ei: 1,
          },
        ])
      )
      .mockImplementation(() => createDeferred().promise);
    const video = setupPlayerDom();
    await startProvider({ segSlug: "openai" });
    postTimedText([
      [0, 2000, "Hello world, this"],
      [5000, 2000, "is left out by the AI."],
      [100000, 2000, "Far away line here."],
    ]);
    await flush();
    expect(getCaptionLines()).toEqual(["Hello world.", "你好，世界。"]);
    expect(mockApiSubtitle).toHaveBeenCalledTimes(1);

    // 這一塊已經處理完：AI 沒給字幕的地方維持空白，不顯示永遠等不到翻譯的原文
    seek(video, 6);
    expect(getPaperDisplay()).toBe("none");

    // 還沒處理的那一塊照樣先顯示原文
    seek(video, 101);
    expect(getCaptionLines()).toEqual(["Far away line here.", "..."]);
  });
});

// 從影片中段開始看（續看、分享連結帶時間、先拖進度再開字幕）：先處理正在看的那一塊
describe("AI segmentation starts where the viewer is", () => {
  const firstEventStarts = () =>
    mockApiSubtitle.mock.calls.map(([params]) => params.events[0].start);

  test("the part being watched is sent first, not the opening of the video", async () => {
    mockApiSubtitle = jest.fn(() => createDeferred().promise);
    const video = setupPlayerDom();
    await startProvider({ segSlug: "openai" });

    video.currentTime = 101;
    postTimedText();
    await flush();

    expect(firstEventStarts()).toEqual([100000]);
    expect(mockApiSubtitle.mock.calls[0][0].chunkSign).toBe(
      "100000 --> 104000"
    );
  });

  test("at the start of the video the opening part is sent first, as before", async () => {
    mockApiSubtitle = jest.fn(() => createDeferred().promise);
    setupPlayerDom();
    await startProvider({ segSlug: "openai" });

    postTimedText();
    await flush();

    expect(firstEventStarts()).toEqual([0]);
  });

  // 廣告和影片共用同一個 video 節點：片頭廣告播到 101 秒不代表影片要從 101 秒開始處理
  test("while an ad is playing, the ad's own time is not used", async () => {
    mockApiSubtitle = jest.fn(() => createDeferred().promise);
    const video = setupPlayerDom();
    document.querySelector(".html5-video-player").classList.add("ad-showing");
    await startProvider({ segSlug: "openai" });

    video.currentTime = 101;
    postTimedText();
    await flush();

    expect(firstEventStarts()).toEqual([0]);
  });

  test("the lines of that part show up and the opening part is fetched when playback goes back", async () => {
    mockApiSubtitle = jest.fn(({ events }) =>
      events[0].start === 100000
        ? Promise.resolve([
            {
              start: 100000,
              end: 104000,
              text: "Far away line here. Another one.",
              translation: "遠方的句子。",
              _ei: 1,
            },
          ])
        : createDeferred().promise
    );
    const video = setupPlayerDom();
    await startProvider({ segSlug: "openai" });

    video.currentTime = 101;
    postTimedText();
    await flush();

    expect(getCaptionLines()).toEqual([
      "Far away line here. Another one.",
      "遠方的句子。",
    ]);
    expect(firstEventStarts()).toEqual([100000]);

    // 倒回開頭：這時才處理開頭那一塊
    seek(video, 1);
    expect(firstEventStarts()).toEqual([100000, 0]);
  });

  // 開頭還沒處理好時按「下一句」：下一句正式字幕在 100 秒，中間夾著還沒處理的地方，不能直接跳過去
  test("the next-line key does not jump over a part that is not processed yet", async () => {
    mockApiSubtitle = jest.fn(({ events }) =>
      events[0].start === 100000
        ? Promise.resolve([
            {
              start: 100000,
              end: 104000,
              text: "Far away line here. Another one.",
              translation: "遠方的句子。",
              _ei: 1,
            },
          ])
        : createDeferred().promise
    );
    const video = setupPlayerDom();
    await startProvider({
      segSlug: "openai",
      nextLineShortcut: ["KeyD"],
    });
    video.currentTime = 101;
    postTimedText();
    await flush();
    seek(video, 1);

    const pressNext = () => {
      const down = new KeyboardEvent("keydown", {
        code: "KeyD",
        bubbles: true,
        cancelable: true,
      });
      down.mockTrusted = true;
      document.body.dispatchEvent(down);
      const up = new KeyboardEvent("keyup", { code: "KeyD", bubbles: true });
      up.mockTrusted = true;
      document.body.dispatchEvent(up);
      return down;
    };
    const event = pressNext();

    expect(event.defaultPrevented).toBe(true);
    expect(video.currentTime).toBe(1);
  });
});

// 字幕框拖好的位置：這個分頁裡換影片照用，也存起來給之後的影片用
describe("remembered caption position", () => {
  const PLAYER_HEIGHT = 400;
  const getCaptionBottom = () =>
    parseFloat(document.querySelector(".kiss-caption-paper").style.bottom);

  function setupSizedPlayer() {
    const video = setupPlayerDom();
    Object.defineProperty(
      document.querySelector(".html5-video-player"),
      "clientHeight",
      { value: PLAYER_HEIGHT, configurable: true }
    );
    return video;
  }

  // 把字幕框從現在的位置拖到離底部 bottomPx 的地方
  function dragCaptionTo(bottomPx) {
    const paper = document.querySelector(".kiss-caption-paper");
    const container = document.querySelector(".kiss-caption-container");
    const handle = document.querySelector(".kiss-caption-window");
    Object.defineProperty(container, "clientHeight", {
      value: PLAYER_HEIGHT,
      configurable: true,
    });
    container.getBoundingClientRect = () => ({ bottom: PLAYER_HEIGHT });
    paper.getBoundingClientRect = () => ({
      bottom: PLAYER_HEIGHT - getCaptionBottom(),
    });
    const from = getCaptionBottom();

    handle.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, clientY: 1000 })
    );
    document.dispatchEvent(
      new MouseEvent("mousemove", { clientY: 1000 - (bottomPx - from) })
    );
    document.dispatchEvent(new MouseEvent("mouseup", {}));
  }

  test("without a saved position the box starts at the default place and nothing is written", async () => {
    setupSizedPlayer();
    await startProvider();

    postTimedText();
    await flush();

    expect(getCaptionBottom()).toBe(20);
    expect(mockSavedSubtitlePos).toEqual([]);
  });

  test("the saved position is read once and used for the caption box", async () => {
    const read = jest.fn(() => Promise.resolve({ bottomRatio: 0.25 }));
    mockReadSubtitlePos = read;
    setupSizedPlayer();
    await startProvider();
    await flush();

    postTimedText();
    await flush();

    expect(getCaptionBottom()).toBe(100);
    expect(read).toHaveBeenCalledTimes(1);
    expect(mockSavedSubtitlePos).toEqual([]);
  });

  test("a saved position that arrives after the captions started is applied then", async () => {
    const pending = createDeferred();
    mockReadSubtitlePos = () => pending.promise;
    setupSizedPlayer();
    await startProvider();
    postTimedText();
    await flush();
    expect(getCaptionBottom()).toBe(20);

    pending.resolve({ bottomRatio: 0.25 });
    await flush();

    expect(getCaptionBottom()).toBe(100);
  });

  test("a late saved position does not move a box the viewer already dragged", async () => {
    const pending = createDeferred();
    mockReadSubtitlePos = () => pending.promise;
    setupSizedPlayer();
    await startProvider();
    postTimedText();
    await flush();
    dragCaptionTo(200);

    pending.resolve({ bottomRatio: 0.25 });
    await flush();

    expect(getCaptionBottom()).toBe(200);
    // 之後重開字幕也是用拖出來的位置
    window.dispatchEvent(new Event("yt-navigate-finish"));
    postTimedText();
    await flush();
    expect(getCaptionBottom()).toBe(200);
  });

  test.each([
    ["text instead of a number", { bottomRatio: "0.25" }],
    ["a number outside the player", { bottomRatio: 7 }],
    ["an unrelated object", { top: 10 }],
    ["not an object", "0.25"],
  ])("a saved value that is %s is ignored", async (_, saved) => {
    mockReadSubtitlePos = () => Promise.resolve(saved);
    setupSizedPlayer();
    await startProvider();
    await flush();

    postTimedText();
    await flush();

    expect(getCaptionBottom()).toBe(20);
  });

  test("a failed read leaves the default place and the captions still work", async () => {
    mockReadSubtitlePos = () =>
      Promise.reject(new Error("Extension context invalidated."));
    mockApiTranslate = jest.fn(() => Promise.resolve({ trText: "譯文" }));
    setupSizedPlayer();
    await startProvider();
    await flush();

    postTimedText();
    await flush();

    expect(getCaptionBottom()).toBe(20);
    expect(getCaptionLines()).toEqual(["Hello world.", "譯文"]);
  });

  test("dragging saves the position, and the next video starts there", async () => {
    const read = jest.fn(() => Promise.resolve(null));
    mockReadSubtitlePos = read;
    setupSizedPlayer();
    await startProvider();
    postTimedText();
    await flush();

    dragCaptionTo(100);

    expect(mockSavedSubtitlePos).toEqual([{ bottomRatio: 0.25 }]);

    // 換下一部影片：新的字幕框直接在同一個位置，不必再讀儲存空間
    window.dispatchEvent(new Event("yt-navigate-finish"));
    postTimedText();
    await flush();
    expect(getCaptionBottom()).toBe(100);
    expect(read).toHaveBeenCalledTimes(1);
  });

  // 播放器選單的「字幕大小」：和位置存在同一筆
  describe("字幕大小", () => {
    const getZoom = () =>
      document.querySelector(".kiss-caption-window").style.zoom || "";

    async function startWithCaptions() {
      setupSizedPlayer();
      const { ui } = await startProvider();
      await flush();
      postTimedText();
      await flush();
      return ui;
    }

    test("沒調過：選單是 100%，字幕照舊", async () => {
      const ui = await startWithCaptions();

      expect(ui.getMenuProps().captionZoom).toBe(1);
      expect(getZoom()).toBe("");
      expect(mockSavedSubtitlePos).toEqual([]);
    });

    test("上次選的大小和位置一起讀回來", async () => {
      const read = jest.fn(() =>
        Promise.resolve({ bottomRatio: 0.25, zoom: 1.5 })
      );
      mockReadSubtitlePos = read;

      const ui = await startWithCaptions();

      expect(getZoom()).toBe("1.5");
      expect(getCaptionBottom()).toBe(100);
      expect(ui.getMenuProps().captionZoom).toBe(1.5);
      expect(read).toHaveBeenCalledTimes(1);
      expect(mockSavedSubtitlePos).toEqual([]);
    });

    test("只調過大小、沒拖過位置：位置維持預設", async () => {
      mockReadSubtitlePos = () => Promise.resolve({ zoom: 1.3 });

      await startWithCaptions();

      expect(getZoom()).toBe("1.3");
      expect(getCaptionBottom()).toBe(20);
    });

    test.each([
      ["不在固定的幾格裡", { zoom: 3 }],
      ["不是數字", { zoom: "1.5" }],
      ["整筆不是物件", "1.5"],
    ])("存的值不認得（%s）：當成沒調過", async (_, saved) => {
      mockReadSubtitlePos = () => Promise.resolve(saved);

      const ui = await startWithCaptions();

      expect(getZoom()).toBe("");
      expect(ui.getMenuProps().captionZoom).toBe(1);
    });

    test("在選單改大小：字幕馬上變、馬上存起來，只存大小不動位置，下一部影片也一樣大", async () => {
      const ui = await startWithCaptions();
      const menuUpdates = ui.menuUpdates;

      ui.getMenuProps().onCaptionZoomChange(1.15);

      expect(getZoom()).toBe("1.15");
      expect(ui.getMenuProps().captionZoom).toBe(1.15);
      expect(ui.menuUpdates).toBeGreaterThan(menuUpdates);
      expect(mockSavedSubtitlePos).toEqual([{ zoom: 1.15, savedAtOnce: true }]);

      window.dispatchEvent(new Event("yt-navigate-finish"));
      postTimedText();
      await flush();
      expect(getZoom()).toBe("1.15");
    });

    test("還沒有字幕時也能先調，字幕出來就是那個大小", async () => {
      setupSizedPlayer();
      const { ui } = await startProvider();
      await flush();

      ui.getMenuProps().onCaptionZoomChange(1.75);
      postTimedText();
      await flush();

      expect(getZoom()).toBe("1.75");
    });

    test("晚一步才讀到的大小：沒動過就套用，剛調過就不蓋掉", async () => {
      let pending = createDeferred();
      mockReadSubtitlePos = () => pending.promise;
      const ui = await startWithCaptions();
      pending.resolve({ zoom: 2 });
      await flush();
      expect(getZoom()).toBe("2");
      expect(ui.getMenuProps().captionZoom).toBe(2);

      pending = createDeferred();
      const next = await startWithCaptions();
      next.getMenuProps().onCaptionZoomChange(1.3);
      pending.resolve({ bottomRatio: 0.25, zoom: 2 });
      await flush();
      expect(getZoom()).toBe("1.3");
      // 位置沒有動過，照樣套用
      expect(getCaptionBottom()).toBe(100);
    });

    test("拖過位置之後才讀到：位置不蓋掉，大小照樣套用", async () => {
      const pending = createDeferred();
      mockReadSubtitlePos = () => pending.promise;
      await startWithCaptions();
      dragCaptionTo(200);

      pending.resolve({ bottomRatio: 0.25, zoom: 1.5 });
      await flush();

      expect(getCaptionBottom()).toBe(200);
      expect(getZoom()).toBe("1.5");
    });
  });

  test("turning YouTube's CC button off and on keeps the dragged position", async () => {
    setupPlayerDom({ withCcButton: true });
    Object.defineProperty(
      document.querySelector(".html5-video-player"),
      "clientHeight",
      { value: PLAYER_HEIGHT, configurable: true }
    );
    await startProvider();
    postTimedText();
    await flush();
    dragCaptionTo(100);

    const ccButton = document.querySelector("button.ytp-subtitles-button");
    ccButton.setAttribute("aria-pressed", "false");
    await flush();
    expect(document.querySelector(".kiss-caption-paper")).toBeNull();
    ccButton.setAttribute("aria-pressed", "true");
    await flush();

    expect(getCaptionBottom()).toBe(100);
  });
});

// 打開影片時 CC 已經開著：播放器的第一個字幕請求比 Cocogo 開始聽還早（2026-12-07 在使用者的 Chrome 看到，
// 選單一直停在「等待字幕中 [0%]」，要把 CC 關掉再打開才好）。這裡用真的攔截器（injectors/xmlhttp.js），
// 在 provider 啟動前就裝好，跟 Chrome 版背景頁登記它在 document_start 執行一樣
describe("captions the player asked for before Cocogo started listening", () => {
  const INSTALLED_KEY = Symbol.for("cocogo.youtube.timedtext");
  const OTHER_VIDEO_ID = "xyz789";
  let originalXhr;
  let originalPostMessage;
  let originalFetch;
  let requests;

  // 不連網路的 XMLHttpRequest 替身。每個測試用新的類別，攔截器包在上面的 open 不會留到下一個測試
  const makeFakeXhr = () =>
    class FakeXhr {
      constructor() {
        this.listeners = [];
        requests.push(this);
      }

      open(method, url) {
        this.url = url;
      }

      addEventListener(type, listener) {
        if (type === "load") this.listeners.push(listener);
      }

      send() {}

      respond(text) {
        this.responseURL = new URL(this.url, "https://www.youtube.com").href;
        this.responseText = text;
        this.listeners.forEach((listener) => listener.call(this, {}));
      }
    };

  // 播放器要字幕，回應馬上回來
  function playerLoadsCaptions(videoId, lines = LINES) {
    const xhr = new window.XMLHttpRequest();
    xhr.open(
      "GET",
      `/api/timedtext?v=${videoId}&lang=en&fmt=json3&pot=POT&c=WEB`
    );
    xhr.send();
    xhr.respond(
      JSON.stringify({
        events: lines.map(([tStartMs, dDurationMs, utf8]) => ({
          tStartMs,
          dDurationMs,
          segs: [{ utf8 }],
        })),
      })
    );
  }

  const startNotices = (ui) =>
    ui.notifications.filter(
      (item) => item.message === i18n("starting_to_process_subtitle")
    );

  beforeEach(() => {
    requests = [];
    originalXhr = window.XMLHttpRequest;
    originalPostMessage = window.postMessage;
    originalFetch = global.fetch;
    window.XMLHttpRequest = makeFakeXhr();
    // jsdom 的 postMessage 不帶 source；換成跟瀏覽器一樣的版本，攔截器與 provider 才收得到彼此的訊息
    window.postMessage = (data) => {
      setTimeout(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data, source: window })
        );
      }, 0);
    };
    // 這一組都不該有任何網路請求（影片頁的字幕軌清單由上面的替身回答）
    global.fetch = jest.fn(() => Promise.reject(new Error("no network")));
    // 頁面一開始就裝好攔截器
    XMLHttpRequestInjector();
  });

  afterEach(() => {
    window.XMLHttpRequest = originalXhr;
    window.postMessage = originalPostMessage;
    if (originalFetch) {
      global.fetch = originalFetch;
    } else {
      delete global.fetch;
    }
    delete window[INSTALLED_KEY];
  });

  test("are shown without turning CC off and on, and YouTube is not asked again", async () => {
    setupPlayerDom({ withCcButton: true });
    playerLoadsCaptions(VIDEO_ID);
    // 回應已經送出去了，可是 Cocogo 還沒開始聽
    await flush();

    const { ui } = await startProvider();
    await flush();

    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    expect(translatedTexts()).toEqual(["Hello world.", "Second line."]);
    expect(ui.getMenuProps().progressed).toBe(100);
    // 只有播放器自己的那一個請求
    expect(requests).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("after moving to another video inside YouTube, its captions that came before the switch finished are used", async () => {
    setupPlayerDom({ withCcButton: true });
    await startProvider();
    playerLoadsCaptions(VIDEO_ID);
    await flush();
    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);

    // 站內換到另一部影片：播放器先要了新影片的字幕，網址與 yt-navigate-finish 之後才換過來
    playerLoadsCaptions(OTHER_VIDEO_ID, [[0, 2000, "Next video."]]);
    await flush();
    window.history.replaceState({}, "", `/watch?v=${OTHER_VIDEO_ID}`);
    window.dispatchEvent(new Event("yt-navigate-finish"));
    await flush();

    expect(getCaptionLines()).toEqual(["Next video.", "..."]);
    expect(requests).toHaveLength(2);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  // 2026-12-19 在真的 YouTube 上看到的順序：首頁就有藏起來的播放器（CC 關著），滑鼠停在縮圖上時
  // 預覽播放器要了那部影片的字幕；點進去之後播放器自己沒有要字幕，攔截器把預覽的那一份重送過來
  test("a thumbnail preview's captions are not processed after clicking into the video with CC off", async () => {
    window.history.replaceState({}, "", "/");
    setupPlayerDom({ withCcButton: true, ccOn: false });
    const { ui } = await startProvider();
    playerLoadsCaptions(VIDEO_ID);
    await flush();

    navigateTo(`/watch?v=${VIDEO_ID}`);
    await flush();
    expect(ui.notifications).toEqual([]);
    expect(mockApiTranslate).not.toHaveBeenCalled();

    // 之後打開 CC 就用那一份
    setCc(true);
    await flush();
    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
    expect(requests).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("captions that already reached Cocogo are not processed again when asked for once more", async () => {
    setupPlayerDom({ withCcButton: true });
    const { ui } = await startProvider();
    playerLoadsCaptions(VIDEO_ID);
    await flush();
    expect(startNotices(ui)).toHaveLength(1);

    window.postMessage(
      { type: MSG_XHR_REPLAY_YOUTUBE, videoId: VIDEO_ID },
      window.location.origin
    );
    await flush();

    expect(startNotices(ui)).toHaveLength(1);
    expect(translatedTexts()).toEqual(["Hello world.", "Second line."]);
    expect(getCaptionLines()).toEqual(["Hello world.", "..."]);
  });
});
