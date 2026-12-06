jest.mock("../apis", () => ({
  apiBaiduLangdetect: jest.fn(),
  apiBuiltinAIDetect: jest.fn(),
}));

jest.mock("./browser", () => ({
  browser: {
    i18n: {
      detectLanguage: jest.fn(),
    },
  },
}));

import { tryDetectLang } from "./detect";
import { apiBaiduLangdetect, apiBuiltinAIDetect } from "../apis";
import { browser } from "./browser";
import {
  OPT_LANGDETECTOR_ALL,
  OPT_LANGDETECTOR_MAP,
  OPT_TRANS_BAIDU,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_GOOGLE,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_TENCENT,
  normalizeLangDetector,
} from "../config";

// 微軟偵測依賴已失效的 token 路由，騰訊 Transmart 的憑證已過期；Google 線上偵測把文字放在網址參數，
// 2026-12 為了上架 Chrome 線上應用程式商店也拿掉
const RETIRED = [OPT_TRANS_MICROSOFT, OPT_TRANS_TENCENT, OPT_TRANS_GOOGLE];

describe("language detector options", () => {
  test.each(RETIRED)("no longer offers the %s detector", (detector) => {
    expect(OPT_LANGDETECTOR_ALL).not.toContain(detector);
    expect(OPT_LANGDETECTOR_MAP.has(detector)).toBe(false);
  });

  test("keeps the working detectors", () => {
    expect(OPT_LANGDETECTOR_ALL).toEqual([
      OPT_TRANS_BUILTINAI,
      OPT_TRANS_BAIDU,
    ]);
  });
});

describe("normalizeLangDetector", () => {
  test.each(RETIRED)(
    "turns a stored %s detector into local-only detection",
    (detector) => {
      expect(normalizeLangDetector(detector)).toBe("-");
    }
  );

  test.each(["-", OPT_TRANS_BAIDU, OPT_TRANS_BUILTINAI])(
    "keeps %s unchanged",
    (detector) => {
      expect(normalizeLangDetector(detector)).toBe(detector);
    }
  );

  test("treats a missing value as disabled", () => {
    expect(normalizeLangDetector(undefined)).toBe("-");
    expect(normalizeLangDetector(null)).toBe("-");
    expect(normalizeLangDetector("")).toBe("-");
  });
});

