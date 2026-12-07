/**
 * YouTube 字幕攔截器提早裝上（見 youtubeCaptionHook.js）。
 * 打開影片時 CC 已經開著，播放器的第一個字幕請求比內容腳本早；背景頁照設定登記攔截器，
 * 讓它在網頁一開始就裝上。登記的條件要和內容腳本注入攔截器的條件相同：關掉字幕翻譯、
 * 字幕用的服務被刪除又不能改用 Google、或網址黑名單擋到 YouTube 時都不裝（隱私權政策寫「不會攔截」）。
 */
import {
  YOUTUBE_CAPTION_HOOK_ID,
  createYouTubeCaptionHookSync,
  shouldHookYouTubeCaptions,
} from "./youtubeCaptionHook";
import { runSubtitle } from "./subtitle";
import { injectJs } from "../injectors/index.js";
import { isInBlacklist } from "../libs/blacklist";
import {
  DEFAULT_BLACKLIST,
  DEFAULT_SETTING,
  DEFAULT_SUBTITLE_SETTING,
} from "../config/setting";

jest.mock("./YouTubeCaptionProvider.js", () => ({
  YouTubeInitializer: jest.fn(),
}));

jest.mock("../injectors/index.js", () => ({
  injectJs: jest.fn(),
  INJECTOR: { subtitle: "subtitle" },
}));

jest.mock("./missingServiceNotice.js", () => ({
  showMissingServiceNotice: jest.fn(),
}));

const WATCH_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const SERVICE = DEFAULT_SUBTITLE_SETTING.apiSlug;

// 字幕翻譯開著、字幕用的服務在清單裡、黑名單是預設的
const makeSetting = (patch = {}) => ({
  subtitleSetting: { ...DEFAULT_SUBTITLE_SETTING },
  transApis: [{ apiSlug: SERVICE, apiType: SERVICE, key: "sk-test" }],
  blacklist: DEFAULT_BLACKLIST.join(",\n"),
  thirdPartyConsent: "unset",
  fallbackOnMissingKey: true,
  prompts: [],
  uiLang: "zh_TW",
  ...patch,
});

const deletedService = (patch = {}) =>
  makeSetting({
    subtitleSetting: { ...DEFAULT_SUBTITLE_SETTING, apiSlug: "Deleted" },
    ...patch,
  });

describe("什麼時候提早裝上攔截器：和內容腳本注入攔截器的條件相同", () => {
  test("全新安裝的預設設定：裝（預設就開著字幕翻譯）", () => {
    expect(shouldHookYouTubeCaptions(DEFAULT_SETTING)).toBe(true);
  });

  test("字幕翻譯開著、服務在清單裡：裝", () => {
    expect(shouldHookYouTubeCaptions(makeSetting())).toBe(true);
  });

  test("沒有字幕設定的舊設定：照預設（開著）判斷", () => {
    expect(
      shouldHookYouTubeCaptions(makeSetting({ subtitleSetting: undefined }))
    ).toBe(true);
  });

  test("關掉「啟用字幕翻譯」：不裝", () => {
    expect(
      shouldHookYouTubeCaptions(
        makeSetting({
          subtitleSetting: { ...DEFAULT_SUBTITLE_SETTING, enabled: false },
        })
      )
    ).toBe(false);
  });

  test.each([
    ["還沒問過要不要用第三方服務", { thirdPartyConsent: "unset" }],
    ["不同意使用第三方服務", { thirdPartyConsent: "denied" }],
    ["舊設定沒有同意欄位", { thirdPartyConsent: undefined }],
    [
      "同意了，但關掉「沒有 API 金鑰時改用 Google 翻譯」",
      { thirdPartyConsent: "granted", fallbackOnMissingKey: false },
    ],
  ])("字幕用的服務被刪除，%s：不裝", (_label, patch) => {
    expect(shouldHookYouTubeCaptions(deletedService(patch))).toBe(false);
  });

  test("字幕用的服務被刪除，但可以改用 Google 翻譯：裝", () => {
    expect(
      shouldHookYouTubeCaptions(
        deletedService({ thirdPartyConsent: "granted" })
      )
    ).toBe(true);
  });

  // 每一組都是：黑名單項目、內容腳本會因為它不啟動的 YouTube 網址
  test.each([
    ["youtube.com", WATCH_URL],
    ["www.youtube.com", WATCH_URL],
    ["https://www.youtube.com", WATCH_URL],
    ["https://www.youtube.com/", WATCH_URL],
    ["*.youtube.com", WATCH_URL],
    ["*youtube*", WATCH_URL],
    ["youtube.com/watch", WATCH_URL],
    ["watch?v=", WATCH_URL],
    ["youtube.com/shorts", "https://www.youtube.com/shorts/abc123"],
    ["https://", WATCH_URL],
    ["*", WATCH_URL],
  ])("黑名單有「%s」（內容腳本在 %s 不啟動）：不裝", (entry, url) => {
    const blacklist = `https://example.com,\n${entry}`;
    expect(isInBlacklist(url, blacklist)).toBe(true);
    expect(shouldHookYouTubeCaptions(makeSetting({ blacklist }))).toBe(false);
  });

  test.each([
    ["空的黑名單", ""],
    ["預設的黑名單", DEFAULT_BLACKLIST.join(",\n")],
    ["YouTube Music", "music.youtube.com"],
    ["行動版 YouTube", "m.youtube.com"],
    ["別的網站", "https://example.com/watch"],
  ])("黑名單只有%s：裝", (_label, blacklist) => {
    expect(isInBlacklist(WATCH_URL, blacklist)).toBe(false);
    expect(shouldHookYouTubeCaptions(makeSetting({ blacklist }))).toBe(true);
  });

  test("黑名單格式不對（內容腳本比對時會出錯、整個不啟動）：不裝", () => {
    expect(
      shouldHookYouTubeCaptions(makeSetting({ blacklist: ["youtube.com"] }))
    ).toBe(false);
  });

  // 黑名單由 common.js 先擋，這裡比的是 subtitle.js 自己的條件
  test.each([
    ["字幕翻譯開著", makeSetting()],
    [
      "關掉字幕翻譯",
      makeSetting({
        subtitleSetting: { ...DEFAULT_SUBTITLE_SETTING, enabled: false },
      }),
    ],
    ["服務被刪除、不能改用 Google", deletedService()],
    [
      "服務被刪除、可以改用 Google",
      deletedService({ thirdPartyConsent: "granted" }),
    ],
    [
      "服務被刪除、關掉改用 Google",
      deletedService({
        thirdPartyConsent: "granted",
        fallbackOnMissingKey: false,
      }),
    ],
  ])("%s：提早裝不裝，和內容腳本注不注入一樣", (_label, setting) => {
    injectJs.mockClear();
    runSubtitle({ href: WATCH_URL, setting });

    expect(injectJs.mock.calls.length > 0).toBe(
      shouldHookYouTubeCaptions(setting)
    );
  });
});

