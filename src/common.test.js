const mockTranslatorManagerStart = jest.fn();
let mockIsIframe = false;

jest.mock("./config", () => ({
  OPT_HIGHLIGHT_WORDS_DISABLE: "-",
  DOM_PREFIX: "cocogo",
}));

jest.mock("./libs/storage", () => ({
  getSettingWithDefault: jest.fn(),
  getFabWithDefault: jest.fn(),
  getWordsWithDefault: jest.fn(),
  runDataMigration: jest.fn(),
  tryInitFirstRunRules: jest.fn(),
}));

jest.mock("./libs/iframe", () => ({
  get isIframe() {
    return mockIsIframe;
  },
}));

jest.mock("./libs/gm", () => ({
  handlePing: jest.fn(),
  injectScript: jest.fn(),
}));

jest.mock("./libs/rules", () => ({
  matchRule: jest.fn(),
}));

jest.mock("./libs/subRules", () => ({
  trySyncAllSubRules: jest.fn(),
}));

jest.mock("./libs/blacklist", () => ({
  isInBlacklist: jest.fn(() => false),
}));

jest.mock("./subtitle/subtitle", () => ({
  runSubtitle: jest.fn(),
}));

jest.mock("./libs/log", () => ({
  logger: {
    setLevel: jest.fn(),
    info: jest.fn(),
  },
}));

jest.mock("./libs/injector", () => ({
  injectInlineJs: jest.fn(),
}));

jest.mock("./libs/translatorManager", () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    start: mockTranslatorManagerStart,
  })),
}));

// 只替換「問頂層 frame」這一步，套用結果用真正的實作
jest.mock("./libs/frameState", () => ({
  ...jest.requireActual("./libs/frameState"),
  queryTopFrameState: jest.fn(),
}));

// jsdom 改不了 location 成 about:srcdoc，由各測試決定「繼承來的網址」
jest.mock("./libs/frameHref", () => ({
  resolveFrameHref: jest.fn(),
}));

// 擴充功能是否已失效由各測試決定（jsdom 沒有擴充功能的 runtime）
jest.mock("./libs/extContext", () => ({
  installContextLostFilter: jest.fn(),
  isContextInvalidatedError: jest.fn(),
}));

const {
  getSettingWithDefault,
  getFabWithDefault,
  getWordsWithDefault,
  runDataMigration,
  tryInitFirstRunRules,
} = require("./libs/storage");
const { matchRule } = require("./libs/rules");
const { queryTopFrameState } = require("./libs/frameState");
const { resolveFrameHref } = require("./libs/frameHref");
const { isInBlacklist } = require("./libs/blacklist");
const { runSubtitle } = require("./subtitle/subtitle");
const { injectInlineJs } = require("./libs/injector");
const {
  installContextLostFilter,
  isContextInvalidatedError,
} = require("./libs/extContext");
const TranslatorManager = require("./libs/translatorManager").default;
const { run } = require("./common");

function setReadyState(value) {
  Object.defineProperty(document, "readyState", {
    configurable: true,
    value,
  });
}

function setContentType(value) {
  Object.defineProperty(document, "contentType", {
    configurable: true,
    value,
  });
}

function expectNoNormalUserscriptStartup() {
  expect(runDataMigration).not.toHaveBeenCalled();
  expect(tryInitFirstRunRules).not.toHaveBeenCalled();
  expect(getSettingWithDefault).not.toHaveBeenCalled();
  expect(matchRule).not.toHaveBeenCalled();
  expect(TranslatorManager).not.toHaveBeenCalled();
}

