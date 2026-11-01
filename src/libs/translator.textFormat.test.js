/**
 * 回歸測試：Translator 送給 apiTranslate 的 textFormat 必須和內容格式一致。
 *
 * 背景：沒填 API 金鑰時 apiTranslate 會改用 Google 2，並依 textFormat 決定要不要先跳脫 HTML。
 * 整頁翻譯送的是已序列化的 HTML、譯文寫回 innerHTML，若被當成純文字再跳脫並解碼，
 * 網頁上當成文字顯示的 `<b>` 會變成真的標籤。懸停氣泡和網頁標題則是純文字。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
// 懸停翻譯只認真實的滑鼠移動；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的視為真實操作
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { apiTranslate } = require("../apis");
const { TEXT_FORMAT_HTML, TEXT_FORMAT_TEXT } = require("../apis/textFormat");
const { DEFAULT_API_LIST } = require("../config");
const { Translator } = require("./translator");

const flushAsync = async (rounds = 2) => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
};

const hoverNode = async (node) => {
  const event = new MouseEvent("mousemove", {
    bubbles: true,
    clientX: 20,
    clientY: 20,
  });
  event.mockTrusted = true;
  node.dispatchEvent(event);
  jest.advanceTimersByTime(100);
  await flushAsync();
};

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
      apiSlug: "OpenAI",
      transStartHook: "",
      transEndHook: "",
      injectJs: "",
      injectCss: "",
      ...rule,
    },
    setting: {
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [
        { ...DEFAULT_API_LIST.find((api) => api.apiType === "OpenAI") },
      ],
      ...setting,
    },
  });

const callFor = (predicate) =>
  apiTranslate.mock.calls.map(([args]) => args).find(predicate);

describe("Translator textFormat", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    document.documentElement.innerHTML = "<head></head><body></body>";
    apiTranslate.mockResolvedValue({ trText: "譯文", isSame: false });
    global.IntersectionObserver = class {
      constructor(cb) {
        this.cb = cb;
      }
      observe(target) {
        this.cb([{ target, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    };
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
    window.scrollBy = jest.fn();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("page translation sends serialized HTML as html", async () => {
    document.body.innerHTML =
      '<main id="root"><p>Use &lt;b&gt;bold&lt;/b&gt; tags</p></main>';

    createTranslator();
    await flushAsync();

    const args = callFor(({ text }) => text.includes("bold"));
    expect(args.text).toBe("Use &lt;b&gt;bold&lt;/b&gt; tags");
    expect(args.textFormat).toBe(TEXT_FORMAT_HTML);
  });

  test("the hover bubble sends plain text as text", async () => {
    document.body.innerHTML =
      '<main id="root"><p id="target">Hello &lt;hover&gt;</p></main>';

    createTranslator(
      { transOpen: "false" },
      {
        preInit: true,
        mouseHoverSetting: {
          useMouseHover: true,
          mouseHoverKey: [],
          mouseHoverKey2: [],
          displayMode: "bubble",
        },
      }
    );
    await hoverNode(document.getElementById("target"));

    const args = callFor(({ text }) => text.includes("hover"));
    expect(args.text).toBe("Hello <hover>");
    expect(args.textFormat).toBe(TEXT_FORMAT_TEXT);
  });

  test("KT.apiTranslate treats script text as html unless told otherwise", async () => {
    document.body.innerHTML = '<main id="root"><p>Hello</p></main>';

    const translator = createTranslator({
      transOpen: "false",
      injectJs: [
        "KT.apiTranslate({ text: 'script default' });",
        "KT.apiTranslate({ text: 'script plain', textFormat: 'text' });",
      ].join("\n"),
    });
    translator.enable();
    await flushAsync();

    expect(callFor(({ text }) => text === "script default").textFormat).toBe(
      TEXT_FORMAT_HTML
    );
    expect(callFor(({ text }) => text === "script plain").textFormat).toBe(
      TEXT_FORMAT_TEXT
    );
  });
});
