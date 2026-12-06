/**
 * 規則選的翻譯服務已經不在服務清單裡（被刪除，或規則來自別台電腦）時，以前一律默默改用
 * 預設的 Google 2，而且不經過「沒有金鑰」那一關的同意判斷：使用者還沒同意、拒絕、或關掉
 * 「改用 Google 翻譯」時，網頁文字照樣送給 Google，與隱私權政策寫的不一致。
 * 現在只有允許改用 Google（開關打開而且同意使用第三方服務）才照舊，否則送出前就停下，
 * 並在網頁上說明要去哪裡重新選擇服務。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));

const { apiTranslate } = require("../apis");
const { DEFAULT_API_LIST, DEFAULT_API_SETTING, newI18n } = require("../config");
const { Translator } = require("./translator");

const flushAsync = async (rounds = 4) => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
};

const OPENAI = DEFAULT_API_LIST.find((api) => api.apiType === "OpenAI");

const createTranslator = (rule = {}, setting = {}) =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "true",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      // 這個服務不在下面的清單裡
      apiSlug: "Deleted service",
      ...rule,
    },
    setting: {
      uiLang: "zh_TW",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [{ ...OPENAI }],
      ...setting,
    },
  });

describe("Translator with a rule whose service no longer exists", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    document.documentElement.innerHTML = "<head></head><body></body>";
    apiTranslate.mockResolvedValue({ trText: "譯文", isSame: false });
    global.IntersectionObserver = class {
      constructor(cb) {
        this.cb = cb;
      }
      observe(target) {
        this.cb([{ target, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    };
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
    window.scrollBy = jest.fn();
    document.body.innerHTML = '<main id="root"><p>Hello page</p></main>';
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test.each([
    ["third-party consent not decided yet", { thirdPartyConsent: "unset" }],
    ["third-party consent declined", { thirdPartyConsent: "denied" }],
    ["an old setting without the consent field", {}],
    [
      "the Google fallback switch turned off",
      { thirdPartyConsent: "granted", fallbackOnMissingKey: false },
    ],
  ])("sends nothing with %s", async (_, setting) => {
    createTranslator({}, setting);
    await flushAsync();

    expect(apiTranslate).not.toHaveBeenCalled();
  });

  test("tells the reader on the page to pick a service again", async () => {
    createTranslator({}, { thirdPartyConsent: "denied" });
    await flushAsync();

    expect(apiTranslate).not.toHaveBeenCalled();
    // 錯誤說明在重試圖示的浮層裡
    const retryIcon = document.querySelector(`.${Translator.KISS_CLASS.retry}`);
    expect(retryIcon).not.toBeNull();
    retryIcon.parentElement.dispatchEvent(new MouseEvent("mouseenter"));
    const panel = [...document.body.children].find(
      (el) => el.getAttribute("translate") === "no"
    );
    expect(panel.firstElementChild.textContent).toBe(
      newI18n("zh_TW")("page_error_missing_service")
    );
  });

  test("still uses Google when the user allows the fallback", async () => {
    createTranslator({}, { thirdPartyConsent: "granted" });
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    const [args] = apiTranslate.mock.calls[0];
    expect(args.text).toContain("Hello page");
    expect(args.apiSetting.apiSlug).toBe(DEFAULT_API_SETTING.apiSlug);
  });

  test("a rule whose service exists is unaffected, whatever the consent", async () => {
    createTranslator(
      { apiSlug: OPENAI.apiSlug },
      { thirdPartyConsent: "denied" }
    );
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].apiSetting.apiSlug).toBe(
      OPENAI.apiSlug
    );
  });
});