describe("common iframe startup", () => {
  const originalOptionsPage = process.env.REACT_APP_OPTIONSPAGE;
  const originalOptionsPageDev = process.env.REACT_APP_OPTIONSPAGE_DEV;
  const originalOptionsPageLocal = process.env.REACT_APP_OPTIONSPAGE_LOCAL;

  beforeEach(() => {
    document.documentElement.innerHTML = "<head></head><body></body>";
    setReadyState("complete");
    setContentType("text/html");
    mockIsIframe = false;
    process.env.REACT_APP_OPTIONSPAGE = "https://kiss.example/options.html";
    process.env.REACT_APP_OPTIONSPAGE_DEV =
      "https://kiss-dev.example/options.html";
    process.env.REACT_APP_OPTIONSPAGE_LOCAL =
      "http://localhost:3000/options.html";
    delete globalThis.unsafeWindow;
    jest.clearAllMocks();

    TranslatorManager.mockImplementation(() => ({
      start: mockTranslatorManagerStart,
    }));
    resolveFrameHref.mockImplementation(() => window.location.href);
    getSettingWithDefault.mockResolvedValue({
      blacklist: "",
      tranboxSetting: { blacklist: "", transOpen: true },
      inputRule: { blacklist: "", transOpen: true },
      mouseHoverSetting: { blacklist: "", useMouseHover: true },
      logLevel: 1,
    });
    getFabWithDefault.mockResolvedValue({ isHide: false });
    getWordsWithDefault.mockResolvedValue({});
    runDataMigration.mockResolvedValue();
    matchRule.mockResolvedValue({
      transOpen: "true",
      highlightWords: "-",
    });
  });

  afterEach(() => {
    if (originalOptionsPage === undefined) {
      delete process.env.REACT_APP_OPTIONSPAGE;
    } else {
      process.env.REACT_APP_OPTIONSPAGE = originalOptionsPage;
    }
    if (originalOptionsPageDev === undefined) {
      delete process.env.REACT_APP_OPTIONSPAGE_DEV;
    } else {
      process.env.REACT_APP_OPTIONSPAGE_DEV = originalOptionsPageDev;
    }
    if (originalOptionsPageLocal === undefined) {
      delete process.env.REACT_APP_OPTIONSPAGE_LOCAL;
    } else {
      process.env.REACT_APP_OPTIONSPAGE_LOCAL = originalOptionsPageLocal;
    }
    delete globalThis.unsafeWindow;
  });

  test("starts translator manager for iframe with text", async () => {
    mockIsIframe = true;
    document.body.innerHTML = "<main>Hello iframe</main>";

    await run();

    expect(matchRule).toHaveBeenCalledTimes(1);
    expect(TranslatorManager).toHaveBeenCalledTimes(1);
    expect(mockTranslatorManagerStart).toHaveBeenCalledTimes(1);
    expect(runSubtitle).not.toHaveBeenCalled();
  });

  test("skips empty iframe before rule matching and manager startup", async () => {
    mockIsIframe = true;
    document.body.innerHTML = `
      <script>const text = "ignored";</script>
      <style>.ignored { color: red; }</style>
      <textarea>ignored</textarea>
    `;

    await run();

    expect(matchRule).not.toHaveBeenCalled();
    expect(TranslatorManager).not.toHaveBeenCalled();
    expect(mockTranslatorManagerStart).not.toHaveBeenCalled();
  });

  test("waits for DOMContentLoaded before skipping loading iframe", async () => {
    mockIsIframe = true;
    setReadyState("loading");

    const running = run();
    await Promise.resolve();

    document.body.innerHTML = "<p>Late iframe text</p>";
    setReadyState("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));

    await running;

    expect(matchRule).toHaveBeenCalledTimes(1);
    expect(TranslatorManager).toHaveBeenCalledTimes(1);
    expect(mockTranslatorManagerStart).toHaveBeenCalledTimes(1);
  });

  test("does not apply empty-text gate to top-level pages", async () => {
    mockIsIframe = false;

    await run();

    expect(matchRule).toHaveBeenCalledTimes(1);
    expect(TranslatorManager).toHaveBeenCalledTimes(1);
    expect(mockTranslatorManagerStart).toHaveBeenCalledTimes(1);
    expect(runSubtitle).toHaveBeenCalledTimes(1);
  });

  test("starts transbox-only manager for PDF documents", async () => {
    setContentType("application/pdf");

    await run();

    expect(matchRule).toHaveBeenCalledTimes(1);
    expect(TranslatorManager).toHaveBeenCalledTimes(1);
    expect(TranslatorManager.mock.calls[0][0].transboxOnly).toBe(true);
    expect(mockTranslatorManagerStart).toHaveBeenCalledTimes(1);
    expect(runSubtitle).not.toHaveBeenCalled();
  });

  test("skips non-PDF media documents before rule matching and manager startup", async () => {
    setContentType("image/png");

    await run();

    expect(matchRule).not.toHaveBeenCalled();
    expect(TranslatorManager).not.toHaveBeenCalled();
    expect(mockTranslatorManagerStart).not.toHaveBeenCalled();
    expect(runSubtitle).not.toHaveBeenCalled();
  });

  describe("iframe 沿用分頁目前的翻譯開關", () => {
    const managerRule = () => TranslatorManager.mock.calls[0][0].rule;

    beforeEach(() => {
      matchRule.mockResolvedValue({ transOpen: "false", highlightWords: "-" });
    });

    test("頂層已在翻譯時，新的章節 iframe 一啟動就翻譯", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      queryTopFrameState.mockResolvedValue({ transOpen: "true" });

      await run();

      expect(queryTopFrameState).toHaveBeenCalledTimes(1);
      expect(managerRule().transOpen).toBe("true");
      expect(managerRule().highlightWords).toBe("-");
    });

    test("頂層已關閉時，自動翻譯網站的 iframe 也跟著不翻", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      matchRule.mockResolvedValue({ transOpen: "true", highlightWords: "-" });
      queryTopFrameState.mockResolvedValue({ transOpen: "false" });

      await run();

      expect(managerRule().transOpen).toBe("false");
    });

    test("頂層是僅顯示譯文時，新的章節 iframe 也一啟動就只顯示譯文", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      queryTopFrameState.mockResolvedValue({
        transOpen: "true",
        transOnly: "true",
      });

      await run();

      expect(managerRule().transOpen).toBe("true");
      expect(managerRule().transOnly).toBe("true");
      expect(managerRule().highlightWords).toBe("-");
    });

    test("頂層是雙語對照時，iframe 自己設成僅顯示譯文也跟著改回雙語", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      matchRule.mockResolvedValue({
        transOpen: "false",
        transOnly: "true",
        highlightWords: "-",
      });
      queryTopFrameState.mockResolvedValue({
        transOpen: "true",
        transOnly: "false",
      });

      await run();

      expect(managerRule().transOpen).toBe("true");
      expect(managerRule().transOnly).toBe("false");
    });

    test("頂層沒在翻譯時，iframe 維持原文但先沿用僅顯示譯文", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      matchRule.mockResolvedValue({
        transOpen: "false",
        transOnly: "false",
        highlightWords: "-",
      });
      queryTopFrameState.mockResolvedValue({
        transOpen: "false",
        transOnly: "true",
      });

      await run();

      expect(managerRule().transOpen).toBe("false");
      expect(managerRule().transOnly).toBe("true");
    });

    test("油猴模式的 iframe 不會沿用頂層的僅顯示譯文", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      matchRule.mockResolvedValue({
        transOpen: "false",
        transOnly: "false",
        highlightWords: "-",
      });
      queryTopFrameState.mockResolvedValue({
        transOpen: "true",
        transOnly: "true",
      });
      globalThis.GM = { info: {} };

      try {
        await run(true);
      } finally {
        delete globalThis.GM;
      }

      expect(queryTopFrameState).not.toHaveBeenCalled();
      expect(managerRule().transOnly).toBe("false");
    });

    test("問不到頂層狀態時沿用 iframe 自己的規則", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      queryTopFrameState.mockResolvedValue(null);

      await run();

      expect(managerRule().transOpen).toBe("false");
    });

    test("頂層 frame 不詢問，照自己的規則", async () => {
      mockIsIframe = false;

      await run();

      expect(queryTopFrameState).not.toHaveBeenCalled();
      expect(managerRule().transOpen).toBe("false");
    });

    test("油猴模式沒有背景頁，iframe 不詢問", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      globalThis.GM = { info: {} };

      try {
        await run(true);
      } finally {
        delete globalThis.GM;
      }

      expect(queryTopFrameState).not.toHaveBeenCalled();
      expect(managerRule().transOpen).toBe("false");
    });
  });

  // 讀者在頂層改過的規則欄位（Popup 換了翻譯服務、樣式等）新章節也沿用；
  // 翻譯服務要這個 frame 讀到的設定裡有才沿用，否則翻譯器會退回預設的 Google 翻譯
  describe("iframe 沿用頂層改過的規則欄位", () => {
    const managerRule = () => TranslatorManager.mock.calls[0][0].rule;

    beforeEach(() => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      matchRule.mockResolvedValue({
        transOpen: "false",
        apiSlug: "OpenAI",
        textStyle: "none",
        highlightWords: "-",
      });
      getSettingWithDefault.mockResolvedValue({
        blacklist: "",
        tranboxSetting: { blacklist: "", transOpen: true },
        inputRule: { blacklist: "", transOpen: true },
        mouseHoverSetting: { blacklist: "", useMouseHover: true },
        logLevel: 1,
        transApis: [{ apiSlug: "OpenAI" }, { apiSlug: "DeepSeek" }],
      });
    });

    test("新的章節用頂層換過的翻譯服務與樣式", async () => {
      queryTopFrameState.mockResolvedValue({
        transOpen: "true",
        patch: { apiSlug: "DeepSeek", textStyle: "dash_box" },
      });

      await run();

      expect(managerRule()).toEqual(
        expect.objectContaining({
          transOpen: "true",
          apiSlug: "DeepSeek",
          textStyle: "dash_box",
        })
      );
    });

    test("這個 frame 的設定裡沒有的翻譯服務不沿用，樣式照樣沿用", async () => {
      queryTopFrameState.mockResolvedValue({
        transOpen: "true",
        patch: { apiSlug: "NotConfigured", textStyle: "dash_box" },
      });

      await run();

      expect(managerRule().apiSlug).toBe("OpenAI");
      expect(managerRule().textStyle).toBe("dash_box");
    });
  });

  // 子 frame 問頂層最多等 1 秒；背景程式剛被喚醒時答案常常晚到，晚到的答案也要套用
  describe("頂層狀態逾時之後才到", () => {
    const managerRule = () => TranslatorManager.mock.calls[0][0].rule;
    const lateHandler = () => queryTopFrameState.mock.calls[0][1]?.onLate;

    beforeEach(() => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      matchRule.mockResolvedValue({ transOpen: "false", highlightWords: "-" });
    });

    test("管理器建立前就到了：和準時收到一樣，直接寫進規則", async () => {
      queryTopFrameState.mockImplementation((_timeout, { onLate }) => {
        onLate({ transOpen: "true", transOnly: "true" });
        return Promise.resolve(null);
      });

      await run();

      expect(managerRule().transOpen).toBe("true");
      expect(managerRule().transOnly).toBe("true");
    });

    test("管理器啟動之後才到：交給管理器補上", async () => {
      const applyLateTopFrameState = jest.fn();
      TranslatorManager.mockImplementation(() => ({
        start: mockTranslatorManagerStart,
        applyLateTopFrameState,
      }));
      queryTopFrameState.mockResolvedValue(null);

      await run();
      expect(managerRule().transOpen).toBe("false");

      lateHandler()({ transOpen: "true" });
      expect(applyLateTopFrameState).toHaveBeenCalledWith({
        transOpen: "true",
      });
    });

    test("頂層 frame 不詢問，也就沒有晚到的答案", async () => {
      mockIsIframe = false;

      await run();

      expect(queryTopFrameState).not.toHaveBeenCalled();
    });
  });

  // 擴充功能剛好在啟動途中被更新或重新載入：重新整理分頁就好，不是要回報的錯誤
  describe("啟動時的錯誤", () => {
    let consoleError;

    beforeEach(() => {
      consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      consoleError.mockRestore();
    });

    const banner = () => document.getElementById("cocogo-message");

    test("擴充功能模式最先裝好失效錯誤的攔截，油猴模式不裝", async () => {
      await run();
      expect(installContextLostFilter).toHaveBeenCalledTimes(1);
      expect(installContextLostFilter.mock.invocationCallOrder[0]).toBeLessThan(
        getSettingWithDefault.mock.invocationCallOrder[0]
      );

      jest.clearAllMocks();
      globalThis.GM = { info: {} };
      try {
        await run(true);
      } finally {
        delete globalThis.GM;
      }
      expect(installContextLostFilter).not.toHaveBeenCalled();
    });

    test("執行環境失效造成的錯誤：不印 console.error，也不顯示紅色橫幅", async () => {
      const err = new Error("Extension context invalidated.");
      getSettingWithDefault.mockRejectedValue(err);
      isContextInvalidatedError.mockImplementation((error) => error === err);

      await run();

      expect(consoleError).not.toHaveBeenCalled();
      expect(banner()).toBeNull();
      expect(TranslatorManager).not.toHaveBeenCalled();
    });

    test("其他錯誤在頂層頁面照舊記錄並顯示橫幅", async () => {
      jest.useFakeTimers();
      getSettingWithDefault.mockRejectedValue(new Error("boom"));

      await run();

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(banner()).not.toBeNull();
      expect(banner().textContent).toContain("boom");
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    });

    // Kobo 的章節 iframe 多一個元素就可能多量一頁；每個 iframe 各畫一條也沒有意義
    test("子 frame 的錯誤只記錄，不在 iframe 裡畫橫幅", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 2</p>";
      matchRule.mockRejectedValue(new Error("boom"));

      await run();

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(banner()).toBeNull();
    });
  });

  describe("srcdoc / about:blank frame 用嵌入它的頁面網址比對規則與黑名單", () => {
    const PARENT = "https://readnow.kobo.com/book/0f1e2d3c";

    beforeEach(() => {
      resolveFrameHref.mockReturnValue(PARENT);
      getSettingWithDefault.mockResolvedValue({
        blacklist: "bank.example",
        tranboxSetting: { blacklist: "a.example", transOpen: true },
        inputRule: { blacklist: "b.example", transOpen: true },
        mouseHoverSetting: { blacklist: "c.example", useMouseHover: true },
        logLevel: 1,
      });
    });

    test("章節 iframe 以上層網址比對規則與四份黑名單", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Chapter 1</p>";

      await run();

      expect(resolveFrameHref).toHaveBeenCalledWith(window);
      expect(matchRule).toHaveBeenCalledWith(PARENT, expect.any(Object));
      expect(isInBlacklist.mock.calls).toEqual([
        [PARENT, "bank.example"],
        [PARENT, "a.example"],
        [PARENT, "b.example"],
        [PARENT, "c.example"],
      ]);
      expect(TranslatorManager).toHaveBeenCalledTimes(1);
    });

    test("上層網站在黑名單裡時，iframe 也不啟動", async () => {
      mockIsIframe = true;
      document.body.innerHTML = "<p>Account statement</p>";
      isInBlacklist.mockImplementation(
        (href, list) => href === PARENT && list === "bank.example"
      );

      await run();

      expect(matchRule).not.toHaveBeenCalled();
      expect(TranslatorManager).not.toHaveBeenCalled();
    });

    test("字幕仍用頁面自己的網址", async () => {
      mockIsIframe = false;

      await run();

      expect(matchRule).toHaveBeenCalledWith(PARENT, expect.any(Object));
      expect(runSubtitle).toHaveBeenCalledTimes(1);
      expect(runSubtitle.mock.calls[0][0].href).toBe(window.location.href);
    });

    test("油猴設定頁仍用頁面自己的網址判斷", async () => {
      const originalHref = window.location.href;
      window.history.pushState({}, "", "/options.html");
      process.env.REACT_APP_OPTIONSPAGE = window.location.href;
      globalThis.GM = { info: {} };

      try {
        await run(true);

        expect(injectInlineJs).toHaveBeenCalledTimes(1);
        expectNoNormalUserscriptStartup();
      } finally {
        window.history.pushState({}, "", originalHref);
        delete globalThis.GM;
      }
    });
  });

  test("擴充功能的內容腳本不補寫安裝預設（安裝事件已在 background 處理）", async () => {
    await run();

    expect(tryInitFirstRunRules).not.toHaveBeenCalled();
    expect(TranslatorManager).toHaveBeenCalledTimes(1);
  });

  test("油猴腳本先補寫第一次執行的預設規則，再遷移資料、比對規則", async () => {
    const calls = [];
    tryInitFirstRunRules.mockImplementation(async () => {
      calls.push("initFirstRun");
      return true;
    });
    runDataMigration.mockImplementation(async () => {
      calls.push("migrate");
    });
    matchRule.mockImplementation(async () => {
      calls.push("matchRule");
      return { transOpen: "true", highlightWords: "-" };
    });
    globalThis.GM = { info: {} };

    try {
      await run(true);

      expect(tryInitFirstRunRules).toHaveBeenCalledTimes(1);
      expect(calls).toEqual(["initFirstRun", "migrate", "matchRule"]);
    } finally {
      delete globalThis.GM;
    }
  });

  test("creates legacy userscript GM shim before data migration", async () => {
    const originalGM = globalThis.GM;
    const originalGMGetValue = globalThis.GM_getValue;
    const originalGMXmlhttpRequest = globalThis.GM_xmlhttpRequest;
    const legacyGetValue = jest.fn();
    const legacyXmlhttpRequest = jest.fn();
    let gmDuringMigration;

    delete globalThis.GM;
    globalThis.GM_getValue = legacyGetValue;
    globalThis.GM_xmlhttpRequest = legacyXmlhttpRequest;
    runDataMigration.mockImplementation(async () => {
      gmDuringMigration = globalThis.GM;
    });

    try {
      await run(true);

      expect(runDataMigration).toHaveBeenCalledTimes(1);
      expect(gmDuringMigration).toBeDefined();
      expect(gmDuringMigration.getValue).toBe(legacyGetValue);
      expect(gmDuringMigration.xmlHttpRequest).toBe(legacyXmlhttpRequest);
    } finally {
      if (originalGM === undefined) {
        delete globalThis.GM;
      } else {
        globalThis.GM = originalGM;
      }
      if (originalGMGetValue === undefined) {
        delete globalThis.GM_getValue;
      } else {
        globalThis.GM_getValue = originalGMGetValue;
      }
      if (originalGMXmlhttpRequest === undefined) {
        delete globalThis.GM_xmlhttpRequest;
      } else {
        globalThis.GM_xmlhttpRequest = originalGMXmlhttpRequest;
      }
    }
  });

  test("fills missing fields on existing userscript GM object", async () => {
    const originalGM = globalThis.GM;
    const originalGMXmlhttpRequest = globalThis.GM_xmlhttpRequest;
    const existingSetValue = jest.fn();
    const legacyXmlhttpRequest = jest.fn();
    let gmDuringMigration;

    globalThis.GM = { setValue: existingSetValue };
    globalThis.GM_xmlhttpRequest = legacyXmlhttpRequest;
    runDataMigration.mockImplementation(async () => {
      gmDuringMigration = globalThis.GM;
    });

    try {
      await run(true);

      expect(runDataMigration).toHaveBeenCalledTimes(1);
      expect(gmDuringMigration.setValue).toBe(existingSetValue);
      expect(gmDuringMigration.xmlHttpRequest).toBe(legacyXmlhttpRequest);
    } finally {
      if (originalGM === undefined) {
        delete globalThis.GM;
      } else {
        globalThis.GM = originalGM;
      }
      if (originalGMXmlhttpRequest === undefined) {
        delete globalThis.GM_xmlhttpRequest;
      } else {
        globalThis.GM_xmlhttpRequest = originalGMXmlhttpRequest;
      }
    }
  });

  test("does not replace existing GM xmlHttpRequest", async () => {
    const originalGM = globalThis.GM;
    const originalGMXmlhttpRequest = globalThis.GM_xmlhttpRequest;
    const existingXmlhttpRequest = jest.fn();
    const legacyXmlhttpRequest = jest.fn();
    let gmDuringMigration;

    globalThis.GM = { xmlHttpRequest: existingXmlhttpRequest };
    globalThis.GM_xmlhttpRequest = legacyXmlhttpRequest;
    runDataMigration.mockImplementation(async () => {
      gmDuringMigration = globalThis.GM;
    });

    try {
      await run(true);

      expect(runDataMigration).toHaveBeenCalledTimes(1);
      expect(gmDuringMigration.xmlHttpRequest).toBe(existingXmlhttpRequest);
    } finally {
      if (originalGM === undefined) {
        delete globalThis.GM;
      } else {
        globalThis.GM = originalGM;
      }
      if (originalGMXmlhttpRequest === undefined) {
        delete globalThis.GM_xmlhttpRequest;
      } else {
        globalThis.GM_xmlhttpRequest = originalGMXmlhttpRequest;
      }
    }
  });

  test("falls back when unsafeWindow grant exists but unsafeWindow is unavailable", async () => {
    const originalHref = window.location.href;
    window.history.pushState({}, "", "/options.html");
    process.env.REACT_APP_OPTIONSPAGE = window.location.href;
    globalThis.GM = {
      info: {
        script: {
          grant: ["unsafeWindow"],
        },
      },
    };

    try {
      await run(true);

      expect(injectInlineJs).toHaveBeenCalledTimes(1);
      expect(injectInlineJs.mock.calls[0][1]).toBe("cocogo-options-injector");
      expectNoNormalUserscriptStartup();
    } finally {
      window.history.pushState({}, "", originalHref);
      delete globalThis.GM;
    }
  });

  test("mounts GM directly when unsafeWindow is available", async () => {
    const originalHref = window.location.href;
    const gm = {
      info: {
        script: {
          grant: ["unsafeWindow"],
        },
      },
    };
    window.history.pushState({}, "", "/options.html");
    process.env.REACT_APP_OPTIONSPAGE = window.location.href;
    globalThis.GM = gm;
    globalThis.unsafeWindow = {};

    try {
      await run(true);

      expect(globalThis.unsafeWindow.GM).toBe(gm);
      expect(globalThis.unsafeWindow.APP_INFO).toEqual({
        name: process.env.REACT_APP_NAME,
        version: process.env.REACT_APP_VERSION,
      });
      expect(injectInlineJs).not.toHaveBeenCalled();
      expectNoNormalUserscriptStartup();
    } finally {
      window.history.pushState({}, "", originalHref);
      delete globalThis.GM;
    }
  });

  test("falls back when GM grant metadata is missing", async () => {
    const originalHref = window.location.href;
    window.history.pushState({}, "", "/options.html");
    process.env.REACT_APP_OPTIONSPAGE = window.location.href;
    globalThis.GM = { info: {} };

    try {
      await run(true);

      expect(injectInlineJs).toHaveBeenCalledTimes(1);
      expect(injectInlineJs.mock.calls[0][1]).toBe("cocogo-options-injector");
      expectNoNormalUserscriptStartup();
    } finally {
      window.history.pushState({}, "", originalHref);
      delete globalThis.GM;
    }
  });

  test("uses setting page proxy for dev userscript options page", async () => {
    const originalHref = window.location.href;
    window.history.pushState({}, "", "/options");
    process.env.REACT_APP_OPTIONSPAGE_DEV = window.location.href;
    globalThis.GM = { info: {} };

    try {
      await run(true);

      expect(injectInlineJs).toHaveBeenCalledTimes(1);
      expect(injectInlineJs.mock.calls[0][1]).toBe("cocogo-options-injector");
      expectNoNormalUserscriptStartup();
    } finally {
      window.history.pushState({}, "", originalHref);
      delete globalThis.GM;
    }
  });

  test("uses setting page proxy for local userscript options page", async () => {
    const originalHref = window.location.href;
    window.history.pushState({}, "", "/options.html");
    process.env.REACT_APP_OPTIONSPAGE_LOCAL = window.location.href;
    globalThis.GM = { info: {} };

    try {
      await run(true);

      expect(injectInlineJs).toHaveBeenCalledTimes(1);
      expect(injectInlineJs.mock.calls[0][1]).toBe("cocogo-options-injector");
      expectNoNormalUserscriptStartup();
    } finally {
      window.history.pushState({}, "", originalHref);
      delete globalThis.GM;
    }
  });
});
