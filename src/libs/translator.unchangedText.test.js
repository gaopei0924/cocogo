/**
 * 譯文和原文一模一樣時不再重複顯示一次。
 *
 * 人名、品牌名、日期這類翻不翻都一樣的短句，以前會在原文旁邊再出現一次（「GitHub GitHub」）：
 * 只有「譯文是空的」或服務回報「原文語言和譯文語言相同」才拿掉譯文容器，
 * 而後者只在原文語言是自動偵測、而且服務自己回報語言時才可能成立。
 * 現在比較送出去和拿回來的文字（不管空白、占位標籤、實體的寫法），相同的短句就拿掉。
 * 長的段落原封不動回來多半是模型沒翻，照舊顯示，使用者才看得出那一段有問題。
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
const { OPT_MOUSE_HOVER_DISPLAY_BUBBLE } = require("../config");

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const createTranslator = (rule = {}, setting = {}) =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      fromLang: "en",
      toLang: "zh-TW",
      autoScan: "false",
      selector: "p",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      hasRichText: "true",
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [],
      // 清單是空的，規則選的服務找不到：要同意使用第三方服務，才會用預設的 Google 翻譯
      // （沒同意就不送出，見 libs/missingService.js）
      thirdPartyConsent: "granted",
      ...setting,
    },
  });

const echo = () =>
  apiTranslate.mockImplementation(({ text }) =>
    Promise.resolve({ trText: text, isSame: false })
  );
const byId = (id) => document.getElementById(id);
const wrapperOf = (host) =>
  host.querySelector(`:scope > .${Translator.KISS_CLASS.warpper}`);

describe("Translator hides a translation identical to the original", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";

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
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test("a name that comes back unchanged is not shown a second time", async () => {
    echo();
    document.body.innerHTML =
      '<main id="root"><p id="name">GitHub</p><p id="date">2024年5月3日</p></main>';

    createTranslator();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(2);
    expect(wrapperOf(byId("name"))).toBeNull();
    expect(wrapperOf(byId("date"))).toBeNull();
    // 原文原封不動
    expect(byId("name").innerHTML).toBe("GitHub");
    expect(byId("date").innerHTML).toBe("2024年5月3日");
  });

  test("a hidden result is translated again after the target language changes", async () => {
    echo();
    document.body.innerHTML = '<main id="root"><p id="name">概要</p></main>';

    const translator = createTranslator({ fromLang: "ja" });
    await flushAsync();
    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(wrapperOf(byId("name"))).toBeNull();

    // 換成英文：沒有譯文可清的段落也要用新的語言重翻，不能因為「處理過」就一直空著
    apiTranslate.mockImplementation(({ text, toLang }) =>
      Promise.resolve({ trText: `${toLang}:${text}`, isSame: false })
    );
    translator.updateRule({ toLang: "en" });
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(2);
    expect(apiTranslate.mock.calls[1][0]).toEqual(
      expect.objectContaining({ text: "概要", toLang: "en" })
    );
    expect(wrapperOf(byId("name")).textContent).toContain("en:概要");
    translator.stop();
  });

  test("with page translation off, changing the language does not send a paragraph that has no translation", async () => {
    echo();
    document.body.innerHTML = '<main id="root"><p id="name">概要</p></main>';

    const translator = createTranslator({ fromLang: "ja" });
    await flushAsync();
    expect(apiTranslate).toHaveBeenCalledTimes(1);
    translator.disable();
    await flushAsync();

    translator.updateRule({ toLang: "en" });
    await flushAsync();
    expect(apiTranslate).toHaveBeenCalledTimes(1);
    translator.stop();
  });

  test("differences only in spaces, entities and placeholder tags still count as unchanged", async () => {
    // 服務把實體解開、多了空白、占位標籤寫成另一種大小寫，而且回傳陣列
    apiTranslate.mockResolvedValue({
      trText: [" Q&A  with <A i=1>Ada</A> "],
      isSame: false,
    });
    document.body.innerHTML =
      '<main id="root"><p id="target">Q&amp;A with <b>Ada</b></p></main>';

    createTranslator();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].text).toBe(
      "Q&amp;A with <a i=1>Ada</a>"
    );
    expect(wrapperOf(byId("target"))).toBeNull();
  });

  test("a real translation is shown as before", async () => {
    apiTranslate.mockResolvedValue({ trText: "吉特哈布", isSame: false });
    document.body.innerHTML = '<main id="root"><p id="name">GitHub</p></main>';

    createTranslator();
    await flushAsync();

    const wrapper = wrapperOf(byId("name"));
    expect(wrapper).not.toBeNull();
    expect(wrapper.textContent).toContain("吉特哈布");
  });

  test("a long paragraph that comes back unchanged is still shown (the model probably failed)", async () => {
    echo();
    const long =
      "This paragraph is long enough that an unchanged result most likely means the model did not translate it.";
    expect(long.length).toBeGreaterThan(Translator.UNCHANGED_TEXT_MAX_LENGTH);
    document.body.innerHTML = `<main id="root"><p id="target">${long}</p></main>`;

    createTranslator();
    await flushAsync();

    const wrapper = wrapperOf(byId("target"));
    expect(wrapper).not.toBeNull();
    expect(wrapper.textContent).toContain(long);
  });

  test("translation-only mode: the original stays visible, nothing is moved into a backup", async () => {
    echo();
    document.body.innerHTML =
      '<main id="root"><p id="name">GitHub</p><p id="other">Hello world</p></main>';
    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({
        trText: text === "GitHub" ? text : `譯：${text}`,
        isSame: false,
      })
    );

    createTranslator({ transOnly: "true" });
    await flushAsync();

    expect(byId("name").innerHTML).toBe("GitHub");
    expect(
      byId("name").querySelector(`.${Translator.KISS_CLASS.backup}`)
    ).toBeNull();
    // 其他段落照常只顯示譯文
    expect(wrapperOf(byId("other"))).not.toBeNull();
  });

  test("a group made only of a custom term is still sent and shows the term's translation", async () => {
    echo();
    document.body.innerHTML = '<main id="root"><p id="name">GitHub</p></main>';

    createTranslator({ terms: "GitHub,吉特哈布" });
    await flushAsync();

    // 只有術語的一組照舊送出（占位符帶著術語的譯文）
    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].text).toBe("{1}");
    const wrapper = wrapperOf(byId("name"));
    expect(wrapper).not.toBeNull();
    expect(wrapper.textContent).toContain("吉特哈布");
  });

  test("the hover bubble is closed instead of repeating the original", async () => {
    echo();
    document.body.innerHTML = '<main id="root"><p id="name">GitHub</p></main>';
    // 沒設快捷鍵、滑鼠移過去就翻的模式（按快捷鍵指定的照樣顯示，見 translator.hoverForce.test.js）
    const translator = createTranslator(
      { transOpen: "false" },
      {
        preInit: true,
        mouseHoverSetting: {
          useMouseHover: true,
          mouseHoverKey: [],
          mouseHoverKey2: [],
          displayMode: OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
        },
      }
    );
    await flushAsync();

    const event = new MouseEvent("mousemove", {
      bubbles: true,
      clientX: 20,
      clientY: 20,
    });
    event.mockTrusted = true;
    byId("name").dispatchEvent(event);
    jest.advanceTimersByTime(100);
    await Promise.resolve();
    await flushAsync();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector(`.${Translator.KISS_CLASS.hoverBubble}`)
    ).toBeNull();
    translator.stop();
  });
});
