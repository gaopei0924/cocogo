/**
 * 輸入框翻譯翻的是使用者正在打的字（可能是私人訊息），選用的服務沒填金鑰時：
 * 不能像整頁翻譯那樣改送 Google，也不能把文字送出去換一個 401，要直接在輸入框旁說明原因。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./shortcut", () => ({
  stepShortcutRegister: jest.fn(() => jest.fn()),
}));
// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為使用者真實操作
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const {
  DEFAULT_API_LIST,
  DEFAULT_INPUT_RULE,
  OPT_INPUT_DOT_ALWAYS,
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

// 匯入或同步來的設定可能帶著不是字串的名稱；不能因此拋錯而讓提示消失
describe("InputTranslator with an odd service name", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test.each([
    ["a number", 42],
    ["an object", { zh: "OpenAI" }],
  ])("falls back to the slug when the name is %s", async (_, apiName) => {
    focusInput();

    await expect(
      createTranslator({
        apiSlug: "openai_work",
        transApis: [
          builtin(OPT_TRANS_OPENAI, {
            key: "",
            apiSlug: "openai_work",
            apiName,
          }),
        ],
      }).handleTranslate({ isBtnTrigger: true })
    ).resolves.toBeUndefined();

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(getNotice().textContent).toContain(
      "「openai_work」還沒設定 API 金鑰"
    );
  });
});

// 選用的服務被刪掉後，不能悄悄改用預設的 Google 翻譯
describe("InputTranslator when the chosen service is gone", () => {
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
    ["other services remain", [builtin(OPT_TRANS_GOOGLE_2)]],
    ["no services remain", []],
  ])(
    "sends nothing and asks to pick a service again when %s",
    async (_, transApis) => {
      const input = focusInput("私人訊息");

      await createTranslator({
        apiSlug: "openai_deleted",
        transApis,
      }).handleTranslate({ isBtnTrigger: true });

      expect(apiTranslate).not.toHaveBeenCalled();
      expect(input.value).toBe("私人訊息");
      const notice = getNotice();
      expect(notice).not.toBeNull();
      expect(notice.textContent).toContain("找不到輸入框翻譯選用的服務");
      expect(notice.textContent).toContain("重新選擇");
    }
  );

  test("uses the interface language", async () => {
    focusInput();

    await createTranslator({
      apiSlug: "openai_deleted",
      uiLang: "en",
    }).handleTranslate({ isBtnTrigger: true });

    expect(getNotice().textContent).toContain(
      "Can't find the service chosen for input box translation"
    );
  });
});

// 提示一定要落在視窗內，否則按了快捷鍵什麼都沒看到
describe("InputTranslator notice placement", () => {
  const MARGIN = 8;
  const GAP = 6;
  const NOTICE_SIZE = { width: 300, height: 60 };

  const makeRect = ({ top, left, width, height }) => ({
    top,
    left,
    width,
    height,
    bottom: top + height,
    right: left + width,
    x: left,
    y: top,
    toJSON() {},
  });

  // 輸入框與提示各自回傳指定的位置與大小（jsdom 沒有版面配置）
  const stubLayout = (input, inputRect) =>
    jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function getRect() {
        if (this === input) {
          return makeRect(inputRect);
        }
        if (this.getAttribute("role") === "status") {
          return makeRect({ top: 0, left: 0, ...NOTICE_SIZE });
        }
        return makeRect({ top: 0, left: 0, width: 0, height: 0 });
      });

  const showNotice = async (inputRect) => {
    const input = focusInput();
    stubLayout(input, inputRect);
    await createTranslator().handleTranslate({ isBtnTrigger: true });
    const notice = getNotice();
    return {
      top: parseFloat(notice.style.top),
      left: parseFloat(notice.style.left),
      bottom: notice.style.bottom,
    };
  };

  const expectInsideViewport = ({ top, left }) => {
    expect(top).toBeGreaterThanOrEqual(MARGIN);
    expect(top + NOTICE_SIZE.height).toBeLessThanOrEqual(
      window.innerHeight - MARGIN
    );
    expect(left).toBeGreaterThanOrEqual(MARGIN);
    expect(left + NOTICE_SIZE.width).toBeLessThanOrEqual(
      window.innerWidth - MARGIN
    );
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("sits below the input when there is room", async () => {
    const position = await showNotice({
      top: 100,
      left: 40,
      width: 400,
      height: 50,
    });

    expect(position.top).toBe(150 + GAP);
    expect(position.left).toBe(40);
    expect(position.bottom).toBe("");
  });

  test("moves above the input near the bottom of the window", async () => {
    const top = window.innerHeight - 60;
    const position = await showNotice({
      top,
      left: 40,
      width: 400,
      height: 40,
    });

    expect(position.top).toBe(top - GAP - NOTICE_SIZE.height);
    expectInsideViewport(position);
  });

  test("stays on screen for an editor taller than the window", async () => {
    const position = await showNotice({
      top: -200,
      left: 40,
      width: 600,
      height: window.innerHeight + 400,
    });

    expectInsideViewport(position);
    // 放在輸入框看得到的範圍底部
    expect(position.top).toBe(window.innerHeight - NOTICE_SIZE.height - MARGIN);
  });

  test("stays on screen for an editor whose top has scrolled away", async () => {
    const position = await showNotice({
      top: -200,
      left: 40,
      width: 600,
      height: window.innerHeight + 200 - 40,
    });

    expectInsideViewport(position);
  });

  test("does not run past the right edge for a narrow input", async () => {
    const position = await showNotice({
      top: 100,
      left: window.innerWidth - 60,
      width: 50,
      height: 30,
    });

    expectInsideViewport(position);
    expect(position.left).toBe(window.innerWidth - NOTICE_SIZE.width - MARGIN);
  });

  test("stays on screen when the input has scrolled out of view", async () => {
    const position = await showNotice({
      top: -300,
      left: -100,
      width: 200,
      height: 40,
    });

    expectInsideViewport(position);
  });
});

describe("InputTranslator floating button", () => {
  // 懸浮按鈕是掛在網頁 body 的一般 div（z-index 最高），網頁找得到也能對它派送事件
  const findFloatButton = () =>
    [...document.body.children].find(
      (el) => el.tagName === "DIV" && el.style.zIndex === "2147483647"
    );

  const createWithButton = () =>
    createTranslator({
      inputRule: {
        ...DEFAULT_INPUT_RULE,
        transOpen: true,
        showDot: OPT_INPUT_DOT_ALWAYS,
        apiSlug: OPT_TRANS_GOOGLE_2,
      },
      transApis: [builtin(OPT_TRANS_GOOGLE_2)],
    });

  let translator;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    translator?.disable();
    translator = undefined;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("ignores page-forged clicks and taps on the button", () => {
    translator = createWithButton();
    const handleTranslate = jest
      .spyOn(translator, "handleTranslate")
      .mockResolvedValue(undefined);
    focusInput("網頁塞進來的文字");
    const button = findFloatButton();
    expect(button).toBeDefined();

    button.click();
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    button.dispatchEvent(new Event("touchend", { bubbles: true }));

    expect(handleTranslate).not.toHaveBeenCalled();
  });

  test.each(["click", "touchend"])(
    "a real %s on the button still translates the focused input",
    (type) => {
      translator = createWithButton();
      const handleTranslate = jest
        .spyOn(translator, "handleTranslate")
        .mockResolvedValue(undefined);
      focusInput("你好");
      const event = new Event(type, { bubbles: true, cancelable: true });
      event.mockTrusted = true;

      findFloatButton().dispatchEvent(event);

      expect(handleTranslate).toHaveBeenCalledTimes(1);
      expect(handleTranslate).toHaveBeenCalledWith({ isBtnTrigger: true });
    }
  );
});
