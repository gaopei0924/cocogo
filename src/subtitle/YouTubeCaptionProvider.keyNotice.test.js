/**
 * YouTube 字幕選單的金鑰提示：字幕翻譯的服務沒填金鑰時，選單標出「改用 Google 翻譯」或「不會送出」，
 * 判斷與逐句翻譯（BilingualSubtitleManager 傳給 apiTranslate 的 fallbackOnMissingKey）相同。
 * fallbackOnMissingKey 由 subtitle.js 帶入 isKeyFallbackActive(setting)：開關打開、而且同意使用第三方服務。
 */
import { DEFAULT_API_LIST, OPT_TRANS_OPENAI, newI18n } from "../config";

// 頁面 UI、翻譯 API 與字幕面板都換成最小替身；CRA 的 resetMocks 會清掉 jest.fn 的實作，
// 所以工廠裡用普通函式與類別。播放器 UI 的替身記下 provider 給的 getMenuProps
let mockGetMenuProps;

jest.mock("../apis/index.js", () => ({
  apiSubtitle: () => Promise.resolve([]),
  apiSummarizeContext: () => Promise.resolve(""),
}));
jest.mock("../apis/history.js", () => ({ clearMsgHistory: () => {} }));
jest.mock("../libs/docInfo.js", () => ({ getDocInfo: () => ({}) }));
// 字幕框位置的儲存（會載入擴充功能 API）：這裡用不到，當作沒存過
jest.mock("../libs/storage.js", () => ({
  getSubtitlePos: () => Promise.resolve(null),
  debouncePutSubtitlePos: () => {},
}));
jest.mock("./BilingualSubtitleManager.js", () => ({
  BilingualSubtitleManager: class {},
}));
jest.mock("./YouTubeSubtitleList.js", () => ({
  YouTubeSubtitleList: class {},
}));
jest.mock("./youtubePlayerUi.js", () => ({
  CONTROLS_SELECTOR: ".ytp-right-controls",
  VIDEO_SELECTOR: "#container video",
  YT_AD_SELECTOR: ".video-ads",
  YT_SUBTITLE_BUTTON_SELECTOR: "button.ytp-subtitles-button",
  waitForElement: () => {},
  YouTubePlayerUi: class {
    constructor({ getMenuProps }) {
      mockGetMenuProps = getMenuProps;
    }

    showNotification() {}
    updateMenuProps() {}
    injectToggleButton() {}
  },
}));

const i18n = newI18n("zh_TW");

const openai = (update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  apiName: "OpenAI",
  key: "",
  ...update,
});

/**
 * 用指定的字幕設定建立一個新的 provider（YouTubeInitializer 每個模組只會初始化一次），
 * 回傳它交給字幕選單的 props。
 *
 * @param {Object} setting subtitle.js 傳給 provider 的設定
 * @returns {Promise<Object>} 字幕選單的 props
 */
async function menuPropsFor(setting) {
  let initialize;
  jest.isolateModules(() => {
    ({ YouTubeInitializer: initialize } = require("./YouTubeCaptionProvider"));
  });
  await initialize({ uiLang: "zh_TW", toLang: "zh-TW", ...setting });
  return mockGetMenuProps();
}

describe("YouTube subtitle menu key notice", () => {
  test("says Google translates the subtitles when that is allowed", async () => {
    const props = await menuPropsFor({
      apiSetting: openai(),
      fallbackOnMissingKey: true,
    });

    expect(props.keyNotice).toEqual({
      text: i18n("key_fallback_service").replace("{name}", "OpenAI"),
      isError: false,
    });
    expect(props.keyNotice.text).toBe("Google 翻譯（OpenAI 尚未設定金鑰）");
  });

  test("warns that nothing is sent without permission to use Google", async () => {
    const props = await menuPropsFor({
      apiSetting: openai(),
      fallbackOnMissingKey: false,
    });

    expect(props.keyNotice).toEqual({
      text: "OpenAI 尚未設定金鑰，不會送出翻譯",
      isError: true,
    });
  });

  test("shows nothing when the subtitle service has a key", async () => {
    const props = await menuPropsFor({
      apiSetting: openai({ key: "sk-test" }),
      fallbackOnMissingKey: true,
    });

    expect(props.keyNotice).toBeNull();
  });
});
