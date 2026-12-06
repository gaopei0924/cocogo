/**
 * 字幕管理器的句子快速鍵：雙語字幕顯示時，按設定的鍵跳到上一句、這一句開頭或下一句。
 *
 * 🔒 jsdom 無法把事件設成 isTrusted，這裡替換 isTrustedEvent：帶 mockTrusted 標記的事件視為真實按鍵。
 */
jest.mock("../libs/trustedEvent.js", () => {
  const actual = jest.requireActual("../libs/trustedEvent.js");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

jest.mock("../apis/index.js", () => ({
  apiTranslate: jest.fn(() => new Promise(() => {})),
  apiMicrosoftDict: jest.fn(),
}));

jest.mock("../libs/log.js", () => ({
  LogLevel: { INFO: { value: "info" } },
  logger: { info: jest.fn(), warn: jest.fn() },
}));

const { BilingualSubtitleManager } = require("./BilingualSubtitleManager");

// 三句字幕：1–3 秒、5–8 秒、8–10 秒
const makeSubtitles = () => [
  { start: 1000, end: 3000, text: "one", translation: "一" },
  { start: 5000, end: 8000, text: "two", translation: "二" },
  { start: 8000, end: 10000, text: "three", translation: "三" },
];

const baseSetting = {
  fromLang: "en",
  toLang: "zh-TW",
  apiSetting: { apiSlug: "openai", apiType: "OpenAI" },
  docInfo: {},
  preTrans: 90,
  throttleTrans: 30,
  windowStyle: "",
  originStyle: "",
  translationStyle: "",
  isBilingual: true,
  hoverLookupMode: "off",
  enhanceMode: "off",
};

const shortcutSetting = {
  prevLineShortcut: ["KeyA"],
  replayLineShortcut: ["KeyS"],
  nextLineShortcut: ["KeyD"],
};

function createVideoElement() {
  document.body.innerHTML = "";
  const player = document.createElement("div");
  player.className = "html5-video-player ytp-autohide";
  const inner = document.createElement("div");
  const video = document.createElement("video");
  Object.defineProperty(video, "currentTime", { value: 0, writable: true });
  Object.defineProperty(video, "paused", { value: true, writable: true });
  inner.appendChild(video);
  player.appendChild(inner);
  document.body.appendChild(player);
  return video;
}

// 使用者真的按下再放開一個鍵；回傳 keydown 事件，看它有沒有被攔下
function press(code, { on = document.body, trusted = true } = {}) {
  const make = (type) => {
    const event = new KeyboardEvent(type, {
      code,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    if (trusted) event.mockTrusted = true;
    return event;
  };
  const down = make("keydown");
  on.dispatchEvent(down);
  on.dispatchEvent(make("keyup"));
  return down;
}

describe("BilingualSubtitleManager line shortcuts", () => {
  let manager;
  let videoEl;
  let youTubeKeys;

  const start = (
    extraSetting = shortcutSetting,
    subtitles = makeSubtitles()
  ) => {
    videoEl = createVideoElement();
    manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: subtitles,
      setting: { ...baseSetting, ...extraSetting },
    });
    manager.start();
  };

  beforeEach(() => {
    jest.useFakeTimers();
    // 代表 YouTube 自己的按鍵處理
    youTubeKeys = jest.fn();
    document.addEventListener("keydown", youTubeKeys);
  });

  afterEach(() => {
    manager?.destroy();
    manager = null;
    document.removeEventListener("keydown", youTubeKeys);
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("下一句：跳到下一句的開頭，按鍵不交給 YouTube", () => {
    start();
    videoEl.currentTime = 6;

    const event = press("KeyD");

    expect(videoEl.currentTime).toBe(8);
    expect(event.defaultPrevented).toBe(true);
    expect(youTubeKeys).not.toHaveBeenCalled();
  });

  test("重聽這一句：回到正在播的那一句開頭", () => {
    start();
    videoEl.currentTime = 7.2;

    press("KeyS");

    expect(videoEl.currentTime).toBe(5);
  });

  test("上一句：剛開始就跳到前一句，播了一陣子就回到這一句開頭", () => {
    start();
    videoEl.currentTime = 5.5;
    press("KeyA");
    expect(videoEl.currentTime).toBe(1);

    videoEl.currentTime = 9.8;
    press("KeyA");
    expect(videoEl.currentTime).toBe(8);
  });

  test("跳過去之後畫面上的字幕馬上換成那一句", () => {
    start();
    videoEl.currentTime = 2;

    press("KeyD");
    manager.onSeeking();
    manager.onSeek();

    const lines = Array.from(
      document.querySelectorAll(".kiss-caption-window p")
    ).map((node) => node.textContent);
    expect(lines).toEqual(["two", "二"]);
  });

  test("暫停中按也不會自動播放（跟 YouTube 自己的快轉鍵一樣）", () => {
    start();
    const play = jest.fn();
    videoEl.play = play;
    videoEl.currentTime = 2;

    press("KeyD");

    expect(videoEl.currentTime).toBe(5);
    expect(play).not.toHaveBeenCalled();
  });

  test("沒有可以跳的句子（最後一句按下一句）：不動，但按鍵還是不交給 YouTube", () => {
    start();
    videoEl.currentTime = 9;

    const event = press("KeyD");

    expect(videoEl.currentTime).toBe(9);
    expect(event.defaultPrevented).toBe(true);
    expect(youTubeKeys).not.toHaveBeenCalled();
  });

  // 預設三個都沒設定：什麼都不改變
  test("沒設定快速鍵時不監聽按鍵，A、S、D 照常交給 YouTube", () => {
    const addSpy = jest.spyOn(window, "addEventListener");
    start({});
    videoEl.currentTime = 6;

    ["KeyA", "KeyS", "KeyD"].forEach((code) => press(code));

    expect(videoEl.currentTime).toBe(6);
    expect(youTubeKeys).toHaveBeenCalledTimes(3);
    expect(
      addSpy.mock.calls.filter(([type]) => type.startsWith("key"))
    ).toEqual([]);
  });

  test("舊的設定（沒有這三個欄位）也一樣不監聽", () => {
    start({ prevLineShortcut: undefined, nextLineShortcut: "KeyD" });
    videoEl.currentTime = 6;

    press("KeyD");

    expect(videoEl.currentTime).toBe(6);
    expect(youTubeKeys).toHaveBeenCalledTimes(1);
  });

  test("廣告播放中不跳，按鍵照常交給 YouTube", () => {
    start();
    manager.setIsAdPlaying(true);
    videoEl.currentTime = 6;

    const event = press("KeyD");

    expect(videoEl.currentTime).toBe(6);
    expect(event.defaultPrevented).toBe(false);
    expect(youTubeKeys).toHaveBeenCalledTimes(1);
  });

  test("播放器標示廣告中（ad-showing）時也不跳", () => {
    start();
    videoEl.closest(".html5-video-player").classList.add("ad-showing");
    videoEl.currentTime = 6;

    press("KeyD");

    expect(videoEl.currentTime).toBe(6);
    expect(youTubeKeys).toHaveBeenCalledTimes(1);
  });

  test("在 YouTube 的搜尋框或留言框打字時不跳", () => {
    start();
    const search = document.createElement("input");
    const comment = document.createElement("div");
    comment.setAttribute("contenteditable", "true");
    document.body.append(search, comment);
    videoEl.currentTime = 6;

    press("KeyD", { on: search });
    press("KeyS", { on: comment });

    expect(videoEl.currentTime).toBe(6);
    expect(youTubeKeys).toHaveBeenCalledTimes(2);
  });

  test("網頁偽造的按鍵不跳", () => {
    start();
    videoEl.currentTime = 6;

    press("KeyD", { trusted: false });

    expect(videoEl.currentTime).toBe(6);
  });

  // 每部影片、每次重開字幕都會建新的管理器：舊的監聽不拿掉的話會一直累積
  test("管理器銷毀時拿掉所有按鍵監聽，之後按鍵不再處理", () => {
    const addSpy = jest.spyOn(window, "addEventListener");
    const removeSpy = jest.spyOn(window, "removeEventListener");
    start();
    const added = addSpy.mock.calls
      .filter(([type]) => type.startsWith("key"))
      .map(([type, listener]) => [type, listener]);
    expect(added.length).toBeGreaterThan(0);

    manager.destroy();
    manager = null;

    const removed = removeSpy.mock.calls.map(([type, listener]) => [
      type,
      listener,
    ]);
    added.forEach((entry) => expect(removed).toContainEqual(entry));
    videoEl.currentTime = 6;
    const event = press("KeyD");
    expect(videoEl.currentTime).toBe(6);
    expect(event.defaultPrevented).toBe(false);
    expect(youTubeKeys).toHaveBeenCalledTimes(1);
  });

  test("換了新的管理器之後，按一下只跳一句", () => {
    start();
    manager.destroy();
    start();
    videoEl.currentTime = 2;

    press("KeyD");

    expect(videoEl.currentTime).toBe(5);
  });

  test("字幕還沒進來的管理器不監聽按鍵", () => {
    start(shortcutSetting, []);
    videoEl.currentTime = 6;

    const event = press("KeyD");

    expect(event.defaultPrevented).toBe(false);
    expect(youTubeKeys).toHaveBeenCalledTimes(1);
  });

  test("AI 斷句後來補進的句子也跳得到", () => {
    const subtitles = makeSubtitles().slice(0, 1);
    start(shortcutSetting, subtitles);
    videoEl.currentTime = 2;
    press("KeyD");
    expect(videoEl.currentTime).toBe(2);

    // provider 直接把新句子放進同一個陣列，再通知管理器
    subtitles.push({ start: 5000, end: 8000, text: "two", translation: "" });
    manager.appendSubtitles([subtitles[1]]);
    press("KeyD");

    expect(videoEl.currentTime).toBe(5);
  });

  // AI 斷句先處理播放位置那一段：從 30 分開始看再拖回開頭，開頭還沒處理好時
  // 按「下一句」不能直接跳到 30 分
  test("中間夾著 AI 斷句還沒處理的地方時不跳，按鍵也不交給 YouTube", () => {
    const isLineSpanReady = jest.fn((fromMs) => fromMs >= 1800000);
    start({ ...shortcutSetting, isLineSpanReady }, [
      { start: 1800000, end: 1802000, text: "late", translation: "" },
      { start: 1803000, end: 1805000, text: "later", translation: "" },
    ]);
    videoEl.currentTime = 120;

    const event = press("KeyD");

    expect(isLineSpanReady).toHaveBeenCalledWith(120000, 1800000);
    expect(videoEl.currentTime).toBe(120);
    expect(event.defaultPrevented).toBe(true);
    expect(youTubeKeys).not.toHaveBeenCalled();
  });

  test("上一句往回跨過還沒處理的地方也不跳", () => {
    const isLineSpanReady = jest.fn(() => false);
    start({ ...shortcutSetting, isLineSpanReady });
    videoEl.currentTime = 600;

    press("KeyA");

    expect(isLineSpanReady).toHaveBeenCalledWith(8000, 600000);
    expect(videoEl.currentTime).toBe(600);
  });

  test("中間都處理好了就照常跳", () => {
    const isLineSpanReady = jest.fn(() => true);
    start({ ...shortcutSetting, isLineSpanReady });
    videoEl.currentTime = 2;

    press("KeyD");

    expect(isLineSpanReady).toHaveBeenCalledWith(2000, 5000);
    expect(videoEl.currentTime).toBe(5);
  });
});