// 仿 chrome.scripting：重複登記同一個 ID、取消沒登記的 ID 都會丟錯（和 Chrome 一樣）
const createFakeScripting = () => {
  const registered = new Map();
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    registered,
    getRegisteredContentScripts: jest.fn(async ({ ids } = {}) => {
      await tick();
      return [...registered.values()]
        .filter((script) => !ids || ids.includes(script.id))
        .map((script) => ({ ...script }));
    }),
    registerContentScripts: jest.fn(async (scripts) => {
      await tick();
      scripts.forEach((script) => {
        if (registered.has(script.id)) {
          throw new Error(`Duplicate script ID '${script.id}'`);
        }
      });
      scripts.forEach((script) => registered.set(script.id, { ...script }));
    }),
    unregisterContentScripts: jest.fn(async ({ ids }) => {
      await tick();
      ids.forEach((id) => {
        if (!registered.has(id)) {
          throw new Error(`Nonexistent script ID '${id}'`);
        }
      });
      ids.forEach((id) => registered.delete(id));
    }),
  };
};

const ON = makeSetting();
const OFF = makeSetting({
  subtitleSetting: { ...DEFAULT_SUBTITLE_SETTING, enabled: false },
});

const EXPECTED_SCRIPT = {
  id: YOUTUBE_CAPTION_HOOK_ID,
  js: ["injector-subtitle.js"],
  matches: ["https://www.youtube.com/*"],
  runAt: "document_start",
  world: "MAIN",
  persistAcrossSessions: true,
};

