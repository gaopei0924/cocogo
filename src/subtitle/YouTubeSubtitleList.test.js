import { YouTubeSubtitleList } from "./YouTubeSubtitleList";
import { apiMicrosoftDict } from "../apis/index.js";
import { getSettingWithDefault } from "../libs/storage.js";
import { BRAND_COLOR, BRAND_COLOR_STRONG } from "../config/brand";
import { publishAddWord, subscribeAddWord } from "../libs/addWordChannel";
import {
  moveMouseBy,
  moveMouseOnto,
  sendMouse,
  slideUnderMouse,
} from "./mouse.testUtils";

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
  Object.defineProperty(video, "readyState", {
    value: 4,
    writable: true,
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

  // 選單上就有「字幕大小 200%」，清單標題還寫著 [100%] 的話，看起來像字幕大小
  test("標題只在還在處理時寫百分比，處理完就只寫「雙語字幕」", async () => {
    const i18n = (key) => ({ bilingual_subtitles: "雙語字幕" })[key] || "";
    const manager = new YouTubeSubtitleList(createVideoElement(), i18n);
    const title = () => manager.subtitleTabEl.textContent;

    manager.initialize([subtitle], [], 0);
    expect(title()).toBe("雙語字幕 [0%]");
    manager.setBilingualSubtitles([subtitle], 99);
    expect(title()).toBe("雙語字幕 [99%]");
    manager.setBilingualSubtitles([subtitle], 100);
    expect(title()).toBe("雙語字幕");
    // 換了影片、重新處理：又寫上
    manager.setBilingualSubtitles([subtitle], 40);
    expect(title()).toBe("雙語字幕 [40%]");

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
    moveMouseOnto(document.querySelector(".kiss-subtitle-word"));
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

    moveMouseOnto(word);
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

  // 以前只有前面那個小小的時間標籤按得到，整句滑過去會變亮、按了卻沒有反應
  describe("點清單裡的句子", () => {
    // 60 句，每句 3 秒；畫面上每一列高 72（加上間距 4），清單可見的範圍高 300
    const LINES = Array.from({ length: 60 }, (_, index) => ({
      start: index * 3000,
      end: index * 3000 + 2800,
      text: `line number ${index}`,
      translation: `第 ${index} 句`,
    }));
    let videoEl;
    let manager;

    const openList = async (options) => {
      videoEl = createVideoElement();
      manager = new YouTubeSubtitleList(videoEl, () => "", options);
      manager.initialize(
        LINES.map((line) => ({ ...line })),
        [],
        100
      );
      renderVisibleSubtitleItems(manager);
      manager._renderVirtualSubtitles(true);
      // 面板的主題色是讀完設定後才非同步寫入
      await Promise.resolve();
      await Promise.resolve();
    };
    const row = (index) =>
      document.querySelector(`.kiss-youtube-item[data-index="${index}"]`);
    const textOf = (index) =>
      row(index).querySelector(".kiss-youtube-original");
    const timeOf = (index) => row(index).querySelector("button");
    const activeRow = () =>
      document.querySelector(".kiss-youtube-item.active-subtitle")?.dataset
        .index;

    /** 滑鼠按一下：按下去、放開；moved 是放開時離按下去的地方多遠，times 是連點的第幾下。 */
    const mouseClick = (element, { moved = 0, times = 1 } = {}) => {
      const at = { bubbles: true, cancelable: true, clientX: 50, clientY: 50 };
      const down = new MouseEvent("mousedown", { ...at, detail: times });
      element.dispatchEvent(down);
      element.dispatchEvent(
        new MouseEvent("click", { ...at, clientX: 50 + moved, detail: times })
      );
      return down;
    };
    const selectText = (element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    };
    // 連點兩下是選一個字：要等這麼久才知道是不是只點一下
    const settleClick = () => jest.advanceTimersByTime(300);

    beforeEach(() => {
      jest.useFakeTimers();
      jest
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockImplementation(function height() {
          return this.classList.contains("kiss-youtube-item") ? 72 : 0;
        });
    });

    afterEach(() => {
      manager?.destroy();
      window.getSelection().removeAllRanges();
      jest.restoreAllMocks();
    });

    test("按句子的任何地方：影片跳到那一句的開始、接著播，那一句標示起來", async () => {
      await openList();

      mouseClick(textOf(3));
      settleClick();
      expect(videoEl.currentTime).toBe(9);
      expect(videoEl.play).toHaveBeenCalledTimes(1);
      expect(activeRow()).toBe("3");

      // 譯文、句子旁邊的空白也一樣
      mouseClick(row(2).querySelector(".kiss-youtube-translation"));
      settleClick();
      expect(videoEl.currentTime).toBe(6);
      mouseClick(row(4));
      settleClick();
      expect(videoEl.currentTime).toBe(12);
    });

    test("看得出來可以按：整列的游標是手指，按下去馬上換底色，跳過去之後恢復", async () => {
      await openList();
      expect(row(3).style.cursor).toBe("pointer");
      // jsdom 不收 var()，讀不回來，改看寫進去的是什麼
      const background = jest.spyOn(
        Object.getPrototypeOf(row(3).style),
        "backgroundColor",
        "set"
      );

      mouseClick(textOf(3));
      expect(background).toHaveBeenLastCalledWith("var(--kt-active-bg)");
      settleClick();
      expect(background).toHaveBeenLastCalledWith("");
    });

    test("有選取文字時不跳", async () => {
      await openList();

      selectText(textOf(3));
      textOf(3).click();
      settleClick();

      expect(videoEl.currentTime).toBe(0);
    });

    test("清單裡有選取的文字時，按一下只是取消選取；再按才跳", async () => {
      await openList();
      selectText(textOf(3));
      // 瀏覽器在按下去的那一刻就清掉選取，等到 click 已經看不出來了
      const clearSelection = () => window.getSelection().removeAllRanges();
      document.body.addEventListener("mousedown", clearSelection);

      mouseClick(textOf(4));
      settleClick();
      expect(videoEl.currentTime).toBe(0);

      mouseClick(textOf(4));
      settleClick();
      expect(videoEl.currentTime).toBe(12);
      document.body.removeEventListener("mousedown", clearSelection);
    });

    test("別的地方有選取的文字（例如影片說明），點清單照樣跳", async () => {
      await openList();
      const description = document.createElement("p");
      description.textContent = "video description";
      document.body.appendChild(description);
      selectText(description);
      const clearSelection = () => window.getSelection().removeAllRanges();
      document.body.addEventListener("mousedown", clearSelection);

      mouseClick(textOf(4));
      settleClick();

      expect(videoEl.currentTime).toBe(12);
      document.body.removeEventListener("mousedown", clearSelection);
    });

    test.each([
      [3, 9],
      [5, 0],
    ])("按下到放開移動 %s px", async (moved, currentTime) => {
      await openList();

      mouseClick(textOf(3), { moved });
      settleClick();

      expect(videoEl.currentTime).toBe(currentTime);
    });

    test("連點兩下是選一個字，不跳；清單也不會在兩下之間捲走", async () => {
      await openList();
      const { scrollTop } = manager.subtitleScrollContainer;

      mouseClick(textOf(10));
      jest.advanceTimersByTime(150);
      expect(manager.subtitleScrollContainer.scrollTop).toBe(scrollTop);
      mouseClick(textOf(10), { times: 2 });
      settleClick();

      expect(videoEl.currentTime).toBe(0);
      expect(videoEl.play).not.toHaveBeenCalled();
    });

    test("時間標籤是真的按鈕：按一下馬上跳，而且只跳一次", async () => {
      await openList();
      const jump = jest.spyOn(manager, "jumpToTime");
      expect(timeOf(3).type).toBe("button");
      expect(timeOf(3).textContent.trim()).toBe("0:09");
      // 螢幕閱讀器念得出這是哪一句
      expect(
        document.getElementById(timeOf(3).getAttribute("aria-describedby"))
          .textContent
      ).toBe("line number 3");

      mouseClick(timeOf(3));
      expect(videoEl.currentTime).toBe(9);
      settleClick();
      expect(jump).toHaveBeenCalledTimes(1);

      // 連點兩下的第二下：清單已經捲過去，滑鼠下面換成別句了
      mouseClick(timeOf(5), { times: 2 });
      expect(videoEl.currentTime).toBe(9);
    });

    // 按鈕留著焦點的話，接下來按空白鍵想暫停，會變成又跳回這一句
    test("用滑鼠按時間標籤不會把鍵盤焦點留在上面", async () => {
      await openList();

      expect(mouseClick(timeOf(3)).defaultPrevented).toBe(true);
      // 文字上不能擋：擋了就選不了字
      expect(mouseClick(textOf(3)).defaultPrevented).toBe(false);
    });

    test("在時間標籤上按 Enter、空白鍵由按鈕自己處理，不會傳出去變成播放或暫停", async () => {
      await openList();
      const youtube = jest.fn();
      document.addEventListener("keydown", youtube);
      document.addEventListener("keyup", youtube);

      ["Enter", " "].forEach((key) =>
        ["keydown", "keyup"].forEach((type) => {
          const event = new KeyboardEvent(type, {
            key,
            bubbles: true,
            cancelable: true,
          });
          timeOf(3).dispatchEvent(event);
          expect(event.defaultPrevented).toBe(false);
        })
      );
      expect(youtube).not.toHaveBeenCalled();
      // 瀏覽器接著送出的 click（detail 是 0），頁面上有選取的文字也照樣跳
      selectText(textOf(3));
      timeOf(3).click();
      expect(videoEl.currentTime).toBe(9);

      // 其他快速鍵照常給 YouTube
      timeOf(3).dispatchEvent(
        new KeyboardEvent("keydown", { key: "f", bubbles: true })
      );
      expect(youtube).toHaveBeenCalledTimes(1);
      document.removeEventListener("keydown", youtube);
      document.removeEventListener("keyup", youtube);
    });

    // 幾百句的影片，每一句都要按一次 Tab 的話，走不到清單下面的推薦影片
    test("整張清單只佔一個 Tab 停留點（正在播的那一句），上下鍵換句", async () => {
      await openList();
      const tabStops = () =>
        Array.from(document.querySelectorAll(".kiss-youtube-item"))
          .filter((li) => li.querySelector("button").tabIndex === 0)
          .map((li) => li.dataset.index);
      const press = (key) => {
        const event = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        });
        document.activeElement.dispatchEvent(event);
        return event;
      };
      expect(tabStops()).toEqual(["0"]);
      manager._setActiveSubtitle(4);
      expect(tabStops()).toEqual(["4"]);

      timeOf(4).focus();
      expect(press("ArrowDown").defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(timeOf(5));
      expect(tabStops()).toEqual(["5"]);
      press("ArrowUp");
      press("ArrowUp");
      expect(document.activeElement).toBe(timeOf(3));

      // 第一句再往上：留在原地
      timeOf(0).focus();
      press("ArrowUp");
      expect(document.activeElement).toBe(timeOf(0));
    });

    test("一直按下鍵可以走到還沒畫出來的句子", async () => {
      await openList();
      expect(row(40)).toBeNull();
      timeOf(0).focus();

      for (let i = 0; i < 40; i++) {
        document.activeElement.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
        );
        // 瀏覽器會把焦點所在的那一句捲進來；jsdom 不會捲，照瀏覽器的結果補上
        const { offsetTop, scroll } = {
          offsetTop: parseFloat(row(i + 1).style.top),
          scroll: manager.subtitleScrollContainer,
        };
        scroll.scrollTop = Math.max(0, offsetTop - 200);
        manager._renderVirtualSubtitles();
      }

      expect(document.activeElement).toBe(timeOf(40));
    });

    // 以前每次重畫都把整批列丟掉重建：正在按的那一下、選到一半的文字、鍵盤焦點都跟著不見
    describe("重畫時沿用還在畫面上的列", () => {
      test("翻譯回來、跳過去之後，還是同一列、同一顆按鈕，焦點也還在", async () => {
        await openList();
        const before = row(3);
        timeOf(3).focus();

        manager.updateSingleSubtitle({ start: 9000, translation: "新的譯文" });
        jest.runOnlyPendingTimers();
        manager.jumpToTime(9000, 3);
        manager._renderVirtualSubtitles(true);

        expect(row(3)).toBe(before);
        expect(document.activeElement).toBe(timeOf(3));
        expect(
          before.querySelector(".kiss-youtube-translation").textContent
        ).toBe("新的譯文");
        expect(activeRow()).toBe("3");
      });

      test("捲到別的地方：離開範圍的列拿掉，新的列照順序補上；停著焦點的那一列留著", async () => {
        await openList();
        timeOf(2).focus();

        manager.subtitleScrollContainer.scrollTop = 40 * 76;
        manager._renderVirtualSubtitles();
        const indexes = Array.from(
          document.querySelectorAll(".kiss-youtube-item"),
          (li) => Number(li.dataset.index)
        );
        expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
        expect(indexes).toContain(2);
        expect(indexes).not.toContain(3);
        expect(indexes).toContain(40);
        expect(document.activeElement).toBe(timeOf(2));

        // 焦點離開之後就不用留了
        timeOf(2).blur();
        manager.subtitleScrollContainer.scrollTop = 41 * 76;
        manager._renderVirtualSubtitles(true);
        expect(row(2)).toBeNull();
      });

      test("字幕換了內容（AI 斷句重排），那一列就重建", async () => {
        await openList();
        const before = row(3);

        manager.setBilingualSubtitles(
          LINES.map((line, index) => ({ ...line, text: `new ${index}` }))
        );
        manager._renderVirtualSubtitles(true);

        expect(row(3)).not.toBe(before);
        expect(textOf(3).textContent).toBe("new 3");
        expect(document.querySelectorAll('[data-index="3"]')).toHaveLength(1);
      });

      test("停著鍵盤焦點的那一句換了內容：焦點接到新的按鈕上", async () => {
        await openList();
        const before = timeOf(3);
        before.focus();

        manager.setBilingualSubtitles(
          LINES.map((line, index) => ({ ...line, text: `new ${index}` }))
        );
        manager._renderVirtualSubtitles(true);

        expect(timeOf(3)).not.toBe(before);
        expect(document.activeElement).toBe(timeOf(3));
      });
    });

    test("鍵盤停到的那一句和滑鼠移到的一樣變亮", async () => {
      await openList();
      expect(row(3).style.opacity).toBe("0.6");

      timeOf(3).focus();
      expect(row(3).style.opacity).toBe("1");
      timeOf(3).blur();
      expect(row(3).style.opacity).toBe("0.6");
    });

    test("停留查字開著時，按單字也照樣跳；排著的查詢取消，說明不會跳出來", async () => {
      await openList({ enableHoverLookup: true });
      const word = textOf(3).querySelector(".kiss-subtitle-word");

      moveMouseOnto(word);
      jest.advanceTimersByTime(100);
      mouseClick(word);
      jest.advanceTimersByTime(1000);

      expect(videoEl.currentTime).toBe(9);
      expect(apiMicrosoftDict).not.toHaveBeenCalled();
      expect(document.querySelector(".kiss-word-tooltip")).toBeNull();
    });

    test("按下去之後清單馬上關掉（換影片），不會再跳", async () => {
      await openList();

      mouseClick(textOf(3));
      manager.destroy();
      settleClick();

      expect(videoEl.currentTime).toBe(0);
    });
  });

  // 以前只有播放中每 200 毫秒對一次：暫停時拖時間軸、按左右鍵，清單還停在原來那一句；
  // 插播廣告時又會跟著廣告的時間跑回開頭
  describe("影片跳到別的時間，清單跟到那一句", () => {
    const LINES = Array.from({ length: 60 }, (_, index) => ({
      start: index * 3000,
      end: index * 3000 + 2800,
      text: `line number ${index}`,
      translation: `第 ${index} 句`,
    }));
    const VIEW = 300; // 清單可見範圍的高度
    let videoEl;
    let manager;
    let rowHeight; // (index) => 這一列真正的高度；第一次畫之前清單只能用估的（76）

    const frames = (count = 5) => jest.advanceTimersByTime(16 * count);
    const openList = async (subtitles = LINES, options) => {
      videoEl = createVideoElement();
      manager = new YouTubeSubtitleList(videoEl, () => "", options);
      manager.initialize(
        subtitles.map((line) => ({ ...line })),
        [],
        100
      );
      renderVisibleSubtitleItems(manager);
      frames();
      // 面板的主題色是讀完設定後才非同步寫入
      await Promise.resolve();
      await Promise.resolve();
    };
    const setPlaying = (playing) => {
      Object.defineProperty(videoEl, "paused", {
        value: !playing,
        configurable: true,
      });
      videoEl.dispatchEvent(new Event(playing ? "play" : "pause"));
    };
    const seekTo = (seconds) => {
      videoEl.currentTime = seconds;
      videoEl.dispatchEvent(new Event("seeked"));
      frames();
    };
    const list = () => manager.subtitleScrollContainer;
    const active = () =>
      document.querySelector(".kiss-youtube-item.active-subtitle");
    const activeIndex = () => active() && Number(active().dataset.index);
    /** 標示著的那一句，中間離清單可見範圍的中間差多少 px。 */
    const offCenter = () => {
      const top = parseFloat(active().style.top);
      const middle = top + rowHeight(activeIndex()) / 2;
      return Math.round(middle - (list().scrollTop + VIEW / 2));
    };
    /** 使用者用滾輪捲到某個位置。 */
    const userScroll = (scrollTop) => {
      list().scrollTop = scrollTop;
      list().dispatchEvent(new Event("scroll"));
      frames();
    };
    /** 播到這個時間（清單自己每 200 毫秒對一次播放位置）。 */
    const playTo = (seconds) => {
      videoEl.currentTime = seconds;
      jest.advanceTimersByTime(200);
      frames();
    };
    // 滑鼠真的移到清單上（mouseenter），或離開（mouseleave）
    const pointer = (type) => {
      if (type === "mouseenter") {
        moveMouseOnto(manager.container, { kind: "mouse" });
      } else sendMouse(manager.container, type);
    };
    // 滑鼠本來就在清單上，使用者又移動它
    const moveOnList = () =>
      moveMouseBy(manager.container, 20, { kind: "mouse" });

    beforeEach(() => {
      jest.useFakeTimers();
      rowHeight = () => 72;
      jest
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockImplementation(function height() {
          return this.classList.contains("kiss-youtube-item")
            ? rowHeight(Number(this.dataset.index))
            : 0;
        });
    });

    afterEach(() => {
      manager?.destroy();
      jest.restoreAllMocks();
    });

    test("暫停時跳到別的時間：標示換成那一句，而且捲到中間", async () => {
      await openList();

      seekTo(121);

      expect(activeIndex()).toBe(40);
      expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
    });

    // 跳到還沒載入的地方：seeked 要等影片載入才來
    test("影片還在載入，清單就先到那一句", async () => {
      await openList();

      videoEl.currentTime = 121;
      videoEl.dispatchEvent(new Event("seeking"));
      frames();

      expect(activeIndex()).toBe(40);
    });

    test("清單捲走之後，在同一句裡跳也會捲回來；跳到第一句之前就回到最上面", async () => {
      await openList(LINES.slice(1));
      seekTo(61);
      expect(activeIndex()).toBe(19);
      userScroll(0);

      seekTo(62);
      expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);

      seekTo(0);
      expect(active()).toBeNull();
      expect(list().scrollTop).toBe(0);
    });

    // 秒換算成毫秒會差一點點（1.005 秒算出來是 1004.9999999999999）
    test("跳到一句的開頭，標示的是那一句，不是上一句", async () => {
      await openList([
        { ...subtitle, start: 0, end: 1005 },
        { ...subtitle, start: 1005, end: 2000 },
      ]);

      seekTo(1.005);

      expect(activeIndex()).toBe(1);
    });

    test("暫停的那一刻也對一次：剛換句就暫停，標示不會停在上一句", async () => {
      await openList();
      setPlaying(true);
      videoEl.currentTime = 3.05;

      setPlaying(false);

      expect(activeIndex()).toBe(1);
    });

    // 從右邊欄點一部推薦影片、手沒動：新影片的清單就出現在滑鼠底下。以前被當成「正在看清單」，
    // 一直停在最上面那幾句，看不到正在播的那一句
    describe("清單自己跑到沒有動的滑鼠底下", () => {
      const slideListUnderMouse = () =>
        slideUnderMouse(manager.container, { kind: "mouse" });

      test("照樣跟著播放捲；使用者移動滑鼠才停下來，移開再跟上", async () => {
        await openList();
        slideListUnderMouse();
        setPlaying(true);

        playTo(31);
        expect(activeIndex()).toBe(10);
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);

        moveOnList();
        const { scrollTop } = list();
        playTo(61);
        expect(activeIndex()).toBe(20);
        expect(list().scrollTop).toBe(scrollTop);

        pointer("mouseleave");
        frames();
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
      });

      test("滑鼠不動、直接用滾輪捲清單：是在看清單，播到下一句不會拉回去", async () => {
        await openList();
        slideListUnderMouse();
        setPlaying(true);
        playTo(31);

        sendMouse(manager.container, "wheel");
        userScroll(1200);
        playTo(34);

        expect(activeIndex()).toBe(11);
        expect(list().scrollTop).toBe(1200);
      });
    });

    // 點句子就是要從那裡接著看。以前滑鼠還停在清單上，就一直當成「正在看清單」：
    // 播了幾句，正在播的那一句就捲出畫面；捲動時滑鼠底下換成別句的字，還會自己查那個字
    describe("點一句跳過去，手不動", () => {
      const itemAt = (index) =>
        document.querySelector(`.kiss-youtube-item[data-index="${index}"]`);
      const clickOn = (element) => {
        element.click();
        jest.advanceTimersByTime(300); // 點句子要等一下才跳：怕是連點兩下選字
        frames();
      };

      test.each([
        ["句子", ".kiss-youtube-original"],
        ["時間標籤", ".kiss-youtube-time"],
      ])(
        "點%s：清單接著跟播放捲；手抖一下也照跟，使用者再移動滑鼠才停下來，移開再跟上",
        async (_name, selector) => {
          await openList();
          setPlaying(true);
          pointer("mouseenter");

          clickOn(itemAt(2).querySelector(selector));
          expect(videoEl.currentTime).toBe(6);
          moveMouseBy(manager.container, 2, { kind: "mouse" });
          playTo(31);
          expect(activeIndex()).toBe(10);
          expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);

          moveOnList();
          const { scrollTop } = list();
          playTo(61);
          expect(activeIndex()).toBe(20);
          expect(list().scrollTop).toBe(scrollTop);

          pointer("mouseleave");
          frames();
          expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
        }
      );

      test("清單捲過去，滑鼠底下換成別句的字：不查，清單也繼續跟", async () => {
        apiMicrosoftDict.mockResolvedValue(null);
        await openList(LINES, { enableHoverLookup: true });
        setPlaying(true);
        const wordIn = (index) =>
          itemAt(index).querySelector(".kiss-subtitle-word");
        pointer("mouseenter");
        moveMouseOnto(wordIn(3));

        clickOn(wordIn(3));
        sendMouse(wordIn(3), "pointerleave");
        slideUnderMouse(wordIn(2));
        jest.advanceTimersByTime(5000);

        expect(apiMicrosoftDict).not.toHaveBeenCalled();
        expect(document.querySelector(".kiss-word-tooltip")).toBeNull();
        playTo(31);
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
      });

      test("播廣告時點了沒有跳：還是算在看清單", async () => {
        await openList();
        setPlaying(true);
        pointer("mouseenter");
        manager._isAdShowing = () => true;
        clickOn(itemAt(2).querySelector(".kiss-youtube-original"));
        manager._isAdShowing = () => false;

        const { scrollTop } = list();
        playTo(31);
        expect(activeIndex()).toBe(10);
        expect(list().scrollTop).toBe(scrollTop);
      });
    });

    // 一次捲動（尤其是觸控板的餘勢）還沒停下來滑鼠就離開清單，瀏覽器會繼續把滾輪送到清單上。
    // 以前這樣又算成「正在看清單」，而且不會再有「離開」：清單之後就一直停在那裡
    test("滑鼠已經離開，滾輪的餘勢才到：清單照樣跟著播放捲", async () => {
      await openList();
      setPlaying(true);
      pointer("mouseenter");
      sendMouse(manager.container, "wheel");
      userScroll(1200);

      pointer("mouseleave");
      sendMouse(manager.container, "wheel");
      userScroll(1260);
      playTo(31);

      expect(activeIndex()).toBe(10);
      expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
    });

    // 換影片、關掉字幕時清單會重建：監聽留著的話會越積越多
    test("銷毀時，清單外框上的監聽都拿掉", async () => {
      await openList();
      const { container } = manager;
      slideUnderMouse(container, { kind: "mouse" });
      const remove = jest.spyOn(container, "removeEventListener");

      manager.destroy();

      const removed = new Set(remove.mock.calls.map(([type]) => type));
      expect([...removed].sort()).toEqual([
        "mouseenter",
        "mouseleave",
        "mousemove",
        "wheel",
      ]);
      ["mousemove", "wheel"].forEach((type) => sendMouse(container, type));
      expect(manager._pointerInside).toBe(false);
    });

    describe("滑鼠停在清單上：只換標示，不捲動", () => {
      test("跳到別的時間；滑鼠移開才捲過去", async () => {
        await openList();
        seekTo(30);
        const { scrollTop } = list();
        pointer("mouseenter");

        seekTo(36);
        expect(activeIndex()).toBe(12);
        expect(list().scrollTop).toBe(scrollTop);

        pointer("mouseleave");
        frames();
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
      });

      test("停著的時候換過句、又有譯文回來撐高了列：移開還是捲到現在這一句", async () => {
        await openList();
        seekTo(30);
        pointer("mouseenter");
        seekTo(36);

        rowHeight = (index) => (index < 12 ? 118 : 72);
        manager._renderVirtualSubtitles(true);
        frames();
        pointer("mouseleave");
        frames();

        expect(activeIndex()).toBe(12);
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
      });

      describe("停在單字上查字", () => {
        const word = (index) =>
          document.querySelector(
            `.kiss-youtube-item[data-index="${index}"] .kiss-subtitle-word`
          );
        const tooltip = () => document.querySelector(".kiss-word-tooltip");
        const leave = (element) =>
          element.dispatchEvent(new Event("pointerleave"));
        const row = (index) =>
          document.querySelector(`.kiss-youtube-item[data-index="${index}"]`);
        // 停在第 index 句的第一個字上，直到說明打開；說明放在清單外面，所以滑鼠移過去就離開清單了
        const openTooltip = async (index) => {
          apiMicrosoftDict.mockResolvedValue(null);
          await openList(LINES, { enableHoverLookup: true });
          seekTo(30);
          pointer("mouseenter");
          moveMouseOnto(word(index));
          jest.advanceTimersByTime(300);
          expect(tooltip()).not.toBeNull();
        };
        const moveIntoTooltip = (index) => {
          leave(word(index));
          leave(row(index));
          pointer("mouseleave");
          jest.advanceTimersByTime(500);
          tooltip().dispatchEvent(new Event("pointerenter"));
        };

        test("滑鼠移進說明裡看：清單不捲，說明關了才跟上", async () => {
          await openTooltip(10);
          const { scrollTop } = list();
          moveIntoTooltip(10);

          seekTo(36);
          expect(activeIndex()).toBe(12);
          expect(list().scrollTop).toBe(scrollTop);
          expect(tooltip()).not.toBeNull();

          leave(tooltip());
          jest.advanceTimersByTime(1000);
          expect(tooltip()).toBeNull();
          expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
        });

        test("離開單字、還在這一句上（看譯文）：說明留著；移到別句才關", async () => {
          await openTooltip(10);

          leave(word(10));
          jest.advanceTimersByTime(5000);
          expect(tooltip()).not.toBeNull();

          leave(row(10));
          moveMouseOnto(row(11));
          jest.advanceTimersByTime(1000);
          expect(tooltip()).toBeNull();
        });

        test("清單自己動了（譯文回來撐高前面的列）：滑鼠在說明裡看的不會被關掉", async () => {
          await openTooltip(10);
          moveIntoTooltip(10);

          list().dispatchEvent(new Event("scroll"));

          expect(tooltip()).not.toBeNull();
        });

        // 列整個換掉時，原來那個字不會收到「滑鼠離開」：說明留著的話，清單會以為還有人在看，再也不跟
        test("那一句被換掉（AI 斷句重排）：說明關掉，清單照常跟上", async () => {
          await openTooltip(10);
          pointer("mouseleave");

          manager.setBilingualSubtitles(
            LINES.map((line) => ({ ...line, text: `new ${line.text}` }))
          );
          frames();
          jest.advanceTimersByTime(1000);
          expect(tooltip()).toBeNull();

          seekTo(60);
          expect(activeIndex()).toBe(20);
          expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
        });

        test("說明開著時收起清單、換影片：說明一起拿掉，不會出錯", async () => {
          await openTooltip(10);
          moveIntoTooltip(10);
          seekTo(36);

          manager.hide();
          expect(tooltip()).toBeNull();

          manager.show();
          frames();
          moveMouseOnto(word(12));
          jest.advanceTimersByTime(300);
          expect(tooltip()).not.toBeNull();
          expect(() => manager.destroy()).not.toThrow();
          expect(tooltip()).toBeNull();
        });
      });

      test("播放中換句，按播放鍵開始播也一樣", async () => {
        await openList();
        pointer("mouseenter");
        const { scrollTop } = list();
        setPlaying(true);

        videoEl.currentTime = 7;
        jest.advanceTimersByTime(200);
        expect(activeIndex()).toBe(2);
        videoEl.currentTime = 31;
        jest.advanceTimersByTime(200);
        expect(activeIndex()).toBe(10);
        expect(list().scrollTop).toBe(scrollTop);

        pointer("mouseleave");
        frames();
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
      });

      test("暫停著、沒有換句：滑鼠離開後，自己捲到的位置不動", async () => {
        await openList();
        seekTo(30);
        pointer("mouseenter");
        userScroll(2000);
        pointer("mouseleave");
        frames();

        expect(list().scrollTop).toBe(2000);
      });
    });

    describe("列高量到之後和估的不一樣", () => {
      test("前面幾列比較高：不只補一次，量到都對為止", async () => {
        rowHeight = (index) => (index % 3 === 0 ? 140 : 60);
        await openList();

        seekTo(90);

        expect(activeIndex()).toBe(30);
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
      });

      test("譯文一句一句回來、列跟著變高：正在播的那一句還在中間", async () => {
        let translated = -1;
        rowHeight = (index) => (index <= translated ? 118 : 72);
        await openList();
        seekTo(60);
        expect(activeIndex()).toBe(20);

        for (translated = 10; translated < 24; translated += 1) {
          manager.updateSingleSubtitle({
            start: translated * 3000,
            translation: "比較長的譯文，會折成兩行",
          });
          frames(1);
        }
        frames();

        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
      });

      test("使用者自己捲走之後，列高再變也不拉回來", async () => {
        await openList();
        seekTo(60);
        userScroll(400);

        rowHeight = () => 118;
        manager._renderVirtualSubtitles(true);
        frames();

        expect(list().scrollTop).toBe(400);
      });

      test("量到的高度一直變，也不會沒完沒了", async () => {
        let taller = false;
        await openList();
        rowHeight = () => (taller ? 118 : 72);
        const redraw = jest
          .spyOn(manager, "_syncSubtitleItems")
          .mockImplementation(function flip(...args) {
            taller = !taller;
            return YouTubeSubtitleList.prototype._syncSubtitleItems.apply(
              this,
              args
            );
          });

        seekTo(60);
        frames(300);

        expect(redraw.mock.calls.length).toBeLessThan(100);
      });
    });

    describe("播廣告時影片的時間是廣告的", () => {
      const setAd = (showing) =>
        videoEl.parentElement.classList.toggle("ad-showing", showing);

      test("清單不動；廣告結束後照常跟著影片", async () => {
        await openList();
        seekTo(30);
        const { scrollTop } = list();
        setPlaying(true);

        setAd(true);
        videoEl.currentTime = 1;
        videoEl.dispatchEvent(new Event("seeked"));
        jest.advanceTimersByTime(1000);
        expect(activeIndex()).toBe(10);
        expect(list().scrollTop).toBe(scrollTop);

        setAd(false);
        videoEl.currentTime = 33.5;
        jest.advanceTimersByTime(300);
        expect(activeIndex()).toBe(11);
      });

      test("點句子也不跳：跳的會是廣告", async () => {
        await openList();
        setAd(true);

        manager.jumpToTime(30000, 10);

        expect(videoEl.currentTime).toBe(0);
        expect(videoEl.play).not.toHaveBeenCalled();
      });

      // 插播廣告換影片來源時，時間會先歸零，廣告的標記可能晚一點才加上
      test("影片來源剛換、還沒載入：清單不動", async () => {
        await openList();
        seekTo(30);
        setPlaying(true);

        videoEl.readyState = 0;
        videoEl.currentTime = 0;
        jest.advanceTimersByTime(300);

        expect(activeIndex()).toBe(10);
      });
    });

    test("一打開清單就標示正在播的那一句，暫停著也一樣", async () => {
      videoEl = createVideoElement();
      videoEl.currentTime = 31;
      manager = new YouTubeSubtitleList(videoEl);
      manager.initialize(LINES, [], 100);
      renderVisibleSubtitleItems(manager);
      frames();

      expect(activeIndex()).toBe(10);
    });

    test("播放器變小（劇院模式、縮放視窗）：清單跟著變矮，正在播的那一句還在中間", async () => {
      await openList();
      seekTo(90);
      Object.defineProperty(list(), "clientHeight", {
        value: 200,
        configurable: true,
      });

      videoEl.__setPlayerHeight(260);
      window.dispatchEvent(new Event("resize"));
      frames();

      const middle = parseFloat(active().style.top) + 36;
      expect(Math.abs(middle - (list().scrollTop + 100))).toBeLessThanOrEqual(
        2
      );
    });

    test("停在生詞本時跳到別的時間：切回字幕就在那一句", async () => {
      await openList();
      const [subtitleTab, vocabularyTab] =
        manager.container.querySelectorAll("button");
      pointer("mouseenter");
      vocabularyTab.click();

      seekTo(90);
      subtitleTab.click();
      frames();

      expect(activeIndex()).toBe(30);
      expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
    });

    test("AI 斷句補上句子之後，暫停著也標示對的那一句，並留在中間", async () => {
      // 一開始只有前 20 句，跳到還沒斷好的地方
      await openList(LINES.slice(0, 20));
      seekTo(90);
      expect(activeIndex()).toBe(19);

      manager.setBilingualSubtitles(LINES);
      frames();

      expect(activeIndex()).toBe(30);
      expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
    });

    test("滑鼠停在清單上時，前面補上句子：眼前那一句留在原地", async () => {
      await openList(LINES.slice(10));
      seekTo(60);
      pointer("mouseenter");
      const before = active();
      const place = () => parseFloat(row("60000").style.top) - list().scrollTop;
      const row = (time) =>
        document.querySelector(`.kiss-youtube-item[data-time="${time}"]`);
      const wasAt = place();

      manager.setBilingualSubtitles(LINES);
      frames();

      expect(before.dataset.time).toBe("60000");
      expect(activeIndex()).toBe(20);
      expect(Math.abs(place() - wasAt)).toBeLessThanOrEqual(2);
    });

    describe("用鍵盤在清單裡換句", () => {
      const press = (key) =>
        document.activeElement.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
        );
      const timeOf = (index) =>
        document.querySelector(`[data-index="${index}"] button`);

      test("播放位置不會把清單拉走；離開清單才跟上", async () => {
        await openList();
        setPlaying(true);
        timeOf(0).focus();
        press("ArrowDown");
        const { scrollTop } = list();

        videoEl.currentTime = 31;
        jest.advanceTimersByTime(300);
        expect(activeIndex()).toBe(10);
        expect(list().scrollTop).toBe(scrollTop);

        document.activeElement.blur();
        frames();
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
      });

      test("按 Enter 跳過去之後，清單繼續跟著播放，焦點還留在按的那一句", async () => {
        await openList();
        setPlaying(true);
        timeOf(2).focus();
        timeOf(2).click(); // 按 Enter 時瀏覽器送出的 click

        videoEl.currentTime = 61;
        jest.advanceTimersByTime(300);

        expect(activeIndex()).toBe(20);
        expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
        expect(document.activeElement).toBe(timeOf(2));
      });
    });

    test("收起來時不動；再打開就在那一句", async () => {
      await openList();
      manager.hide();
      seekTo(90);
      expect(activeIndex()).not.toBe(30);

      manager.show();
      frames();
      expect(activeIndex()).toBe(30);
      expect(Math.abs(offCenter())).toBeLessThanOrEqual(2);
    });

    test("銷毀之後不再回應影片跳轉", async () => {
      await openList();
      manager.destroy();
      const follow = jest.spyOn(manager, "_setActiveSubtitle");

      seekTo(90);
      videoEl.dispatchEvent(new Event("seeking"));

      expect(follow).not.toHaveBeenCalled();
    });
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

  // 中文沒有斜體字形，瀏覽器只會硬把字壓斜；音標照舊用斜體
  test("生詞本的中文例句不用斜體", async () => {
    const manager = new YouTubeSubtitleList(createVideoElement());
    manager.initialize([subtitle], [], 100);
    await Promise.resolve();
    await Promise.resolve();

    const card = manager._createVocabItemElement({
      word: "hello",
      phonetic: "həˈloʊ",
      examples: [{ eng: "Hello there.", chs: "你好。" }],
    });

    const slanted = Array.from(card.querySelectorAll("*"))
      .filter((element) => element.style.fontStyle === "italic")
      .map((element) => element.textContent);
    expect(card.textContent).toContain("你好。");
    expect(slanted).toEqual(["[həˈloʊ]"]);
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

    test("一開始就收起來、面板還沒建立過：跳轉訊息照樣能跳", () => {
      const videoEl = createVideoElement();
      const manager = new YouTubeSubtitleList(videoEl, () => "", {
        hidden: true,
      });
      manager.initialize([subtitle, second], [], 100);

      manager.jumpToTime(1000);

      expect(videoEl.currentTime).toBe(1);
      expect(getContainer()).toBeNull();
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
