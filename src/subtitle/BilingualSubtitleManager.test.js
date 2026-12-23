import { BilingualSubtitleManager } from "./BilingualSubtitleManager";
import { apiTranslate } from "../apis/index.js";
import { clearAllBatchQueue, getBatchQueue } from "../libs/batchQueue.js";
import {
  moveMouseBy,
  moveMouseOnto,
  sendMouse,
  slideUnderMouse,
} from "./mouse.testUtils";

jest.mock("../apis/index.js", () => ({
  apiTranslate: jest.fn(),
  apiMicrosoftDict: jest.fn(),
}));

jest.mock("../libs/log.js", () => ({
  LogLevel: {
    INFO: { value: "info" },
  },
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
  },
}));

// 查字只認真實的滑鼠移入；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的視為真實操作
jest.mock("../libs/trustedEvent", () => {
  const actual = jest.requireActual("../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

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

/**
 * 构造 YouTube 播放器附近的最小 DOM 结构。
 *
 * @returns {HTMLVideoElement} 测试用 video 节点。
 */
function createVideoElement({ playerHeight = 400 } = {}) {
  document.body.innerHTML = "";
  const outer = document.createElement("div");
  outer.className = "html5-video-player ytp-autohide";
  const inner = document.createElement("div");
  const video = document.createElement("video");
  const controlBar = document.createElement("div");
  controlBar.className = "ytp-left-controls";
  controlBar.style.height = "40px";

  Object.defineProperty(video, "currentTime", {
    value: 0,
    writable: true,
  });
  Object.defineProperty(outer, "clientHeight", {
    value: playerHeight,
    configurable: true,
  });

  inner.appendChild(video);
  outer.appendChild(inner);
  outer.appendChild(controlBar);
  document.body.appendChild(outer);
  return video;
}

const subtitle = {
  start: 0,
  end: 1000,
  text: "hello world",
  translation: "",
};

const setting = {
  fromLang: "en",
  toLang: "zh-CN",
  apiSetting: {
    apiSlug: "openai",
    apiType: "OpenAI",
    useStream: true,
  },
  docInfo: {},
  preTrans: 90,
  throttleTrans: 0,
  windowStyle: "",
  originStyle: "",
  translationStyle: "",
  isBilingual: true,
  blurTranslation: false,
  hoverLookupMode: "off",
  enhanceMode: "off",
};

function getCaptionLines() {
  return Array.from(document.querySelectorAll(".kiss-caption-window p")).map(
    (node) => node.textContent
  );
}

function getCaptionBottom() {
  return parseFloat(document.querySelector(".kiss-caption-paper").style.bottom);
}

function setControlBarVisible(videoEl, isVisible) {
  const player = videoEl.closest(".html5-video-player");
  player.classList.toggle("ytp-autohide", !isVisible);
}

async function waitForMutationObserver() {
  await Promise.resolve();
}

/** 滑鼠真的移進來（pointerenter），或離開（pointerleave）。 */
function moveMouse(element, type) {
  if (type === "pointerenter") moveMouseOnto(element);
  else sendMouse(element, type);
}

// 讓已經 resolve／reject 的翻譯請求跑完 try/catch/finally
async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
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

function missingKeyError() {
  return Object.assign(new Error('"OpenAI" has no API key'), {
    name: "MissingApiKeyError",
    apiName: "OpenAI",
    canFallback: true,
  });
}

const FAILED_TEXT = "（這一句翻譯失敗）";
// 跳轉後停在同一個位置這麼久才送翻譯；等被取消的舊請求結束的上限（與 BilingualSubtitleManager.js 一致）
const SEEK_SETTLE_MS = 500;
const SEEK_DRAIN_MAX_MS = 1500;

// 幾句都落在預翻譯範圍（90 秒）裡的字幕
function makeSubtitles(count) {
  return Array.from({ length: count }, (_, i) => ({
    start: i * 1000,
    end: i * 1000 + 900,
    text: `line ${i + 1}`,
    translation: "",
  }));
}

describe("BilingualSubtitleManager", () => {
  beforeEach(() => {
    apiTranslate.mockReset();
  });

  test("renders original subtitle before translation by default", () => {
    const videoEl = createVideoElement();
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
      setting,
    });

    manager.start();

    expect(getCaptionLines()).toEqual(["hello world", "你好世界"]);
    manager.destroy();
  });

  // 查字會把單字送到 Microsoft Bing 字典：要使用者同意使用第三方服務（subtitle.js 帶進來）
  test("renders hover lookup word spans when enabled and allowed", () => {
    const videoEl = createVideoElement();
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
      setting: {
        ...setting,
        hoverLookupMode: "on",
        allowThirdPartyLookups: true,
      },
    });

    manager.start();

    expect(
      Array.from(document.querySelectorAll(".kiss-subtitle-word")).map(
        (node) => node.textContent
      )
    ).toEqual(["hello", "world"]);
    manager.destroy();
  });

  test.each([
    ["not allowed", false],
    ["missing", undefined],
  ])(
    "renders plain subtitles without lookups when third-party lookups are %s",
    (_, allowThirdPartyLookups) => {
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
        setting: { ...setting, hoverLookupMode: "on", allowThirdPartyLookups },
      });

      manager.start();

      expect(document.querySelectorAll(".kiss-subtitle-word")).toHaveLength(0);
      manager.destroy();
    }
  );

  describe("while the mouse rests on the captions", () => {
    // jsdom 不會真的播放：用一個變數記住暫停與否，play()、pause() 只改它
    function makePlayable(videoEl, { paused = false, onPlay } = {}) {
      let isPaused = paused;
      Object.defineProperty(videoEl, "paused", {
        get: () => isPaused,
        configurable: true,
      });
      videoEl.pause = jest.fn(() => {
        isPaused = true;
      });
      videoEl.play = jest.fn(() => {
        isPaused = false;
        return onPlay?.();
      });
    }

    function startWithHoverLookup({
      lines = [{ ...subtitle, translation: "你好世界" }],
      ...options
    } = {}) {
      const videoEl = createVideoElement();
      makePlayable(videoEl, options);
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: lines,
        setting: {
          ...setting,
          hoverLookupMode: "on",
          allowThirdPartyLookups: true,
        },
      });
      manager.start();
      const movePointer = (type) =>
        moveMouse(document.querySelector(".kiss-caption-window"), type);
      return { videoEl, manager, movePointer };
    }

    test("the video pauses, and plays on when the mouse leaves", () => {
      const { videoEl, manager, movePointer } = startWithHoverLookup();

      movePointer("pointerenter");
      expect(videoEl.paused).toBe(true);
      movePointer("pointerleave");
      expect(videoEl.paused).toBe(false);

      manager.destroy();
      expect(videoEl.play).toHaveBeenCalledTimes(1);
    });

    // 換影片、關掉 CC 時字幕框直接拿掉，不會有 pointerleave
    test("the video plays on when the captions are removed under the mouse", () => {
      const { videoEl, manager, movePointer } = startWithHoverLookup();
      movePointer("pointerenter");

      manager.destroy();

      expect(videoEl.play).toHaveBeenCalledTimes(1);
      expect(videoEl.paused).toBe(false);
    });

    test("the video stays paused when the captions are removed because the page left it", () => {
      const { videoEl, manager, movePointer } = startWithHoverLookup();
      movePointer("pointerenter");

      manager.destroy({ resumePlayback: false });

      expect(videoEl.play).not.toHaveBeenCalled();
    });

    test("a video that is no longer on the page is not played", () => {
      const { videoEl, manager, movePointer } = startWithHoverLookup();
      movePointer("pointerenter");
      videoEl.remove();

      manager.destroy();

      expect(videoEl.play).not.toHaveBeenCalled();
    });

    test("a video the user had paused stays paused", () => {
      const { videoEl, manager, movePointer } = startWithHoverLookup({
        paused: true,
      });
      movePointer("pointerenter");
      expect(videoEl.pause).not.toHaveBeenCalled();

      manager.destroy();

      expect(videoEl.play).not.toHaveBeenCalled();
    });

    // 停在字幕上時按播放鍵繼續看，之後自己又按了暫停：移開滑鼠、關掉 CC 都不該把影片打開
    test.each([
      ["the mouse leaves", ({ movePointer }) => movePointer("pointerleave")],
      ["the captions are removed", ({ manager }) => manager.destroy()],
    ])(
      "a video the user played and paused again stays paused when %s",
      (_, end) => {
        const context = startWithHoverLookup();
        const { videoEl, manager, movePointer } = context;
        movePointer("pointerenter");
        videoEl.play();
        videoEl.dispatchEvent(new Event("play"));
        videoEl.pause();
        videoEl.play.mockClear();

        end(context);

        expect(videoEl.play).not.toHaveBeenCalled();
        manager.destroy();
      }
    );

    // 換影片時在 YouTube 上量到的順序：新影片先播，滑鼠碰到舊字幕框、Cocogo 暫停，play 事件這時才到
    test("a play event that arrives after the pause does not count as the user's", () => {
      const { videoEl, manager, movePointer } = startWithHoverLookup();
      movePointer("pointerenter");
      videoEl.dispatchEvent(new Event("play"));

      manager.destroy();

      expect(videoEl.play).toHaveBeenCalledTimes(1);
      expect(videoEl.paused).toBe(false);
    });

    // 影片正在換來源時 play() 會 reject（AbortError），不處理的話主控台會多一個錯誤
    test("an interrupted play() is not reported as an error", () => {
      const interrupted = { catch: jest.fn() };
      const { manager, movePointer } = startWithHoverLookup({
        onPlay: () => interrupted,
      });
      movePointer("pointerenter");

      manager.destroy();

      expect(interrupted.catch).toHaveBeenCalledTimes(1);
    });

    // 換到比較長的一句、控制列出現時字幕往上移，都會跑到沒有動的滑鼠底下。以前這樣也算停在字幕上：
    // 影片自己停住、查了滑鼠底下那個字，而且要動滑鼠才會再播
    describe("字幕自己跑到滑鼠底下", () => {
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());

      const caption = () => document.querySelector(".kiss-caption-window");

      test("影片照播；使用者移動滑鼠、還停在字幕上才暫停，移開再接著播", () => {
        const { videoEl, manager, movePointer } = startWithHoverLookup();

        slideUnderMouse(caption());
        jest.advanceTimersByTime(5000);
        expect(videoEl.pause).not.toHaveBeenCalled();

        moveMouseBy(caption(), 20);
        jest.advanceTimersByTime(300);
        expect(videoEl.paused).toBe(true);
        movePointer("pointerleave");
        expect(videoEl.paused).toBe(false);
        manager.destroy();
      });

      test.each([
        ["又自己跑走", () => {}],
        // 馬上暫停的話，影片會頓一下才接著播
        [
          "使用者把滑鼠移開，路上經過字幕",
          () => {
            moveMouseBy(caption(), 20);
            jest.advanceTimersByTime(250);
          },
        ],
      ])("%s：影片從頭到尾沒有停過，也沒有替使用者按播放", (_, act) => {
        const { videoEl, manager, movePointer } = startWithHoverLookup();

        slideUnderMouse(caption());
        act();
        movePointer("pointerleave");
        jest.advanceTimersByTime(5000);

        expect(videoEl.pause).not.toHaveBeenCalled();
        expect(videoEl.play).not.toHaveBeenCalled();
        manager.destroy();
      });

      test("等著暫停的時候字幕拿掉了（換影片、關 CC）：不會停住新的影片", () => {
        const { videoEl, manager } = startWithHoverLookup();
        slideUnderMouse(caption());
        moveMouseBy(caption(), 20);

        manager.destroy();
        jest.advanceTimersByTime(5000);

        expect(videoEl.pause).not.toHaveBeenCalled();
      });

      // 手指按著不動時沒有「移動」，等下去就停不住、查不了字
      test("手指碰到字幕：和以前一樣馬上暫停", () => {
        const { videoEl, manager } = startWithHoverLookup();

        sendMouse(caption(), "pointerenter", { pointerType: "touch" });

        expect(videoEl.paused).toBe(true);
        manager.destroy();
      });
    });

    // 以前滑鼠一離開字幕影片就接著播：往說明移過去看例句，路上影片就跑掉了
    describe("單字的說明開著時", () => {
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());

      const word = () => document.querySelector(".kiss-subtitle-word");
      const tooltip = () => document.querySelector(".kiss-word-tooltip");
      const move = (type, element) => moveMouse(element, type);

      // 滑鼠停在第一個字上，直到說明打開
      function openTooltip(options) {
        const context = startWithHoverLookup(options);
        context.movePointer("pointerenter");
        move("pointerenter", word());
        jest.advanceTimersByTime(300);
        expect(tooltip()).not.toBeNull();
        return {
          ...context,
          leaveCaption() {
            move("pointerleave", word());
            context.movePointer("pointerleave");
          },
        };
      }

      test("滑鼠移進說明：影片維持暫停，移出來、說明關了才接著播", () => {
        const { videoEl, manager, leaveCaption } = openTooltip();

        leaveCaption();
        move("pointerenter", tooltip());
        jest.advanceTimersByTime(5000);
        expect(videoEl.paused).toBe(true);

        move("pointerleave", tooltip());
        expect(videoEl.paused).toBe(true);
        jest.advanceTimersByTime(1000);
        expect(tooltip()).toBeNull();
        expect(videoEl.paused).toBe(false);
        manager.destroy();
        expect(videoEl.play).toHaveBeenCalledTimes(1);
      });

      test("沒有移進說明：說明關了影片就接著播", () => {
        const { videoEl, manager, leaveCaption } = openTooltip();

        leaveCaption();
        jest.advanceTimersByTime(1000);

        expect(tooltip()).toBeNull();
        expect(videoEl.paused).toBe(false);
        manager.destroy();
      });

      test("從說明移回字幕：說明和暫停都留著；離開字幕才接著播", () => {
        const { videoEl, manager, movePointer, leaveCaption } = openTooltip();
        leaveCaption();
        move("pointerenter", tooltip());
        move("pointerleave", tooltip());

        movePointer("pointerenter");
        jest.advanceTimersByTime(5000);
        expect(tooltip()).not.toBeNull();
        expect(videoEl.paused).toBe(true);

        movePointer("pointerleave");
        jest.advanceTimersByTime(1000);
        expect(tooltip()).toBeNull();
        expect(videoEl.paused).toBe(false);
        manager.destroy();
      });

      test("滑鼠停在字幕上、說明已經按「×」關掉：離開字幕才接著播", async () => {
        const { videoEl, manager, leaveCaption } = openTooltip();
        await flush();
        tooltip().querySelector(".kiss-word-tooltip-close").click();
        expect(videoEl.paused).toBe(true);

        leaveCaption();
        expect(videoEl.paused).toBe(false);
        manager.destroy();
      });

      test("按「×」：影片接著播", async () => {
        const { videoEl, manager, leaveCaption } = openTooltip();
        await flush();
        leaveCaption();
        move("pointerenter", tooltip());

        tooltip().querySelector(".kiss-word-tooltip-close").click();

        expect(videoEl.paused).toBe(false);
        manager.destroy();
      });

      test.each([
        ["原本就暫停的影片", { paused: true }, () => {}],
        [
          "在說明裡自己按了播放、又按暫停的影片",
          {},
          (videoEl) => {
            videoEl.play();
            videoEl.dispatchEvent(new Event("play"));
            videoEl.pause();
          },
        ],
      ])("%s：說明關了也不會替他播", (_, options, act) => {
        const { videoEl, manager, leaveCaption } = openTooltip(options);
        leaveCaption();
        move("pointerenter", tooltip());
        act(videoEl);
        videoEl.play.mockClear();

        move("pointerleave", tooltip());
        jest.advanceTimersByTime(1000);

        expect(tooltip()).toBeNull();
        expect(videoEl.play).not.toHaveBeenCalled();
        manager.destroy();
      });

      test("控制列收起來：字幕留在原地，說明關了才往下放", async () => {
        const { videoEl, manager, leaveCaption } = openTooltip();
        setControlBarVisible(videoEl, true);
        await waitForMutationObserver();
        leaveCaption();
        move("pointerenter", tooltip());
        const raised = getCaptionBottom();

        setControlBarVisible(videoEl, false);
        await waitForMutationObserver();
        expect(getCaptionBottom()).toBe(raised);

        move("pointerleave", tooltip());
        jest.advanceTimersByTime(1000);
        expect(getCaptionBottom()).toBe(raised - 40);
        manager.destroy();
      });

      // 換影片時滑鼠可能還在說明裡：說明不能留在新影片上，新影片也不能停在開頭
      test("字幕拿掉（換影片、關 CC）：說明一起拿掉，影片接著播", () => {
        const { videoEl, manager, leaveCaption } = openTooltip();
        leaveCaption();
        move("pointerenter", tooltip());

        manager.destroy();

        expect(tooltip()).toBeNull();
        expect(videoEl.paused).toBe(false);
        expect(videoEl.play).toHaveBeenCalledTimes(1);
      });

      test("離開這部影片時字幕拿掉：不會再把舊影片播起來", () => {
        const { videoEl, manager, leaveCaption } = openTooltip();
        leaveCaption();
        move("pointerenter", tooltip());

        manager.destroy({ resumePlayback: false });

        expect(tooltip()).toBeNull();
        expect(videoEl.play).not.toHaveBeenCalled();
      });

      test("同一句重畫（譯文剛回來）：說明留著、影片維持暫停", () => {
        const { videoEl, manager } = openTooltip();
        const before = word();

        manager.setIsAdPlaying(false); // 強制重畫同一句
        expect(word()).not.toBe(before);
        jest.advanceTimersByTime(5000);

        expect(tooltip()).not.toBeNull();
        expect(word().classList.contains("kiss-word-hover")).toBe(true);
        expect(videoEl.paused).toBe(true);
        manager.destroy();
      });

      // 以前說明一直開著，之後每換一句又查一次滑鼠底下的字，說明蓋在影片中間關不掉
      describe("滑鼠還在字幕上，使用者自己按了播放", () => {
        const pressPlay = (videoEl) => {
          videoEl.play();
          videoEl.dispatchEvent(new Event("play"));
        };

        test("就是看完了：說明關掉、字幕往下放、影片一直播，換句也不查", async () => {
          const { videoEl, manager } = openTooltip({
            lines: [
              { ...subtitle, translation: "你好世界" },
              { ...subtitle, start: 1000, end: 2000, text: "good morning" },
            ],
          });
          setControlBarVisible(videoEl, true);
          await waitForMutationObserver();
          const raised = getCaptionBottom();
          setControlBarVisible(videoEl, false);
          await waitForMutationObserver();
          expect(getCaptionBottom()).toBe(raised);

          pressPlay(videoEl);
          expect(tooltip()).toBeNull();
          expect(getCaptionBottom()).toBe(raised - 40);

          // 換了一句，新的字出現在沒有動的滑鼠底下
          videoEl.currentTime = 1.5;
          videoEl.dispatchEvent(new Event("timeupdate"));
          slideUnderMouse(word());
          jest.advanceTimersByTime(5000);
          expect(tooltip()).toBeNull();
          expect(videoEl.paused).toBe(false);
          manager.destroy();
        });

        // 手按空白鍵或 K 的時候，另一隻手多半還放在滑鼠上。以前動 1 px 影片就自己停住、說明又打開，
        // 每按一次播放就再停一次
        test("手還放在滑鼠上，動個一兩 px：影片一直播，也不查", () => {
          const { videoEl, manager } = openTooltip();
          pressPlay(videoEl);

          [1, -2, 1, 3].forEach((px) => {
            moveMouseBy(word(), px);
            jest.advanceTimersByTime(1000);
          });

          expect(videoEl.paused).toBe(false);
          expect(tooltip()).toBeNull();
          manager.destroy();
        });

        test("把滑鼠移開：影片不會頓一下", () => {
          const { videoEl, manager, leaveCaption } = openTooltip();
          pressPlay(videoEl);
          videoEl.pause.mockClear();

          moveMouseBy(word(), 20);
          jest.advanceTimersByTime(250);
          leaveCaption();
          jest.advanceTimersByTime(5000);

          expect(videoEl.pause).not.toHaveBeenCalled();
          expect(tooltip()).toBeNull();
          manager.destroy();
        });

        test("滑鼠再移動、停在同一個字上：又暫停、照樣查字；移開再接著播", () => {
          const { videoEl, manager, leaveCaption } = openTooltip();
          pressPlay(videoEl);

          moveMouseBy(word(), 20);
          jest.advanceTimersByTime(300);
          expect(videoEl.paused).toBe(true);
          expect(tooltip()).not.toBeNull();

          leaveCaption();
          jest.advanceTimersByTime(1000);
          expect(tooltip()).toBeNull();
          expect(videoEl.paused).toBe(false);
          manager.destroy();
        });

        test("還沒查到就按了播放：不查了", () => {
          const { videoEl, manager, movePointer } = startWithHoverLookup();
          movePointer("pointerenter");
          move("pointerenter", word());
          jest.advanceTimersByTime(200);

          pressPlay(videoEl);
          jest.advanceTimersByTime(5000);

          expect(tooltip()).toBeNull();
          manager.destroy();
        });
      });

      // 按 F 進全螢幕時 YouTube 把整個播放器搬到別的地方，瀏覽器不會送「滑鼠離開」。以前影片就一直停著，
      // 移開滑鼠也不接著播
      describe("滑鼠停在字幕上時進出全螢幕", () => {
        const toggleFullscreen = () =>
          document.dispatchEvent(new Event("fullscreenchange"));

        test("說明收掉、影片接著播；滑鼠再移到字幕上照樣暫停", () => {
          const { videoEl, manager, movePointer } = openTooltip();

          toggleFullscreen();
          expect(tooltip()).toBeNull();
          expect(videoEl.paused).toBe(false);

          movePointer("pointerenter");
          expect(videoEl.paused).toBe(true);
          manager.destroy();
        });

        test("使用者自己暫停的影片不會被播起來；滑鼠不在字幕上時什麼都不做", () => {
          const { videoEl, manager, movePointer } = startWithHoverLookup({
            paused: true,
          });
          toggleFullscreen();
          movePointer("pointerenter");
          toggleFullscreen();

          expect(videoEl.play).not.toHaveBeenCalled();
          manager.destroy();
        });

        // 以前說明在全螢幕裡自己打開，擋在影片中間，換下一句才不見
        test("剛碰到字、說明還沒打開：不查了，影片接著播", () => {
          const { videoEl, manager, movePointer } = startWithHoverLookup();
          movePointer("pointerenter");
          move("pointerenter", word());
          jest.advanceTimersByTime(200);

          toggleFullscreen();
          jest.advanceTimersByTime(5000);

          expect(tooltip()).toBeNull();
          expect(videoEl.paused).toBe(false);
          manager.destroy();
        });

        test("字幕拿掉之後不再聽", () => {
          const { videoEl, manager } = openTooltip();
          manager.destroy();
          videoEl.play.mockClear();

          toggleFullscreen();

          expect(videoEl.play).not.toHaveBeenCalled();
        });
      });

      // 按 t 進出劇院模式一樣會搬播放器，常常收不到「滑鼠離開」，也沒有事件可以聽，只看得到播放器大小變了。
      // 以前影片大約一半的次數會一直停著，移開滑鼠也不接著播
      describe("滑鼠停在字幕上時進出劇院模式", () => {
        let resizePlayer;

        beforeEach(() => {
          global.ResizeObserver = class {
            constructor(callback) {
              resizePlayer = () => callback([]);
            }
            observe() {}
            disconnect() {}
          };
        });

        afterEach(() => {
          delete global.ResizeObserver;
        });

        // jsdom 不知道滑鼠在哪裡，:hover 永遠不成立
        const keepMouseOnCaption = () => {
          const caption = document.querySelector(".kiss-caption-window");
          caption.matches = (selector) => selector === ":hover";
        };

        test("字幕離開了滑鼠：說明收掉、影片接著播；滑鼠再移到字幕上照樣暫停", () => {
          const { videoEl, manager, movePointer } = openTooltip();

          resizePlayer();
          expect(tooltip()).toBeNull();
          expect(videoEl.paused).toBe(false);

          movePointer("pointerenter");
          expect(videoEl.paused).toBe(true);
          manager.destroy();
        });

        test("滑鼠真的還在字幕上（只是視窗變大變小）：說明留著，影片維持暫停", () => {
          const { videoEl, manager } = openTooltip();
          keepMouseOnCaption();

          resizePlayer();

          expect(tooltip()).not.toBeNull();
          expect(videoEl.paused).toBe(true);
          manager.destroy();
        });

        test("使用者自己暫停的影片不會被播起來；滑鼠在說明裡看例句時什麼都不做", () => {
          const paused = startWithHoverLookup({ paused: true });
          paused.movePointer("pointerenter");
          resizePlayer();
          expect(paused.videoEl.play).not.toHaveBeenCalled();
          paused.manager.destroy();

          const { videoEl, manager, leaveCaption } = openTooltip();
          leaveCaption();
          move("pointerenter", tooltip());
          resizePlayer();
          expect(tooltip()).not.toBeNull();
          expect(videoEl.paused).toBe(true);
          manager.destroy();
        });
      });

      // 說明是他正在看的東西：邊聽邊看例句、在裡面捲動、選字，都不能因為影片播起來就關掉
      test("滑鼠在說明裡看例句時按了播放：說明留著，移出來才關，影片不會被停住", () => {
        const { videoEl, manager, leaveCaption } = openTooltip();
        leaveCaption();
        move("pointerenter", tooltip());

        videoEl.play();
        videoEl.dispatchEvent(new Event("play"));
        jest.advanceTimersByTime(5000);
        expect(tooltip()).not.toBeNull();

        move("pointerleave", tooltip());
        jest.advanceTimersByTime(1000);
        expect(tooltip()).toBeNull();
        expect(videoEl.paused).toBe(false);
        manager.destroy();
      });

      // 移開之後影片由這裡接著播，馬上又移回來暫停：上一次的 play 事件這時才到，不是使用者按的
      test("這裡接著播的 play 事件晚到、影片又停著：不算使用者按的，說明留著", () => {
        const { videoEl, manager } = openTooltip();

        videoEl.dispatchEvent(new Event("play"));

        expect(videoEl.paused).toBe(true);
        expect(tooltip()).not.toBeNull();
        manager.destroy();
      });

      // 停在字幕上自己按了播放：字幕一句一句換過去，前面那個字的說明不能一直留著
      test("字幕換了一句：說明關掉", () => {
        const { videoEl, manager } = openTooltip({
          lines: [
            { ...subtitle, translation: "你好世界" },
            { ...subtitle, start: 1000, end: 2000, text: "good morning" },
          ],
        });

        videoEl.play();
        videoEl.dispatchEvent(new Event("play"));
        videoEl.currentTime = 1.5;
        videoEl.dispatchEvent(new Event("timeupdate"));
        expect(getCaptionLines()[0]).toBe("good morning");
        jest.advanceTimersByTime(1000);

        expect(tooltip()).toBeNull();
        expect(videoEl.paused).toBe(false);
        manager.destroy();
      });

      test("拖字幕：說明收掉，還沒查的也不查了", () => {
        const { manager } = openTooltip();
        const caption = document.querySelector(".kiss-caption-window");
        caption.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
        expect(tooltip()).not.toBeNull();

        document.dispatchEvent(new MouseEvent("mousemove", { clientY: 10 }));
        expect(tooltip()).toBeNull();

        move("pointerenter", word());
        document.dispatchEvent(new MouseEvent("mousemove", { clientY: 20 }));
        jest.advanceTimersByTime(1000);
        expect(tooltip()).toBeNull();

        document.dispatchEvent(new MouseEvent("mouseup", {}));
        manager.destroy();
      });
    });
  });

  test("renders translation before original when display order is translation first", () => {
    const videoEl = createVideoElement();
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
      setting: { ...setting, displayOrder: "translation-first" },
    });

    manager.start();

    expect(getCaptionLines()).toEqual(["你好世界", "hello world"]);
    manager.destroy();
  });

  test("renders only translation when bilingual display is disabled", () => {
    const videoEl = createVideoElement();
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
      setting: {
        ...setting,
        isBilingual: false,
        displayOrder: "translation-first",
      },
    });

    manager.start();

    expect(getCaptionLines()).toEqual(["你好世界"]);
    manager.destroy();
  });

  test("updates current subtitle and list callback with streaming translation chunk", async () => {
    const deferred = createDeferred();
    apiTranslate.mockImplementation(({ onStreamChunk }) => {
      // 单句翻译流式 chunk 到达时，应立即刷新当前字幕和侧边栏更新事件。
      onStreamChunk({ text: "部分译文", isComplete: false });
      return deferred.promise;
    });

    const videoEl = createVideoElement();
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle }],
      setting,
    });
    manager.onSubtitleUpdate = jest.fn();

    manager.start();
    await Promise.resolve();

    expect(
      document.querySelector(".kiss-caption-window").textContent
    ).toContain("部分译文");
    expect(manager.onSubtitleUpdate).toHaveBeenCalledWith({
      start: 0,
      end: 1000,
      text: "hello world",
      translation: "部分译文",
    });

    deferred.resolve({ trText: "最终译文" });
    await deferred.promise;
    await Promise.resolve();

    expect(
      document.querySelector(".kiss-caption-window").textContent
    ).toContain("最终译文");

    manager.destroy();
  });

  test("repairs failed chunk translations immediately", async () => {
    const deferred = createDeferred();
    apiTranslate.mockReturnValue(deferred.promise);

    const videoEl = createVideoElement();
    const failedSubtitle = {
      ...subtitle,
      translation: "",
      _translateFailed: true,
    };
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [failedSubtitle],
      setting,
    });

    manager.repairChunkTranslations([failedSubtitle]);

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "hello world",
        fromLang: "en",
        toLang: "zh-CN",
        apiSetting: expect.objectContaining(setting.apiSetting),
      })
    );

    deferred.resolve({ trText: "修复译文" });
    await deferred.promise;
    manager.destroy();
  });

  // 基本設定關掉「沒有金鑰時改用 Google 翻譯」後，字幕也不能把文字送給 Google
  test.each([
    ["an old setting without the switch", {}, true],
    ["the switch on", { fallbackOnMissingKey: true }, true],
    ["the switch off", { fallbackOnMissingKey: false }, false],
  ])("follows the key fallback switch with %s", async (_, update, expected) => {
    const deferred = createDeferred();
    apiTranslate.mockReturnValue(deferred.promise);

    const videoEl = createVideoElement();
    const failedSubtitle = {
      ...subtitle,
      translation: "",
      _translateFailed: true,
    };
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [failedSubtitle],
      setting: { ...setting, ...update },
    });

    manager.repairChunkTranslations([failedSubtitle]);

    expect(apiTranslate.mock.calls[0][0].fallbackOnMissingKey).toBe(expected);

    deferred.resolve({ trText: "譯文" });
    await deferred.promise;
    manager.destroy();
  });

  test("does not repair untranslated chunk subtitles immediately", () => {
    const videoEl = createVideoElement();
    const untranslatedSubtitle = {
      ...subtitle,
      translation: "",
    };
    const missingTranslationSubtitle = {
      start: 1000,
      end: 2000,
      text: "missing translation",
    };
    const draftSubtitle = {
      ...subtitle,
      start: 2000,
      end: 3000,
      translation: "draft translation",
      _isDraftTranslation: true,
    };
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [
        untranslatedSubtitle,
        missingTranslationSubtitle,
        draftSubtitle,
      ],
      setting,
    });

    manager.repairChunkTranslations([
      untranslatedSubtitle,
      missingTranslationSubtitle,
      draftSubtitle,
    ]);

    expect(apiTranslate).not.toHaveBeenCalled();
    manager.destroy();
  });

  test("streams repaired chunk translations to caption and list callback", async () => {
    const deferred = createDeferred();
    apiTranslate.mockImplementation(({ onStreamChunk }) => {
      onStreamChunk({ text: "补翻中", isComplete: false });
      return deferred.promise;
    });

    const videoEl = createVideoElement();
    const failedSubtitle = {
      ...subtitle,
      translation: "",
      _translateFailed: true,
    };
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [failedSubtitle],
      setting,
    });
    manager.onSubtitleUpdate = jest.fn();

    manager.start();
    manager.repairChunkTranslations([failedSubtitle]);
    await Promise.resolve();

    expect(
      document.querySelector(".kiss-caption-window").textContent
    ).toContain("补翻中");
    expect(manager.onSubtitleUpdate).toHaveBeenCalledWith({
      start: 0,
      end: 1000,
      text: "hello world",
      translation: "补翻中",
    });

    deferred.resolve({ trText: "补翻完成" });
    await deferred.promise;
    await Promise.resolve();

    expect(
      document.querySelector(".kiss-caption-window").textContent
    ).toContain("补翻完成");

    manager.destroy();
  });

  test("skips chunk subtitles that are already translating", () => {
    const videoEl = createVideoElement();
    const translatingSubtitle = {
      ...subtitle,
      translation: "",
      _translateFailed: true,
      isTranslating: true,
    };
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [translatingSubtitle],
      setting,
    });

    manager.repairChunkTranslations([translatingSubtitle]);

    expect(apiTranslate).not.toHaveBeenCalled();
    manager.destroy();
  });

  test("reports playback lookahead window for lazy AI segmentation", () => {
    const videoEl = createVideoElement();
    const onSubtitleTimeWindow = jest.fn();
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "浣犲ソ涓栫晫" }],
      setting: {
        ...setting,
        preTrans: 45,
        onSubtitleTimeWindow,
      },
    });

    manager.start();
    expect(onSubtitleTimeWindow).toHaveBeenCalledWith({
      currentTimeMs: 0,
      preTrans: 45,
    });

    videoEl.currentTime = 12;
    manager.onTimeUpdate();

    expect(onSubtitleTimeWindow).toHaveBeenLastCalledWith({
      currentTimeMs: 12000,
      preTrans: 45,
    });
    manager.destroy();
  });

  test("floats low captions above visible player controls and sinks back when hidden", async () => {
    const videoEl = createVideoElement({ playerHeight: 400 });
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
      setting,
    });

    manager.start();
    expect(getCaptionBottom()).toBe(20);

    setControlBarVisible(videoEl, true);
    await waitForMutationObserver();
    expect(getCaptionBottom()).toBe(60);

    setControlBarVisible(videoEl, false);
    await waitForMutationObserver();
    expect(getCaptionBottom()).toBe(20);

    manager.destroy();
  });

  test("keeps high captions fixed when player controls toggle", async () => {
    const videoEl = createVideoElement({ playerHeight: 1600 });
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
      setting,
    });

    manager.start();
    expect(getCaptionBottom()).toBe(80);

    setControlBarVisible(videoEl, true);
    await waitForMutationObserver();
    expect(getCaptionBottom()).toBe(80);

    setControlBarVisible(videoEl, false);
    await waitForMutationObserver();
    expect(getCaptionBottom()).toBe(80);

    manager.destroy();
  });

  test("does not treat a click without movement as a drag position update", () => {
    const videoEl = createVideoElement({ playerHeight: 400 });
    setControlBarVisible(videoEl, true);
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
      setting,
    });

    manager.start();
    const handle = document.querySelector(".kiss-caption-window");

    expect(getCaptionBottom()).toBe(60);

    handle.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, clientY: 100 })
    );
    document.dispatchEvent(new MouseEvent("mouseup", { clientY: 100 }));

    expect(getCaptionBottom()).toBe(60);

    manager.destroy();
  });

  test("treats dragged position as the hidden-controls bottom and floats after drag ends", async () => {
    const videoEl = createVideoElement({ playerHeight: 400 });
    setControlBarVisible(videoEl, true);
    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
      setting,
    });

    manager.start();
    const paper = document.querySelector(".kiss-caption-paper");
    const container = document.querySelector(".kiss-caption-container");
    const handle = document.querySelector(".kiss-caption-window");

    Object.defineProperty(container, "clientHeight", {
      value: 400,
      configurable: true,
    });
    Object.defineProperty(paper, "offsetHeight", {
      value: 40,
      configurable: true,
    });
    container.getBoundingClientRect = () => ({ bottom: 400 });
    paper.getBoundingClientRect = () => ({
      bottom: 400 - getCaptionBottom(),
    });

    expect(getCaptionBottom()).toBe(60);

    handle.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, clientY: 100 })
    );
    document.dispatchEvent(new MouseEvent("mousemove", { clientY: 130 }));

    expect(getCaptionBottom()).toBe(30);

    document.dispatchEvent(new MouseEvent("mouseup", { clientY: 130 }));

    expect(getCaptionBottom()).toBe(70);

    setControlBarVisible(videoEl, false);
    await waitForMutationObserver();
    expect(getCaptionBottom()).toBe(30);

    manager.destroy();
  });

  // 滑鼠停著約 3 秒後，YouTube 的控制列自己收起來。以前字幕這時會往下掉、離開滑鼠：
  // 正在看的單字說明不見、影片自己接著播，想拖的字幕也從手上掉走
  describe("滑鼠停在字幕上時，控制列收起來字幕也留在原地", () => {
    const RAISED = 60; // 控制列在的時候：20 加上控制列的高度 40
    const RESTING = 20;

    function startUnderVisibleControls(extraSetting = {}) {
      const videoEl = createVideoElement({ playerHeight: 400 });
      setControlBarVisible(videoEl, true);
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
        setting: { ...setting, ...extraSetting },
      });
      manager.start();
      expect(getCaptionBottom()).toBe(RAISED);
      const captionWindow = document.querySelector(".kiss-caption-window");
      return {
        videoEl,
        manager,
        captionWindow,
        movePointer: (type) => moveMouse(captionWindow, type),
        toggleControls: async (isVisible) => {
          setControlBarVisible(videoEl, isVisible);
          await waitForMutationObserver();
        },
      };
    }

    test.each([
      ["沒開停留查字", {}],
      ["開著停留查字", { hoverLookupMode: "on", allowThirdPartyLookups: true }],
    ])("%s：滑鼠移開才往下放", async (_, extraSetting) => {
      const { manager, movePointer, toggleControls } =
        startUnderVisibleControls(extraSetting);

      movePointer("pointerenter");
      await toggleControls(false);
      expect(getCaptionBottom()).toBe(RAISED);

      movePointer("pointerleave");
      expect(getCaptionBottom()).toBe(RESTING);
      manager.destroy();
    });

    test("字幕自己跑到沒有動的滑鼠底下：不算停在上面，照常往下放", async () => {
      const { manager, captionWindow, movePointer, toggleControls } =
        startUnderVisibleControls();

      slideUnderMouse(captionWindow);
      await toggleControls(false);
      expect(getCaptionBottom()).toBe(RESTING);

      // 真的動了就和平常一樣留在原地
      await toggleControls(true);
      movePointer("pointerenter");
      await toggleControls(false);
      expect(getCaptionBottom()).toBe(RAISED);
      manager.destroy();
    });

    test("滑鼠還在字幕上，使用者按了播放：看完了，字幕照常往下放", async () => {
      const { videoEl, manager, movePointer, toggleControls } =
        startUnderVisibleControls();
      movePointer("pointerenter");
      await toggleControls(false);
      expect(getCaptionBottom()).toBe(RAISED);

      Object.defineProperty(videoEl, "paused", { value: false });
      videoEl.dispatchEvent(new Event("play"));

      expect(getCaptionBottom()).toBe(RESTING);
      manager.destroy();
    });

    // 字幕在下面時，進度條透明的邊會蓋住字，滑鼠碰不到：往上移不能等
    test("控制列出現時照常馬上往上移", async () => {
      const { manager, movePointer, toggleControls } =
        startUnderVisibleControls();
      await toggleControls(false);
      movePointer("pointerenter");

      await toggleControls(true);

      expect(getCaptionBottom()).toBe(RAISED);
      manager.destroy();
    });

    test("移開之前控制列又出現了：字幕從頭到尾沒有動", async () => {
      const { manager, movePointer, toggleControls } =
        startUnderVisibleControls();
      movePointer("pointerenter");
      await toggleControls(false);
      expect(getCaptionBottom()).toBe(RAISED);
      await toggleControls(true);

      movePointer("pointerleave");

      expect(getCaptionBottom()).toBe(RAISED);
      await toggleControls(false);
      expect(getCaptionBottom()).toBe(RESTING);
      manager.destroy();
    });

    // 兩句之間、播廣告時字幕框直接藏起來，不會有 pointerleave
    test.each([
      [
        "這一句播完、下一句還沒開始",
        ({ videoEl, manager }) => {
          videoEl.currentTime = 5;
          manager.onTimeUpdate();
        },
        ({ videoEl, manager }) => {
          videoEl.currentTime = 0;
          manager.onTimeUpdate();
        },
      ],
      [
        "開始播廣告",
        ({ manager }) => manager.setIsAdPlaying(true),
        ({ manager }) => manager.setIsAdPlaying(false),
      ],
    ])("字幕框藏起來（%s）：當作已經移開", async (_, hide, show) => {
      const context = startUnderVisibleControls();
      const { manager, movePointer, toggleControls } = context;
      movePointer("pointerenter");
      await toggleControls(false);

      hide(context);
      expect(getCaptionBottom()).toBe(RESTING);

      // 之後控制列出現、收起都照常
      show(context);
      await toggleControls(true);
      expect(getCaptionBottom()).toBe(RAISED);
      await toggleControls(false);
      expect(getCaptionBottom()).toBe(RESTING);
      manager.destroy();
    });

    test("播放器大小改變時照常重算", async () => {
      let resize;
      global.ResizeObserver = class {
        constructor(callback) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      };
      const { videoEl, manager, movePointer, toggleControls } =
        startUnderVisibleControls();
      movePointer("pointerenter");
      await toggleControls(false);

      Object.defineProperty(
        videoEl.closest(".html5-video-player"),
        "clientHeight",
        { value: 800, configurable: true }
      );
      resize([]);
      delete global.ResizeObserver;

      expect(getCaptionBottom()).toBe(40);
      manager.destroy();
    });

    describe("正在拖字幕", () => {
      const mouse = (target, type, clientY) =>
        target.dispatchEvent(new MouseEvent(type, { button: 0, clientY }));

      function startDragging() {
        const context = startUnderVisibleControls();
        const paper = document.querySelector(".kiss-caption-paper");
        const container = document.querySelector(".kiss-caption-container");
        Object.defineProperty(container, "clientHeight", { value: 400 });
        container.getBoundingClientRect = () => ({ bottom: 400 });
        paper.getBoundingClientRect = () => ({
          bottom: 400 - getCaptionBottom(),
        });
        mouse(context.captionWindow, "mousedown", 500);
        return context;
      }

      test("控制列收起來也不會從手上掉走，放開的地方就是字幕的位置", async () => {
        const { manager, toggleControls } = startDragging();
        mouse(document, "mousemove", 460);
        expect(getCaptionBottom()).toBe(100);

        await toggleControls(false);
        expect(getCaptionBottom()).toBe(100);

        mouse(document, "mouseup", 460);
        expect(getCaptionBottom()).toBe(100);
        manager.destroy();
      });

      test("按著沒有拖、控制列收起來：放開才往下放", async () => {
        const { manager, toggleControls } = startDragging();
        await toggleControls(false);
        expect(getCaptionBottom()).toBe(RAISED);

        mouse(document, "mouseup", 500);

        expect(getCaptionBottom()).toBe(RESTING);
        manager.destroy();
      });
    });

    test("在字幕上按一下就移開：放下去的字幕不會又被放回上面", async () => {
      jest.useFakeTimers();
      const { manager, captionWindow, movePointer, toggleControls } =
        startUnderVisibleControls();
      movePointer("pointerenter");
      captionWindow.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
      document.dispatchEvent(new MouseEvent("mouseup", {}));
      await toggleControls(false);
      movePointer("pointerleave");

      jest.advanceTimersByTime(1000);
      jest.useRealTimers();

      expect(getCaptionBottom()).toBe(RESTING);
      manager.destroy();
    });

    test("字幕拿掉之後，拖到一半才放開滑鼠也不會出錯", async () => {
      const { manager, captionWindow, movePointer } =
        startUnderVisibleControls();
      movePointer("pointerenter");
      captionWindow.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));

      manager.destroy();

      expect(() =>
        document.dispatchEvent(new MouseEvent("mouseup", {}))
      ).not.toThrow();
      expect(document.querySelector(".kiss-caption-window")).toBeNull();
    });
  });

  // 字幕框的位置記成「離播放器底部的距離佔播放器高度的比例」：換影片、全螢幕、劇院模式都留在同樣的相對位置
  describe("remembered caption position", () => {
    let resizeObservers;

    // jsdom 沒有 ResizeObserver：用替身記下回呼，測試裡自己觸發「播放器大小變了」
    function mockResizeObserver() {
      resizeObservers = [];
      global.ResizeObserver = class {
        constructor(callback) {
          this.callback = callback;
          this.observed = [];
          this.disconnected = false;
          resizeObservers.push(this);
        }

        observe(element) {
          this.observed.push(element);
        }

        disconnect() {
          this.disconnected = true;
        }
      };
    }

    function resizePlayer(videoEl, height) {
      const player = videoEl.closest(".html5-video-player");
      Object.defineProperty(player, "clientHeight", {
        value: height,
        configurable: true,
      });
      resizeObservers.forEach((observer) => observer.callback([]));
    }

    function createManager({ playerHeight = 400, ...extraSetting } = {}) {
      const videoEl = createVideoElement({ playerHeight });
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
        setting: { ...setting, ...extraSetting },
      });
      return { videoEl, manager };
    }

    // 把字幕框從現在的位置拖到離底部 bottomPx 的地方（控制列藏著時）
    function dragCaptionTo(bottomPx, { containerHeight = 400 } = {}) {
      const paper = document.querySelector(".kiss-caption-paper");
      const container = document.querySelector(".kiss-caption-container");
      const handle = document.querySelector(".kiss-caption-window");
      Object.defineProperty(container, "clientHeight", {
        value: containerHeight,
        configurable: true,
      });
      container.getBoundingClientRect = () => ({ bottom: containerHeight });
      paper.getBoundingClientRect = () => ({
        bottom: containerHeight - getCaptionBottom(),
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

    afterEach(() => {
      delete global.ResizeObserver;
    });

    test("starts at the saved position instead of the default", () => {
      const { manager } = createManager({ captionBottomRatio: 0.25 });

      manager.start();

      expect(getCaptionBottom()).toBe(100);
      manager.destroy();
    });

    test.each([
      ["a string", "0.25"],
      ["NaN", NaN],
      ["a negative number", -0.1],
      ["more than the whole player", 1.5],
      ["null", null],
      ["an object", { bottomRatio: 0.25 }],
    ])("a saved value that is %s falls back to the default", (_, value) => {
      const { manager } = createManager({ captionBottomRatio: value });

      manager.start();

      expect(getCaptionBottom()).toBe(20);
      manager.destroy();
    });

    test("a drag reports the new position as a share of the player height", () => {
      const onCaptionPositionChange = jest.fn();
      const { manager } = createManager({ onCaptionPositionChange });
      manager.start();

      dragCaptionTo(100);

      expect(getCaptionBottom()).toBe(100);
      expect(onCaptionPositionChange).toHaveBeenCalledTimes(1);
      expect(onCaptionPositionChange).toHaveBeenCalledWith(0.25);
      manager.destroy();
    });

    test("a click without movement reports nothing", () => {
      const onCaptionPositionChange = jest.fn();
      const { manager } = createManager({ onCaptionPositionChange });
      manager.start();
      const handle = document.querySelector(".kiss-caption-window");

      handle.dispatchEvent(
        new MouseEvent("mousedown", { button: 0, clientY: 100 })
      );
      document.dispatchEvent(new MouseEvent("mouseup", { clientY: 100 }));

      expect(onCaptionPositionChange).not.toHaveBeenCalled();
      manager.destroy();
    });

    test("with the control bar showing, the reported position is the one without the lift", () => {
      const onCaptionPositionChange = jest.fn();
      const { videoEl, manager } = createManager({ onCaptionPositionChange });
      setControlBarVisible(videoEl, true);
      manager.start();
      expect(getCaptionBottom()).toBe(60);

      // 拖到離底部 30 的地方：太靠近控制列，放開後往上浮 40；記住的是沒有浮起來的 30
      dragCaptionTo(30);

      expect(getCaptionBottom()).toBe(70);
      expect(onCaptionPositionChange).toHaveBeenCalledWith(30 / 400);
      manager.destroy();
    });

    test("keeps the same relative position when the player changes size", () => {
      mockResizeObserver();
      const { videoEl, manager } = createManager({
        playerHeight: 1080,
        captionBottomRatio: 0.5,
      });
      manager.start();
      expect(getCaptionBottom()).toBe(540);
      expect(resizeObservers[0].observed).toEqual([
        videoEl.closest(".html5-video-player"),
      ]);

      resizePlayer(videoEl, 480);

      expect(getCaptionBottom()).toBe(240);
      manager.destroy();
    });

    // 以前記的是像素：全螢幕拖到 600，退出後 480 高的播放器裡字幕在畫面外，看不到也拖不回來
    test("a position dragged in fullscreen stays inside the player after leaving fullscreen", () => {
      mockResizeObserver();
      const { videoEl, manager } = createManager({ playerHeight: 1080 });
      manager.start();

      dragCaptionTo(600, { containerHeight: 1080 });
      expect(getCaptionBottom()).toBe(600);

      resizePlayer(videoEl, 480);

      expect(getCaptionBottom()).toBeCloseTo((600 / 1080) * 480, 5);
      expect(getCaptionBottom()).toBeLessThan(480);
      manager.destroy();
    });

    test("the lift above the control bar follows the new size and the new bar height", async () => {
      mockResizeObserver();
      const { videoEl, manager } = createManager({
        playerHeight: 1600,
        captionBottomRatio: 0.1,
      });
      setControlBarVisible(videoEl, true);
      manager.start();
      // 160 離控制列夠遠，不用浮起來
      expect(getCaptionBottom()).toBe(160);

      // 縮小後變成 40，控制列也變成 60 高：太近了，要浮起來
      videoEl
        .closest(".html5-video-player")
        .querySelector(".ytp-left-controls").style.height = "60px";
      resizePlayer(videoEl, 400);
      expect(getCaptionBottom()).toBe(100);

      setControlBarVisible(videoEl, false);
      await waitForMutationObserver();
      expect(getCaptionBottom()).toBe(40);
      manager.destroy();
    });

    describe("when the caption would stick out of the player", () => {
      let offsetHeight;

      // 跟瀏覽器一樣：字幕框藏著時量到的高度是 0，顯示時才量得到
      beforeEach(() => {
        offsetHeight = Object.getOwnPropertyDescriptor(
          HTMLElement.prototype,
          "offsetHeight"
        );
        Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
          configurable: true,
          get() {
            return this.classList.contains("kiss-caption-paper") &&
              this.style.display !== "none"
              ? 60
              : 0;
          },
        });
      });

      afterEach(() => {
        Object.defineProperty(
          HTMLElement.prototype,
          "offsetHeight",
          offsetHeight
        );
      });

      test("it is pulled back so the whole box stays inside", () => {
        mockResizeObserver();
        const { videoEl, manager } = createManager({
          playerHeight: 1000,
          captionBottomRatio: 0.9,
        });
        manager.start();
        expect(getCaptionBottom()).toBe(900);

        // 縮到 400：照比例是 360，但字幕框高 60，最多只能到 340
        resizePlayer(videoEl, 400);

        expect(getCaptionBottom()).toBe(340);
        manager.destroy();
      });

      test("a size change while the box is hidden is corrected when the box shows again", () => {
        mockResizeObserver();
        const { videoEl, manager } = createManager({
          playerHeight: 1000,
          captionBottomRatio: 0.9,
        });
        // 這個時間點沒有字幕，字幕框是藏起來的
        videoEl.currentTime = 5;
        manager.start();

        resizePlayer(videoEl, 400);
        expect(getCaptionBottom()).toBe(360);

        videoEl.currentTime = 0.5;
        manager.onTimeUpdate();

        expect(getCaptionLines()).toEqual(["hello world", "你好世界"]);
        expect(getCaptionBottom()).toBe(340);
        manager.destroy();
      });

      test("the remembered share is kept, so a bigger player gets the original place back", () => {
        mockResizeObserver();
        const { videoEl, manager } = createManager({
          playerHeight: 1000,
          captionBottomRatio: 0.9,
        });
        manager.start();
        resizePlayer(videoEl, 400);
        expect(getCaptionBottom()).toBe(340);

        resizePlayer(videoEl, 1000);

        expect(getCaptionBottom()).toBe(900);
        manager.destroy();
      });
    });

    test("the box gets a position even when the control bar is not there", () => {
      const videoEl = createVideoElement({ playerHeight: 400 });
      document.querySelector(".ytp-left-controls").remove();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle, translation: "你好世界" }],
        setting: { ...setting, captionBottomRatio: 0.25 },
      });

      manager.start();

      expect(getCaptionBottom()).toBe(100);
      manager.destroy();
    });

    test("a saved position that arrives late is applied", () => {
      const { manager } = createManager();
      manager.start();
      expect(getCaptionBottom()).toBe(20);

      manager.setCaptionBottomRatio(0.25);

      expect(getCaptionBottom()).toBe(100);
      manager.destroy();
    });

    test("a late saved position that is not a usable number is ignored", () => {
      const { manager } = createManager({ captionBottomRatio: 0.25 });
      manager.start();

      manager.setCaptionBottomRatio("0.5");
      manager.setCaptionBottomRatio(NaN);
      manager.setCaptionBottomRatio(2);

      expect(getCaptionBottom()).toBe(100);
      manager.destroy();
    });

    test("a late saved position does not override what the viewer just dragged", () => {
      mockResizeObserver();
      const { videoEl, manager } = createManager();
      manager.start();
      dragCaptionTo(100);

      manager.setCaptionBottomRatio(0.5);

      expect(getCaptionBottom()).toBe(100);
      // 之後播放器大小改變，用的也是拖出來的位置
      resizePlayer(videoEl, 800);
      expect(getCaptionBottom()).toBe(200);
      manager.destroy();
    });

    // 播放器選單的「字幕大小」：倍率套在字幕框上，設定頁自訂的樣式不動
    describe("字幕大小", () => {
      const captionWindow = () =>
        document.querySelector(".kiss-caption-window");

      test.each([
        ["沒調過", undefined],
        ["存的是 100%", 1],
        ["存的值不認得", 1.2],
        ["存的不是數字", "1.5"],
      ])("%s：不加任何樣式，和以前一模一樣", (_, captionZoom) => {
        const { manager } = createManager({
          captionZoom,
          windowStyle: "color: white;",
        });

        manager.start();

        expect(captionWindow().style.zoom).toBeFalsy();
        expect(captionWindow().style.color).toBe("white");
        manager.destroy();
      });

      test("一開始就用存下來的大小", () => {
        const { manager } = createManager({ captionZoom: 1.5 });

        manager.start();

        expect(captionWindow().style.zoom).toBe("1.5");
        manager.destroy();
      });

      test("改了馬上變，調回 100% 就拿掉", () => {
        const { manager } = createManager();
        manager.start();

        manager.setCaptionZoom(1.3);
        expect(captionWindow().style.zoom).toBe("1.3");

        manager.setCaptionZoom(1);
        expect(captionWindow().style.zoom).toBe("");
        manager.destroy();
      });

      // 直接換掉的話，寫了 1.5 倍的人按「＋」（115%）字幕反而變小
      test("使用者在設定頁自己寫了 zoom：以它為準再放大，調回 100% 時和原本一樣", () => {
        const { manager } = createManager({ captionZoom: 1 });
        // jsdom 不認得 cssText 裡的 zoom：直接放上去代替
        const setCssText = Object.getOwnPropertyDescriptor(
          CSSStyleDeclaration.prototype,
          "cssText"
        ).set;
        const spy = jest
          .spyOn(CSSStyleDeclaration.prototype, "cssText", "set")
          .mockImplementation(function setWithZoom(text) {
            setCssText.call(this, text);
            this.zoom = "1.1";
          });
        manager.start();
        spy.mockRestore();
        expect(captionWindow().style.zoom).toBe("1.1");

        manager.setCaptionZoom(1.5);
        expect(captionWindow().style.zoom).toBe("1.65");
        manager.setCaptionZoom(1);
        expect(captionWindow().style.zoom).toBe("1.1");
        manager.destroy();
      });

      test("字幕還沒畫出來就改大小：畫出來時就是那個大小", () => {
        const { manager } = createManager();

        manager.setCaptionZoom(1.75);
        manager.start();

        expect(captionWindow().style.zoom).toBe("1.75");
        manager.destroy();
      });

      describe("變高之後", () => {
        let offsetHeight;
        let lineHeight;

        // 字幕框的高度跟著倍率變；lineHeight 是這一句在 100% 時的高度
        beforeEach(() => {
          lineHeight = 60;
          offsetHeight = Object.getOwnPropertyDescriptor(
            HTMLElement.prototype,
            "offsetHeight"
          );
          Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
            configurable: true,
            get() {
              if (
                !this.classList.contains("kiss-caption-paper") ||
                this.style.display === "none"
              ) {
                return 0;
              }
              return lineHeight * Number(captionWindow().style.zoom || 1);
            },
          });
        });

        afterEach(() => {
          Object.defineProperty(
            HTMLElement.prototype,
            "offsetHeight",
            offsetHeight
          );
        });

        test("放在上面的字幕不會超出播放器，調小又回到原本的地方", () => {
          const { manager } = createManager({ captionBottomRatio: 0.8 });
          manager.start();
          expect(getCaptionBottom()).toBe(320);

          manager.setCaptionZoom(2);
          expect(getCaptionBottom()).toBe(400 - 120);

          manager.setCaptionZoom(1);
          expect(getCaptionBottom()).toBe(320);
          manager.destroy();
        });

        test("下一句比較長、折成好幾行時也不會超出，換回短句又回到原本的地方", () => {
          const videoEl = createVideoElement({ playerHeight: 400 });
          const manager = new BilingualSubtitleManager({
            videoEl,
            formattedSubtitles: [
              { start: 0, end: 1000, text: "short", translation: "短" },
              { start: 1000, end: 2000, text: "long", translation: "長" },
            ],
            setting: { ...setting, captionBottomRatio: 0.8 },
          });
          manager.start();
          expect(getCaptionBottom()).toBe(320);

          lineHeight = 200;
          videoEl.currentTime = 1.5;
          manager.onTimeUpdate();
          expect(getCaptionBottom()).toBe(200);

          lineHeight = 60;
          videoEl.currentTime = 0.5;
          manager.onTimeUpdate();
          expect(getCaptionBottom()).toBe(320);
          manager.destroy();
        });

        test("為了讓開控制列往上移時，也不會從上面跑出去", () => {
          const { videoEl, manager } = createManager({ captionZoom: 2 });
          lineHeight = 190;
          setControlBarVisible(videoEl, true);

          manager.start();

          // 20 加上控制列 40 是 60，但字幕框高 380，最多只能到 20
          expect(getCaptionBottom()).toBe(20);
          manager.destroy();
        });

        test("換句子時，滑鼠還停在上面的字幕留在原地", async () => {
          const videoEl = createVideoElement({ playerHeight: 400 });
          setControlBarVisible(videoEl, true);
          const manager = new BilingualSubtitleManager({
            videoEl,
            formattedSubtitles: [
              { start: 0, end: 1000, text: "one", translation: "一" },
              { start: 1000, end: 2000, text: "two", translation: "二" },
            ],
            setting,
          });
          manager.start();
          moveMouse(captionWindow(), "pointerenter");
          setControlBarVisible(videoEl, false);
          await waitForMutationObserver();
          expect(getCaptionBottom()).toBe(60);

          videoEl.currentTime = 1.5;
          manager.onTimeUpdate();

          expect(getCaptionLines()).toEqual(["two", "二"]);
          expect(getCaptionBottom()).toBe(60);
          manager.destroy();
        });

        test("正在拖的時候換句子，字幕不會從手上跳走", () => {
          const videoEl = createVideoElement({ playerHeight: 400 });
          const manager = new BilingualSubtitleManager({
            videoEl,
            formattedSubtitles: [
              { start: 0, end: 1000, text: "one", translation: "一" },
              { start: 1000, end: 2000, text: "two", translation: "二" },
            ],
            setting,
          });
          manager.start();
          const container = document.querySelector(".kiss-caption-container");
          const paper = document.querySelector(".kiss-caption-paper");
          Object.defineProperty(container, "clientHeight", { value: 400 });
          container.getBoundingClientRect = () => ({ bottom: 400 });
          paper.getBoundingClientRect = () => ({
            bottom: 400 - getCaptionBottom(),
          });
          captionWindow().dispatchEvent(
            new MouseEvent("mousedown", { button: 0, clientY: 500 })
          );
          document.dispatchEvent(new MouseEvent("mousemove", { clientY: 420 }));
          expect(getCaptionBottom()).toBe(100);

          videoEl.currentTime = 1.5;
          manager.onTimeUpdate();
          expect(getCaptionLines()).toEqual(["two", "二"]);
          expect(getCaptionBottom()).toBe(100);

          document.dispatchEvent(new MouseEvent("mouseup", {}));
          expect(getCaptionBottom()).toBe(100);
          manager.destroy();
        });
      });
    });

    test("stops watching the player size when destroyed", () => {
      mockResizeObserver();
      const { videoEl, manager } = createManager();
      manager.start();

      manager.destroy();

      expect(resizeObservers[0].disconnected).toBe(true);
      // 已經排進去的回呼晚一步才跑也不能出錯
      expect(() => resizePlayer(videoEl, 800)).not.toThrow();
    });
  });

  // 關掉再打開 CC、切換「顯示原字幕」都會銷毀管理器再建一個新的，字幕物件則沿用
  describe("lines that were being translated when the manager was destroyed", () => {
    test("the next manager translates them again instead of leaving them stuck", async () => {
      const first = createDeferred();
      apiTranslate.mockReturnValueOnce(first.promise);
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];

      const managerA = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting,
      });
      managerA.start();
      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(shared[0].isTranslating).toBe(true);

      managerA.destroy();
      expect(shared[0].isTranslating).toBe(false);

      const second = createDeferred();
      apiTranslate.mockReturnValueOnce(second.promise);
      const managerB = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting,
      });
      managerB.start();
      expect(apiTranslate).toHaveBeenCalledTimes(2);

      second.resolve({ trText: "你好世界" });
      await flush();

      expect(shared[0].translation).toBe("你好世界");
      expect(shared[0].isTranslating).toBe(false);
      expect(getCaptionLines()).toEqual(["hello world", "你好世界"]);
      managerB.destroy();
    });

    test("the old request finishing late does not disturb the new manager's request", async () => {
      const first = createDeferred();
      apiTranslate.mockReturnValueOnce(first.promise);
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];

      const managerA = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting,
      });
      managerA.start();
      managerA.destroy();

      const second = createDeferred();
      apiTranslate.mockReturnValueOnce(second.promise);
      const managerB = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting,
      });
      managerB.start();

      // 舊請求被中止後才結束（也可能照常回來）：都不能動到新管理器的「翻譯中」標記與結果
      first.resolve({ trText: "過期的譯文" });
      await flush();
      expect(shared[0].isTranslating).toBe(true);
      expect(shared[0].translation).toBe("");

      managerB.onTimeUpdate();
      expect(apiTranslate).toHaveBeenCalledTimes(2);

      second.resolve({ trText: "你好世界" });
      await flush();
      expect(shared[0].translation).toBe("你好世界");
      managerB.destroy();
    });

    test("a translation for text that changed while in flight is dropped", async () => {
      const deferred = createDeferred();
      apiTranslate.mockReturnValueOnce(deferred.promise);
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting,
      });
      manager.start();

      // AI 斷句的完整結果回來，就地改了同一句的原文
      shared[0].text = "hello brave new world";
      deferred.resolve({ trText: "你好世界" });
      await flush();

      expect(shared[0].translation).toBe("");
      expect(shared[0].isTranslating).toBe(false);
      manager.destroy();
    });
  });

  describe("translation failures", () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    test("shows a localized notice on the line instead of an English literal", async () => {
      apiTranslate.mockRejectedValue(httpError(500));
      const onTranslateError = jest.fn();
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30, onTranslateError },
      });
      manager.onSubtitleUpdate = jest.fn();

      manager.start();
      await flush();

      expect(getCaptionLines()).toEqual(["hello world", FAILED_TEXT]);
      expect(
        document.querySelectorAll(".kiss-caption-window p")[1].style.opacity
      ).toBe("0.6");
      // 說明只畫在畫面上：translation 欄位留空，清單與重翻的判斷都讀它
      expect(shared[0].translation).toBe("");
      expect(shared[0]._translateFailed).toBe(true);
      expect(shared[0].isTranslating).toBe(false);
      expect(manager.onSubtitleUpdate).toHaveBeenLastCalledWith({
        start: 0,
        end: 1000,
        text: "hello world",
        translation: "",
        failed: true,
      });
      expect(onTranslateError).toHaveBeenCalledTimes(1);
      expect(onTranslateError).toHaveBeenCalledWith(expect.any(Error), {
        permanent: false,
      });
      expect(document.body.textContent).not.toContain("Translation failed");
      manager.destroy();
    });

    test("uses the interface language for the notice", async () => {
      apiTranslate.mockRejectedValue(httpError(500));
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle }],
        setting: { ...setting, throttleTrans: 30, uiLang: "en" },
      });

      manager.start();
      await flush();

      expect(getCaptionLines()).toEqual([
        "hello world",
        "(This line could not be translated)",
      ]);
      manager.destroy();
    });

    test("shows the original with the notice even in translation-only mode", async () => {
      apiTranslate.mockRejectedValue(httpError(500));
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle }],
        setting: { ...setting, throttleTrans: 30, isBilingual: false },
      });

      manager.start();
      await flush();

      expect(getCaptionLines()).toEqual(["hello world", FAILED_TEXT]);
      manager.destroy();
    });

    test("retries a failed line once, no sooner than the next throttle interval", async () => {
      jest.useFakeTimers();
      apiTranslate.mockRejectedValue(httpError(500));
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });

      manager.start();
      await flush();
      expect(apiTranslate).toHaveBeenCalledTimes(1);

      // AI 斷句每回來一句都會強制觸發預翻譯：時間還沒到，不能重送
      manager.appendSubtitles(shared);
      manager.repairChunkTranslations(shared);
      jest.advanceTimersByTime(10000);
      manager.appendSubtitles(shared);
      expect(apiTranslate).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(20000);
      manager.onTimeUpdate();
      expect(apiTranslate).toHaveBeenCalledTimes(2);
      await flush();

      // 第二次也失敗：這個管理器不再重送這一句
      jest.advanceTimersByTime(120000);
      manager.onTimeUpdate();
      manager.appendSubtitles(shared);
      manager.repairChunkTranslations(shared);
      expect(apiTranslate).toHaveBeenCalledTimes(2);
      expect(getCaptionLines()).toEqual(["hello world", FAILED_TEXT]);
      manager.destroy();
    });

    test("retries at the very next throttle tick, although the failure came back later than the request went out", async () => {
      jest.useFakeTimers();
      // 請求池自己先重試過，失敗要 2 秒後才回來
      apiTranslate.mockImplementation(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => reject(httpError(500)), 2000);
          })
      );
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });
      // 模擬播放：每 250 毫秒一次 timeupdate
      const play = async (ms) => {
        for (let elapsed = 0; elapsed < ms; elapsed += 250) {
          jest.advanceTimersByTime(250);
          manager.onTimeUpdate();
          await flush();
        }
      };

      manager.start();
      await play(29000);
      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(shared[0]._translateFailed).toBe(true);

      // 送出後滿 30 秒的那個節流觸發點就重送，不是再等一個週期
      await play(1500);
      expect(apiTranslate).toHaveBeenCalledTimes(2);
      manager.destroy();
    });

    test("an appended line that just failed is not re-sent by a throttle tick a few seconds later", async () => {
      jest.useFakeTimers();
      apiTranslate.mockImplementation(() => Promise.reject(httpError(500)));
      const videoEl = createVideoElement();
      const shared = [];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });
      shared.push({ ...subtitle });
      manager.start();
      await flush();
      expect(apiTranslate).toHaveBeenCalledTimes(1);

      // 第 28 秒 AI 斷句送來新的一句，馬上失敗
      jest.advanceTimersByTime(28000);
      const later = { start: 2000, end: 2900, text: "later", translation: "" };
      shared.push(later);
      manager.appendSubtitles([later]);
      await flush();
      expect(apiTranslate).toHaveBeenCalledTimes(2);

      // 第 30 秒的節流觸發點：只重送第一句，剛失敗 2 秒的那一句要等下一個週期
      jest.advanceTimersByTime(2000);
      manager.onTimeUpdate();
      expect(apiTranslate).toHaveBeenCalledTimes(3);
      expect(apiTranslate.mock.calls[2][0].text).toBe("hello world");
      manager.destroy();
    });

    test("a retry that succeeds replaces the notice with the translation", async () => {
      jest.useFakeTimers();
      apiTranslate
        .mockRejectedValueOnce(httpError(503))
        .mockResolvedValueOnce({ trText: "你好世界" });
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });
      manager.onSubtitleUpdate = jest.fn();

      manager.start();
      await flush();
      expect(getCaptionLines()).toEqual(["hello world", FAILED_TEXT]);

      jest.advanceTimersByTime(30000);
      manager.onTimeUpdate();
      await flush();

      expect(getCaptionLines()).toEqual(["hello world", "你好世界"]);
      expect(shared[0]._translateFailed).toBe(false);
      expect(manager.onSubtitleUpdate).toHaveBeenLastCalledWith({
        start: 0,
        end: 1000,
        text: "hello world",
        translation: "你好世界",
      });
      manager.destroy();
    });

    // 重送也一樣、或重送要多付一次錢的失敗：隔一個節流週期也不自動重送
    test.each([
      [
        "an AI service timeout",
        "OpenAI",
        () => new DOMException("signal timed out", "TimeoutError"),
      ],
      ["an AI service gateway timeout (504)", "OpenAI", () => httpError(504)],
      ["an AI service gateway timeout (524)", "OpenAI", () => httpError(524)],
      ["a request the service rejects (422)", "OpenAI", () => httpError(422)],
      ["a model that does not exist (404)", "OpenAI", () => httpError(404)],
      ["a bad request (400)", "Google", () => httpError(400)],
    ])("does not re-send a line after %s", async (_, apiType, makeError) => {
      jest.useFakeTimers();
      apiTranslate.mockImplementation(() => Promise.reject(makeError()));
      const onTranslateError = jest.fn();
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: {
          ...setting,
          apiSetting: { ...setting.apiSetting, apiType },
          throttleTrans: 30,
          onTranslateError,
        },
      });

      manager.start();
      await flush();
      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(shared[0]._translateFailed).toBe(true);
      // 這一句顯示失敗說明，但不是整個停止送出
      expect(onTranslateError).toHaveBeenCalledWith(expect.any(Error), {
        permanent: false,
      });

      jest.advanceTimersByTime(30000);
      manager.onTimeUpdate();
      manager.repairChunkTranslations(shared);
      jest.advanceTimersByTime(120000);
      manager.onTimeUpdate();
      await flush();
      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(getCaptionLines()).toEqual(["hello world", FAILED_TEXT]);
      manager.destroy();
    });

    // 一般翻譯服務的逾時、AI 服務的其他 5xx：照舊隔一個節流週期再送一次
    test.each([
      [
        "a timeout of a non-AI service",
        "Google",
        () => new DOMException("signal timed out", "TimeoutError"),
      ],
      ["a gateway timeout of a non-AI service", "Google", () => httpError(504)],
      ["an AI service server error (502)", "OpenAI", () => httpError(502)],
    ])("still re-sends a line once after %s", async (_, apiType, makeError) => {
      jest.useFakeTimers();
      apiTranslate.mockImplementation(() => Promise.reject(makeError()));
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: {
          ...setting,
          apiSetting: { ...setting.apiSetting, apiType },
          throttleTrans: 30,
        },
      });

      manager.start();
      await flush();
      expect(apiTranslate).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(30000);
      manager.onTimeUpdate();
      expect(apiTranslate).toHaveBeenCalledTimes(2);
      await flush();

      jest.advanceTimersByTime(120000);
      manager.onTimeUpdate();
      expect(apiTranslate).toHaveBeenCalledTimes(2);
      manager.destroy();
    });

    // 同一個分頁關掉整頁翻譯、重新掃描或凍結時，批次佇列會被清掉：還在排隊的句子根本沒送出
    test("a line dropped from the batch queue before it was sent is not a failure and goes out again", async () => {
      jest.useFakeTimers();
      const queue = getBatchQueue("subtitle-queue-cleared", jest.fn(), {
        batchInterval: 1000,
        batchSize: 10,
        batchLength: 1000,
      });
      apiTranslate
        .mockImplementationOnce(({ text }) => queue.addTask(text))
        .mockResolvedValue({ trText: "你好世界" });
      const onTranslateError = jest.fn();
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30, onTranslateError },
      });

      manager.start();
      expect(apiTranslate).toHaveBeenCalledTimes(1);
      clearAllBatchQueue();
      await flush();

      expect(onTranslateError).not.toHaveBeenCalled();
      expect(shared[0]._translateFailed).toBeUndefined();
      expect(shared[0].isTranslating).toBe(false);
      expect(getCaptionLines()).toEqual(["hello world", "..."]);

      // 下一次觸發預翻譯時照常送出
      jest.advanceTimersByTime(30000);
      manager.onTimeUpdate();
      await flush();
      expect(apiTranslate).toHaveBeenCalledTimes(2);
      expect(getCaptionLines()).toEqual(["hello world", "你好世界"]);
      manager.destroy();
    });

    test("a new manager gives lines that failed before a fresh try", async () => {
      apiTranslate.mockRejectedValue(httpError(500));
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const managerA = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });
      managerA.start();
      await flush();
      managerA.destroy();
      expect(shared[0]._translateFailed).toBe(true);

      apiTranslate.mockReset();
      apiTranslate.mockResolvedValue({ trText: "你好世界" });
      const managerB = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });
      managerB.start();
      await flush();

      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(getCaptionLines()).toEqual(["hello world", "你好世界"]);
      managerB.destroy();
    });

    test.each([
      ["a wrong key (401)", () => httpError(401)],
      ["a payment problem (402)", () => httpError(402)],
      [
        "used-up quota (429 insufficient_quota)",
        () => httpError(429, { error: { code: "insufficient_quota" } }),
      ],
      [
        "an account that is not active yet (429 billing_not_active)",
        () => httpError(429, { error: { code: "billing_not_active" } }),
      ],
      [
        "a reached spending limit (400 billing_hard_limit_reached)",
        () => httpError(400, { error: { code: "billing_hard_limit_reached" } }),
      ],
      ["a missing key", missingKeyError],
    ])(
      "stops sending lines for the rest of this manager after %s",
      async (_, makeError) => {
        jest.useFakeTimers();
        apiTranslate.mockImplementation(() => Promise.reject(makeError()));
        const onTranslateError = jest.fn();
        const videoEl = createVideoElement();
        const shared = makeSubtitles(3);
        const manager = new BilingualSubtitleManager({
          videoEl,
          formattedSubtitles: shared,
          setting: { ...setting, throttleTrans: 30, onTranslateError },
        });

        manager.start();
        // 同一批（預翻譯範圍內）的三句已經一起送出
        expect(apiTranslate).toHaveBeenCalledTimes(3);
        await flush();

        // 三句各失敗一次，只通知一次
        expect(onTranslateError).toHaveBeenCalledTimes(1);
        expect(onTranslateError).toHaveBeenCalledWith(expect.any(Error), {
          permanent: true,
        });

        // 之後進來的句子不再送出，也不重試
        const later = {
          start: 5000,
          end: 5900,
          text: "later line",
          translation: "",
        };
        shared.push(later);
        manager.appendSubtitles([later]);
        manager.repairChunkTranslations(shared);
        jest.advanceTimersByTime(300000);
        manager.onTimeUpdate();
        manager.onSeek();
        // 跳轉後要等使用者停下來才會再送翻譯（SEEK_SETTLE_MS）
        jest.advanceTimersByTime(SEEK_SETTLE_MS);
        expect(apiTranslate).toHaveBeenCalledTimes(3);

        // 沒送出的句子也顯示失敗說明，不是永遠的「...」
        videoEl.currentTime = 5.5;
        manager.onTimeUpdate();
        expect(getCaptionLines()).toEqual(["later line", FAILED_TEXT]);
        expect(later._translateFailed).toBeUndefined();
        manager.destroy();
      }
    );

    describe("key and permission errors that may not mean the whole service is unusable", () => {
      const twoKeys = {
        ...setting.apiSetting,
        key: "sk-test-AAAAAAAA,sk-test-BBBBBBBB",
      };
      const later = () => ({
        start: 50000,
        end: 50900,
        text: "later line",
        translation: "",
      });
      const permanentCalls = (onTranslateError) =>
        onTranslateError.mock.calls.filter(([, info]) => info.permanent);

      test("with several keys in rotation, one dead key does not stop the other lines", async () => {
        jest.useFakeTimers();
        // 兩把金鑰輪流用，壞的那一把回 401（很快），好的那一把晚一點才回來
        const good = [];
        let calls = 0;
        apiTranslate.mockImplementation(() => {
          calls += 1;
          if (calls <= 10 && calls % 2 === 1) {
            return Promise.reject(httpError(401));
          }
          const deferred = createDeferred();
          good.push(deferred);
          return deferred.promise;
        });
        const onTranslateError = jest.fn();
        const videoEl = createVideoElement();
        const shared = makeSubtitles(10);
        const manager = new BilingualSubtitleManager({
          videoEl,
          formattedSubtitles: shared,
          setting: {
            ...setting,
            apiSetting: twoKeys,
            throttleTrans: 30,
            onTranslateError,
          },
        });

        manager.start();
        expect(apiTranslate).toHaveBeenCalledTimes(10);
        // 五句 401 先回來：其他句子還在路上，不能就此認定兩把金鑰都壞了
        await flush();
        expect(permanentCalls(onTranslateError)).toEqual([]);
        expect(onTranslateError).toHaveBeenCalledWith(expect.any(Error), {
          permanent: false,
        });
        expect(getCaptionLines()).toEqual(["line 1", FAILED_TEXT]);

        good.forEach((deferred) => deferred.resolve({ trText: "譯文" }));
        await flush();
        expect(shared.filter((sub) => sub.translation === "譯文")).toHaveLength(
          5
        );

        // 有句子成功了：之後進來的句子照常送出（不用等下一個節流週期）
        const next = later();
        shared.push(next);
        manager.appendSubtitles([next]);
        expect(apiTranslate).toHaveBeenCalledTimes(11);
        good[5].resolve({ trText: "譯文" });
        await flush();
        expect(next.translation).toBe("譯文");

        // 輪到壞金鑰的句子，下一個節流週期各重送一次（換到另一把金鑰）
        jest.advanceTimersByTime(30000);
        manager.onTimeUpdate();
        expect(apiTranslate).toHaveBeenCalledTimes(16);
        good
          .slice(6)
          .forEach((deferred) => deferred.resolve({ trText: "譯文" }));
        await flush();
        expect(shared.every((sub) => sub.translation === "譯文")).toBe(true);
        expect(getCaptionLines()).toEqual(["line 1", "譯文"]);
        manager.destroy();
      });

      test("with several keys, sending stops once every key has failed twice over with no success", async () => {
        jest.useFakeTimers();
        apiTranslate.mockImplementation(() => Promise.reject(httpError(401)));
        const onTranslateError = jest.fn();
        const videoEl = createVideoElement();
        const shared = makeSubtitles(3);
        const manager = new BilingualSubtitleManager({
          videoEl,
          formattedSubtitles: shared,
          setting: {
            ...setting,
            apiSetting: twoKeys,
            throttleTrans: 30,
            onTranslateError,
          },
        });

        manager.start();
        await flush();
        // 三句失敗：兩把金鑰還沒輪滿兩圈，先不停
        expect(apiTranslate).toHaveBeenCalledTimes(3);
        expect(permanentCalls(onTranslateError)).toEqual([]);

        const fourth = later();
        shared.push(fourth);
        manager.appendSubtitles([fourth]);
        expect(apiTranslate).toHaveBeenCalledTimes(4);
        await flush();
        expect(permanentCalls(onTranslateError)).toHaveLength(1);

        // 停止之後不再送新的句子，也不重試
        const fifth = { ...later(), start: 52000, end: 52900 };
        shared.push(fifth);
        manager.appendSubtitles([fifth]);
        jest.advanceTimersByTime(300000);
        manager.onTimeUpdate();
        manager.onSeek();
        // 跳轉後要等使用者停下來才會再送翻譯（SEEK_SETTLE_MS）
        jest.advanceTimersByTime(SEEK_SETTLE_MS);
        expect(apiTranslate).toHaveBeenCalledTimes(4);
        videoEl.currentTime = 52.5;
        manager.onTimeUpdate();
        expect(getCaptionLines()).toEqual(["later line", FAILED_TEXT]);
        manager.destroy();
      });

      test("several keys on a service that does not rotate keys count as one key", async () => {
        apiTranslate.mockImplementation(() => Promise.reject(httpError(401)));
        const onTranslateError = jest.fn();
        const videoEl = createVideoElement();
        const manager = new BilingualSubtitleManager({
          videoEl,
          formattedSubtitles: makeSubtitles(2),
          setting: {
            ...setting,
            apiSetting: { ...twoKeys, apiType: "Google" },
            throttleTrans: 30,
            onTranslateError,
          },
        });

        manager.start();
        await flush();
        expect(onTranslateError).toHaveBeenCalledTimes(1);
        expect(onTranslateError).toHaveBeenCalledWith(expect.any(Error), {
          permanent: true,
        });
        manager.destroy();
      });

      test.each([
        ["a 403", () => httpError(403)],
        [
          "a 400 that mentions the API key",
          () => httpError(400, { error: { message: "Invalid API key" } }),
        ],
      ])(
        "%s on a single line does not stop the other lines",
        async (_, makeError) => {
          jest.useFakeTimers();
          // 被擋的那一句先回來，其他句子晚一點才成功
          const slow = [];
          apiTranslate.mockImplementation(({ text }) => {
            if (text === "line 2" || text === "line 3") {
              return Promise.reject(makeError());
            }
            const deferred = createDeferred();
            slow.push(deferred);
            return deferred.promise;
          });
          const onTranslateError = jest.fn();
          const videoEl = createVideoElement();
          const shared = makeSubtitles(4);
          const manager = new BilingualSubtitleManager({
            videoEl,
            formattedSubtitles: shared,
            setting: { ...setting, throttleTrans: 30, onTranslateError },
          });

          manager.start();
          await flush();
          slow.forEach((deferred) => deferred.resolve({ trText: "譯文" }));
          await flush();
          expect(permanentCalls(onTranslateError)).toEqual([]);
          expect(shared.map((sub) => sub.translation)).toEqual([
            "譯文",
            "",
            "",
            "譯文",
          ]);

          // 下一個節流週期只剩那兩句重送、又被擋：重試的失敗不累計，其他句子照常送出
          jest.advanceTimersByTime(30000);
          manager.onTimeUpdate();
          expect(apiTranslate).toHaveBeenCalledTimes(6);
          await flush();
          expect(permanentCalls(onTranslateError)).toEqual([]);

          const next = later();
          shared.push(next);
          manager.appendSubtitles([next]);
          expect(apiTranslate).toHaveBeenCalledTimes(7);
          expect(apiTranslate.mock.calls[6][0].text).toBe("later line");
          manager.destroy();
        }
      );

      test("403 on every line stops sending once the whole batch has come back", async () => {
        jest.useFakeTimers();
        apiTranslate.mockImplementation(() => Promise.reject(httpError(403)));
        const onTranslateError = jest.fn();
        const videoEl = createVideoElement();
        const shared = makeSubtitles(3);
        const manager = new BilingualSubtitleManager({
          videoEl,
          formattedSubtitles: shared,
          setting: { ...setting, throttleTrans: 30, onTranslateError },
        });

        manager.start();
        await flush();
        expect(apiTranslate).toHaveBeenCalledTimes(3);
        expect(permanentCalls(onTranslateError)).toHaveLength(1);

        const next = later();
        shared.push(next);
        manager.appendSubtitles([next]);
        jest.advanceTimersByTime(300000);
        manager.onTimeUpdate();
        manager.onSeek();
        // 跳轉後要等使用者停下來才會再送翻譯（SEEK_SETTLE_MS）
        jest.advanceTimersByTime(SEEK_SETTLE_MS);
        expect(apiTranslate).toHaveBeenCalledTimes(3);
        manager.destroy();
      });
    });

    test("switches the line on screen to the notice when sending stops", async () => {
      const deferreds = [createDeferred(), createDeferred()];
      apiTranslate
        .mockReturnValueOnce(deferreds[0].promise)
        .mockReturnValueOnce(deferreds[1].promise);
      const videoEl = createVideoElement();
      const shared = makeSubtitles(2);
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });

      manager.start();
      expect(getCaptionLines()).toEqual(["line 1", "..."]);

      // 失敗的是第二句，畫面上是還在等的第一句
      deferreds[1].reject(httpError(401));
      await flush();

      expect(getCaptionLines()).toEqual(["line 1", FAILED_TEXT]);
      manager.destroy();
    });

    test("an aborted request is not a failure", async () => {
      apiTranslate.mockRejectedValue(
        Object.assign(new Error("aborted"), { name: "AbortError" })
      );
      const onTranslateError = jest.fn();
      const videoEl = createVideoElement();
      const shared = [{ ...subtitle }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30, onTranslateError },
      });

      manager.start();
      await flush();

      expect(onTranslateError).not.toHaveBeenCalled();
      expect(shared[0]._translateFailed).toBeUndefined();
      expect(shared[0].isTranslating).toBe(false);
      expect(getCaptionLines()).toEqual(["hello world", "..."]);
      manager.destroy();
    });

    test("pauses new lines after five failures in a row until the next throttle interval", async () => {
      jest.useFakeTimers();
      apiTranslate.mockImplementation(() => Promise.reject(httpError(500)));
      const videoEl = createVideoElement();
      const shared = makeSubtitles(5);
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });

      manager.start();
      await flush();
      expect(apiTranslate).toHaveBeenCalledTimes(5);

      const later = {
        start: 6000,
        end: 6900,
        text: "later line",
        translation: "",
      };
      shared.push(later);
      manager.appendSubtitles([later]);
      expect(apiTranslate).toHaveBeenCalledTimes(5);

      // 下一個節流週期：新的句子送出，失敗過的五句各重試一次
      apiTranslate.mockImplementation(() =>
        Promise.resolve({ trText: "譯文" })
      );
      jest.advanceTimersByTime(30000);
      manager.onTimeUpdate();
      await flush();

      expect(apiTranslate).toHaveBeenCalledTimes(11);
      expect(shared.every((sub) => sub.translation === "譯文")).toBe(true);
      manager.destroy();
    });

    test("a line that succeeds also lifts the pause", async () => {
      jest.useFakeTimers();
      // 第一句晚一點才成功，其他五句很快就失敗
      const first = createDeferred();
      apiTranslate.mockImplementation(({ text }) =>
        text === "line 1" ? first.promise : Promise.reject(httpError(500))
      );
      const videoEl = createVideoElement();
      const shared = makeSubtitles(6);
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });

      manager.start();
      await flush();
      const later = {
        start: 8000,
        end: 8900,
        text: "later line",
        translation: "",
      };
      shared.push(later);
      manager.appendSubtitles([later]);
      expect(apiTranslate).toHaveBeenCalledTimes(6);

      // 有一句成功，表示服務是通的：下一句進來時照常送出
      first.resolve({ trText: "譯文" });
      await flush();
      manager.appendSubtitles([later]);
      expect(apiTranslate).toHaveBeenCalledTimes(7);
      expect(apiTranslate.mock.calls[6][0].text).toBe("later line");
      manager.destroy();
    });

    test("seeking also lifts the pause", async () => {
      jest.useFakeTimers();
      apiTranslate.mockImplementation(() => Promise.reject(httpError(500)));
      const videoEl = createVideoElement();
      const shared = makeSubtitles(5);
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30 },
      });

      manager.start();
      await flush();

      const later = {
        start: 6000,
        end: 6900,
        text: "later line",
        translation: "",
      };
      shared.push(later);
      manager.appendSubtitles([later]);
      expect(apiTranslate).toHaveBeenCalledTimes(5);

      manager.onSeek();
      // 跳轉後不會馬上送，要等使用者停下來（SEEK_SETTLE_MS）
      expect(apiTranslate).toHaveBeenCalledTimes(5);
      jest.advanceTimersByTime(SEEK_SETTLE_MS);
      // 新的句子送出；剛失敗的五句還沒到重試時間
      expect(apiTranslate).toHaveBeenCalledTimes(6);
      expect(apiTranslate.mock.calls[5][0].text).toBe("later line");
      manager.destroy();
    });

    test("keeps the segmentation service's translation when re-translating it fails", async () => {
      apiTranslate.mockRejectedValue(httpError(500));
      const onTranslateError = jest.fn();
      const videoEl = createVideoElement();
      const shared = [
        { ...subtitle, translation: "草稿譯文", _isDraftTranslation: true },
      ];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        setting: { ...setting, throttleTrans: 30, onTranslateError },
      });

      manager.start();
      await flush();

      expect(shared[0].translation).toBe("草稿譯文");
      expect(shared[0]._isDraftTranslation).toBe(false);
      expect(shared[0]._translateFailed).toBeUndefined();
      expect(getCaptionLines()).toEqual(["hello world", "草稿譯文"]);
      expect(onTranslateError).toHaveBeenCalledTimes(1);
      manager.destroy();
    });

    test("does not blur the failure notice in blur mode", async () => {
      apiTranslate.mockRejectedValue(httpError(500));
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle }],
        setting: { ...setting, throttleTrans: 30, blurTranslation: true },
      });

      manager.start();
      const pending = document.querySelectorAll(".kiss-caption-window p")[1];
      expect(pending.style.filter).toBe("blur(6px)");
      await flush();

      const notice = document.querySelectorAll(".kiss-caption-window p")[1];
      expect(notice.textContent).toBe(FAILED_TEXT);
      expect(notice.style.filter).toBe("");
      manager.destroy();
    });
  });

  describe("lines whose translation has not arrived yet", () => {
    test("translation-only mode shows the dimmed original until the translation arrives", async () => {
      const deferred = createDeferred();
      apiTranslate.mockReturnValue(deferred.promise);
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle }],
        setting: { ...setting, isBilingual: false },
      });

      manager.start();

      expect(getCaptionLines()).toEqual(["hello world"]);
      const pending = document.querySelector(".kiss-caption-window p");
      expect(pending.style.opacity).toBe("0.6");

      deferred.resolve({ trText: "你好世界" });
      await flush();

      expect(getCaptionLines()).toEqual(["你好世界"]);
      expect(
        document.querySelector(".kiss-caption-window p").style.opacity
      ).toBe("");
      manager.destroy();
    });

    test("translation-only mode with blurred translations keeps the dots", () => {
      apiTranslate.mockReturnValue(createDeferred().promise);
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle }],
        setting: { ...setting, isBilingual: false, blurTranslation: true },
      });

      manager.start();

      expect(getCaptionLines()).toEqual(["..."]);
      manager.destroy();
    });

    test("bilingual mode still shows the original with dots", () => {
      apiTranslate.mockReturnValue(createDeferred().promise);
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...subtitle }],
        setting,
      });

      manager.start();

      expect(getCaptionLines()).toEqual(["hello world", "..."]);
      manager.destroy();
    });

    // 查字會把單字送到 Bing 字典：暫時顯示的原文也要照同一個同意開關
    test.each([
      ["allowed", true, ["hello", "world"]],
      ["not allowed", false, []],
    ])(
      "the pending original follows the lookup consent when lookups are %s",
      (_, allowThirdPartyLookups, words) => {
        apiTranslate.mockReturnValue(createDeferred().promise);
        const videoEl = createVideoElement();
        const manager = new BilingualSubtitleManager({
          videoEl,
          formattedSubtitles: [{ ...subtitle }],
          setting: {
            ...setting,
            isBilingual: false,
            hoverLookupMode: "on",
            allowThirdPartyLookups,
          },
        });

        manager.start();

        expect(getCaptionLines()).toEqual(["hello world"]);
        expect(
          Array.from(document.querySelectorAll(".kiss-subtitle-word")).map(
            (node) => node.textContent
          )
        ).toEqual(words);
        manager.destroy();
      }
    );
  });

  // 在時間軸上找片段時會連點好幾個位置：只停一下的位置不送翻譯，已經離開的位置還沒翻完的就取消
  describe("jumping around the timeline", () => {
    const lineAt = (seconds) => ({
      start: seconds * 1000,
      end: seconds * 1000 + 2000,
      text: `line ${seconds}`,
      translation: "",
    });
    const abortError = () =>
      Object.assign(new Error("aborted"), { name: "AbortError" });
    const sentTexts = () =>
      apiTranslate.mock.calls.map(([params]) => params.text);
    const jumpTo = (manager, videoEl, seconds) => {
      videoEl.currentTime = seconds;
      manager.onSeeking();
      manager.onSeek();
    };
    const createManager = (subtitles, extraSetting = {}) => {
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: subtitles,
        setting: { ...setting, throttleTrans: 30, ...extraSetting },
      });
      return { videoEl, manager };
    };

    beforeEach(() => {
      jest.useFakeTimers();
      apiTranslate.mockImplementation(({ text }) =>
        Promise.resolve({ trText: `譯:${text}` })
      );
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    test("several jumps in a row only send the position where the viewer stops", async () => {
      const onSubtitleTimeWindow = jest.fn();
      const shared = [lineAt(0), lineAt(300), lineAt(600), lineAt(900)];
      const { videoEl, manager } = createManager(shared, {
        onSubtitleTimeWindow,
      });

      manager.start();
      await flush();
      expect(sentTexts()).toEqual(["line 0"]);

      jumpTo(manager, videoEl, 300);
      jest.advanceTimersByTime(100);
      jumpTo(manager, videoEl, 600);
      jest.advanceTimersByTime(100);
      jumpTo(manager, videoEl, 900);
      jest.advanceTimersByTime(SEEK_SETTLE_MS - 1);
      expect(sentTexts()).toEqual(["line 0"]);

      jest.advanceTimersByTime(1);
      expect(sentTexts()).toEqual(["line 0", "line 900"]);
      // AI 斷句的排程也只收到停下來的那個位置
      expect(
        onSubtitleTimeWindow.mock.calls.map(([info]) => info.currentTimeMs)
      ).toEqual([0, 900000]);
      manager.destroy();
    });

    test("the caption on screen changes at once, only the translation waits", async () => {
      const shared = [lineAt(0), lineAt(300)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      await flush();
      expect(getCaptionLines()).toEqual(["line 0", "譯:line 0"]);

      jumpTo(manager, videoEl, 301);
      expect(getCaptionLines()).toEqual(["line 300", "..."]);
      expect(sentTexts()).toEqual(["line 0"]);

      jest.advanceTimersByTime(SEEK_SETTLE_MS);
      await flush();
      expect(getCaptionLines()).toEqual(["line 300", "譯:line 300"]);
      manager.destroy();
    });

    // 影片停著時按「上一句／下一句」，常常顯示的是前一句：一句的開頭也正好是上一句的結尾，
    // 秒換算成毫秒還可能少一點點（1.005 秒算出來是 1004.9999999999999）
    test.each([[2], [1.005]])(
      "跳到一句的開頭（%s 秒），畫面上是那一句，不是上一句",
      (seconds) => {
        const boundary = Math.round(seconds * 1000);
        const { videoEl, manager } = createManager([
          { ...lineAt(0), end: boundary },
          { ...lineAt(0), start: boundary, end: boundary + 2000, text: "next" },
        ]);
        manager.start();

        jumpTo(manager, videoEl, seconds);

        expect(getCaptionLines()[0]).toBe("next");
        manager.destroy();
      }
    );

    test("playback ticks and newly arrived lines do not send anything while waiting", async () => {
      const shared = [lineAt(0), lineAt(300)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      await flush();

      jumpTo(manager, videoEl, 300);
      // 跳過去之後繼續播放、AI 斷句又送來新的句子
      manager.onTimeUpdate();
      const arrived = lineAt(310);
      shared.push(arrived);
      manager.appendSubtitles([arrived]);
      manager.repairChunkTranslations([
        { ...lineAt(320), _translateFailed: true },
      ]);
      jest.advanceTimersByTime(SEEK_SETTLE_MS - 1);
      manager.onTimeUpdate();
      expect(sentTexts()).toEqual(["line 0"]);

      // 停下來之後一次送出這個位置的句子，包含等待期間才到的
      jest.advanceTimersByTime(1);
      expect(sentTexts()).toEqual(["line 0", "line 300", "line 310"]);
      manager.destroy();
    });

    test("a request for a position the viewer left is cancelled, and the line is translated when playback returns", async () => {
      const first = createDeferred();
      apiTranslate.mockReturnValueOnce(first.promise);
      const onTranslateError = jest.fn();
      const shared = [lineAt(0), lineAt(600)];
      const { videoEl, manager } = createManager(shared, { onTranslateError });

      manager.start();
      expect(shared[0].isTranslating).toBe(true);
      const firstSignal = apiTranslate.mock.calls[0][0].signal;

      jumpTo(manager, videoEl, 600);
      expect(firstSignal.aborted).toBe(false);
      jest.advanceTimersByTime(SEEK_SETTLE_MS);

      expect(firstSignal.aborted).toBe(true);
      expect(shared[0].isTranslating).toBe(false);

      // 批次佇列對排隊中被取消的句子回的是一般錯誤，不是 AbortError：一樣不算失敗
      first.reject(new Error("No response for item at index 0"));
      await flush();
      expect(onTranslateError).not.toHaveBeenCalled();
      expect(shared[0]._translateFailed).toBeUndefined();
      expect(sentTexts()).toEqual(["line 0", "line 600"]);
      expect(apiTranslate.mock.calls[1][0].signal.aborted).toBe(false);
      expect(shared[1].translation).toBe("譯:line 600");

      // 播放回到原來的位置：那一句重新送出並翻好
      jumpTo(manager, videoEl, 0.5);
      jest.advanceTimersByTime(SEEK_SETTLE_MS);
      await flush();
      expect(sentTexts()).toEqual(["line 0", "line 600", "line 0"]);
      expect(getCaptionLines()).toEqual(["line 0", "譯:line 0"]);
      manager.destroy();
    });

    // 新舊句子排進同一批的話，新的句子會跟著舊的那一批被取消（libs/batchQueue.js 用第一筆的取消信號）
    test("lines of the new position wait until the cancelled requests have ended", async () => {
      const first = createDeferred();
      apiTranslate.mockReturnValueOnce(first.promise);
      const shared = [lineAt(0), lineAt(600)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      jumpTo(manager, videoEl, 600);
      jest.advanceTimersByTime(SEEK_SETTLE_MS);
      manager.onTimeUpdate();
      expect(sentTexts()).toEqual(["line 0"]);

      first.reject(abortError());
      await flush();
      expect(sentTexts()).toEqual(["line 0", "line 600"]);
      manager.destroy();
    });

    test("it stops waiting for a cancelled request that never ends", async () => {
      apiTranslate.mockReturnValueOnce(createDeferred().promise);
      const shared = [lineAt(0), lineAt(600)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      jumpTo(manager, videoEl, 600);
      jest.advanceTimersByTime(SEEK_SETTLE_MS + SEEK_DRAIN_MAX_MS - 1);
      expect(sentTexts()).toEqual(["line 0"]);

      jest.advanceTimersByTime(1);
      expect(sentTexts()).toEqual(["line 0", "line 600"]);
      manager.destroy();
    });

    test("another jump while waiting for cancelled requests sends only the final position", async () => {
      const first = createDeferred();
      apiTranslate.mockReturnValueOnce(first.promise);
      const shared = [lineAt(0), lineAt(600), lineAt(900)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      jumpTo(manager, videoEl, 600);
      jest.advanceTimersByTime(SEEK_SETTLE_MS);
      // 舊請求還沒結束，使用者又跳走了
      jumpTo(manager, videoEl, 900);
      first.reject(abortError());
      await flush();
      expect(sentTexts()).toEqual(["line 0"]);

      jest.advanceTimersByTime(SEEK_SETTLE_MS);
      expect(sentTexts()).toEqual(["line 0", "line 900"]);
      manager.destroy();
    });

    test("a short jump keeps the requests that are still needed", async () => {
      apiTranslate.mockImplementation(() => createDeferred().promise);
      const shared = [lineAt(0), lineAt(10), lineAt(20)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      expect(sentTexts()).toEqual(["line 0", "line 10", "line 20"]);

      // 快轉 15 秒：後面兩句還在預翻譯範圍裡，整批都不取消、也不重送
      jumpTo(manager, videoEl, 15);
      jest.advanceTimersByTime(SEEK_SETTLE_MS + SEEK_DRAIN_MAX_MS);

      expect(
        apiTranslate.mock.calls.map(([params]) => params.signal.aborted)
      ).toEqual([false, false, false]);
      expect(shared.map((sub) => sub.isTranslating)).toEqual([
        true,
        true,
        true,
      ]);
      expect(apiTranslate).toHaveBeenCalledTimes(3);
      manager.destroy();
    });

    test("a half-streamed translation of a cancelled line goes back to what it was", async () => {
      apiTranslate.mockImplementation(({ text, onStreamChunk }) => {
        if (text !== "line 600") onStreamChunk({ text: "只串流到一半" });
        return createDeferred().promise;
      });
      const draft = {
        ...lineAt(10),
        translation: "斷句服務的草稿",
        _isDraftTranslation: true,
      };
      const shared = [lineAt(0), draft, lineAt(600)];
      const { videoEl, manager } = createManager(shared);
      const updates = [];
      manager.onSubtitleUpdate = (update) => updates.push(update);

      manager.start();
      expect(shared[0].translation).toBe("只串流到一半");
      expect(draft.translation).toBe("只串流到一半");
      expect(draft._isDraftTranslation).toBe(false);

      jumpTo(manager, videoEl, 600);
      jest.advanceTimersByTime(SEEK_SETTLE_MS);

      // 沒翻完的不能當成最後結果留著，否則播放回來時不會重翻
      expect(shared[0].translation).toBe("");
      expect(draft.translation).toBe("斷句服務的草稿");
      expect(draft._isDraftTranslation).toBe(true);
      // 字幕清單也跟著改回來
      expect(updates.slice(-2)).toEqual([
        expect.objectContaining({ start: 0, translation: "" }),
        expect.objectContaining({
          start: 10000,
          translation: "斷句服務的草稿",
        }),
      ]);
      manager.destroy();
    });

    test("a late answer to a cancelled request does not touch the line or its new request", async () => {
      const first = createDeferred();
      const second = createDeferred();
      apiTranslate
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(createDeferred().promise)
        .mockReturnValueOnce(second.promise);
      const shared = [lineAt(0), lineAt(600)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      jumpTo(manager, videoEl, 600);
      jest.advanceTimersByTime(SEEK_SETTLE_MS + SEEK_DRAIN_MAX_MS);
      // 又跳回來：第一句重新送出（第三個請求），這時第一個請求才回來
      jumpTo(manager, videoEl, 0.5);
      jest.advanceTimersByTime(SEEK_SETTLE_MS + SEEK_DRAIN_MAX_MS);
      expect(sentTexts()).toEqual(["line 0", "line 600", "line 0"]);

      first.resolve({ trText: "過期的譯文" });
      await flush();
      expect(shared[0].translation).toBe("");
      expect(shared[0].isTranslating).toBe(true);

      second.resolve({ trText: "新的譯文" });
      await flush();
      expect(shared[0].translation).toBe("新的譯文");
      expect(shared[0].isTranslating).toBe(false);
      manager.destroy();
    });

    test("destroying the manager while waiting sends nothing afterwards", async () => {
      const shared = [lineAt(0), lineAt(600)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      await flush();
      jumpTo(manager, videoEl, 600);
      manager.destroy();
      jest.advanceTimersByTime(SEEK_SETTLE_MS + SEEK_DRAIN_MAX_MS);

      expect(sentTexts()).toEqual(["line 0"]);
    });

    test("a seek that never finishes still sends the target position once the viewer stops", () => {
      apiTranslate.mockImplementation(() => createDeferred().promise);
      const shared = [lineAt(600)];
      const { videoEl, manager } = createManager(shared);

      manager.start();
      expect(sentTexts()).toEqual([]);

      // 只有 seeking、還在緩衝沒有 seeked
      videoEl.currentTime = 600;
      manager.onSeeking();
      jest.advanceTimersByTime(SEEK_SETTLE_MS);

      expect(sentTexts()).toEqual(["line 600"]);
      manager.destroy();
    });
  });

  // AI 斷句還沒處理到播放位置時，provider 會給內建斷句的原文先頂著（setting.getProvisionalCue）
  describe("provisional cues", () => {
    const realCue = {
      start: 0,
      end: 1000,
      text: "real cue",
      translation: "正式字幕",
    };
    const provisionalA = {
      start: 60000,
      end: 62000,
      text: "not processed yet",
    };
    const provisionalB = { start: 62000, end: 64000, text: "still waiting" };
    const provisionalAt = (timeMs) =>
      [provisionalA, provisionalB].find(
        (cue) => timeMs >= cue.start && timeMs < cue.end
      ) || null;

    function getPaperDisplay() {
      return document.querySelector(".kiss-caption-paper").style.display;
    }

    test("shows the provisional original where no real cue exists, and never translates it", () => {
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...realCue }],
        setting: { ...setting, getProvisionalCue: jest.fn(provisionalAt) },
      });

      manager.start();
      expect(getCaptionLines()).toEqual(["real cue", "正式字幕"]);

      videoEl.currentTime = 60.5;
      manager.onTimeUpdate();

      expect(getPaperDisplay()).toBe("block");
      expect(getCaptionLines()).toEqual(["not processed yet", "..."]);
      expect(apiTranslate).not.toHaveBeenCalled();
      expect(provisionalA).toEqual({
        start: 60000,
        end: 62000,
        text: "not processed yet",
      });
      manager.destroy();
    });

    test("moves on to the next provisional cue and hides the box in a gap", () => {
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...realCue }],
        setting: { ...setting, getProvisionalCue: provisionalAt },
      });

      manager.start();
      videoEl.currentTime = 60.5;
      manager.onTimeUpdate();
      expect(getCaptionLines()).toEqual(["not processed yet", "..."]);

      // 索引一直是 -1，也要換成下一句
      videoEl.currentTime = 62.5;
      manager.onTimeUpdate();
      expect(getCaptionLines()).toEqual(["still waiting", "..."]);

      videoEl.currentTime = 70;
      manager.onTimeUpdate();
      expect(getPaperDisplay()).toBe("none");
      manager.destroy();
    });

    test("does not rewrite the caption while the same provisional cue stays on screen", () => {
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...realCue }],
        setting: { ...setting, getProvisionalCue: provisionalAt },
      });

      manager.start();
      videoEl.currentTime = 60.5;
      manager.onTimeUpdate();
      const node = document.querySelector(".kiss-caption-window p");

      videoEl.currentTime = 61;
      manager.onTimeUpdate();

      expect(document.querySelector(".kiss-caption-window p")).toBe(node);
      manager.destroy();
    });

    test("translation-only mode shows the provisional original dimmed", () => {
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...realCue }],
        setting: {
          ...setting,
          isBilingual: false,
          getProvisionalCue: provisionalAt,
        },
      });

      manager.start();
      videoEl.currentTime = 60.5;
      manager.onTimeUpdate();

      expect(getCaptionLines()).toEqual(["not processed yet"]);
      expect(
        document.querySelector(".kiss-caption-window p").style.opacity
      ).toBe("0.6");
      manager.destroy();
    });

    test("a real cue arriving for that time replaces the provisional one", async () => {
      apiTranslate.mockResolvedValue({ trText: "處理好了" });
      const videoEl = createVideoElement();
      const shared = [{ ...realCue }];
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: shared,
        // provider 的規則：這段時間有正式字幕就不再給暫時的原文
        setting: {
          ...setting,
          getProvisionalCue: (timeMs) =>
            shared.some((cue) => timeMs >= cue.start && timeMs <= cue.end)
              ? null
              : provisionalAt(timeMs),
        },
      });

      manager.start();
      videoEl.currentTime = 60.5;
      manager.onTimeUpdate();
      expect(getCaptionLines()).toEqual(["not processed yet", "..."]);

      const arrived = { start: 60000, end: 63000, text: "processed now" };
      shared.push(arrived);
      manager.appendSubtitles([arrived]);
      expect(getCaptionLines()).toEqual(["processed now", "..."]);
      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(apiTranslate.mock.calls[0][0].text).toBe("processed now");

      await flush();
      expect(getCaptionLines()).toEqual(["processed now", "處理好了"]);
      manager.destroy();
    });

    test("an ad still hides the box while a provisional cue is due", () => {
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...realCue }],
        setting: { ...setting, getProvisionalCue: provisionalAt },
      });

      manager.start();
      videoEl.currentTime = 60.5;
      manager.onTimeUpdate();
      expect(getPaperDisplay()).toBe("block");

      manager.setIsAdPlaying(true);
      expect(getPaperDisplay()).toBe("none");
      manager.destroy();
    });

    test("without a provider callback nothing is shown between cues", () => {
      const videoEl = createVideoElement();
      const manager = new BilingualSubtitleManager({
        videoEl,
        formattedSubtitles: [{ ...realCue }],
        setting,
      });

      manager.start();
      videoEl.currentTime = 60.5;
      manager.onTimeUpdate();

      expect(getPaperDisplay()).toBe("none");
      manager.destroy();
    });
  });
});
