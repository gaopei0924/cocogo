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

  test("shows the interface language's character and has a readable name", () => {
    translator = createWithButton();
    focusInput("你好");
    const button = findFloatButton();
    expect(button.textContent).toBe("譯");
    expect(button.getAttribute("role")).toBe("button");
    expect(button.getAttribute("aria-label")).toBe("翻譯");
    expect(button.title).toBe("翻譯");
  });

  test.each([
    ["zh", "译"],
    ["zh_TW", "譯"],
    ["ja", "訳"],
    ["en", "文A"],
    ["ko", "文A"],
    [undefined, "譯"],
  ])("floatButtonGlyph(%s) is %s", (uiLang, glyph) => {
    const { floatButtonGlyph } = require("./inputTranslate");
    expect(floatButtonGlyph(uiLang)).toBe(glyph);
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

  // 焦點從輸入框移到按鈕、連結這類不能打字的地方：懸浮按鈕要收起，不能還指著上一個輸入框
  test("hides when focus moves to a non-editable element and returns with the input", () => {
    translator = createWithButton();
    const input = focusInput("你好");
    const button = findFloatButton();
    expect(button.style.display).toBe("flex");

    const other = document.createElement("button");
    document.body.appendChild(other);
    other.focus();
    jest.advanceTimersByTime(200);
    expect(button.style.display).toBe("none");

    input.focus();
    expect(button.style.display).toBe("flex");
  });

  test("a tap on the hidden button does not jump back to the previous input", () => {
    translator = createWithButton();
    jest.spyOn(translator, "handleTranslate").mockResolvedValue(undefined);
    focusInput("你好");
    const button = findFloatButton();
    const other = document.createElement("button");
    document.body.appendChild(other);
    other.focus();
    jest.advanceTimersByTime(200);

    const tap = new Event("touchend", { bubbles: true, cancelable: true });
    tap.mockTrusted = true;
    button.dispatchEvent(tap);

    expect(document.activeElement).toBe(other);
  });

  test("hides when focus moves from a text field to a password field", () => {
    translator = createWithButton();
    focusInput("帳號");
    const button = findFloatButton();
    expect(button.style.display).toBe("flex");

    const password = document.createElement("input");
    password.type = "password";
    document.body.appendChild(password);
    password.focus();
    jest.advanceTimersByTime(200);

    expect(button.style.display).toBe("none");
  });

  test.each(["checkbox", "radio", "number", "password", "date"])(
    "does not show the button on a %s input",
    (type) => {
      translator = createWithButton();
      const input = document.createElement("input");
      input.type = type;
      document.body.appendChild(input);
      input.focus();

      expect(findFloatButton()?.style.display).not.toBe("flex");
    }
  );

  // jsdom 沒有版面配置，直接指定輸入框的位置
  const focusAt = (rect) => {
    const input = document.createElement("input");
    input.getBoundingClientRect = () => ({
      left: 100,
      width: 200,
      right: 300,
      x: 100,
      y: rect.top,
      ...rect,
    });
    document.body.appendChild(input);
    input.focus();
    return input;
  };

  test("a short input at the top of the window gets the button below it", () => {
    translator = createWithButton();
    focusAt({ top: 0, bottom: 30, height: 30 });

    // 按鈕 30px，放在輸入框下方 2px，不會蓋住輸入框
    expect(parseFloat(findFloatButton().style.top)).toBe(32);
  });

  test("a short input with room above keeps the button above it", () => {
    translator = createWithButton();
    focusAt({ top: 100, bottom: 130, height: 30 });

    expect(parseFloat(findFloatButton().style.top)).toBe(100 - 30 - 2);
  });
});

