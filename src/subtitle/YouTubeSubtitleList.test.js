import { YouTubeSubtitleList } from "./YouTubeSubtitleList";
import { apiMicrosoftDict } from "../apis/index.js";
import { getSettingWithDefault } from "../libs/storage.js";
import { BRAND_COLOR, BRAND_COLOR_STRONG } from "../config/brand";
import { publishAddWord, subscribeAddWord } from "../libs/addWordChannel";

jest.mock("../libs/storage.js", () => ({
  getSettingWithDefault: jest.fn(() => Promise.resolve({ darkMode: "light" })),
}));

jest.mock("../apis/index.js", () => ({
  apiMicrosoftDict: jest.fn(),
}));

// 查詞只認真實的滑鼠移入；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的視為真實操作
jest.mock("../libs/trustedEvent", () => {
  const actual = jest.requireActual("../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const realPointerEnter = () => {
  const event = new Event("pointerenter");
  event.mockTrusted = true;
  return event;
};

function createVideoElement({ playerHeight = 360 } = {}) {
  document.body.innerHTML = '<div id="secondary-inner"></div>';
  let currentPlayerHeight = playerHeight;
  const player = document.createElement("div");
  player.className = "html5-video-player";
  player.getBoundingClientRect = () => ({ height: currentPlayerHeight });
  const video = document.createElement("video");

  Object.defineProperty(video, "paused", {
    value: true,
    configurable: true,
  });
  Object.defineProperty(video, "currentTime", {
    value: 0,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(video, "play", {
    value: jest.fn(() => Promise.resolve()),
    configurable: true,
  });
  Object.defineProperty(video, "__setPlayerHeight", {
    value: (height) => {
      currentPlayerHeight = height;
    },
  });

  player.appendChild(video);
  document.body.appendChild(player);
  return video;
}

const subtitle = {
  start: 0,
  end: 1000,
  text: "hello world",
  translation: "你好世界",
};

function renderVisibleSubtitleItems(manager) {
  manager.subtitleListEl.getClientRects = () => [{ width: 320, height: 300 }];
  Object.defineProperty(manager.subtitleScrollContainer, "clientHeight", {
    value: 300,
    configurable: true,
  });
  manager._renderVirtualSubtitles(true);
}

describe("YouTubeSubtitleList", () => {
  beforeEach(() => {
    apiMicrosoftDict.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("renders panel controls with i18n text", async () => {
    const videoEl = createVideoElement();
    const i18n = jest.fn(
      (key) =>
        ({
          bilingual_subtitles: "Bilingual subtitles",
          vocabulary_book: "Vocabulary",
          download_subtitles_vtt: "Download subtitles (VTT)",
          download_raw_subtitle_events_json: "Download source data (JSON)",
          close: "Close panel",
        })[key] || ""
    );
    const manager = new YouTubeSubtitleList(videoEl, i18n);

    manager.initialize([subtitle], [], 75);

    const buttons = Array.from(document.querySelectorAll("button"));
    const labels = buttons.map((button) => button.textContent);
    expect(labels).toEqual(
      expect.arrayContaining(["Bilingual subtitles [75%]", "Vocabulary"])
    );
    // 2026-12 拿掉字幕下載（Chrome 線上應用程式商店可能視為協助下載受著作權保護的內容）
    expect(labels).not.toContain("Download subtitles (VTT)");
    expect(labels).not.toContain("Download source data (JSON)");
    expect(buttons.find((button) => button.textContent === "×").title).toBe(
      "Close panel"
    );

    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });

  test("matches the subtitle panel height to the YouTube player", async () => {
    const videoEl = createVideoElement({ playerHeight: 420 });
    const manager = new YouTubeSubtitleList(videoEl);

    manager.initialize([subtitle], [], 100);

    const container = document.getElementById(
      "kiss-youtube-subtitle-list-container"
    );
    expect(container.style.height).toBe("420px");
    expect(container.style.maxHeight).toBe("420px");

    videoEl.__setPlayerHeight(360);
    window.dispatchEvent(new Event("resize"));

    expect(container.style.height).toBe("360px");
    expect(container.style.maxHeight).toBe("360px");

    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });

  test("adds hover lookup spans to original text when enabled", async () => {
    const videoEl = createVideoElement();
    const manager = new YouTubeSubtitleList(videoEl, () => "", {
      enableHoverLookup: true,
    });

    manager.initialize([subtitle], [], 100);
    renderVisibleSubtitleItems(manager);

    expect(
      Array.from(
        document.querySelectorAll(".kiss-youtube-original .kiss-subtitle-word")
      ).map((node) => node.textContent)
    ).toEqual(["hello", "world"]);

    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });

  test("looks up hovered list words and records the subtitle start timestamp", async () => {
    jest.useFakeTimers();
    apiMicrosoftDict.mockResolvedValue({
      aus: [{ key: "美", phonetic: "/redi/" }],
      trs: [{ pos: "adj.", def: "准备好的" }],
      sentences: [{ eng: "ready to go", chs: "准备出发" }],
    });
    const videoEl = createVideoElement();
    const manager = new YouTubeSubtitleList(videoEl, () => "", {
      enableHoverLookup: true,
    });
    const addWordHandler = jest.fn();
    const unsubscribe = subscribeAddWord(addWordHandler);

    manager.initialize(
      [{ ...subtitle, start: 33000, text: "ready to go" }],
      [],
      100
    );
    renderVisibleSubtitleItems(manager);
    document
      .querySelector(".kiss-subtitle-word")
      .dispatchEvent(realPointerEnter());
    jest.advanceTimersByTime(300);
    await apiMicrosoftDict.mock.results[0].value;
    await Promise.resolve();
    await Promise.resolve();

    expect(apiMicrosoftDict).toHaveBeenCalledWith("ready");
    expect(addWordHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        word: "ready",
        timestamp: 33000,
        definition: "adj. 准备好的",
      })
    );
    expect(manager.vocabulary).toEqual([
      expect.objectContaining({ word: "ready", timestamp: 33000 }),
    ]);

    unsubscribe();
    manager.destroy();
    jest.useRealTimers();
  });

  test("clears word tooltip when the subtitle list scrolls away from the hovered word", async () => {
    jest.useFakeTimers();
    apiMicrosoftDict.mockResolvedValue({
      trs: [{ pos: "adj.", def: "准备好的" }],
    });
    const videoEl = createVideoElement();
    const manager = new YouTubeSubtitleList(videoEl, () => "", {
      enableHoverLookup: true,
    });

    manager.initialize([{ ...subtitle, text: "ready to go" }], [], 100);
    renderVisibleSubtitleItems(manager);
    const word = document.querySelector(".kiss-subtitle-word");

    word.dispatchEvent(realPointerEnter());
    jest.advanceTimersByTime(300);
    await apiMicrosoftDict.mock.results[0].value;
    await Promise.resolve();
    await Promise.resolve();

    expect(document.querySelector(".kiss-word-tooltip")).not.toBeNull();
    expect(word.classList.contains("kiss-word-hover")).toBe(true);

    manager.subtitleScrollContainer.dispatchEvent(new Event("scroll"));

    expect(document.querySelector(".kiss-word-tooltip")).toBeNull();
    expect(word.classList.contains("kiss-word-hover")).toBe(false);

    manager.destroy();
  });

  test("jumps only when clicking the time label", async () => {
    const videoEl = createVideoElement();
    const manager = new YouTubeSubtitleList(videoEl);

    manager.initialize([{ ...subtitle, start: 33000 }], [], 100);
    renderVisibleSubtitleItems(manager);

    document.querySelector(".kiss-youtube-original").click();
    expect(videoEl.currentTime).toBe(0);

    document.querySelector(".kiss-youtube-item span").click();
    expect(videoEl.currentTime).toBe(33);

    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });

  describe("added words", () => {
    test("words published on the add-word channel go into the vocabulary", () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);

      publishAddWord({ word: "ready", definition: "adj. 準備好的" });

      expect(manager.vocabulary).toEqual([
        expect.objectContaining({ word: "ready", definition: "adj. 準備好的" }),
      ]);
      manager.destroy();
    });

    test("a page-dispatched kiss-add-word event does not add a word", () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);

      document.dispatchEvent(
        new CustomEvent("kiss-add-word", {
          detail: { word: "forged", definition: "fake" },
        })
      );

      expect(manager.vocabulary).toEqual([]);
      manager.destroy();
    });

    test("malformed word details are ignored", () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);

      [undefined, null, {}, { word: "" }, { word: 42 }].forEach((detail) =>
        publishAddWord(detail)
      );

      expect(manager.vocabulary).toEqual([]);
      manager.destroy();
    });

    test("a destroyed list stops receiving words", () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);
      const addWord = jest.spyOn(manager, "addWord");

      manager.destroy();
      publishAddWord({ word: "ready" });

      expect(addWord).not.toHaveBeenCalled();
    });
  });

  describe("jump-to-time window messages", () => {
    const jumpEvent = (data, source = window) =>
      new MessageEvent("message", { data, source });
    const jump = (time) => ({ type: "KISS_TRANSLATOR_JUMP_TO_TIME", time });

    test("a same-window jump message seeks the video", () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);

      window.dispatchEvent(jumpEvent(jump(12000)));

      expect(videoEl.currentTime).toBe(12);
      manager.destroy();
    });

    test("jump messages from another window are ignored", () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);
      const frame = document.createElement("iframe");
      document.body.appendChild(frame);

      window.dispatchEvent(jumpEvent(jump(12000), frame.contentWindow));
      window.dispatchEvent(jumpEvent(jump(12000), null));

      expect(videoEl.currentTime).toBe(0);
      expect(videoEl.play).not.toHaveBeenCalled();
      manager.destroy();
    });

    test("malformed jump messages are ignored", () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);

      [
        jump("12000"),
        jump(-5000),
        jump(Number.MAX_SAFE_INTEGER),
        { type: "KISS_TRANSLATOR_JUMP_TO_TIME" },
        "KISS_TRANSLATOR_JUMP_TO_TIME",
        null,
      ].forEach((data) => window.dispatchEvent(jumpEvent(data)));

      expect(videoEl.currentTime).toBe(0);
      expect(videoEl.play).not.toHaveBeenCalled();
      manager.destroy();
    });
  });

  test("清單的譯文行改成正體、14px，兩行行高都是 1.6", async () => {
    const videoEl = createVideoElement();
    const manager = new YouTubeSubtitleList(videoEl);

    manager.initialize([subtitle], [], 100);
    renderVisibleSubtitleItems(manager);

    const original = document.querySelector(".kiss-youtube-original");
    const translation = document.querySelector(".kiss-youtube-translation");
    expect(original.style.lineHeight).toBe("1.6");
    expect(translation.style.fontStyle).toBe("normal");
    expect(translation.style.fontSize).toBe("14px");
    // 顏色用 var(--kt-text)；jsdom 的 cssstyle 不接受 color 的 var()，這裡無法斷言，需在瀏覽器確認
    expect(translation.style.lineHeight).toBe("1.6");
    expect(translation.style.display).toBe("block");

    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });

  test("還沒有譯文的字幕行先隱藏譯文區", async () => {
    const videoEl = createVideoElement();
    const manager = new YouTubeSubtitleList(videoEl);

    manager.initialize([{ ...subtitle, translation: "" }], [], 100);
    renderVisibleSubtitleItems(manager);

    expect(
      document.querySelector(".kiss-youtube-translation").style.display
    ).toBe("none");

    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });

  test("分頁按鈕不再用 outline:none 蓋掉鍵盤焦點環", async () => {
    const videoEl = createVideoElement();
    const i18n = (key) =>
      ({
        bilingual_subtitles: "Bilingual subtitles",
        vocabulary_book: "Vocabulary",
      })[key] || "";
    const manager = new YouTubeSubtitleList(videoEl, i18n);

    manager.initialize([subtitle], [], 100);

    const tabs = Array.from(document.querySelectorAll("button")).filter(
      (button) =>
        button.textContent.startsWith("Bilingual subtitles") ||
        button.textContent === "Vocabulary"
    );
    expect(tabs).toHaveLength(2);
    tabs.forEach((tab) => {
      expect(tab.style.outline).toBe("");
      expect(tab.style.cssText).not.toMatch(/outline\s*:\s*none/);
    });

    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });

  test.each([
    ["light", BRAND_COLOR_STRONG],
    ["dark", BRAND_COLOR],
  ])("%s 模式的強調色改用品牌色票", async (darkMode, primary) => {
    getSettingWithDefault.mockResolvedValueOnce({ darkMode });
    const videoEl = createVideoElement();
    const manager = new YouTubeSubtitleList(videoEl);

    manager.initialize([subtitle], [], 100);
    // 主題變數在讀完設定後才非同步寫入，等一輪 macrotask 讓它完成
    await new Promise((resolve) => setTimeout(resolve, 0));

    const container = document.getElementById(
      "kiss-youtube-subtitle-list-container"
    );
    expect(container.style.getPropertyValue("--kt-primary")).toBe(primary);
    const vars = Array.from(container.style)
      .filter((name) => name.startsWith("--kt-"))
      .map((name) => container.style.getPropertyValue(name))
      .join(" ");
    expect(vars).not.toMatch(
      /1e88e5|90caf9|30,\s*136,\s*229|144,\s*202,\s*249/i
    );

    manager.destroy();
  });

  test("生詞本的匯出按鈕與空白提示都走 i18n", async () => {
    const videoEl = createVideoElement();
    const i18n = (key) =>
      ({ export: "Export", subtitle_vocab_empty: "No words yet" })[key] || "";
    const manager = new YouTubeSubtitleList(videoEl, i18n);

    manager.initialize([subtitle], [], 100);
    expect(manager._createExportContainer().textContent).toBe("No words yet");

    manager.vocabulary = [{ word: "hello", timestamp: 0 }];
    expect(
      Array.from(
        manager._createExportContainer().querySelectorAll("button")
      ).map((button) => button.textContent)
    ).toEqual(["Export JSON", "Export CSV", "Export TXT", "Export MD"]);

    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });

  test("匯出的 TXT／MD 用介面語言，不再固定簡體中文", async () => {
    const { I18N } = jest.requireActual("../config/i18n");
    const videoEl = createVideoElement();
    const i18n = (key) => I18N[key]?.zh_TW || "";
    const manager = new YouTubeSubtitleList(videoEl, i18n, {
      uiLang: "zh_TW",
    });
    const files = [];
    manager._downloadFile = (content, type, ext) =>
      files.push({ content, ext });
    manager.vocabulary = [
      {
        word: "hello",
        phonetic: "həˈləʊ",
        definition: "你好",
        examples: [{ eng: "Hello there.", chs: "你好啊。" }],
        timestamp: 0,
      },
    ];

    manager.exportVocabularyAsTxt();
    manager.exportVocabularyAsMd();

    const txt = files.find((f) => f.ext === "txt").content;
    const md = files.find((f) => f.ext === "md").content;
    expect(txt).toContain("生詞本匯出檔");
    expect(txt).toContain("影片標題：");
    expect(txt).toContain("音標：[həˈləʊ]");
    expect(txt).toContain("釋義：你好");
    expect(txt).toContain("例句：");
    expect(md).toContain("# 生詞本匯出檔");
    expect(md).toContain("*釋義：* 你好");
    for (const content of [txt, md]) {
      expect(content).not.toMatch(/生词本|导出|音标|释义|视频/);
    }

    manager.destroy();
  });
});
