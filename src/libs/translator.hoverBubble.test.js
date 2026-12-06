/**
 * 滑鼠懸停翻譯用氣泡顯示、而且設了快捷鍵（預設是 Ctrl）的時候：
 * 氣泡只屬於按快捷鍵時游標下的那一段。滑鼠移到別段，氣泡要收起來；
 * 以前只有移到不能翻譯的地方才收，移到另一段時上一段的譯文會跟著游標跑。
 *
 * 🔒 懸停翻譯只認真實的滑鼠移動；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實操作。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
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
const {
  DEFAULT_API_LIST,
  OPT_TRANS_OPENAI,
  OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
} = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-hover-bubble",
};

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = (mouseHoverSetting = {}) =>
  new Translator({
    rule: {
      // 整頁翻譯沒開，只用懸停翻譯
      transOpen: "false",
      rootsSelector: "#root",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "false",
      selector: "p",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      apiSlug: baseApi.apiSlug,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      preInit: true,
      mouseHoverSetting: {
        useMouseHover: true,
        mouseHoverKey: ["ControlLeft"],
        mouseHoverKey2: [],
        displayMode: OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
        ...mouseHoverSetting,
      },
      customStyles: [],
      transApis: [baseApi],
    },
  });

const byId = (id) => document.getElementById(id);
const bubble = () =>
  document.querySelector(`.${Translator.KISS_CLASS.hoverBubble}`);

// 真實的滑鼠移動，等過防抖
const moveOver = async (node) => {
  const event = new MouseEvent("mousemove", {
    bubbles: true,
    clientX: 20,
    clientY: 20,
  });
  event.mockTrusted = true;
  node.dispatchEvent(event);
  jest.advanceTimersByTime(100);
  await Promise.resolve();
  await Promise.resolve();
};

describe("Translator hover bubble with a hover key", () => {
  let translator;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    document.body.innerHTML =
      '<main id="root"><p id="first">First paragraph with <b id="bold">bold words</b> inside</p>' +
      '<p id="second">Second paragraph here</p></main><div id="chrome">menu</div>';
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯文 ${text}`, isSame: false })
    );

    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    originalCSSStyleSheet = global.CSSStyleSheet;
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
  });

  afterEach(() => {
    translator?.stop();
    translator = undefined;
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  // 游標停在第一段、按下懸停快捷鍵（toggleHoverNode 就是快捷鍵觸發的動作），氣泡顯示譯文
  const showBubbleOnFirst = async () => {
    translator = createTranslator();
    await flushAsync();
    await moveOver(byId("first"));
    translator.toggleHoverNode();
    await flushAsync();
    expect(bubble()).not.toBeNull();
    expect(bubble().textContent).toContain("譯文 First paragraph");
  };

  test("滑鼠移到另一段：氣泡收起來，不帶著上一段的譯文跟著游標", async () => {
    await showBubbleOnFirst();

    await moveOver(byId("second"));

    expect(bubble()).toBeNull();
    // 沒按快捷鍵就不翻新的那一段
    expect(apiTranslate).toHaveBeenCalledTimes(1);
  });

  test("在同一段裡移動（移到段落裡的粗體字上）：氣泡留著", async () => {
    await showBubbleOnFirst();

    await moveOver(byId("bold"));
    await moveOver(byId("first"));

    expect(bubble()).not.toBeNull();
    expect(bubble().textContent).toContain("譯文 First paragraph");
  });

  test("移到不能翻譯的地方：氣泡照舊收起來", async () => {
    await showBubbleOnFirst();

    await moveOver(byId("chrome"));

    expect(bubble()).toBeNull();
  });

  test("移到另一段之後再按快捷鍵：氣泡換成那一段的譯文", async () => {
    await showBubbleOnFirst();

    await moveOver(byId("second"));
    translator.toggleHoverNode();
    await flushAsync();

    expect(bubble()).not.toBeNull();
    expect(bubble().textContent).toContain("譯文 Second paragraph here");
  });

  test("譯文還沒回來就移到另一段：晚到的譯文不會再把氣泡叫出來", async () => {
    let resolve;
    apiTranslate.mockImplementation(
      () =>
        new Promise((res) => {
          resolve = res;
        })
    );
    translator = createTranslator();
    await flushAsync();
    await moveOver(byId("first"));
    translator.toggleHoverNode();
    await flushAsync();
    expect(bubble()).not.toBeNull();
    expect(bubble().dataset.state).toBe("loading");

    await moveOver(byId("second"));
    expect(bubble()).toBeNull();

    resolve({ trText: "譯文 遲到的", isSame: false });
    await flushAsync();

    expect(bubble()).toBeNull();
  });
});
