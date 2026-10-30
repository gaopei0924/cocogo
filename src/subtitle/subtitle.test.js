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

  test.each([
    ["an old setting without the switch", {}, true],
    ["the switch on", { fallbackOnMissingKey: true }, true],
    ["the switch off", { fallbackOnMissingKey: false }, false],
  ])("passes %s to the subtitle provider", (_, update, expected) => {
    run({ ...baseSetting, ...update });

    expect(YouTubeInitializer).toHaveBeenCalledTimes(1);
    expect(YouTubeInitializer.mock.calls[0][0].fallbackOnMissingKey).toBe(
      expected
    );
  });
});
