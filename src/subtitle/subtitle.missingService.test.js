/**
 * 字幕翻譯選的服務已經不在服務清單裡（被刪除）時，以前直接改用預設的 Google 2，
 * 不看使用者同不同意。現在只有允許改用 Google 才照舊；否則不啟動字幕翻譯，字幕文字不會送出，
 * 也不注入攔截腳本，改在播放器上說明原因（說明本身見 missingServiceNotice.test.js）。
 */
import { runSubtitle } from "./subtitle";
import { YouTubeInitializer } from "./YouTubeCaptionProvider.js";
import { showMissingServiceNotice } from "./missingServiceNotice.js";
import { injectJs } from "../injectors/index.js";
import { DEFAULT_API_SETTING } from "../config/api.js";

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

const baseSetting = {
  // 字幕選的服務不在 transApis 裡
  subtitleSetting: { enabled: true, apiSlug: "Deleted service" },
  transApis: [{ apiSlug: "OpenAI", apiType: "OpenAI", key: "sk-test" }],
  prompts: [],
  uiLang: "zh_TW",
};

const run = (setting) =>
  runSubtitle({ href: "https://www.youtube.com/watch?v=abc", setting });

describe("runSubtitle with a subtitle service that no longer exists", () => {
  beforeEach(() => {
    YouTubeInitializer.mockReset();
    showMissingServiceNotice.mockReset();
    injectJs.mockReset();
  });

  test.each([
    ["third-party consent not decided yet", { thirdPartyConsent: "unset" }],
    ["third-party consent declined", { thirdPartyConsent: "denied" }],
    ["an old setting without the consent field", {}],
    [
      "the Google fallback switch turned off",
      { thirdPartyConsent: "granted", fallbackOnMissingKey: false },
    ],
  ])("does not start subtitle translation with %s", (_, update) => {
    expect(() => run({ ...baseSetting, ...update })).not.toThrow();

    expect(YouTubeInitializer).not.toHaveBeenCalled();
    // 字幕翻譯不會啟動，就不要把攔截字幕請求的腳本放進網頁
    expect(injectJs).not.toHaveBeenCalled();
    // 不能無聲無息：交給播放器上的說明，用使用者的介面語言
    expect(showMissingServiceNotice).toHaveBeenCalledTimes(1);
    expect(showMissingServiceNotice).toHaveBeenCalledWith("zh_TW");
  });

  test("says nothing when subtitle translation is turned off", () => {
    run({
      ...baseSetting,
      subtitleSetting: { enabled: false, apiSlug: "Deleted service" },
    });

    expect(YouTubeInitializer).not.toHaveBeenCalled();
    expect(showMissingServiceNotice).not.toHaveBeenCalled();
    expect(injectJs).not.toHaveBeenCalled();
  });

  test("says nothing on a page that is not a video site", () => {
    runSubtitle({ href: "https://example.com/", setting: baseSetting });

    expect(showMissingServiceNotice).not.toHaveBeenCalled();
    expect(injectJs).not.toHaveBeenCalled();
  });

  test("still uses Google when the user allows the fallback", () => {
    run({ ...baseSetting, thirdPartyConsent: "granted" });

    expect(showMissingServiceNotice).not.toHaveBeenCalled();
    expect(injectJs).toHaveBeenCalledTimes(1);
    expect(YouTubeInitializer).toHaveBeenCalledTimes(1);
    expect(YouTubeInitializer.mock.calls[0][0].apiSetting.apiSlug).toBe(
      DEFAULT_API_SETTING.apiSlug
    );
  });

  test("a subtitle service that exists starts as before, whatever the consent", () => {
    run({
      ...baseSetting,
      subtitleSetting: { enabled: true, apiSlug: "OpenAI" },
      thirdPartyConsent: "denied",
    });

    expect(showMissingServiceNotice).not.toHaveBeenCalled();
    expect(injectJs).toHaveBeenCalledTimes(1);
    expect(YouTubeInitializer).toHaveBeenCalledTimes(1);
    expect(YouTubeInitializer.mock.calls[0][0].apiSetting.apiSlug).toBe(
      "OpenAI"
    );
  });
});
