/**
 * Translator.updateSetting：設定頁存了新的金鑰、模型、提示詞，或改了「沒有金鑰時改用 Google」時，
 * 開著的分頁直接換上，不必重新整理（管理器那一側見 translatorManager.liveSetting.test.js）。
 * 1. 頁面顯示「還沒填金鑰」，去設定頁填好、回來按重試圖示，用新的金鑰翻得出來。
 * 2. 換上時不重新掃描、不重翻已經翻好的段落；已經送出的請求維持原本帶的設定。
 * 3. 規則選的服務被刪掉時和重新整理後一樣：沒同意改用 Google 就不送出，同意過才改用 Google。
 * 4. 只換清單裡的欄位，劃詞翻譯框與輸入框翻譯的開關不動；擴充功能失效（凍結）後不再換。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
// 🔒 重試圖示只認瀏覽器發出的真實事件；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的視為真實事件
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, DEFAULT_API_SETTING, newI18n } = require("../config");
const { MISSING_API_KEY_ERROR } = require("./httpError");

const OPENAI = DEFAULT_API_LIST.find((api) => api.apiType === "OpenAI");
// 還沒填金鑰的 OpenAI
const keyless = () => ({ ...OPENAI, key: "" });
const withKey = (key = "sk-live-setting-new") => ({ ...OPENAI, key });

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

let requests = [];

const requestsFor = (snippet) =>
  requests.filter(({ args }) => args.text.includes(snippet));
const lastRequestFor = (snippet) => {
  const matched = requestsFor(snippet);
  return matched[matched.length - 1];
};

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const namedError = (name, message) =>
  Object.assign(new Error(message), { name });
const missingKey = () => namedError(MISSING_API_KEY_ERROR, "No API key");
const unauthorized = () =>
  new Error(
    JSON.stringify({
      status: 401,
      statusText: "",
      response: { error: { message: "Bad key" } },
    })
  );

const createTranslator = (setting = {}) =>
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
      apiSlug: OPENAI.apiSlug,
    },
    setting: {
      uiLang: "zh_TW",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      tranboxSetting: { transOpen: true },
      inputRule: { transOpen: true },
      transApis: [keyless()],
      prompts: [],
      thirdPartyConsent: "unset",
      ...setting,
    },
  });

const PARAGRAPHS = ["Alpha", "Bravo", "Charlie"];
const host = (name) => document.getElementById(name);
const buildPage = () => {
  document.body.innerHTML = `<main id="root">${PARAGRAPHS.map(
    (name) => `<p id="${name}">${name} paragraph of the story</p>`
  ).join("")}</main>`;
};

const retryIconOf = (target) =>
  target.querySelector(`.${Translator.KISS_CLASS.retry}`);
const allRetryIcons = () =>
  document.querySelectorAll(`.${Translator.KISS_CLASS.retry}`);
const wrapperOf = (target) =>
  target.querySelector(`.${Translator.KISS_CLASS.warpper}`);

const realClick = () =>
  Object.assign(new MouseEvent("click", { bubbles: true, cancelable: true }), {
    mockTrusted: true,
  });

const fail = async (names, makeError) => {
  names.forEach((name) => lastRequestFor(name).reject(makeError()));
  await flushAsync();
};
const succeed = async (names) => {
  names.forEach((name) =>
    lastRequestFor(name).resolve({ trText: `${name} 譯文`, isSame: false })
  );
  await flushAsync();
};

// 錯誤說明在重試圖示的浮層裡
const errorPanelText = (target) => {
  retryIconOf(target).parentElement.dispatchEvent(new MouseEvent("mouseenter"));
  const panel = [...document.body.children].find(
    (el) => el.getAttribute("translate") === "no"
  );
  return panel?.firstElementChild?.textContent;
};

describe("Translator.updateSetting", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    requests = [];
    apiTranslate.mockImplementation((args) => {
      const request = { args, ...deferred() };
      requests.push(request);
      return request.promise;
    });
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
    buildPage();
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  const start = async (setting) => {
    const translator = createTranslator(setting);
    await flushAsync();
    expect(requests).toHaveLength(PARAGRAPHS.length);
    return translator;
  };

  test("a key stored after the missing-key error: retry translates with it, nothing is re-sent before", async () => {
    const translator = await start();
    await succeed(["Alpha"]);
    await fail(["Bravo", "Charlie"], missingKey);
    expect(allRetryIcons()).toHaveLength(2);
    const translatedWrapper = wrapperOf(host("Alpha"));

    translator.updateSetting({ transApis: [withKey()] });
    await flushAsync();

    // 換上設定本身不送任何請求、不重新掃描：翻好的段落原封不動，失敗的仍等讀者按重試
    expect(requests).toHaveLength(PARAGRAPHS.length);
    expect(wrapperOf(host("Alpha"))).toBe(translatedWrapper);
    expect(allRetryIcons()).toHaveLength(2);

    const sentBefore = requests.length;
    retryIconOf(host("Bravo")).dispatchEvent(realClick());
    await flushAsync();

    const resent = requests.slice(sentBefore);
    expect(resent.map(({ args }) => args.text.split(" ")[0]).sort()).toEqual([
      "Bravo",
      "Charlie",
    ]);
    resent.forEach(({ args }) => {
      expect(args.apiSetting.key).toBe("sk-live-setting-new");
    });
    await succeed(["Bravo", "Charlie"]);
    expect(allRetryIcons()).toHaveLength(0);
    expect(wrapperOf(host("Bravo")).textContent).toContain("Bravo 譯文");
  });

  test("a request already sent keeps the setting it was sent with", async () => {
    const translator = await start();
    const inFlight = lastRequestFor("Alpha").args.apiSetting;

    translator.updateSetting({ transApis: [withKey()] });

    expect(inFlight.key).toBe("");
    expect(lastRequestFor("Alpha").args.apiSetting.key).toBe("");
  });

  test("a request sent with the old key that fails later still has that key masked", async () => {
    const oldKey = "sk-old-secret-0123456789";
    const translator = await start({ transApis: [withKey(oldKey)] });
    expect(lastRequestFor("Alpha").args.apiSetting.key).toBe(oldKey);

    translator.updateSetting({ transApis: [withKey("sk-new-secret-987654")] });
    // 服務商（或中間的代理）把舊金鑰寫進錯誤訊息
    await fail(
      ["Alpha"],
      () =>
        new Error(
          JSON.stringify({
            status: 401,
            statusText: "",
            response: { error: { message: `Incorrect API key ${oldKey}` } },
          })
        )
    );

    const text = errorPanelText(host("Alpha"));
    expect(text).toBeTruthy();
    expect(text).not.toContain(oldKey);
  });

  test("a service deleted while the page is open: retry sends nothing without consent and says why", async () => {
    const translator = await start({ transApis: [withKey("sk-old")] });
    await fail(PARAGRAPHS, unauthorized);

    translator.updateSetting({ transApis: [] });
    const sentBefore = requests.length;
    retryIconOf(host("Alpha")).dispatchEvent(realClick());
    await flushAsync();

    expect(requests).toHaveLength(sentBefore);
    expect(allRetryIcons()).toHaveLength(PARAGRAPHS.length);
    expect(errorPanelText(host("Alpha"))).toBe(
      newI18n("zh_TW")("page_error_missing_service")
    );
  });

  test("with consent and the switch on, a deleted service falls back to Google as after a reload", async () => {
    const translator = await start({
      transApis: [withKey("sk-old")],
      thirdPartyConsent: "granted",
    });
    await fail(PARAGRAPHS, unauthorized);

    translator.updateSetting({ transApis: [] });
    const sentBefore = requests.length;
    retryIconOf(host("Alpha")).dispatchEvent(realClick());
    await flushAsync();

    const resent = requests.slice(sentBefore);
    expect(resent).toHaveLength(PARAGRAPHS.length);
    resent.forEach(({ args }) => {
      expect(args.apiSetting.apiSlug).toBe(DEFAULT_API_SETTING.apiSlug);
    });
  });

  test("turning the Google fallback off applies to the next request", async () => {
    const translator = await start({ thirdPartyConsent: "granted" });
    expect(lastRequestFor("Alpha").args.fallbackOnMissingKey).toBe(true);
    await fail(PARAGRAPHS, missingKey);

    translator.updateSetting({ fallbackOnMissingKey: false });
    retryIconOf(host("Alpha")).dispatchEvent(realClick());
    await flushAsync();

    expect(lastRequestFor("Alpha").args.fallbackOnMissingKey).toBe(false);
  });

  // 設定頁關掉「使用第三方服務」（撤回同意）：開著的分頁不必重新整理，下一次請求就不准改送 Google。
  // 隱私權政策承諾撤回後不再送到第三方，所以這裡要驗證的是請求本身帶的值
  test("withdrawing third-party consent applies to the next request", async () => {
    const translator = await start({ thirdPartyConsent: "granted" });
    expect(lastRequestFor("Alpha").args.fallbackOnMissingKey).toBe(true);
    await fail(PARAGRAPHS, missingKey);

    translator.updateSetting({ thirdPartyConsent: "denied" });
    const sentBefore = requests.length;
    retryIconOf(host("Alpha")).dispatchEvent(realClick());
    await flushAsync();

    expect(requests.length).toBeGreaterThan(sentBefore);
    requests
      .slice(sentBefore)
      .forEach(({ args }) => expect(args.fallbackOnMissingKey).toBe(false));
    expect(lastRequestFor("Alpha").args.fallbackOnMissingKey).toBe(false);
  });

  test("an edited prompt applies to the next request", async () => {
    const prompt = (systemPrompt) => ({
      slug: "my-prompt",
      name: "Mine",
      systemPrompt,
      userPrompt: "{{text}}",
    });
    const api = { ...withKey(), nobatchPromptSlug: "my-prompt" };
    const translator = await start({
      transApis: [api],
      prompts: [prompt("Old prompt")],
    });
    expect(lastRequestFor("Alpha").args.apiSetting.nobatchPrompt).toBe(
      "Old prompt"
    );
    await fail(PARAGRAPHS, unauthorized);

    translator.updateSetting({ prompts: [prompt("New prompt")] });
    retryIconOf(host("Alpha")).dispatchEvent(realClick());
    await flushAsync();

    expect(lastRequestFor("Alpha").args.apiSetting.nobatchPrompt).toBe(
      "New prompt"
    );
  });

  test("only the listed fields change; the selection box and input switches stay as they are", async () => {
    const translator = await start();
    translator.toggleTransbox();

    translator.updateSetting({
      transApis: [withKey()],
      uiLang: "ja",
      tranboxSetting: { transOpen: true },
      inputRule: { transOpen: false },
      blacklist: "example.com",
    });

    const { setting } = translator;
    expect(setting.transApis).toEqual([withKey()]);
    expect(setting.uiLang).toBe("zh_TW");
    // 讀者在這個分頁關掉的翻譯框維持關著
    expect(setting.tranboxSetting.transOpen).toBe(false);
    expect(setting.inputRule.transOpen).toBe(true);
    expect(setting.blacklist).not.toBe("example.com");
  });

  test("a frozen translator (extension reloaded) ignores new settings", async () => {
    const translator = await start();
    translator.freeze();

    translator.updateSetting({ transApis: [withKey()] });

    expect(translator.setting.transApis).toEqual([keyless()]);
  });

  // 「立即翻譯全部段落」也存在服務設定裡：開著時段落直接翻、不經過可見性觀察。
  // 設定頁即時把它關掉之後，這一頁照原本的方式處理到下一次重新掃描，不會變成「以為有在觀察、其實沒有」：
  // 以前關掉再打開翻譯、換服務都一段也不翻，要重新整理才恢復
  describe("turning “translate all paragraphs now” off in Options while the page is open", () => {
    const allNow = (transAllnow, update = {}) => ({
      ...withKey(),
      transAllnow,
      ...update,
    });
    const wrappers = () =>
      document.querySelectorAll(`.${Translator.KISS_CLASS.warpper}`);
    const startAllNow = async (extraApis = []) => {
      const translator = await start({
        transApis: [allNow(true), ...extraApis],
      });
      await succeed(PARAGRAPHS);
      expect(wrappers()).toHaveLength(PARAGRAPHS.length);
      return translator;
    };

    test("the change itself re-sends nothing and keeps the translations", async () => {
      const translator = await startAllNow();
      const before = [...wrappers()];

      translator.updateSetting({ transApis: [allNow(false)] });
      await flushAsync();

      expect(requests).toHaveLength(PARAGRAPHS.length);
      expect([...wrappers()]).toEqual(before);
    });

    test("turning translation off and on again translates the page again", async () => {
      const translator = await startAllNow();
      translator.updateSetting({ transApis: [allNow(false)] });

      translator.disable();
      await flushAsync();
      expect(wrappers()).toHaveLength(0);

      const sentBefore = requests.length;
      translator.enable();
      await flushAsync();
      expect(
        requests.slice(sentBefore).map(({ args }) => args.text.split(" ")[0])
      ).toEqual(PARAGRAPHS);
      await succeed(PARAGRAPHS);
      expect(wrappers()).toHaveLength(PARAGRAPHS.length);
    });

    test("switching to another service re-translates with it", async () => {
      const other = {
        ...withKey("sk-other-service"),
        apiSlug: "openai-other",
        apiName: "Other",
      };
      const translator = await startAllNow([other]);
      translator.updateSetting({ transApis: [allNow(false), other] });

      const sentBefore = requests.length;
      translator.updateRule({ apiSlug: "openai-other" });
      await flushAsync();

      const resent = requests.slice(sentBefore);
      expect(resent.map(({ args }) => args.text.split(" ")[0])).toEqual(
        PARAGRAPHS
      );
      resent.forEach(({ args }) =>
        expect(args.apiSetting.apiSlug).toBe("openai-other")
      );
    });

    test("a live change that keeps the option on re-sends nothing", async () => {
      const translator = await startAllNow();
      const before = [...wrappers()];

      translator.updateSetting({
        transApis: [allNow(true, { key: "sk-another-key" })],
      });
      await flushAsync();

      expect(requests).toHaveLength(PARAGRAPHS.length);
      expect([...wrappers()]).toEqual(before);
    });
  });
});
