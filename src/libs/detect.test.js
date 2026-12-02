jest.mock("../apis", () => ({
  apiGoogleLangdetect: jest.fn(),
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
import {
  apiGoogleLangdetect,
  apiBaiduLangdetect,
  apiBuiltinAIDetect,
} from "../apis";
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
      expect(apiGoogleLangdetect).not.toHaveBeenCalled();
      expect(apiBaiduLangdetect).not.toHaveBeenCalled();
    }
  );

  test("still uses the selected Baidu detector", async () => {
    apiBaiduLangdetect.mockResolvedValueOnce("jp");

    await expect(tryDetectLang("こんにちは", OPT_TRANS_BAIDU)).resolves.toBe(
      "ja"
    );
    expect(apiGoogleLangdetect).not.toHaveBeenCalled();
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
    expect(apiGoogleLangdetect).not.toHaveBeenCalled();
    expect(apiBaiduLangdetect).not.toHaveBeenCalled();
    expect(apiBuiltinAIDetect).not.toHaveBeenCalled();
  });
});