// 🔒 密碼、勾選框等不是文字的欄位，以及唯讀、停用的欄位，一律不送去翻譯
describe("InputTranslator only translates text fields", () => {
  const createWithKey = () =>
    createTranslator({
      transApis: [builtin(OPT_TRANS_OPENAI, { key: "sk-test-input" })],
    });

  const focusField = (tag, props = {}) => {
    const el = document.createElement(tag);
    Object.assign(el, props);
    document.body.appendChild(el);
    el.focus();
    return el;
  };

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
    ["the floating button", { isBtnTrigger: true }],
    ["the shortcut", undefined],
  ])("🔒 never sends a password field (%s)", async (_, options) => {
    const input = focusField("input", { type: "password", value: "secret" });
    expect(document.activeElement).toBe(input);

    await createWithKey().handleTranslate(options);

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(input.value).toBe("secret");
  });

  test("a type attribute in upper case is still a password field", async () => {
    const input = document.createElement("input");
    input.setAttribute("type", "PASSWORD");
    input.value = "secret";
    document.body.appendChild(input);
    input.focus();

    await createWithKey().handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(input.value).toBe("secret");
  });

  test("a read-only textarea is not translated", async () => {
    const textarea = focusField("textarea", {
      readOnly: true,
      value: "唯讀內容",
    });
    expect(document.activeElement).toBe(textarea);

    await createWithKey().handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(textarea.value).toBe("唯讀內容");
  });

  test("a disabled input is not translated", async () => {
    const input = focusField("input", { value: "停用的欄位" });
    // 先聚焦再停用（停用的欄位本來就拿不到焦點）
    input.disabled = true;
    expect(document.activeElement).toBe(input);

    await createWithKey().handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).not.toHaveBeenCalled();
    expect(input.value).toBe("停用的欄位");
  });

  test.each([
    ["type=email", { type: "email" }],
    ["type=search", { type: "search" }],
    ["no type attribute", {}],
  ])("an input with %s is still translated", async (_, props) => {
    focusField("input", { ...props, value: "hello" });

    await createWithKey().handleTranslate({ isBtnTrigger: true });

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].text).toBe("hello");
  });
});

// AI 翻譯可能要好幾秒：等譯文回來時，使用者已經換到別的欄位或繼續打字，就不能搶回焦點或蓋掉內容
describe("InputTranslator when the translation arrives late", () => {
  let finish;

  const createWithKey = () =>
    createTranslator({
      transApis: [builtin(OPT_TRANS_OPENAI, { key: "sk-test-late" })],
    });

  const loadingOverlay = () => document.querySelector('[id^="kiss-loading-"]');

  beforeEach(() => {
    // 寫回譯文的 smartReplaceText 中間有幾段 sleep，這裡用真的計時器，直接等它跑完
    jest.useRealTimers();
    jest.clearAllMocks();
    document.body.innerHTML = "";
    apiTranslate.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
  });

  test.each(["textarea", "shadow textarea"])(
    "does not refocus a %s after focus moves elsewhere",
    async (kind) => {
      const target = document.createElement("textarea");
      target.value = "original";
      if (kind === "shadow textarea") {
        const host = document.createElement("div");
        document.body.appendChild(host);
        host.attachShadow({ mode: "open" }).appendChild(target);
      } else {
        document.body.appendChild(target);
      }
      target.focus();

      const pending = createWithKey().handleTranslate({ isBtnTrigger: true });
      const other = document.createElement("input");
      other.value = "typing elsewhere";
      document.body.appendChild(other);
      other.focus();
      finish({ trText: "translated", isSame: false });
      await pending;

      expect(apiTranslate).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(other);
      expect(target.value).toBe("original");
      expect(other.value).toBe("typing elsewhere");
      expect(loadingOverlay()).toBeNull();
    }
  );

  test("does not overwrite text typed while waiting", async () => {
    const target = focusInput("original");

    const pending = createWithKey().handleTranslate({ isBtnTrigger: true });
    target.value = "original and more";
    finish({ trText: "translated", isSame: false });
    await pending;

    expect(document.activeElement).toBe(target);
    expect(target.value).toBe("original and more");
    expect(loadingOverlay()).toBeNull();
  });

  test("still writes the translation when nothing changed", async () => {
    const target = focusInput("original");

    const pending = createWithKey().handleTranslate({ isBtnTrigger: true });
    finish({ trText: "translated", isSame: false });
    await pending;

    expect(document.activeElement).toBe(target);
    expect(target.value).toBe("translated");
  });
});
