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

describe("language detector options", () => {
  // 微軟偵測依賴已失效的 token 路由，騰訊 Transmart 的憑證已過期，兩者都不再提供
  test("no longer offers the Microsoft or Tencent detectors", () => {
    expect(OPT_LANGDETECTOR_ALL).not.toContain(OPT_TRANS_MICROSOFT);
    expect(OPT_LANGDETECTOR_ALL).not.toContain(OPT_TRANS_TENCENT);
    expect(OPT_LANGDETECTOR_MAP.has(OPT_TRANS_MICROSOFT)).toBe(false);
    expect(OPT_LANGDETECTOR_MAP.has(OPT_TRANS_TENCENT)).toBe(false);
  });

  test("keeps the working detectors", () => {
    expect(OPT_LANGDETECTOR_ALL).toEqual([
      OPT_TRANS_BUILTINAI,
      OPT_TRANS_GOOGLE,
      OPT_TRANS_BAIDU,
    ]);
  });
});

describe("normalizeLangDetector", () => {
  test.each([OPT_TRANS_MICROSOFT, OPT_TRANS_TENCENT])(
    "maps the retired %s detector to Google",
    (detector) => {
      expect(normalizeLangDetector(detector)).toBe(OPT_TRANS_GOOGLE);
    }
  );

  test.each(["-", OPT_TRANS_GOOGLE, OPT_TRANS_BAIDU, OPT_TRANS_BUILTINAI])(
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

  test.each([OPT_TRANS_MICROSOFT, OPT_TRANS_TENCENT])(
    "a stored %s detector transparently uses Google detection",
    async (detector) => {
      apiGoogleLangdetect.mockResolvedValueOnce("ja");

      await expect(tryDetectLang("こんにちは", detector)).resolves.toBe("ja");
      expect(apiGoogleLangdetect).toHaveBeenCalledWith("こんにちは");
      expect(browser.i18n.detectLanguage).not.toHaveBeenCalled();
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
    apiGoogleLangdetect.mockRejectedValueOnce(new Error("network down"));
    browser.i18n.detectLanguage.mockResolvedValueOnce({
      isReliable: true,
      languages: [{ language: "en" }],
    });

    await expect(tryDetectLang("hello", OPT_TRANS_MICROSOFT)).resolves.toBe(
      "en"
    );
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
