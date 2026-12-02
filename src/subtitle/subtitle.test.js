import { runSubtitle } from "./subtitle";
import { YouTubeInitializer } from "./YouTubeCaptionProvider.js";

jest.mock("./YouTubeCaptionProvider.js", () => ({
  YouTubeInitializer: jest.fn(),
}));

jest.mock("../injectors/index.js", () => ({
  injectJs: jest.fn(),
  INJECTOR: { subtitle: "subtitle" },
}));

const baseSetting = {
  subtitleSetting: { enabled: true, apiSlug: "OpenAI" },
  transApis: [{ apiSlug: "OpenAI", apiType: "OpenAI", key: "" }],
  prompts: [],
  uiLang: "zh_TW",
};

const run = (setting) =>
  runSubtitle({ href: "https://www.youtube.com/watch?v=abc", setting });

// 字幕翻譯也要跟著「沒有金鑰時改用 Google 翻譯」的開關
describe("runSubtitle key fallback switch", () => {
  beforeEach(() => {
    YouTubeInitializer.mockReset();
  });

  const consented = { thirdPartyConsent: "granted" };

  test.each([
    ["an old setting without the switch", { ...consented }, true],
    ["the switch on", { ...consented, fallbackOnMissingKey: true }, true],
    ["the switch off", { ...consented, fallbackOnMissingKey: false }, false],
    // 還沒同意使用第三方服務：開關開著也不改用 Google
    ["the switch on without consent", { fallbackOnMissingKey: true }, false],
  ])("passes %s to the subtitle provider", (_, update, expected) => {
    run({ ...baseSetting, ...update });

    expect(YouTubeInitializer).toHaveBeenCalledTimes(1);
    expect(YouTubeInitializer.mock.calls[0][0].fallbackOnMissingKey).toBe(
      expected
    );
  });
});

// 滑鼠停在字幕單字上會向 Bing 字典查詢：同意使用第三方服務才開
describe("runSubtitle hover lookups", () => {
  beforeEach(() => {
    YouTubeInitializer.mockReset();
  });

  test.each([
    ["consent granted", "granted", true],
    ["consent declined", "denied", false],
    ["not decided yet", "unset", false],
    ["an old setting without the field", undefined, false],
  ])("allows third-party lookups only with %s", (_, consent, expected) => {
    run({ ...baseSetting, thirdPartyConsent: consent });

    expect(YouTubeInitializer.mock.calls[0][0].allowThirdPartyLookups).toBe(
      expected
    );
  });
});
