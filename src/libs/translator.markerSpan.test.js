/**
 * 只當標記用、不帶格式的行內包裝（Translator.MARKER_SELECTOR）送翻譯時不換成占位標籤。
 *
 * Kobo 書籍每一句外面都有 <span class="koboSpan" id="kobo.2.1">，閱讀器用它記閱讀位置。
 * 全換成占位標籤的話，一段幾句就有幾組標籤：請求變長、模型得照原文的句子邊界回傳，
 * 譯文副本裡還多出一批 id 重複的 span。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { Translator } = require("./translator");

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = () =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "false",
      selector: "p",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      hasRichText: "true",
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [],
      // 清單是空的，規則選的服務找不到：要同意使用第三方服務，才會用預設的 Google 翻譯
      // （沒同意就不送出，見 libs/missingService.js）
      thirdPartyConsent: "granted",
    },
  });

const requestText = () => apiTranslate.mock.calls[0][0].text;

const translationOf = (host) =>
  host.querySelector(`.${Translator.KISS_CLASS.inner}`);

describe("Translator marker spans", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    // 原樣回傳請求文字，占位符會被還原成原本的標籤
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯：${text}`, isSame: false })
    );

    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target) {
        this.callback([{ target, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    };
    originalCSSStyleSheet = global.CSSStyleSheet;
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
    window.scrollBy = jest.fn();
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test("sentence marker spans (span.koboSpan) are sent without placeholder tags", async () => {
    document.body.innerHTML = `<main id="root"><p id="target"><span class="koboSpan" id="kobo.2.1">It was the best of times, </span><span class="koboSpan" id="kobo.2.2">and the city was <i>wide</i> awake.</span></p></main>`;
    const target = document.getElementById("target");

    createTranslator();
    await flushAsync();

    // 兩個句子標記不見了，句子裡真正的格式（<i>）還在
    expect(requestText()).toBe(
      "It was the best of times, and the city was <a i=1>wide</a> awake."
    );

    const translation = translationOf(target);
    expect(translation).not.toBeNull();
    expect(translation.querySelector("i").textContent).toBe("wide");
    // 譯文副本裡沒有句子標記，文件裡的 id 不會重複（閱讀器用這些 id 記閱讀位置）
    expect(translation.querySelector(".koboSpan")).toBeNull();
    expect(document.querySelectorAll('[id="kobo.2.1"]')).toHaveLength(1);
    expect(document.querySelectorAll('[id="kobo.2.2"]')).toHaveLength(1);
  });

  test("an ordinary span still becomes a placeholder tag", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">A <span class="smallcaps">small caps</span> phrase.</p></main>';
    const target = document.getElementById("target");

    createTranslator();
    await flushAsync();

    expect(requestText()).toBe("A <a i=1>small caps</a> phrase.");
    expect(
      translationOf(target).querySelector("span.smallcaps")
    ).not.toBeNull();
  });
});