describe("tryDetectLang", () => {
  beforeEach(() => {
    browser.i18n.detectLanguage.mockResolvedValue({
      isReliable: false,
      languages: [],
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test.each(RETIRED)(
    "a stored %s detector only uses the browser's own detection",
    async (detector) => {
      browser.i18n.detectLanguage.mockResolvedValueOnce({
        isReliable: true,
        languages: [{ language: "ja" }],
      });

      await expect(tryDetectLang("こんにちは", detector)).resolves.toBe("ja");
      expect(apiBaiduLangdetect).not.toHaveBeenCalled();
    }
  );

  test("still uses the selected Baidu detector", async () => {
    apiBaiduLangdetect.mockResolvedValueOnce("jp");

    await expect(tryDetectLang("こんにちは", OPT_TRANS_BAIDU)).resolves.toBe(
      "ja"
    );
  });

  test("falls back to the browser detector when the remote one fails", async () => {
    apiBaiduLangdetect.mockRejectedValueOnce(new Error("network down"));
    browser.i18n.detectLanguage.mockResolvedValueOnce({
      isReliable: true,
      languages: [{ language: "en" }],
    });

    await expect(tryDetectLang("hello", OPT_TRANS_BAIDU)).resolves.toBe("en");
  });

  test("does not call any remote detector when disabled", async () => {
    browser.i18n.detectLanguage.mockResolvedValueOnce({
      isReliable: true,
      languages: [{ language: "en" }],
    });

    await expect(tryDetectLang("hello", "-")).resolves.toBe("en");
    expect(apiBaiduLangdetect).not.toHaveBeenCalled();
    expect(apiBuiltinAIDetect).not.toHaveBeenCalled();
  });
});

// 只有漢字的日文短詞（「歴史」「概要」）被瀏覽器猜成中文：有給 hintLang 時用假名與頁面標示的語言再確認
describe("tryDetectLang with a language hint", () => {
  const unreliableChinese = () =>
    browser.i18n.detectLanguage.mockResolvedValueOnce({
      isReliable: false,
      languages: [{ language: "zh" }],
    });
  const reliableChinese = (language = "zh-TW") =>
    browser.i18n.detectLanguage.mockResolvedValueOnce({
      isReliable: true,
      languages: [{ language }],
    });
  // 整頁翻譯的譯文語言是中文時才會改判
  const detect = (text, hintLang) =>
    tryDetectLang(text, "-", { hintLang, toLang: "zh-TW" });

  // 二十五個漢字，沒有假名
  const LONG_HAN = "這是一段完全沒有假名而且超過二十個漢字的中文句子內容";
  // 假名只有一個「の」的長句
  const LONG_HAN_ONE_KANA = `鬼滅の刃${LONG_HAN}`;

  beforeEach(() => {
    browser.i18n.detectLanguage.mockResolvedValue({
      isReliable: false,
      languages: [],
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("the test sentence really has more than twenty Han characters", () => {
    expect(LONG_HAN.length).toBeGreaterThan(20);
  });

  test("callers that pass no hint get exactly the old result", async () => {
    unreliableChinese();
    await expect(tryDetectLang("歴史")).resolves.toBe("zh-CN");
    unreliableChinese();
    await expect(tryDetectLang("ありがとうございます", "-")).resolves.toBe(
      "zh-CN"
    );
    unreliableChinese();
    await expect(tryDetectLang("歴史", "-", {})).resolves.toBe("zh-CN");
  });

  test.each([
    ["歴史", "ja"],
    ["概要", "ja-JP"],
    ["第一章", "JA"],
    ["東京都千代田区永田町一丁目", "ja"],
    ["2020年東京大会（概要）", "ja_JP"],
    ["東京の歴史", "ja"],
    ["の", "ja"],
  ])(
    "a short guess of Chinese for %s on a page declared %s becomes Japanese",
    async (text, hint) => {
      unreliableChinese();
      await expect(detect(text, hint)).resolves.toBe("ja");
    }
  );

  test("the same short words stay Chinese when the page does not declare Japanese", async () => {
    for (const hint of ["", "en", "en-US", "ko", "zh", "zh-TW", "zh-Hant-TW"]) {
      unreliableChinese();
      await expect(detect("歴史", hint)).resolves.toBe("zh-CN");
    }
  });

  test("more than twenty Han characters without kana stay Chinese even on a Japanese page", async () => {
    unreliableChinese();
    await expect(detect(LONG_HAN, "ja")).resolves.toBe("zh-CN");
    reliableChinese();
    await expect(detect(LONG_HAN, "ja")).resolves.toBe("zh-TW");
  });

  test("a long sentence with a single decorative kana stays Chinese unless the page declares Japanese", async () => {
    for (const hint of ["", "en", "ko"]) {
      unreliableChinese();
      await expect(detect(LONG_HAN_ONE_KANA, hint)).resolves.toBe("zh-CN");
    }
    // 頁面標示日文時，有假名就當成日文
    unreliableChinese();
    await expect(detect(LONG_HAN_ONE_KANA, "ja")).resolves.toBe("ja");
  });

  test("clearly Japanese text guessed as Chinese becomes Japanese without any declaration", async () => {
    for (const hint of ["", "ja"]) {
      unreliableChinese();
      await expect(detect("お問い合わせ", hint)).resolves.toBe("ja");
      reliableChinese("zh");
      await expect(
        detect("東京都知事選挙、現職が再選を果たす", hint)
      ).resolves.toBe("ja");
    }
  });

  test("a page declared in another language keeps the guess, even with plenty of kana", async () => {
    // 很多中文網站的範本寫著 lang="en"：照偵測結果，不改判
    for (const hint of ["en", "en-US", "ko"]) {
      for (const text of [
        "お問い合わせ",
        "ドラえもん 大雄的新恐龍",
        "東京都知事選挙、現職が再選を果たす",
      ]) {
        unreliableChinese();
        await expect(detect(text, hint)).resolves.toBe("zh-CN");
      }
    }
  });

  test("a Chinese headline with one Japanese title in it stays Chinese on an undeclared page", async () => {
    // 假名夠多、占得也重，但只有一串：中文標題裡的日文作品名、品牌名
    for (const text of [
      "ドラえもん 大雄的新恐龍",
      "[閒聊] ウマ娘 新角色",
      "台北の美食 ラーメン特集",
      "電影ドラえもん・のび太上映",
    ]) {
      unreliableChinese();
      await expect(detect(text, "")).resolves.toBe("zh-CN");
    }
    // 日文句子的假名被漢字拆成好幾串
    unreliableChinese();
    await expect(detect("東京都の歴史を見る", "")).resolves.toBe("ja");
  });

  test("the guess is only refined when the translation target is Chinese", async () => {
    // 譯文是日文時改判反而會把日文頁面上引用的中文短句當成日文跳過；譯文是英文時不必改判
    for (const toLang of ["ja", "en", "", undefined]) {
      unreliableChinese();
      await expect(
        tryDetectLang("你好吗", "-", { hintLang: "ja", toLang })
      ).resolves.toBe("zh-CN");
      unreliableChinese();
      await expect(
        tryDetectLang("お問い合わせ", "-", { hintLang: "", toLang })
      ).resolves.toBe("zh-CN");
    }
    for (const toLang of ["zh-CN", "zh-TW", "ZH-HANT"]) {
      unreliableChinese();
      await expect(
        tryDetectLang("你好吗", "-", { hintLang: "ja", toLang })
      ).resolves.toBe("ja");
    }
  });

  test("Chinese text is not flipped by punctuation or one kana on an undeclared page", async () => {
    // 「・」「ー」不算假名；一個「の」不夠
    for (const text of [
      "約翰・史密斯",
      "鬼滅の刃 無限列車篇",
      "卡拉ＯＫ大賽ー",
    ]) {
      unreliableChinese();
      await expect(detect(text, "")).resolves.toBe("zh-CN");
    }
  });

  test("a page declared Chinese is never flipped, whatever the text", async () => {
    for (const text of ["歴史", "お問い合わせ", "ドラえもん 大雄的新恐龍"]) {
      unreliableChinese();
      await expect(detect(text, "zh-TW")).resolves.toBe("zh-CN");
      reliableChinese();
      await expect(detect(text, "zh")).resolves.toBe("zh-TW");
    }
  });

  test("results that are not Chinese are left alone", async () => {
    browser.i18n.detectLanguage.mockResolvedValueOnce({
      isReliable: true,
      languages: [{ language: "en" }],
    });
    await expect(detect("history", "ja")).resolves.toBe("en");
    // 不可靠、也不是中文：照舊回空字串
    browser.i18n.detectLanguage.mockResolvedValueOnce({
      isReliable: false,
      languages: [{ language: "ko" }],
    });
    await expect(detect("歴史", "ja")).resolves.toBe("");
  });

  test("a remote detector's Chinese answer is checked the same way", async () => {
    apiBaiduLangdetect.mockResolvedValueOnce("zh");
    await expect(
      tryDetectLang("歴史", OPT_TRANS_BAIDU, {
        hintLang: "ja",
        toLang: "zh-TW",
      })
    ).resolves.toBe("ja");
    apiBaiduLangdetect.mockResolvedValueOnce("zh");
    await expect(
      tryDetectLang("歴史", OPT_TRANS_BAIDU, { hintLang: "", toLang: "zh-TW" })
    ).resolves.toBe("zh-CN");
  });
});
