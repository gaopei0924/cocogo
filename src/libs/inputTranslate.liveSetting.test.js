/**
 * InputTranslator.updateApiSetting：設定頁存了新的金鑰、模型或提示詞時，開著的分頁裡的輸入框翻譯直接換上，
 * 不必重新整理。只換服務清單、提示詞與字幕設定（提示詞解析會讀），不重新註冊快速鍵、不收起按鈕、不碰開關；
 * 輸入框翻譯仍然一律不改用 Google。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./shortcut", () => ({
  stepShortcutRegister: jest.fn(() => jest.fn()),
}));

const { apiTranslate } = require("../apis");
const { stepShortcutRegister } = require("./shortcut");
const {
  DEFAULT_API_LIST,
  DEFAULT_INPUT_RULE,
  OPT_TRANS_OPENAI,
} = require("../config");
const { InputTranslator } = require("./inputTranslate");

const NOTICE_SELECTOR = '[role="status"]';

const openai = (key) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key,
});

const createTranslator = (transOpen = false) =>
  new InputTranslator({
    inputRule: {
      ...DEFAULT_INPUT_RULE,
      transOpen,
      apiSlug: OPT_TRANS_OPENAI,
    },
    transApis: [openai("")],
    prompts: [],
    subtitleSetting: {},
    uiLang: "zh_TW",
  });

const focusInput = (value = "hello") => {
  const input = document.createElement("textarea");
  input.value = value;
  document.body.appendChild(input);
  input.focus();
  return input;
};

beforeAll(() => {
  // jsdom 沒有 ResizeObserver；懸浮按鈕會用到
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe("InputTranslator.updateApiSetting", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    stepShortcutRegister.mockImplementation(() => jest.fn());
    document.body.innerHTML = "";
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("a key stored after the missing-key notice is used on the next try", async () => {
    focusInput("hello");
    const translator = createTranslator();

    await translator.handleTranslate({ isBtnTrigger: true });
    // 還沒填金鑰：在輸入框旁說明，文字不送出
    expect(apiTranslate).not.toHaveBeenCalled();
    expect(document.querySelector(NOTICE_SELECTOR)).not.toBeNull();

    translator.updateApiSetting({ transApis: [openai("sk-input-new")] });
    // 回「已經是目標語言」：不必等寫回輸入框（寫回的流程用到計時器）
    apiTranslate.mockResolvedValueOnce({ trText: "hello", isSame: true });
    await translator.handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    const [args] = apiTranslate.mock.calls[0];
    expect(args.apiSetting.key).toBe("sk-input-new");
    // 輸入框翻譯一律不改用 Google
    expect(args.fallbackOnMissingKey).toBe(false);
  });

  test("a deleted service is reported, not replaced by Google", async () => {
    focusInput("hello");
    const translator = createTranslator();

    translator.updateApiSetting({ transApis: [] });
    await translator.handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(document.querySelector(NOTICE_SELECTOR).textContent).toBeTruthy();
  });

  test("does not touch the switch or the shortcut", () => {
    const enabled = createTranslator(true);
    const disabled = createTranslator(false);
    expect(stepShortcutRegister).toHaveBeenCalledTimes(1);

    enabled.updateApiSetting({ transApis: [openai("sk-input-new")] });
    disabled.updateApiSetting({ transApis: [openai("sk-input-new")] });

    // 開著的不重新註冊快速鍵，關著的不被打開
    expect(stepShortcutRegister).toHaveBeenCalledTimes(1);
    enabled.disable();
  });
});
