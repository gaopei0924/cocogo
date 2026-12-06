/**
 * 內建的跳過規則（Translator.BUILTIN_SKIP_PATTERNS）不能把整句話當成檔名或路徑跳過。
 *
 * 1. 檔名（第 14 條）：日文、中文、韓文的句子中間沒有空白，句尾剛好是「3.12」「config.json」
 *    「example.com」時整句都符合「沒有空白、以 .xxx 結尾」，以前整句不翻。
 *    主檔名沒有漢字、假名、韓文的（index.html、Python3.12）和以前一樣跳過。
 * 2. 路徑（第 3 條）：以前每一節都可以有空白，以斜線開頭的句子（「/s for sarcasm」）整句跳過；
 *    舊寫法遇到以斜線開頭的長文字還是平方時間。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { Translator } = require("./translator");

// 和建構子一樣把各條規則的 source 合併成一個不帶旗標的正規表示式
const combined = new RegExp(
  Translator.BUILTIN_SKIP_PATTERNS.map((r) => `(${r.source})`).join("|")
);
const skips = (text) => combined.test(text);

describe("built-in skip patterns", () => {
  test("still fourteen patterns, combined the same way", () => {
    expect(Translator.BUILTIN_SKIP_PATTERNS).toHaveLength(14);
  });

  test.each([
    "index.html",
    "report-final.pdf",
    "報告書.pdf",
    "写真01.jpg",
    "第3章.html",
    "파일.txt",
    "example.com",
    "Node.js",
    // 主檔名沒有漢字、假名、韓文：和以前一樣
    "Python3.12",
    "No.12",
    "/usr/local/bin",
    "/usr",
    "/etc/hosts.conf",
    "C:\\Users\\a\\b.txt",
    "/My Documents/My Folder",
    "/my file.txt",
    "https://a.b/c",
    "v1.2.3",
    "12.5%",
  ])("%s is still skipped", (text) => {
    expect(skips(text)).toBe(true);
  });

  test.each([
    "最新バージョンは3.12",
    "設定ファイルはconfig.json",
    "詳しくはexample.com",
    "売上高は前年比3.25",
    "版本為v3.12",
    "버전3.12",
    // 數字加單位：副檔名不是以英文字母開頭
    "合計は12.5kg",
    "速度は3.0km",
    "容量為1.5GB",
    "/ Home page",
    "/s for sarcasm",
    "\\n is a newline",
  ])(
    "the sentence %s is no longer mistaken for a file name or path",
    (text) => {
      expect(skips(text)).toBe(false);
    }
  );

  test("a long text starting with a slash is checked in linear time", () => {
    const texts = [
      `/${"a ".repeat(50000)}!`,
      `/${"a.".repeat(50000)} !`,
      `/${".a".repeat(50000)} `,
      `${"あ".repeat(100000)}.1`,
    ];
    const start = Date.now();
    texts.forEach((text) => skips(text));
    // 舊寫法第一個例子就要好幾秒
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe("Translator sends sentences ending in a version number or file name", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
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

  test("a Japanese list item ending in 3.12 is translated, a bare file name is not", async () => {
    document.body.innerHTML =
      '<main id="root"><ul><li>最新バージョンは3.12</li><li>index.html</li></ul></main>';

    new Translator({
      rule: {
        transOpen: "true",
        rootsSelector: "#root",
        fromLang: "ja",
        toLang: "zh-TW",
        autoScan: "false",
        selector: "li",
        hasShadowroot: "false",
        scanAll: "false",
        transTitle: "false",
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
    jest.runOnlyPendingTimers();
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }

    expect(apiTranslate.mock.calls.map(([args]) => args.text)).toEqual([
      "最新バージョンは3.12",
    ]);
  });
});