describe("背景頁照設定登記、取消登記", () => {
  const setup = (settings) => {
    const scripting = createFakeScripting();
    const queue = [...settings];
    const getSetting = jest.fn(async () =>
      queue.length > 1 ? queue.shift() : queue[0]
    );
    const onError = jest.fn();
    const sync = createYouTubeCaptionHookSync({
      scripting,
      getSetting,
      onError,
    });
    return { scripting, getSetting, onError, sync };
  };

  test("設定允許、還沒登記：登記一次，只在 www.youtube.com 的頂層頁面、網頁一開始、在網頁環境執行 injector-subtitle.js", async () => {
    const { scripting, onError, sync } = setup([ON]);

    await sync();

    expect(scripting.registerContentScripts).toHaveBeenCalledTimes(1);
    expect(scripting.registered.get(YOUTUBE_CAPTION_HOOK_ID)).toEqual(
      EXPECTED_SCRIPT
    );
    // 不在 iframe 裡裝（內容腳本也只在頂層跑字幕翻譯）
    expect(
      scripting.registered.get(YOUTUBE_CAPTION_HOOK_ID).allFrames
    ).toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
  });

  test("已經登記、設定再存一次：不重複登記", async () => {
    const { scripting, onError, sync } = setup([ON]);

    await sync();
    await sync();

    expect(scripting.registerContentScripts).toHaveBeenCalledTimes(1);
    expect(scripting.unregisterContentScripts).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  test("關掉字幕翻譯：取消登記，下一次打開 YouTube 就不提早裝", async () => {
    const { scripting, onError, sync } = setup([ON, OFF]);

    await sync();
    await sync();

    expect(scripting.unregisterContentScripts).toHaveBeenCalledWith({
      ids: [YOUTUBE_CAPTION_HOOK_ID],
    });
    expect(scripting.registered.size).toBe(0);
    expect(onError).not.toHaveBeenCalled();
  });

  test("不允許又沒登記：不登記也不取消", async () => {
    const { scripting, onError, sync } = setup([OFF]);

    await sync();

    expect(scripting.registerContentScripts).not.toHaveBeenCalled();
    expect(scripting.unregisterContentScripts).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  test("安裝或更新（reset）：已經登記的先取消再重新登記，舊版留下的內容換成新的", async () => {
    const { scripting, onError, sync } = setup([ON]);
    scripting.registered.set(YOUTUBE_CAPTION_HOOK_ID, {
      id: YOUTUBE_CAPTION_HOOK_ID,
      js: ["old-injector.js"],
      matches: ["https://www.youtube.com/*"],
      runAt: "document_idle",
    });

    await sync({ reset: true });

    expect(scripting.unregisterContentScripts).toHaveBeenCalledTimes(1);
    expect(scripting.registerContentScripts).toHaveBeenCalledTimes(1);
    expect(scripting.registered.get(YOUTUBE_CAPTION_HOOK_ID)).toEqual(
      EXPECTED_SCRIPT
    );
    expect(onError).not.toHaveBeenCalled();
  });

  test("安裝或更新，但設定不允許：只取消舊的登記", async () => {
    const { scripting, onError, sync } = setup([OFF]);
    scripting.registered.set(YOUTUBE_CAPTION_HOOK_ID, { ...EXPECTED_SCRIPT });

    await sync({ reset: true });

    expect(scripting.registered.size).toBe(0);
    expect(scripting.registerContentScripts).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  test("設定連續改好幾次、同時觸發：一次只跑一個，不會重複登記出錯，最後照最後一份設定", async () => {
    const { scripting, onError, sync } = setup([ON, ON, OFF, ON]);

    // 不等前一次做完就觸發下一次（設定頁連續存檔、同步設定時會這樣）
    const runs = [sync(), sync(), sync(), sync()];
    await Promise.all(runs);

    expect(onError).not.toHaveBeenCalled();
    // 開、（已登記）、關、開
    expect(scripting.registerContentScripts).toHaveBeenCalledTimes(2);
    expect(scripting.unregisterContentScripts).toHaveBeenCalledTimes(1);
    expect(scripting.registered.get(YOUTUBE_CAPTION_HOOK_ID)).toEqual(
      EXPECTED_SCRIPT
    );
  });

  test.each([
    ["沒有 scripting（Firefox、Thunderbird）", null],
    ["scripting 沒有 registerContentScripts（舊瀏覽器）", {}],
  ])("%s：什麼都不做，也不讀設定", async (_label, scripting) => {
    const getSetting = jest.fn();
    const onError = jest.fn();
    const sync = createYouTubeCaptionHookSync({
      scripting,
      getSetting,
      onError,
    });

    await expect(sync({ reset: true })).resolves.toBeUndefined();

    expect(getSetting).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  test("登記失敗（例如瀏覽器不認得 world）：交給 onError、不丟出，下一次照常再試", async () => {
    const { scripting, onError, sync } = setup([ON]);
    const failure = new Error("Unexpected property: 'world'.");
    scripting.registerContentScripts.mockRejectedValueOnce(failure);

    await expect(sync()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(failure);
    expect(scripting.registered.size).toBe(0);

    await sync();
    expect(scripting.registered.get(YOUTUBE_CAPTION_HOOK_ID)).toEqual(
      EXPECTED_SCRIPT
    );
  });

  test("讀設定失敗：交給 onError，不登記", async () => {
    const scripting = createFakeScripting();
    const failure = new Error("storage unavailable");
    const onError = jest.fn();
    const sync = createYouTubeCaptionHookSync({
      scripting,
      getSetting: jest.fn().mockRejectedValue(failure),
      onError,
    });

    await expect(sync()).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledWith(failure);
    expect(scripting.registerContentScripts).not.toHaveBeenCalled();
  });
});
