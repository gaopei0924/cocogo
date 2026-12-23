/**
 * 整頁翻不出來時，畫面上第一個失敗的段落旁邊直接寫一句原因：
 * 1. 只有要讀者去處理的錯誤（金鑰、額度、模型、沒填金鑰、服務已刪除）才寫；會自己好的不寫。
 * 2. 同一時間整個 frame 只有一句，跟著畫面換位置；放不下、被選單蓋住的段落跳過。
 * 3. 重試、關閉翻譯、換服務、凍結之後都不留；它不會被當成原文送去翻，也不會多送請求。
 * 放得下多少字、有沒有被蓋住要真的排版才量得到（見 failedReason.test.js 與 e2e/run.py 第 25 組），
 * 這裡由測試指定。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./openOptions", () => ({ openOptions: jest.fn() }));
jest.mock("./hostRelayout", () => ({ createHostRelayout: jest.fn() }));
jest.mock("./failedReason", () => ({
  ...jest.requireActual("./failedReason"),
  getReasonRoom: jest.fn(),
  isSpotCovered: jest.fn(),
  insertFailedReason: jest.fn(),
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
const { OPTIONS_API_PATH } = require("./optionsLink");
const { createHostRelayout } = require("./hostRelayout");
const { fakeHostRelayout } = require("./hostRelayout.testUtils");
const {
  FAILED_REASON_CLASS,
  getReasonRoom,
  insertFailedReason,
  isSpotCovered,
} = require("./failedReason");
const { Translator } = require("./translator");
const {
  DEFAULT_API_LIST,
  I18N,
  OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
} = require("../config");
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
const KEY = "sk-test-failed-reason-0123456789";
const openAi = apiOf("OpenAI", KEY);
const gemini = apiOf("Gemini", "test-failed-reason-second");

const httpError = (
  status,
  error = { message: `Bad key ${KEY} at https://api.example.com/v1` }
) =>
  new Error(
    JSON.stringify({
      url: `https://api.example.com/v1?key=${KEY}`,
      status,
      response: { error },
    })
  );
const wrongKey = () => httpError(401);
const namedError = (name, extra) =>
  Object.assign(new Error("Something went wrong"), { name, ...extra });

const AUTH = I18N.page_error_hint_auth.zh_TW;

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
const realClick = () =>
  trusted(new MouseEvent("click", { bubbles: true, cancelable: true }));

let requests = [];
let observers = [];
let iconsInView; // 重試圖示剛出現時在不在畫面上
let tooNarrow; // 圖示旁邊放不下一句話的段落
let covered; // 圖示在選單底下的段落
let pushedOut; // 寫上去之後頁面跟著捲，第一行（圖示那一行）被推出畫面的段落

const sentTexts = () => requests.map(({ args }) => args.text);
const lastRequestFor = (snippet) =>
  requests.filter(({ args }) => args.text.includes(snippet)).pop();

const PARAGRAPHS = ["Alpha", "Bravo", "Charlie", "Delta"];
const host = (name) => document.getElementById(name);
const retryIconOf = (name) =>
  host(name).querySelector(`.${Translator.KISS_CLASS.retry}`);
const paragraphOf = (node) => node.closest("p").id;

const reasons = () => [...document.querySelectorAll(`.${FAILED_REASON_CLASS}`)];
// 寫在哪一段；沒有就是 null。整頁不會有第二句
const reasonAt = () => {
  expect(reasons().length).toBeLessThanOrEqual(1);
  return reasons().length ? paragraphOf(reasons()[0]) : null;
};

const isParagraphObserver = (io) => io.options?.rootMargin !== undefined;
const iconObserver = () => observers.find((io) => !isParagraphObserver(io));
const report = (targets, isIntersecting) =>
  iconObserver().callback(
    targets.map((target) => ({ target, isIntersecting }))
  );
// 段落捲進、捲出畫面：圖示與寫在它旁邊的那一句一起回報
const targetsOf = (names) =>
  names.flatMap((name) => [
    retryIconOf(name).parentElement,
    ...reasons().filter((node) => paragraphOf(node) === name),
  ]);
const comeIntoView = (...names) => report(targetsOf(names), true);
const leaveView = (...names) => report(targetsOf(names), false);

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

const start = async (names = PARAGRAPHS, rule, setting) => {
  document.body.innerHTML = `<main id="root">${names
    .map((name) => `<p id="${name}">${name} paragraph of the story</p>`)
    .join("")}</main>`;
  const translator = createTranslator(rule, setting);
  await flushAsync();
  expect(requests).toHaveLength(names.length);
  return translator;
};
const fail = async (names, makeError = wrongKey) => {
  names.forEach((name) => lastRequestFor(name).reject(makeError()));
  await flushAsync();
};
const succeed = async (names) => {
  names.forEach((name) =>
    lastRequestFor(name).resolve({ trText: `${name} 譯文`, isSame: false })
  );
  await flushAsync();
};

describe("the reason written next to the first failed paragraph on screen", () => {
  let originalIntersectionObserver;
  let originalCSSStyleSheet;
  const originalOptionsPage = process.env.REACT_APP_OPTIONSPAGE;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    mockIsExt = true;
    requests = [];
    observers = [];
    iconsInView = true;
    tooNarrow = new Set();
    covered = new Set();
    pushedOut = new Set();
    getReasonRoom.mockImplementation((marker) =>
      tooNarrow.has(paragraphOf(marker)) ? 0 : 400
    );
    insertFailedReason.mockImplementation(
      jest.requireActual("./failedReason").insertFailedReason
    );
    // 沒給寫好的那一句時，問的是圖示那一行；給了就連最後一行一起看
    isSpotCovered.mockImplementation((marker, node) => {
      const name = paragraphOf(marker);
      if (covered.has(name)) return true;
      return !node && pushedOut.has(name) && reasonAt() === name;
    });
    apiTranslate.mockImplementation(
      (args) =>
        new Promise((resolve, reject) => {
          requests.push({ args, resolve, reject });
        })
    );

    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      constructor(callback, options) {
        this.callback = callback;
        this.options = options;
        this.targets = new Set();
        observers.push(this);
      }
      observe(target) {
        this.targets.add(target);
        this.callback([
          {
            target,
            isIntersecting: isParagraphObserver(this) || iconsInView,
          },
        ]);
      }
      unobserve(target) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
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
    if (originalOptionsPage !== undefined) {
      process.env.REACT_APP_OPTIONSPAGE = originalOptionsPage;
    }
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe("which errors are explained", () => {
    test.each([
      ["a wrong key", wrongKey, AUTH],
      [
        "a used-up quota",
        () => httpError(429, { code: "insufficient_quota" }),
        I18N.page_error_hint_billing.zh_TW,
      ],
      [
        "an address or model that does not exist",
        () => httpError(404),
        I18N.page_error_hint_not_found.zh_TW,
      ],
      [
        "an unavailable model",
        () => namedError(MODEL_UNAVAILABLE_ERROR, { cause: httpError(404) }),
        I18N.page_error_hint_not_found.zh_TW,
      ],
      [
        "a missing key",
        () => namedError(MISSING_API_KEY_ERROR, { apiName: "OpenAI" }),
        I18N.page_error_missing_key.zh_TW.replace("{name}", "OpenAI"),
      ],
      [
        "a deleted service",
        () => namedError(MISSING_SERVICE_ERROR),
        I18N.page_error_missing_service.zh_TW,
      ],
    ])("%s: one sentence, on the first paragraph only", async (...args) => {
      const [, makeError, sentence] = args;
      await start();
      await fail(PARAGRAPHS, makeError);

      expect(reasonAt()).toBe("Alpha");
      const text = reasons()[0].textContent;
      expect(text.startsWith(sentence)).toBe(true);
      // 🔒 只有介面文案裡現成的那一句，沒有服務商的訊息、網址、金鑰、狀態碼
      expect(text).not.toMatch(/Bad key|example\.com|sk-test|\b\d{3}\b/);
    });

    test.each([
      ["a server error", () => httpError(500)],
      ["a rate limit", () => httpError(429)],
      ["no connection", () => new TypeError("Failed to fetch")],
      ["a timeout", () => new DOMException("Timed out.", "TimeoutError")],
      ["an updated extension", () => new Error(CONTEXT_INVALIDATED_MESSAGE)],
    ])("%s: only the icons", async (_label, makeError) => {
      await start();
      await fail(PARAGRAPHS, makeError);
      expect(retryIconOf("Alpha")).not.toBeNull();
      expect(reasonAt()).toBeNull();
    });

    test("a paragraph that may recover by itself is passed over", async () => {
      await start();
      await fail(["Alpha"], () => httpError(500));
      await fail(["Bravo", "Charlie"]);
      expect(reasonAt()).toBe("Bravo");
    });

    test("is written in the UI language", async () => {
      await start(PARAGRAPHS, {}, { uiLang: "en" });
      await fail(PARAGRAPHS);
      expect(reasons()[0].textContent).toBe(I18N.page_error_hint_auth.en);
      expect(reasons()[0].lang).toBe("en");
    });
  });

  describe("where it is", () => {
    test("moves to the first failed paragraph now on screen", async () => {
      await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBe("Alpha");

      leaveView("Alpha");
      expect(reasonAt()).toBe("Bravo");
      leaveView("Bravo", "Charlie");
      expect(reasonAt()).toBe("Delta");
      comeIntoView("Alpha");
      expect(reasonAt()).toBe("Alpha");
    });

    test("is gone when no failed paragraph is on screen", async () => {
      await start(["Alpha", "Bravo"]);
      await fail(["Alpha", "Bravo"]);
      leaveView("Alpha", "Bravo");
      expect(reasonAt()).toBeNull();
      comeIntoView("Bravo");
      expect(reasonAt()).toBe("Bravo");
    });

    // 閱讀器先翻好的下一頁也失敗了：還沒翻到那一頁之前不寫
    test("is not written for paragraphs that failed off screen", async () => {
      iconsInView = false;
      await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBeNull();
      comeIntoView("Charlie", "Delta");
      expect(reasonAt()).toBe("Charlie");
    });

    // 折成兩行時圖示在第一行：第一行捲出去、第二行還在，換走的話下面的字會往上跳
    test("stays while the rest of the sentence is still visible", async () => {
      await start();
      await fail(PARAGRAPHS);
      const node = reasons()[0];
      report([retryIconOf("Alpha").parentElement], false);
      expect(reasonAt()).toBe("Alpha");
      expect(reasons()[0]).toBe(node);
      report([node], false);
      expect(reasonAt()).toBe("Bravo");
    });

    test("does not touch the page when the first paragraph is still the same", async () => {
      await start();
      await fail(PARAGRAPHS);
      const node = reasons()[0];
      leaveView("Delta");
      comeIntoView("Delta");
      expect(reasonAt()).toBe("Alpha");
      expect(reasons()[0]).toBe(node);
    });

    test("is written again when the free width changed", async () => {
      await start();
      await fail(PARAGRAPHS);
      const node = reasons()[0];
      getReasonRoom.mockReturnValue(250);
      comeIntoView("Delta");
      expect(reasonAt()).toBe("Alpha");
      expect(reasons()[0]).not.toBe(node);
      expect(reasons()[0].style.maxWidth).toBe("250px");
    });

    test("skips menus, buttons and small cards where a sentence does not fit", async () => {
      ["Alpha", "Bravo"].forEach((name) => tooNarrow.add(name));
      await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBe("Charlie");
    });

    test("is nowhere when it fits nowhere", async () => {
      PARAGRAPHS.forEach((name) => tooNarrow.add(name));
      await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBeNull();
    });

    test("skips a paragraph hidden under a menu bar", async () => {
      await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBe("Alpha");
      covered.add("Alpha");
      // 還在觀察範圍裡，只是被蓋住：寫好的那一句每捲一點都會回報
      report([reasons()[0]], true);
      expect(reasonAt()).toBe("Bravo");
    });

    test("when everything is under something, the first one is as good as any", async () => {
      PARAGRAPHS.forEach((name) => covered.add(name));
      await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBe("Alpha");
    });

    // 往下捲過一點才打開翻譯：寫在畫面最上面那一段時，頁面跟著捲、讓下面的內文不動，
    // 折成三行的只剩最後一行看得到
    describe("寫上去之後第一行被推出畫面", () => {
      const placed = () =>
        insertFailedReason.mock.calls.map(([m]) => paragraphOf(m));
      const iconAt = (name, top) => {
        retryIconOf(name).parentElement.getBoundingClientRect = () => ({ top });
      };

      test("換到下一段，之後捲動也不會換回來", async () => {
        pushedOut.add("Alpha");
        await start();
        await fail(PARAGRAPHS);
        expect(reasonAt()).toBe("Bravo");
        expect(placed()).toEqual(["Alpha", "Bravo"]);

        // 高度沒變、或又往上了一點：再試也一樣，不會在兩段之間來回換
        leaveView("Delta");
        comeIntoView("Delta");
        iconAt("Alpha", -12);
        leaveView("Delta");
        expect(reasonAt()).toBe("Bravo");
        expect(placed()).toEqual(["Alpha", "Bravo"]);
      });

      test("往回捲，那一段離畫面上緣遠一點之後就換回去", async () => {
        pushedOut.add("Alpha");
        await start();
        await fail(PARAGRAPHS);
        expect(reasonAt()).toBe("Bravo");

        pushedOut.clear();
        iconAt("Alpha", 60);
        comeIntoView("Delta");
        expect(reasonAt()).toBe("Alpha");
      });

      test("每一段都這樣時留在第一段；之後有放得下的才換過去", async () => {
        PARAGRAPHS.forEach((name) => pushedOut.add(name));
        await start();
        await fail(PARAGRAPHS);
        expect(reasonAt()).toBe("Alpha");
        const tried = placed().length;
        leaveView("Delta");
        comeIntoView("Delta");
        expect(reasonAt()).toBe("Alpha");
        expect(placed()).toHaveLength(tried);

        pushedOut.delete("Charlie");
        iconAt("Charlie", 60);
        comeIntoView("Delta");
        expect(reasonAt()).toBe("Charlie");
      });

      test("留在那裡的，第一行又看得到之後就不換了", async () => {
        PARAGRAPHS.forEach((name) => pushedOut.add(name));
        await start();
        await fail(PARAGRAPHS);
        const node = reasons()[0];
        pushedOut.clear();
        PARAGRAPHS.forEach((name) => iconAt(name, 60));
        comeIntoView("Delta");
        expect(reasonAt()).toBe("Alpha");
        expect(reasons()[0]).toBe(node);
      });
    });
  });

  describe("when it goes away", () => {
    test("pressing any icon removes it; nothing is left once the retry works", async () => {
      await start();
      await fail(PARAGRAPHS);
      retryIconOf("Charlie").dispatchEvent(realClick());
      await flushAsync();
      expect(reasonAt()).toBeNull();

      await succeed(PARAGRAPHS);
      expect(reasonAt()).toBeNull();
      expect(host("Alpha").textContent).toBe(
        "Alpha paragraph of the storyAlpha 譯文"
      );
    });

    test("it comes back when the retry fails the same way", async () => {
      await start();
      await fail(PARAGRAPHS);
      retryIconOf("Charlie").dispatchEvent(realClick());
      await flushAsync();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBe("Alpha");
    });

    test("moves on when the page removes its paragraph", async () => {
      await start();
      await fail(PARAGRAPHS);
      const node = reasons()[0];
      host("Alpha").remove();
      // 瀏覽器會回報離開頁面的元素
      report([node], false);
      expect(reasonAt()).toBe("Bravo");
    });

    // 網頁改了那一段的內容，只有它重翻：這時沒有圖示進出畫面，要自己換到下一段
    test("the next paragraph takes over while its own is translated again", async () => {
      await start();
      await fail(PARAGRAPHS);
      host("Alpha").prepend("Breaking news. ");
      for (let i = 0; i < 3; i += 1) {
        jest.advanceTimersByTime(100);
        await flushAsync();
      }
      expect(sentTexts().pop()).toContain("Breaking news. Alpha");
      expect(reasonAt()).toBe("Bravo");

      await succeed(["Alpha"]);
      expect(reasonAt()).toBe("Bravo");
    });

    test.each([
      ["translation is turned off", (translator) => translator.disable()],
      ["the translator stops", (translator) => translator.stop()],
      [
        "another service is chosen",
        (translator) => translator.updateRule({ apiSlug: gemini.apiSlug }),
      ],
      ["the page is translated again", (translator) => translator.rescan()],
    ])("is removed when %s", async (_label, change) => {
      const translator = await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBe("Alpha");
      change(translator);
      await flushAsync();
      expect(reasonAt()).toBeNull();
    });

    // 擴充功能更新之後舊分頁凍結：連結打不開設定頁，捲動時也不會再跟著換位置
    test("is removed when the page is frozen, and stays away", async () => {
      const translator = await start();
      await fail(PARAGRAPHS);
      translator.freeze();
      expect(reasonAt()).toBeNull();
      expect(retryIconOf("Alpha")).not.toBeNull();
      leaveView("Alpha");
      comeIntoView("Alpha");
      expect(reasonAt()).toBeNull();
    });
  });

  test("showing, moving and removing it sends nothing", async () => {
    await start();
    await fail(PARAGRAPHS);
    leaveView("Alpha");
    comeIntoView("Alpha");
    leaveView(...PARAGRAPHS);
    await flushAsync();
    expect(requests).toHaveLength(PARAGRAPHS.length);
  });

  describe("the link to API Settings", () => {
    test("opens the service that was used, without retrying", async () => {
      await start();
      await fail(PARAGRAPHS);
      const link = reasons()[0].querySelector("button");
      expect(link.textContent).toBe("API 設定");

      // 🔒 網頁自己按的不算
      link.click();
      expect(openOptions).not.toHaveBeenCalled();
      link.dispatchEvent(realClick());
      expect(openOptions).toHaveBeenCalledTimes(1);
      expect(openOptions).toHaveBeenCalledWith({
        path: OPTIONS_API_PATH,
        apiSlug: openAi.apiSlug,
      });
      await flushAsync();
      expect(requests).toHaveLength(PARAGRAPHS.length);
    });

    test("is left out when settings would not help, or cannot be opened", async () => {
      await start(["Alpha"]);
      await fail(["Alpha"], () =>
        httpError(429, { code: "insufficient_quota" })
      );
      expect(reasons()[0].querySelector("button")).toBeNull();

      // 油猴腳本版、又沒有網頁版的設定頁可以開
      mockIsExt = false;
      delete process.env.REACT_APP_OPTIONSPAGE;
      requests = [];
      await start(["Bravo"]);
      await fail(["Bravo"]);
      expect(reasons()[0].textContent).toBe(AUTH);
      expect(reasons()[0].querySelector("button")).toBeNull();
    });
  });

  // 介面文字不是原文：送出去會多花錢，譯文裡還會冒出錯誤說明
  test("is not part of the text a hover bubble sends", async () => {
    const translator = await start(
      ["Alpha", "Bravo"],
      {},
      {
        mouseHoverSetting: {
          useMouseHover: true,
          mouseHoverKey: ["ControlLeft"],
          mouseHoverKey2: [],
          displayMode: OPT_MOUSE_HOVER_DISPLAY_BUBBLE,
        },
      }
    );
    await fail(["Alpha", "Bravo"]);
    expect(reasonAt()).toBe("Alpha");

    host("Alpha").dispatchEvent(
      trusted(new MouseEvent("mousemove", { bubbles: true, clientX: 20 }))
    );
    jest.advanceTimersByTime(100);
    await flushAsync();
    translator.toggleHoverNode();
    await flushAsync();

    expect(requests.length).toBeGreaterThan(2);
    sentTexts().forEach((text) => expect(text).not.toContain("金鑰"));
    expect(sentTexts().pop().trim()).toBe("Alpha paragraph of the story");
  });

  describe("in a reader chapter", () => {
    const layOut = ({ reasonTop }) =>
      jest
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function () {
          const top = this.classList.contains(FAILED_REASON_CLASS)
            ? reasonTop(paragraphOf(this))
            : 100;
          return { left: 0, top, width: 20, height: 20, bottom: top + 20 };
        });

    beforeEach(() => {
      createHostRelayout.mockReturnValue(fakeHostRelayout());
    });

    test("uses the icon's own line", async () => {
      layOut({ reasonTop: () => 100 });
      await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBe("Alpha");
      expect(reasons()[0].firstChild.style.whiteSpace).toBe("nowrap");
    });

    // 多一行就可能多一頁：放了才發現折到下一行的段落不再試
    test("leaves a paragraph alone where it would start another line", async () => {
      layOut({ reasonTop: (name) => (name === "Alpha" ? 140 : 100) });
      await start();
      await fail(PARAGRAPHS);
      expect(reasonAt()).toBe("Bravo");
      leaveView("Alpha");
      comeIntoView("Alpha");
      expect(reasonAt()).toBe("Bravo");
    });
  });
});
