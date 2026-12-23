/**
 * 錯誤浮層裡的按鈕：
 * 1. 要到設定頁「API 設定」處理的錯誤（金鑰不對、沒填金鑰、網址或模型不對）多一顆「打開 API 設定」，
 *    開的是送出這次請求時用的服務；額度用完、限流、伺服器出錯、連不上、選的服務已刪除都沒有。
 * 2. 🔒 只認真實的點擊；按了不會重試，事件也傳不到網頁（閱讀器會拿去翻頁）。
 * 3. 只用鍵盤也到得了浮層裡的按鈕、離得開；浮層不會超出閱讀器露出來的那一頁。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./openOptions", () => ({ openOptions: jest.fn() }));
jest.mock("./readerPage", () => ({
  ...jest.requireActual("./readerPage"),
  getReaderPageBounds: jest.fn(),
}));
let mockIsExt = true;
jest.mock("./client", () => ({
  ...jest.requireActual("./client"),
  get isExt() {
    return mockIsExt;
  },
}));
// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實事件
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const { openOptions } = require("./openOptions");
const { getReaderPageBounds } = require("./readerPage");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, DEFAULT_API_SETTING, I18N } = require("../config");
const {
  MISSING_API_KEY_ERROR,
  MISSING_SERVICE_ERROR,
  MODEL_UNAVAILABLE_ERROR,
} = require("./httpError");
const { CONTEXT_INVALIDATED_MESSAGE } = require("./extContext");

const apiOf = (apiType, key) => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === apiType),
  key,
});
const openAi = apiOf("OpenAI", "sk-test-error-actions");
const gemini = apiOf("Gemini", "sk-test-error-actions-2");
const noKeyApi = apiOf("OpenAI", "");

const httpError = (status, error = { message: "Something went wrong." }) =>
  new Error(JSON.stringify({ status, statusText: "", response: { error } }));
const namedError = (name, message) =>
  Object.assign(new Error(message), { name });

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const trusted = (event) => {
  event.mockTrusted = true;
  return event;
};
const mouse = (type) =>
  new MouseEvent(type, { bubbles: true, cancelable: true });
const realClick = () => trusted(mouse("click"));
const realKey = (key, init = {}) =>
  trusted(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...init,
    })
  );

let requests = [];
let observers = [];
const lastRequestFor = (snippet) =>
  requests.filter(({ args }) => args.text.includes(snippet)).pop();

const host = (name) => document.getElementById(name);
const retryIconOf = (name) =>
  host(name).querySelector(`.${Translator.KISS_CLASS.retry}`);

const createTranslator = (rule = {}, setting = {}) =>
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
      apiSlug: openAi.apiSlug,
      ...rule,
    },
    setting: {
      uiLang: "zh_TW",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [openAi, gemini],
      ...setting,
    },
  });

const start = async (rule, setting) => {
  document.body.innerHTML = `<main id="root">${["Alpha", "Bravo"]
    .map((name) => `<p id="${name}">${name} paragraph of the story</p>`)
    .join("")}</main>`;
  const translator = createTranslator(rule, setting);
  await flushAsync();
  expect(requests).toHaveLength(2);
  return translator;
};

const fail = async (names, makeError) => {
  names.forEach((name) => lastRequestFor(name).reject(makeError()));
  await flushAsync();
};

const findPanel = () =>
  [...document.body.children].find(
    (el) => el.getAttribute("translate") === "no"
  );
const openPanel = (name) => {
  retryIconOf(name).parentElement.dispatchEvent(new MouseEvent("mouseenter"));
  const panel = findPanel();
  expect(panel).toBeDefined();
  return panel;
};
const buttonsOf = (panel) => [...panel.querySelectorAll("button")];
const buttonNamed = (panel, key) =>
  buttonsOf(panel).find((el) => el.textContent === I18N[key].zh_TW);

describe("buttons in the error popover", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;
  const originalOptionsPage = process.env.REACT_APP_OPTIONSPAGE;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    mockIsExt = true;
    requests = [];
    observers = [];
    apiTranslate.mockImplementation(
      (args) =>
        new Promise((resolve, reject) => {
          requests.push({ args, resolve, reject });
        })
    );
    getReaderPageBounds.mockReturnValue(null);

    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
        observers.push(this);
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
    if (originalOptionsPage === undefined) {
      delete process.env.REACT_APP_OPTIONSPAGE;
    } else {
      process.env.REACT_APP_OPTIONSPAGE = originalOptionsPage;
    }
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe("which errors offer to open API Settings", () => {
    test.each([
      ["a wrong key (HTTP 401)", () => httpError(401)],
      ["no permission (HTTP 403)", () => httpError(403)],
      ["a wrong address or model (HTTP 404)", () => httpError(404)],
      [
        "a wrong key reported as HTTP 400",
        () => httpError(400, { message: "API key not valid." }),
      ],
      [
        "a missing API key",
        () => namedError(MISSING_API_KEY_ERROR, "No API key"),
      ],
      [
        "a retired model",
        () => namedError(MODEL_UNAVAILABLE_ERROR, "Model retired"),
      ],
    ])("%s does", async (_label, makeError) => {
      await start();
      await fail(["Alpha"], makeError);

      const panel = openPanel("Alpha");
      const names = buttonsOf(panel).map((el) => el.textContent);
      expect(names.sort()).toEqual(
        [I18N.open_api_setting.zh_TW, I18N.copy.zh_TW].sort()
      );
      buttonsOf(panel).forEach((el) => {
        expect(el.tagName).toBe("BUTTON");
        expect(el.type).toBe("button");
      });
    });

    test.each([
      ["an unpaid account (HTTP 402)", () => httpError(402)],
      [
        "a used-up quota",
        () => httpError(429, { code: "insufficient_quota", message: "Quota" }),
      ],
      ["a rate limit (HTTP 429)", () => httpError(429)],
      ["a server error (HTTP 500)", () => httpError(500)],
      ["no connection", () => new TypeError("Failed to fetch")],
      [
        "a service that was deleted",
        () => namedError(MISSING_SERVICE_ERROR, "Service not found"),
      ],
      ["an updated extension", () => new Error(CONTEXT_INVALIDATED_MESSAGE)],
    ])("%s does not", async (_label, makeError) => {
      await start();
      await fail(["Alpha"], makeError);

      expect(buttonsOf(openPanel("Alpha")).map((el) => el.textContent)).toEqual(
        [I18N.copy.zh_TW]
      );
    });

    test("the userscript build offers it only when it has a web options page", async () => {
      mockIsExt = false;
      delete process.env.REACT_APP_OPTIONSPAGE;
      await start();
      await fail(["Alpha"], () => httpError(401));
      expect(
        buttonNamed(openPanel("Alpha"), "open_api_setting")
      ).toBeUndefined();

      process.env.REACT_APP_OPTIONSPAGE = "https://options.example/";
      await fail(["Bravo"], () => httpError(401));
      findPanel().remove();
      expect(buttonNamed(openPanel("Bravo"), "open_api_setting")).toBeDefined();
    });
  });

  describe("pressing it", () => {
    test("a real click opens the service that failed, closes the panel and sends nothing", async () => {
      await start();
      await fail(["Alpha", "Bravo"], () => httpError(401));
      const sentBefore = requests.length;

      const panel = openPanel("Alpha");
      buttonNamed(panel, "open_api_setting").dispatchEvent(realClick());
      await flushAsync();

      expect(openOptions).toHaveBeenCalledTimes(1);
      expect(openOptions).toHaveBeenCalledWith({
        path: "/apis",
        apiSlug: openAi.apiSlug,
      });
      expect(panel.isConnected).toBe(false);
      // 不是重試：圖示都還在，也沒有多送請求
      expect(requests).toHaveLength(sentBefore);
      expect(retryIconOf("Alpha")).not.toBeNull();
      expect(retryIconOf("Bravo")).not.toBeNull();

      // 改完設定回到這個分頁：移到圖示上照舊看得到說明，再按一次也照樣開
      const again = openPanel("Alpha");
      expect(again.style.display).toBe("block");
      buttonNamed(again, "open_api_setting").dispatchEvent(realClick());
      expect(openOptions).toHaveBeenCalledTimes(2);
    });

    test("a click made by the page does nothing", async () => {
      await start();
      await fail(["Alpha"], () => httpError(401));

      const button = buttonNamed(openPanel("Alpha"), "open_api_setting");
      button.click();
      button.dispatchEvent(mouse("click"));
      await flushAsync();

      expect(openOptions).not.toHaveBeenCalled();
      expect(findPanel()).toBeDefined();
    });

    test("nothing pressed on the buttons reaches the page, so a reader does not turn the page", async () => {
      await start();
      await fail(["Alpha"], () => httpError(401));
      const seen = [];
      const types = [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
        "touchstart",
        "touchend",
        "keydown",
        "keyup",
      ];
      const listen = (event) => seen.push(event.type);
      types.forEach((type) => document.addEventListener(type, listen));

      buttonsOf(openPanel("Alpha")).forEach((button) => {
        types.forEach((type) => {
          if (!button.isConnected) openPanel("Alpha");
          const event = type.startsWith("key")
            ? realKey(" ")
            : trusted(new Event(type, { bubbles: true, cancelable: true }));
          button.dispatchEvent(
            type === "keyup"
              ? trusted(new KeyboardEvent(type, { key: " ", bubbles: true }))
              : event
          );
        });
      });

      types.forEach((type) => document.removeEventListener(type, listen));
      expect(seen).toEqual([]);
    });

    test("opens the service the failed request went to, not the one chosen since", async () => {
      const translator = await start();
      // Bravo 捲到觀察範圍外之後使用者換了服務：它原本那個請求還在路上，之後才失敗
      const paragraphs = observers.find((io) => {
        io.callback([{ target: host("Bravo"), isIntersecting: false }]);
        return true;
      });
      expect(paragraphs).toBeDefined();
      observers.forEach((io) =>
        io.callback([{ target: host("Bravo"), isIntersecting: false }])
      );
      translator.updateRule({ apiSlug: gemini.apiSlug });
      await flushAsync();
      await fail(["Bravo"], () => httpError(401));

      buttonNamed(openPanel("Bravo"), "open_api_setting").dispatchEvent(
        realClick()
      );
      expect(openOptions).toHaveBeenCalledWith({
        path: "/apis",
        apiSlug: openAi.apiSlug,
      });
    });

    test("when the text went to Google because no key is set, it opens Google", async () => {
      await start(
        {},
        {
          transApis: [noKeyApi, gemini],
          fallbackOnMissingKey: true,
          thirdPartyConsent: "granted",
        }
      );
      await fail(["Alpha"], () => httpError(403));

      buttonNamed(openPanel("Alpha"), "open_api_setting").dispatchEvent(
        realClick()
      );
      expect(openOptions).toHaveBeenCalledWith({
        path: "/apis",
        apiSlug: DEFAULT_API_SETTING.apiSlug,
      });
    });
  });

  describe("moving the mouse", () => {
    const leave = (name) =>
      retryIconOf(name).parentElement.dispatchEvent(
        new MouseEvent("mouseleave")
      );

    test("the panel waits long enough for a slow hand to reach the button", async () => {
      await start();
      await fail(["Alpha"], () => httpError(401));
      const panel = openPanel("Alpha");

      // 圖示和浮層之間有一小段空隙，慢慢移過去要一百多毫秒
      leave("Alpha");
      jest.advanceTimersByTime(150);
      expect(panel.isConnected).toBe(true);
      jest.advanceTimersByTime(150);
      expect(panel.isConnected).toBe(false);
    });

    test("only one panel is open at a time", async () => {
      await start();
      await fail(["Alpha", "Bravo"], () => httpError(401));
      const first = openPanel("Alpha");
      leave("Alpha");
      retryIconOf("Bravo").parentElement.dispatchEvent(
        new MouseEvent("mouseenter")
      );

      expect(first.isConnected).toBe(false);
      expect(
        [...document.body.children].filter(
          (el) => el.getAttribute("translate") === "no"
        )
      ).toHaveLength(1);
    });
  });

  describe("with the keyboard only", () => {
    const focusIcon = (name) => {
      retryIconOf(name).focus();
      retryIconOf(name).dispatchEvent(
        new FocusEvent("focusin", { bubbles: true })
      );
      return findPanel();
    };

    test("Tab goes from the icon into the panel, and Shift+Tab goes back", async () => {
      await start();
      await fail(["Alpha"], () => httpError(401));
      const panel = focusIcon("Alpha");
      const [first] = buttonsOf(panel);

      const tab = realKey("Tab");
      retryIconOf("Alpha").dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(first);

      const back = realKey("Tab", { shiftKey: true });
      first.dispatchEvent(back);
      expect(back.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(retryIconOf("Alpha"));
      expect(panel.isConnected).toBe(true);
    });

    test("Tab on the last button leaves from the icon, not from the end of the page", async () => {
      await start();
      await fail(["Alpha"], () => httpError(401));
      const panel = focusIcon("Alpha");
      const last = buttonsOf(panel).pop();
      last.focus();

      const tab = realKey("Tab");
      last.dispatchEvent(tab);
      // 交給瀏覽器照常往下一個走，只是起點換回圖示；浮層收起來，不會又打開
      expect(tab.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(retryIconOf("Alpha"));
      expect(panel.isConnected).toBe(false);
    });

    test("Escape closes the panel and returns to the icon", async () => {
      await start();
      await fail(["Alpha"], () => httpError(401));
      const panel = focusIcon("Alpha");
      buttonsOf(panel)[0].focus();

      buttonsOf(panel)[0].dispatchEvent(realKey("Escape"));
      expect(panel.isConnected).toBe(false);
      expect(document.activeElement).toBe(retryIconOf("Alpha"));
    });

    test("key events made by the page do not move the focus", async () => {
      await start();
      await fail(["Alpha"], () => httpError(401));
      const panel = focusIcon("Alpha");

      retryIconOf("Alpha").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
      );
      expect(document.activeElement).toBe(retryIconOf("Alpha"));
      buttonsOf(panel)[0].dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      expect(panel.isConnected).toBe(true);
    });
  });

  test("in a reader the panel stays inside the page that is showing", async () => {
    await start();
    await fail(["Alpha"], () => httpError(401));
    // 整章很寬（視窗 1024），現在露出來的是 300～620 這一頁；圖示靠近那一頁的右邊
    getReaderPageBounds.mockReturnValue({ left: 300, width: 320 });
    const box = retryIconOf("Alpha").parentElement;
    box.getBoundingClientRect = () => ({
      left: 560,
      right: 576,
      top: 100,
      bottom: 116,
      width: 16,
      height: 16,
    });
    const original = Element.prototype.getBoundingClientRect;
    jest
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function rect() {
        return this.getAttribute("translate") === "no"
          ? { left: 0, top: 0, width: 304, height: 120 }
          : original.call(this);
      });

    const panel = openPanel("Alpha");
    expect(getReaderPageBounds).toHaveBeenCalledWith(568);
    expect(panel.style.left).toBe("308px");
    // 閱讀器有一條 html * { max-width: … !important }，不寫 important 會被它蓋掉
    expect(panel.style.getPropertyValue("max-width")).toBe("304px");
    expect(panel.style.getPropertyPriority("max-width")).toBe("important");
  });
});
