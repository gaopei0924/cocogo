/**
 * 網頁在翻譯之後又加內容（往下捲自動載入更多、留言區、框架更新畫面）：
 * 只翻新加的那幾段，前面翻好的譯文不動。
 *
 * 以前只要加進來的節點裡有文字節點，不管是不是空白，都會把整個容器的譯文清掉重翻：
 * 帶換行縮排的 HTML 字串（insertAdjacentHTML、jQuery append）一定夾著空白文字節點，
 * Vue、Svelte 也會放空的文字節點當定位點。這裡看譯文容器是不是「同一個節點」，
 * 不只看數量：清掉重翻也會長出一樣多的新容器。
 *
 * 另外測重掃佇列本身：途中丟錯不會讓之後的變動都不處理；同一區不會掃兩次。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const { apiTranslate } = require("../apis");
const { kissLog } = require("./log");
const { Translator } = require("./translator");
const { DEFAULT_API_LIST, OPT_TRANS_OPENAI } = require("../config");

const baseApi = {
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: "sk-test-dynamic-content",
};

const PARAGRAPHS = ["One", "Two", "Three"];

const flushAsync = async () => {
  jest.runOnlyPendingTimers();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

// 網頁變動 → MutationObserver（microtask）→ 重掃佇列（閒置回呼，jsdom 裡是 100ms 的計時器）→ 翻譯
const settle = async () => {
  await flushAsync();
  jest.advanceTimersByTime(100);
  await flushAsync();
  await flushAsync();
};

const createTranslator = (rule = {}, api = baseApi) =>
  new Translator({
    rule: {
      transOpen: "true",
      rootsSelector: "#root",
      // 指定來源語言：不必等語言偵測
      fromLang: "en",
      toLang: "zh-TW",
      hasShadowroot: "false",
      scanAll: "false",
      transTitle: "false",
      apiSlug: api.apiSlug,
      ...rule,
    },
    setting: {
      uiLang: "en",
      transInterval: 0,
      rootMargin: 0,
      mouseHoverSetting: {},
      customStyles: [],
      transApis: [api],
    },
  });

const root = () => document.getElementById("root");
const paragraph = (i) => document.getElementById(`p${i}`);
const wrapperOf = (el) => el.querySelector(":scope > cocogo-t");
const allWrappers = () => Array.from(document.querySelectorAll("cocogo-t"));
const requestedTexts = () => apiTranslate.mock.calls.map(([args]) => args.text);
// 段落看得到的文字（譯文容器裡的分隔空白也算在 textContent 裡，這裡合併掉）
const textOf = (el) => el.textContent.replace(/\s+/g, " ").trim();

// 兩種掃描方式都要測：自動找文字（預設），以及規則指定選擇器
const SCAN_MODES = [
  ["自動掃描", { autoScan: "true" }],
  ["規則指定選擇器", { autoScan: "false", selector: "p" }],
];

describe.each(SCAN_MODES)("網頁加內容之後（%s）", (_label, scanRule) => {
  let observeCalls;
  let originalIntersectionObserver;
  let originalCSSStyleSheet;

  beforeEach(() => {
    jest.useFakeTimers();
    document.documentElement.innerHTML = "<head></head><body></body>";
    // 段落之間不留空白，容器本身沒有直接的文字
    document.body.innerHTML = `<main id="root">${PARAGRAPHS.map(
      (text, i) => `<p id="p${i}">${text}</p>`
    ).join("")}</main>`;
    window.scrollBy = jest.fn();

    apiTranslate.mockImplementation(({ text }) =>
      Promise.resolve({ trText: `譯文 ${text}`, isSame: false })
    );

    observeCalls = [];
    originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target) {
        observeCalls.push(target);
        this.callback([{ target, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    };
    originalCSSStyleSheet = global.CSSStyleSheet;
    global.CSSStyleSheet = class {
      replaceSync() {}
    };
  });

  afterEach(() => {
    global.IntersectionObserver = originalIntersectionObserver;
    global.CSSStyleSheet = originalCSSStyleSheet;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  // 翻好開頭的三段，回傳這三個譯文容器（之後用來比對是不是同一個節點）
  const translateAll = async (rule, api) => {
    const translator = createTranslator({ ...scanRule, ...rule }, api);
    await flushAsync();
    const wrappers = PARAGRAPHS.map((_, i) => wrapperOf(paragraph(i)));
    expect(wrappers.every(Boolean)).toBe(true);
    expect(wrappers[0].textContent).toContain("譯文 One");
    apiTranslate.mockClear();
    observeCalls.length = 0;
    return { translator, wrappers };
  };

  const expectUntouched = (wrappers) => {
    wrappers.forEach((wrapper, i) => {
      expect(wrapper.isConnected).toBe(true);
      expect(wrapperOf(paragraph(i))).toBe(wrapper);
    });
  };

  test("用帶換行縮排的 HTML 字串加一段：只翻新的那一段，前面的譯文是同一個節點", async () => {
    const { wrappers } = await translateAll();

    root().insertAdjacentHTML("beforeend", '\n  <p id="new">New item</p>\n');
    await settle();

    expectUntouched(wrappers);
    expect(requestedTexts()).toEqual(["New item"]);
    expect(textOf(document.getElementById("new"))).toBe(
      "New item 譯文 New item"
    );
    expect(allWrappers()).toHaveLength(PARAGRAPHS.length + 1);
  });

  test("「僅顯示譯文」時加一段：前面收起來的原文沒有被放回頁面", async () => {
    const { wrappers } = await translateAll({ transOnly: "true" });
    expect(textOf(paragraph(0))).toBe("譯文 One");
    // 記下之後有哪些文字被加回容器裡
    const added = [];
    const watcher = new MutationObserver((records) =>
      records.forEach((record) =>
        record.addedNodes.forEach((node) => added.push(node.textContent))
      )
    );
    watcher.observe(root(), { childList: true, subtree: true });

    root().insertAdjacentHTML("beforeend", '\n  <p id="new">New item</p>\n');
    await settle();
    watcher.disconnect();

    expectUntouched(wrappers);
    PARAGRAPHS.forEach((text, i) => {
      expect(textOf(paragraph(i))).toBe(`譯文 ${text}`);
      expect(added).not.toContain(text);
    });
    expect(requestedTexts()).toEqual(["New item"]);
    expect(textOf(document.getElementById("new"))).toBe("譯文 New item");
  });

  test("插入空的、只有空白的文字節點（框架的定位節點）：什麼都不重翻", async () => {
    const { wrappers } = await translateAll();

    root().append(document.createTextNode(""), document.createTextNode("\n  "));
    paragraph(1).append(document.createTextNode(""));
    await settle();

    expectUntouched(wrappers);
    expect(apiTranslate).not.toHaveBeenCalled();
    expect(observeCalls).toHaveLength(0);
  });

  test("空白節點只改成另一種空白、文字只多了頭尾空白：不重翻", async () => {
    const { wrappers } = await translateAll();
    const anchor = document.createTextNode("");
    root().append(anchor);
    await settle();

    anchor.data = "\n";
    paragraph(0).firstChild.data = " One  ";
    await settle();

    expectUntouched(wrappers);
    expect(apiTranslate).not.toHaveBeenCalled();
  });

  test("段落裡真的多了文字：只有那一段重翻", async () => {
    const { wrappers } = await translateAll();

    paragraph(0).append(document.createTextNode(" and more"));
    await settle();

    expect(wrappers[0].isConnected).toBe(false);
    // 送出的只有這一段（清譯文時相鄰的文字節點會合併，同一段可能因此再送一次，這裡不管次數）
    expect(requestedTexts().length).toBeGreaterThan(0);
    expect(new Set(requestedTexts())).toEqual(new Set(["One and more"]));
    expect(wrapperOf(paragraph(0)).textContent).toContain("譯文 One and more");
    [1, 2].forEach((i) => {
      expect(wrappers[i].isConnected).toBe(true);
      expect(wrapperOf(paragraph(i))).toBe(wrappers[i]);
    });
  });

  // 開著「立即翻譯全部段落」時段落直接翻、不經過可見性觀察（不在 #viewNodes 裡）：
  // 重掃清掉譯文之後以前不會再翻，那一段就停在原文，要關掉再打開翻譯或重新整理
  describe("開著「立即翻譯全部段落」", () => {
    const allNow = { ...baseApi, transAllnow: true };

    test("段落裡真的多了文字：那一段照樣重翻，不是只清掉譯文", async () => {
      const { wrappers } = await translateAll({}, allNow);

      paragraph(0).append(document.createTextNode(" and more"));
      await settle();

      expect(new Set(requestedTexts())).toEqual(new Set(["One and more"]));
      expect(wrapperOf(paragraph(0)).textContent).toContain(
        "譯文 One and more"
      );
      [1, 2].forEach((i) => expect(wrapperOf(paragraph(i))).toBe(wrappers[i]));
    });

    test("Turbo 換了 frame、段落元素留著（rescanSubtree）：每一段都重翻回來", async () => {
      const { translator } = await translateAll({}, allNow);

      translator.rescanSubtree(root());
      await settle();

      expect(new Set(requestedTexts())).toEqual(new Set(PARAGRAPHS));
      PARAGRAPHS.forEach((text, i) =>
        expect(wrapperOf(paragraph(i)).textContent).toContain(`譯文 ${text}`)
      );
    });

    test("凍結之後（擴充功能已更新）網頁再改段落：不重掃、不送請求", async () => {
      const { translator, wrappers } = await translateAll({}, allNow);
      translator.freeze();

      paragraph(0).append(document.createTextNode(" and more"));
      translator.rescanSubtree(root());
      await settle();

      expect(apiTranslate).not.toHaveBeenCalled();
      expectUntouched(wrappers);
    });
  });

  test("先插入空的文字節點、之後才填進文字：填進去時照樣翻", async () => {
    const { wrappers } = await translateAll();
    const late = document.createElement("p");
    late.id = "late";
    const text = document.createTextNode("");
    late.append(text);
    root().append(late);
    await settle();
    expect(apiTranslate).not.toHaveBeenCalled();

    text.data = "Filled in later";
    await settle();

    expect(requestedTexts()).toEqual(["Filled in later"]);
    expect(wrapperOf(late).textContent).toContain("譯文 Filled in later");
    wrappers.forEach((wrapper) => expect(wrapper.isConnected).toBe(true));
  });

  test("重掃途中丟錯：同一批的其他段落照樣翻，之後的變動也還會處理", async () => {
    await translateAll();
    // 這一段一掃就丟錯（清譯文、照選擇器找段落都會用到 querySelectorAll）
    const bad = document.createElement("p");
    bad.id = "bad";
    bad.textContent = "Broken";
    bad.querySelectorAll = () => {
      throw new Error("boom");
    };
    const good = document.createElement("p");
    good.id = "good";
    good.textContent = "Good";

    root().append(bad, good);
    await settle();

    expect(kissLog).toHaveBeenCalledWith("rescan container", expect.any(Error));
    expect(wrapperOf(good).textContent).toContain("譯文 Good");

    // 以前丟錯之後「處理中」的旗標放不掉，這個 frame 從此不再理會網頁變動
    root().insertAdjacentHTML("beforeend", '<p id="after">After</p>');
    await settle();

    expect(wrapperOf(document.getElementById("after")).textContent).toContain(
      "譯文 After"
    );
  });

  test("同一批裡外層容器和裡面的段落都變了：每一段只重掃一次", async () => {
    await translateAll();

    // 先改段落裡的字，再往外層容器直接加文字：外層重掃時就會連這一段一起處理
    paragraph(0).firstChild.data = "One changed";
    root().append(document.createTextNode("Direct text"));
    await settle();

    PARAGRAPHS.forEach((_, i) => {
      expect(observeCalls.filter((el) => el === paragraph(i))).toHaveLength(1);
    });
    expect(
      requestedTexts().filter((text) => text === "One changed")
    ).toHaveLength(1);
    expect(wrapperOf(paragraph(0)).textContent).toContain("譯文 One changed");
    expect(wrapperOf(paragraph(1)).textContent).toContain("譯文 Two");
  });

  // 沒有譯文的段落（數字、空的、和目標語言相同而略過）也記成「處理過」。
  // 它和外層容器同一批變動時只重掃外層，這個記號要一起拿掉，否則新的文字一直不翻
  test.each([
    [
      "外層容器直接多了文字",
      (card) => card.append(document.createTextNode("Direct text")),
    ],
    ["外層容器被網頁搬動（重新插入）", (card) => root().append(card)],
  ])(
    "原本是數字、沒有譯文的段落換成文字，同一批裡%s：這一段照樣翻",
    async (_label, touchCard) => {
      root().insertAdjacentHTML(
        "beforeend",
        '<div id="card"><p id="count">12345</p><p id="side">Side</p></div>'
      );
      const count = document.getElementById("count");
      const card = document.getElementById("card");
      await translateAll();
      // 數字不翻，但已經記成處理過
      expect(wrapperOf(count)).toBeNull();
      expect(wrapperOf(document.getElementById("side"))).not.toBeNull();

      count.firstChild.data = "Hello there";
      touchCard(card);
      await settle();

      expect(
        requestedTexts().filter((text) => text === "Hello there")
      ).toHaveLength(1);
      expect(wrapperOf(count).textContent).toContain("譯文 Hello there");
      expect(wrapperOf(document.getElementById("side")).textContent).toContain(
        "譯文 Side"
      );
    }
  );
});
