/**
 * 輸入框翻譯翻的是使用者正在打的字（可能是私人訊息），選用的服務沒填金鑰時：
 * 不能像整頁翻譯那樣改送 Google，也不能把文字送出去換一個 401，要直接在輸入框旁說明原因。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./shortcut", () => ({
  stepShortcutRegister: jest.fn(() => jest.fn()),
}));

const { apiTranslate } = require("../apis");
const {
  DEFAULT_API_LIST,
  DEFAULT_INPUT_RULE,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_OPENAI,
} = require("../config");
const { InputTranslator } = require("./inputTranslate");

const NOTICE_SELECTOR = '[role="status"]';

const builtin = (apiType, update = {}) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  ...update,
});

const focusInput = (value = "你好") => {
  const input = document.createElement("textarea");
  input.value = value;
  document.body.appendChild(input);
  input.focus();
  return input;
};

const createTranslator = ({ apiSlug = OPT_TRANS_OPENAI, ...update } = {}) =>
  new InputTranslator({
    inputRule: { ...DEFAULT_INPUT_RULE, transOpen: false, apiSlug },
    transApis: [builtin(OPT_TRANS_OPENAI, { key: "" })],
    prompts: [],
    subtitleSetting: {},
    uiLang: "zh_TW",
    ...update,
  });

const getNotice = () => document.querySelector(NOTICE_SELECTOR);

// jsdom 沒有 ResizeObserver；懸浮按鈕會用到
beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe("InputTranslator without an API key", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    document.body.innerHTML = "";
    apiTranslate.mockResolvedValue({ trText: "", isSame: false });
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("never sends the typed text and explains why next to the input", async () => {
    const input = focusInput("私人訊息");

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(input.value).toBe("私人訊息");
    const notice = getNotice();
    expect(notice).not.toBeNull();
    expect(notice.textContent).toContain("「OpenAI」還沒設定 API 金鑰");
    expect(notice.textContent).toContain("不會改用其他服務");
  });

  test("the notice goes away by itself and is replaced, not stacked", async () => {
    focusInput();
    const translator = createTranslator();

    await translator.handleTranslate({ isBtnTrigger: true });
    await translator.handleTranslate({ isBtnTrigger: true });
    expect(document.querySelectorAll(NOTICE_SELECTOR)).toHaveLength(1);

    jest.advanceTimersByTime(10000);
    expect(getNotice()).toBeNull();
  });

  test("uses the interface language and treats the service name literally", async () => {
    focusInput();

    await createTranslator({
      uiLang: "en",
      transApis: [builtin(OPT_TRANS_OPENAI, { key: ",\n", apiName: "A$&B" })],
    }).handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(getNotice().textContent).toContain('"A$&B" has no API key yet');
  });

  test("disabling the translator removes the notice", async () => {
    focusInput();
    const translator = createTranslator({
      inputRule: { ...DEFAULT_INPUT_RULE, apiSlug: OPT_TRANS_OPENAI },
    });

    await translator.handleTranslate({ isBtnTrigger: true });
    expect(getNotice()).not.toBeNull();

    translator.disable();
    expect(getNotice()).toBeNull();
  });
});

describe("InputTranslator never falls back", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    document.body.innerHTML = "";
    apiTranslate.mockResolvedValue({ trText: "", isSame: false });
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test.each([
    ["a service with a key", builtin(OPT_TRANS_OPENAI, { key: "sk-test" })],
    [
      "a proxy that needs no key",
      builtin(OPT_TRANS_OPENAI, { key: "", url: "http://localhost:1234/v1" }),
    ],
  ])(
    "translates with %s and asks apiTranslate not to fall back",
    async (_, api) => {
      focusInput("hello");

      await createTranslator({ transApis: [api] }).handleTranslate({
        isBtnTrigger: true,
      });

      expect(apiTranslate).toHaveBeenCalledTimes(1);
      const [args] = apiTranslate.mock.calls[0];
      expect(args.fallbackOnMissingKey).toBe(false);
      expect(args.apiSetting.apiType).toBe(OPT_TRANS_OPENAI);
      expect(getNotice()).toBeNull();
    }
  );

  test("keyless services keep working as before", async () => {
    focusInput("hello");

    await createTranslator({
      apiSlug: OPT_TRANS_GOOGLE_2,
      transApis: [builtin(OPT_TRANS_GOOGLE_2)],
    }).handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].fallbackOnMissingKey).toBe(false);
    expect(apiTranslate.mock.calls[0][0].text).toBe("hello");
  });
});
