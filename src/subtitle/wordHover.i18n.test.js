/**
 * YouTube 字幕懸停查字的氣泡跟著介面語言：
 * 以前寫死英文的「Looking up...」「Failed to load definition」「No definition found」、
 * 中文的「例句」，關閉鈕只有一個念不出意思的「×」。
 * 查不到、查詢失敗、例句沿用翻譯框字典的說法（dict_not_found、dict_lookup_failed、dict_examples）。
 */
import { I18N } from "../config/i18n";
import { apiMicrosoftDict } from "../apis/index.js";
import { WordTooltipController } from "./wordHover";
import { YouTubeSubtitleList } from "./YouTubeSubtitleList";
import { BilingualSubtitleManager } from "./BilingualSubtitleManager";
import { moveMouseOnto } from "./mouse.testUtils";

jest.mock("../apis/index.js", () => ({
  apiMicrosoftDict: jest.fn(),
  apiTranslate: jest.fn(),
}));

jest.mock("../libs/storage.js", () => ({
  getSettingWithDefault: jest.fn(() => Promise.resolve({ darkMode: "light" })),
}));

jest.mock("../libs/log.js", () => ({
  LogLevel: { INFO: { value: "info" } },
  logger: { info: jest.fn(), warn: jest.fn() },
  kissLog: jest.fn(),
}));

// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實的滑鼠移入
jest.mock("../libs/trustedEvent", () => {
  const actual = jest.requireActual("../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

// 模擬更嚴格的清洗設定：清洗時把 aria-* 屬性全部拿掉。
// 關閉鈕的名稱要在寫入之後才補上，才不會跟著被清掉
jest.mock("../libs/trustedTypes.js", () => {
  const actual = jest.requireActual("../libs/trustedTypes.js");
  return {
    ...actual,
    trustedTypesHelper: {
      ...actual.trustedTypesHelper,
      createHTML: (html) =>
        String(actual.trustedTypesHelper.createHTML(html)).replace(
          /\saria-[\w-]+="[^"]*"/g,
          ""
        ),
    },
  };
});

const DICT_RESULT = {
  aus: [{ key: "美", phonetic: "həˈloʊ" }],
  trs: [{ pos: "int.", def: "你好" }],
  sentences: [{ eng: "Hello there.", chs: "你好。" }],
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const tooltip = () => document.querySelector(".kiss-word-tooltip");
const definitionText = () =>
  document.querySelector(".kiss-word-definition")?.textContent.trim();
const closeLabel = () =>
  document
    .querySelector(".kiss-word-tooltip-close")
    ?.getAttribute("aria-label");

const hoverWord = (selector) => moveMouseOnto(document.querySelector(selector));

beforeEach(() => {
  document.body.innerHTML = "";
  apiMicrosoftDict.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

describe.each([
  {
    uiLang: "zh_TW",
    loading: "查詢中……",
    examples: "例句",
    notFound: "查不到這個字。",
    failed: "查詢失敗，請稍候再試。",
    close: "關閉",
  },
  {
    uiLang: "en",
    loading: "Looking up…",
    examples: "Examples",
    notFound: "No dictionary entry for this word.",
    failed: "The lookup failed. Please try again later.",
    close: "Close",
  },
  {
    uiLang: "ja",
    loading: "検索中…",
    examples: "例文",
    notFound: "この語は辞書に見つかりません。",
    failed: "検索に失敗しました。しばらくしてからもう一度お試しください。",
    close: "閉じる",
  },
])("字幕查字氣泡（$uiLang 介面）", (lang) => {
  test("等字典回應時顯示介面語言的「查詢中」", async () => {
    const pending = deferred();
    apiMicrosoftDict.mockReturnValue(pending.promise);
    const controller = new WordTooltipController({ uiLang: lang.uiLang });

    const shown = controller.showWordTooltip("hello");

    expect(tooltip().textContent.trim()).toBe(lang.loading);
    expect(tooltip().textContent).not.toContain("Looking up...");

    pending.resolve(null);
    await shown;
  });

  test("查到結果：例句標題是介面語言，× 有名稱而且按了會關閉", async () => {
    apiMicrosoftDict.mockResolvedValue(DICT_RESULT);
    const controller = new WordTooltipController({ uiLang: lang.uiLang });

    await controller.showWordTooltip("hello");

    expect(document.querySelector(".kiss-word-example-title").textContent).toBe(
      lang.examples
    );
    expect(closeLabel()).toBe(lang.close);

    document.querySelector(".kiss-word-tooltip-close").click();
    expect(tooltip()).toBeNull();
  });

  test("查無定義時用翻譯框字典的「查不到」說法", async () => {
    apiMicrosoftDict.mockResolvedValue(null);
    const controller = new WordTooltipController({ uiLang: lang.uiLang });

    await controller.showWordTooltip("hello");

    expect(definitionText()).toBe(lang.notFound);
    expect(closeLabel()).toBe(lang.close);
  });

  test("查詢失敗時用翻譯框字典的「查詢失敗」說法", async () => {
    apiMicrosoftDict.mockRejectedValue(new Error("down"));
    const controller = new WordTooltipController({ uiLang: lang.uiLang });

    await controller.showWordTooltip("hello");

    expect(definitionText()).toBe(lang.failed);
    expect(closeLabel()).toBe(lang.close);
  });
});

describe("字幕查字氣泡的介面語言備援", () => {
  test("沒給介面語言時用預設的繁體中文", async () => {
    apiMicrosoftDict.mockResolvedValue(null);
    const controller = new WordTooltipController({});

    await controller.showWordTooltip("hello");

    expect(definitionText()).toBe("查不到這個字。");
    expect(closeLabel()).toBe("關閉");
  });

  // 氣泡內容是 HTML 字串：介面文案要先跳脫，才不會變成標籤或被清洗掉一半
  test("文案裡的 < 與 & 照字面顯示，不會變成標籤", async () => {
    const original = I18N.dict_not_found.en;
    I18N.dict_not_found.en = '<img src="x"> Nothing & more';
    try {
      apiMicrosoftDict.mockResolvedValue(null);
      const controller = new WordTooltipController({ uiLang: "en" });

      await controller.showWordTooltip("hello");

      expect(definitionText()).toBe('<img src="x"> Nothing & more');
      expect(tooltip().querySelector("img")).toBeNull();
    } finally {
      I18N.dict_not_found.en = original;
    }
  });
});

describe("兩個建立查字氣泡的地方都把介面語言帶進去", () => {
  test("字幕清單（YouTubeSubtitleList）", async () => {
    jest.useFakeTimers();
    apiMicrosoftDict.mockReturnValue(new Promise(() => {}));
    document.body.innerHTML = '<div id="secondary-inner"></div>';
    const player = document.createElement("div");
    player.className = "html5-video-player";
    player.getBoundingClientRect = () => ({ height: 360 });
    const videoEl = document.createElement("video");
    Object.defineProperty(videoEl, "currentTime", {
      value: 0,
      writable: true,
    });
    player.appendChild(videoEl);
    document.body.appendChild(player);

    const manager = new YouTubeSubtitleList(videoEl, () => "", {
      enableHoverLookup: true,
      uiLang: "en",
    });
    manager.initialize(
      [{ start: 0, end: 1000, text: "hello world", translation: "你好世界" }],
      [],
      100
    );
    manager.subtitleListEl.getClientRects = () => [{ width: 320, height: 300 }];
    Object.defineProperty(manager.subtitleScrollContainer, "clientHeight", {
      value: 300,
      configurable: true,
    });
    manager._renderVirtualSubtitles(true);

    hoverWord(".kiss-youtube-original .kiss-subtitle-word");
    jest.advanceTimersByTime(300);

    expect(tooltip().textContent.trim()).toBe("Looking up…");
    manager.destroy();
  });

  test("播放器上的雙語字幕（BilingualSubtitleManager）", () => {
    jest.useFakeTimers();
    apiMicrosoftDict.mockReturnValue(new Promise(() => {}));
    const outer = document.createElement("div");
    outer.className = "html5-video-player";
    const inner = document.createElement("div");
    const videoEl = document.createElement("video");
    Object.defineProperty(videoEl, "currentTime", {
      value: 0,
      writable: true,
    });
    inner.appendChild(videoEl);
    outer.appendChild(inner);
    document.body.appendChild(outer);

    const manager = new BilingualSubtitleManager({
      videoEl,
      formattedSubtitles: [
        { start: 0, end: 1000, text: "hello world", translation: "你好世界" },
      ],
      setting: {
        uiLang: "ko",
        fromLang: "en",
        toLang: "zh-TW",
        apiSetting: { apiSlug: "openai", apiType: "OpenAI" },
        docInfo: {},
        preTrans: 90,
        throttleTrans: 0,
        isBilingual: true,
        hoverLookupMode: "on",
        enhanceMode: "off",
        allowThirdPartyLookups: true,
      },
    });
    manager.start();

    hoverWord(".kiss-subtitle-word");
    jest.advanceTimersByTime(300);

    expect(tooltip().textContent.trim()).toBe("조회 중…");
    manager.destroy();
  });
});

// 字典網頁上的內容（例如 HTML 術語的例句）是文字：當成標籤寫進去的話，瀏覽器會去載裡面的圖片
describe("字典的內容只當文字", () => {
  test("音標、詞性、解釋、例句裡的標籤照原樣顯示，不會變成真的圖片", async () => {
    const tag = '<img src="https://pics.example.test/pixel.png">';
    apiMicrosoftDict.mockResolvedValue({
      aus: [{ key: "美", phonetic: `phonetic ${tag}` }],
      trs: [{ pos: `pos ${tag}`, def: `def ${tag}` }, { pos: "n." }],
      sentences: [{ eng: `eng ${tag}`, chs: `chs ${tag}` }],
    });
    const controller = new WordTooltipController({ uiLang: "zh_TW" });

    await controller.showWordTooltip("hello");

    expect(tooltip().querySelector("img")).toBeNull();
    ["phonetic", "pos", "def", "eng", "chs"].forEach((name) =>
      expect(tooltip().textContent).toContain(`${name} ${tag}`)
    );
    // 沒有解釋的詞條留白，不寫 undefined
    expect(tooltip().textContent).not.toContain("undefined");
  });
});
