/**
 * 回歸測試：序列化段落時不能改寫網頁自己的 <img>。
 * 以前會把量到的寬高直接寫進原圖的 style，還沒載入的圖片（寬高為 0）會整張消失，
 * 已載入的則被固定成像素大小，不再跟著視窗縮放。尺寸只能寫在譯文用的複本上。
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

const PARAGRAPH =
  '<main id="root"><p id="target">See the figure <img id="img" src="a.png" style="max-width:100%"> for details</p></main>';

const translatedImage = () =>
  document.querySelector(`.${Translator.KISS_CLASS.inner} img`);

describe("Translator inline images", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;
  let originalOffsetWidth;
  let originalOffsetHeight;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    // 原樣回傳請求文字，{1} 會被還原成圖片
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
    originalOffsetWidth = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetWidth"
    );
    originalOffsetHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetHeight"
    );
  });

  afterEach(() => {
    Object.defineProperty(
      HTMLElement.prototype,
      "offsetWidth",
      originalOffsetWidth
    );
    Object.defineProperty(
      HTMLElement.prototype,
      "offsetHeight",
      originalOffsetHeight
    );
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test("an image that has not loaded yet (0x0) keeps its original style", async () => {
    document.body.innerHTML = PARAGRAPH;
    const img = document.getElementById("img");

    createTranslator();
    await flushAsync();

    expect(apiTranslate.mock.calls[0][0].text).toBe(
      "See the figure {1} for details"
    );
    expect(img.getAttribute("style")).toBe("max-width:100%");
    // 量不到尺寸時，譯文裡的複本也不能被設成 0px
    const copy = translatedImage();
    expect(copy).not.toBeNull();
    expect(copy.style.width).toBe("");
    expect(copy.style.height).toBe("");
  });

  test("a loaded image's size goes only onto the copy inside the translation", async () => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get: () => 120,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => 80,
    });
    document.body.innerHTML = PARAGRAPH;
    const img = document.getElementById("img");

    createTranslator();
    await flushAsync();

    const copy = translatedImage();
    expect(copy).not.toBeNull();
    expect(copy).not.toBe(img);
    expect(copy.style.width).toBe("120px");
    expect(copy.style.height).toBe("80px");
    expect(img.getAttribute("style")).toBe("max-width:100%");
  });
});
