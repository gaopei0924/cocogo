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

  // 按「×」只是收起來：以前會整個卸載，這部影片就叫不回來；開了 AI 斷句還會自己跳回來、卻不能查字
  describe("closing and reopening the panel", () => {
    const second = {
      start: 1000,
      end: 2000,
      text: "second line",
      translation: "第二句",
    };
    const getContainer = () =>
      document.getElementById("kiss-youtube-subtitle-list-container");
    const clickClose = () =>
      Array.from(document.querySelectorAll("button"))
        .find((button) => button.textContent === "×")
        .click();
    // 面板的主題色是讀完設定後才非同步寫入，等它寫完再銷毀
    const settle = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };

    test("the close button hides the panel and reports it, without tearing the list down", async () => {
      const videoEl = createVideoElement();
      const onClose = jest.fn();
      const manager = new YouTubeSubtitleList(videoEl, () => "", { onClose });
      manager.initialize([subtitle], [], 100);

      clickClose();

      expect(getContainer()).not.toBeNull();
      expect(getContainer().style.display).toBe("none");
      expect(onClose).toHaveBeenCalledTimes(1);

      // 生詞訂閱與跳轉訊息都還在
      publishAddWord({ word: "ready", definition: "adj. 準備好的" });
      expect(manager.vocabulary).toEqual([
        expect.objectContaining({ word: "ready" }),
      ]);
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "KISS_TRANSLATOR_JUMP_TO_TIME", time: 12000 },
          source: window,
        })
      );
      expect(videoEl.currentTime).toBe(12);
      await settle();
      manager.destroy();
    });

    test("subtitles arriving while hidden update the data but do not bring the panel back", async () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);
      manager.initialize([subtitle], [], 50);
      clickClose();

      manager.setBilingualSubtitles([subtitle, second], 80);

      expect(
        document.querySelectorAll("#kiss-youtube-subtitle-list-container")
      ).toHaveLength(1);
      expect(getContainer().style.display).toBe("none");
      expect(manager.bilingualSubtitles).toHaveLength(2);
      await settle();
      manager.destroy();
    });

    test("show() brings the panel back with what arrived in the meantime", async () => {
      const videoEl = createVideoElement();
      const i18n = (key) =>
        ({ bilingual_subtitles: "Bilingual subtitles" })[key] || "";
      const manager = new YouTubeSubtitleList(videoEl, i18n);
      manager.initialize([subtitle], [], 50);
      clickClose();
      manager.setBilingualSubtitles([subtitle, second], 80);

      manager.show();
      renderVisibleSubtitleItems(manager);

      expect(getContainer().style.display).toBe("flex");
      expect(
        Array.from(document.querySelectorAll(".kiss-youtube-original")).map(
          (node) => node.textContent
        )
      ).toEqual(["hello world", "second line"]);
      expect(manager.subtitleTabEl.textContent).toBe(
        "Bilingual subtitles [80%]"
      );

      publishAddWord({ word: "ready" });
      expect(manager.vocabulary).toEqual([
        expect.objectContaining({ word: "ready" }),
      ]);
      await settle();
      manager.destroy();
    });

    test("a list created hidden builds no panel until it is shown", async () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl, () => "", {
        hidden: true,
      });

      manager.initialize([subtitle], [], 100);
      manager.setBilingualSubtitles([subtitle, second], 100);
      expect(getContainer()).toBeNull();

      // 收起來的時候查到的生詞照樣記下來
      publishAddWord({ word: "ready" });
      expect(manager.vocabulary).toHaveLength(1);

      manager.show();
      renderVisibleSubtitleItems(manager);

      expect(getContainer()).not.toBeNull();
      expect(document.querySelectorAll(".kiss-youtube-item")).toHaveLength(2);
      await settle();
      manager.destroy();
    });

    test("a hidden list does not poll the playback position", async () => {
      const videoEl = createVideoElement();
      Object.defineProperty(videoEl, "paused", {
        value: false,
        configurable: true,
      });
      const manager = new YouTubeSubtitleList(videoEl);
      manager.initialize([subtitle], [], 100);
      manager.turnOnAutoSub();
      expect(manager.loopAutoScroll).not.toBeNull();

      manager.hide();
      expect(manager.loopAutoScroll).toBeNull();

      // 影片開始播放、滑鼠移出面板都會想重新開始輪詢
      videoEl.dispatchEvent(new Event("play"));
      manager.handleContainerMouseLeave();
      expect(manager.loopAutoScroll).toBeNull();

      manager.show();
      expect(manager.loopAutoScroll).not.toBeNull();
      await settle();
      manager.destroy();
    });

    test("a hidden panel catches up with the player height when shown again", async () => {
      const videoEl = createVideoElement({ playerHeight: 420 });
      const manager = new YouTubeSubtitleList(videoEl);
      manager.initialize([subtitle], [], 100);
      manager.hide();

      videoEl.__setPlayerHeight(360);
      window.dispatchEvent(new Event("resize"));
      expect(getContainer().style.height).toBe("420px");

      manager.show();
      expect(getContainer().style.height).toBe("360px");
      await settle();
      manager.destroy();
    });

    test("a destroyed list is not rebuilt by subtitles that arrive later", async () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl);
      manager.initialize([subtitle], [], 100);
      await settle();

      manager.destroy();
      manager.setBilingualSubtitles([subtitle, second], 100);
      manager.show();

      expect(getContainer()).toBeNull();
    });
  });

  // 以前秒數四捨五入，會出現「0:60」；超過一小時也只有分鐘數
  test.each([
    [0, "0:00"],
    [59600, "0:59"],
    [60000, "1:00"],
    [239600, "3:59"],
    [3599600, "59:59"],
    [3600000, "1:00:00"],
    [4530000, "1:15:30"],
    [NaN, "0:00"],
  ])("time label for %s ms is %s", (millis, label) => {
    const manager = new YouTubeSubtitleList(createVideoElement());

    expect(manager.millisToMinutesAndSeconds(millis)).toBe(label);
    manager.destroy();
  });

  test("a line whose translation failed shows a notice that is not written into the data", async () => {
    const videoEl = createVideoElement();
    const i18n = (key) =>
      ({ subtitle_translate_failed: "（這一句翻譯失敗）" })[key] || "";
    const manager = new YouTubeSubtitleList(videoEl, i18n);
    const subtitles = [{ ...subtitle, translation: "" }];
    manager.initialize(subtitles, [], 100);
    renderVisibleSubtitleItems(manager);

    manager.updateSingleSubtitle({ start: 0, translation: "", failed: true });

    let translation = document.querySelector(".kiss-youtube-translation");
    expect(translation.textContent).toBe("（這一句翻譯失敗）");
    expect(translation.style.display).toBe("block");
    expect(translation.style.opacity).toBe("0.6");
    expect(subtitles[0].translation).toBe("");

    // 捲動後重畫這一行（虛擬清單）也還是顯示說明
    renderVisibleSubtitleItems(manager);
    translation = document.querySelector(".kiss-youtube-translation");
    expect(translation.textContent).toBe("（這一句翻譯失敗）");

    // 之後重試成功：換成譯文
    manager.updateSingleSubtitle({ start: 0, translation: "你好世界" });
    translation = document.querySelector(".kiss-youtube-translation");
    expect(translation.textContent).toBe("你好世界");
    expect(translation.style.opacity).toBe("");
    expect(document.body.textContent).not.toContain("翻譯失敗");
    await Promise.resolve();
    await Promise.resolve();
    manager.destroy();
  });
});
