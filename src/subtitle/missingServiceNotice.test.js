/**
 * 字幕翻譯選的服務找不到、又不准改用 Google 時，字幕翻譯不會啟動。
 * 以前（改用 Google 的時候）使用者有雙語字幕，現在不能讓它無聲無息地消失：
 * 使用者打開 YouTube 字幕時，在播放器上說明一次原因與去哪裡改。
 */
import {
  MISSING_SERVICE_NOTICE_CLASS,
  MISSING_SERVICE_NOTICE_MS,
  showMissingServiceNotice,
} from "./missingServiceNotice";
import { I18N } from "../config";

// 播放器 UI 模組會帶進字幕選單（React 元件），這裡只用它的選擇器與等待元素的函式
jest.mock("./Menus.js", () => ({ Menus: () => null }));
jest.mock("../libs/domManager.js", () => jest.fn());

const notices = () => [
  ...document.querySelectorAll(`.${MISSING_SERVICE_NOTICE_CLASS}`),
];

/**
 * 放一個最小的 YouTube 播放器：影片、播放器容器與原生的字幕按鈕。
 *
 * @param {Object} [options]
 * @param {boolean} [options.captionsOn] 字幕按鈕是不是按下的狀態
 * @returns {{button: HTMLButtonElement, player: HTMLElement}}
 */
function addPlayer({ captionsOn = false } = {}) {
  const outer = document.createElement("div");
  outer.id = "container";
  const player = document.createElement("div");
  player.className = "html5-video-player";
  const videoContainer = document.createElement("div");
  videoContainer.appendChild(document.createElement("video"));
  const controls = document.createElement("div");
  controls.className = "ytp-right-controls";
  const button = document.createElement("button");
  button.className = "ytp-subtitles-button";
  button.setAttribute("aria-pressed", captionsOn ? "true" : "false");
  controls.appendChild(button);
  player.append(videoContainer, controls);
  outer.appendChild(player);
  document.body.appendChild(outer);
  return { button, player };
}

// MutationObserver 的回呼是微任務之後才執行
const flushObservers = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("showMissingServiceNotice", () => {
  test("explains on the player when captions are already on", () => {
    const { player } = addPlayer({ captionsOn: true });

    showMissingServiceNotice("zh_TW");

    expect(notices()).toHaveLength(1);
    const [notice] = notices();
    expect(notice.parentElement).toBe(player);
    expect(notice.textContent).toBe(I18N.subtitle_missing_service.zh_TW);
    expect(notice.textContent).toContain("字幕翻譯");
    expect(notice.textContent).toContain("沒有送出");
    // 整頁翻譯不要把說明拿去翻；報讀軟體會唸出來
    expect(notice.classList.contains("notranslate")).toBe(true);
    expect(notice.getAttribute("role")).toBe("status");
  });

  test("uses the interface language", () => {
    addPlayer({ captionsOn: true });

    showMissingServiceNotice("en");

    expect(notices()[0].textContent).toBe(I18N.subtitle_missing_service.en);
  });

  test("stays quiet while captions are off, and speaks up when they are turned on", async () => {
    const { button } = addPlayer({ captionsOn: false });

    showMissingServiceNotice("zh_TW");
    expect(notices()).toHaveLength(0);

    button.setAttribute("aria-pressed", "true");
    await flushObservers();

    expect(notices()).toHaveLength(1);
  });

  test("says it only once per page load", async () => {
    const { button } = addPlayer({ captionsOn: true });

    showMissingServiceNotice("zh_TW");
    button.setAttribute("aria-pressed", "false");
    await flushObservers();
    button.setAttribute("aria-pressed", "true");
    await flushObservers();

    expect(notices()).toHaveLength(1);
  });

  test("waits for the player when it is not on the page yet", async () => {
    showMissingServiceNotice("zh_TW");
    expect(notices()).toHaveLength(0);

    addPlayer({ captionsOn: true });
    await flushObservers();

    expect(notices()).toHaveLength(1);
  });

  test("goes away after 10 seconds", () => {
    jest.useFakeTimers();
    addPlayer({ captionsOn: true });

    showMissingServiceNotice("zh_TW");
    expect(MISSING_SERVICE_NOTICE_MS).toBe(10000);
    jest.advanceTimersByTime(MISSING_SERVICE_NOTICE_MS - 1);
    expect(notices()).toHaveLength(1);

    jest.advanceTimersByTime(1);
    expect(notices()).toHaveLength(0);
  });
});
