import {
  checkRules,
  matchRule,
  saveRule,
  SAVE_RULE_DISABLED_ERROR,
  getSiteRuleState,
  pickSiteRuleValues,
  SITE_RULE_KEYS,
} from "./rules";
import {
  getDisabledSubRules,
  getRulesWithDefault,
  setRules,
  getSettingWithDefault,
} from "./storage";
import { COCOGO_ONLY_RULES, DEFAULT_RULE, GLOBLA_RULE } from "../config";
import { loadOrFetchSubRules } from "./subRules";
import { trySyncRules } from "./sync";
import { trySyncRulesPolyfill } from "./syncPolyfill";
import { kissLog } from "./log";

jest.mock("./storage", () => ({
  getRulesWithDefault: jest.fn(),
  setRules: jest.fn(),
  getDisabledSubRules: jest.fn(),
  getSettingWithDefault: jest.fn(),
}));

jest.mock("./subRules", () => ({
  loadOrFetchSubRules: jest.fn(),
}));

jest.mock("./sync", () => ({
  trySyncRules: jest.fn(),
}));

jest.mock("./syncPolyfill", () => ({
  trySyncRulesPolyfill: jest.fn(),
}));

jest.mock("./log", () => ({
  kissLog: jest.fn(),
  LogLevel: {
    INFO: { value: 3 },
  },
}));

describe("rules enabled state", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getDisabledSubRules.mockResolvedValue([]);
    loadOrFetchSubRules.mockResolvedValue([]);
  });

  test("matches legacy personal rules without enabled field", async () => {
    getRulesWithDefault.mockResolvedValue([
      {
        pattern: "example.com",
        selector: "article",
      },
      {
        pattern: "*",
        selector: "p",
        transOpen: "false",
      },
    ]);

    const rule = await matchRule("https://example.com/post", {
      injectRules: false,
      subrulesList: [],
    });

    expect(rule.pattern).toBe("example.com");
    expect(rule.selector).toBe("article");
  });

  test("skips disabled personal rules and falls back to subscription rules", async () => {
    getRulesWithDefault.mockResolvedValue([
      {
        pattern: "example.com",
        enabled: false,
        selector: "article",
      },
      {
        pattern: "*",
        selector: "p",
        transOpen: "false",
      },
    ]);
    loadOrFetchSubRules.mockResolvedValue([
      {
        pattern: "example.com",
        selector: ".sub-rule",
      },
    ]);

    const rule = await matchRule("https://example.com/post", {
      injectRules: true,
      subrulesList: [
        { url: "https://rules.example/main.json", selected: true },
      ],
    });

    expect(rule.pattern).toBe("example.com");
    expect(rule.selector).toBe(".sub-rule");
  });

  test("skips disabled personal rules and falls back to global rules", async () => {
    getRulesWithDefault.mockResolvedValue([
      {
        pattern: "example.com",
        enabled: false,
        selector: "article",
      },
      {
        pattern: "*",
        selector: "p",
        transOpen: "false",
      },
    ]);

    const rule = await matchRule("https://example.com/post", {
      injectRules: false,
      subrulesList: [],
    });

    expect(rule.pattern).toBe("*");
    expect(rule.selector).toBe("p");
  });

  test("normalizes enabled field when checking imported rules", () => {
    const rules = checkRules([
      {
        pattern: "disabled.example",
        enabled: false,
      },
      {
        pattern: "invalid.example",
        enabled: "false",
      },
      {
        pattern: "legacy.example",
      },
    ]);

    expect(rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pattern: "disabled.example",
          enabled: false,
        }),
        expect.objectContaining({
          pattern: "invalid.example",
          enabled: true,
        }),
        expect.objectContaining({
          pattern: "legacy.example",
          enabled: true,
        }),
      ])
    );
  });
});

// 只寫網域的樣式只比對網址的主機名稱：網域出現在別的網站的路徑或查詢字串裡時不套用
// （以前搜尋結果頁 ?q=readnow.kobo.com 也會套用 Kobo 的規則、自動把那一頁送去翻譯）
describe("which part of the address a pattern is matched against", () => {
  const PERSONAL = { pattern: "readnow.kobo.com", selector: ".kobo-only" };

  beforeEach(() => {
    jest.clearAllMocks();
    getDisabledSubRules.mockResolvedValue([]);
    loadOrFetchSubRules.mockResolvedValue([]);
  });

  const matched = async (href, rules = [PERSONAL]) => {
    getRulesWithDefault.mockResolvedValue(rules);
    const rule = await matchRule(href, {
      injectRules: false,
      subrulesList: [],
    });
    return rule.pattern;
  };

  test.each([
    "https://www.google.com/search?q=readnow.kobo.com",
    "https://evil.example/readnow.kobo.com",
    "https://evil.example/page#readnow.kobo.com",
    "https://evil.example/?ref=https://readnow.kobo.com/",
  ])("a site-only pattern does not apply to %s", async (href) => {
    await expect(matched(href)).resolves.toBe(GLOBLA_RULE.pattern);
  });

  test.each([
    ["https://readnow.kobo.com/mobilehost/index.html", "readnow.kobo.com"],
    ["https://readnow.kobo.com/", "kobo.com"],
    ["https://en.wikipedia.org/wiki/Kobo", "*.wikipedia.org"],
    ["http://localhost:3000/book.html", "localhost:*"],
    ["http://localhost:3000/book.html", "localhost:3000"],
  ])("%s still matches %s", async (href, pattern) => {
    await expect(matched(href, [{ pattern }])).resolves.toBe(pattern);
  });

  test("a pattern with a path is still matched against the whole address", async () => {
    const pattern = "www.youtube.com/live_chat";
    await expect(
      matched("https://www.youtube.com/live_chat?v=1", [{ pattern }])
    ).resolves.toBe(pattern);
    await expect(
      matched("https://www.youtube.com/watch?v=1", [{ pattern }])
    ).resolves.toBe(GLOBLA_RULE.pattern);
  });

  test("addresses that are not http(s) are matched as a whole, as before", async () => {
    await expect(
      matched("file:///books/book.txt", [{ pattern: "*.txt" }])
    ).resolves.toBe("*.txt");
  });

  // 「一律翻譯這個網站」提供的選項（見 libs/url.js getDomainOptions）都只比對主機名稱
  test.each([
    ["https://a.b.c.example.com/", "*.*.c.example.com"],
    ["https://a.b.c.example.com/", "*.b.c.example.com"],
    ["http://192.168.1.1:8080/book.html", "192.168.1.1:8080"],
    ["http://192.168.1.1:8080/book.html", "192.168.1.1:*"],
    ["http://[::1]:8080/book.html", "[::1]:8080"],
    ["http://[::1]:8080/book.html", "[::1]:*"],
  ])("%s matches the site option %s", async (href, pattern) => {
    await expect(matched(href, [{ pattern }])).resolves.toBe(pattern);
  });

  test.each([
    ["https://www.google.com/search?q=a.b.c.example.com", "*.*.c.example.com"],
    ["https://evil.example/?u=http://192.168.1.1:8080/", "192.168.1.1:8080"],
    ["https://evil.example/?u=http://[::1]:8080/", "[::1]:8080"],
  ])("%s does not match the site option %s", async (href, pattern) => {
    await expect(matched(href, [{ pattern }])).resolves.toBe(
      GLOBLA_RULE.pattern
    );
  });

  // 2.2.2 以前寫的規則：沒有斜線，但用 * 跨到路徑或查詢字串，升級後要照舊比對整串網址
  test.each([
    ["https://github.com/foo/bar/issues/1", "github.com*issues"],
    ["https://example.com/?lang=en", "example.com*lang"],
    ["https://example.com/docs/manual.pdf", "*.pdf"],
    ["https://example.com/page.html", "*.html"],
    ["https://shop.example.com/cart", "*example*cart"],
  ])(
    "an older pattern that reaches into the path still matches %s (%s)",
    async (href, pattern) => {
      await expect(matched(href, [{ pattern }])).resolves.toBe(pattern);
    }
  );

  // 沒有點也沒有連接埠的單字分不出是網域還是路徑裡的字：照 2.2.2 比對整串網址，舊規則升級後照常套用
  test.each([
    ["https://www.youtube.com/watch?v=abc", "watch"],
    ["https://github.com/foo/bar/issues/1", "issues"],
    ["https://example.com/epub/reader?id=1", "epub"],
    ["https://example.com/?format=pdf", "pdf"],
    ["http://nas/photos", "nas"],
  ])(
    "a single word without a dot still matches %s (%s), as in 2.2.2",
    async (href, pattern) => {
      await expect(matched(href, [{ pattern }])).resolves.toBe(pattern);
    }
  );

  // localhost 和帶連接埠的內網主機名一定是主機：仍只比對網域
  test.each([
    ["http://localhost/book.html", "localhost"],
    ["http://localhost:3000/book.html", "localhost"],
    ["http://nas:8080/book.html", "nas:8080"],
    ["http://nas:8080/book.html", "nas:*"],
  ])("%s matches the site option %s", async (href, pattern) => {
    await expect(matched(href, [{ pattern }])).resolves.toBe(pattern);
  });

  test.each([
    ["https://evil.example/?u=http://localhost:3000/", "localhost"],
    ["https://evil.example/?u=http://localhost:3000/", "localhost:*"],
    ["https://evil.example/?u=http://localhost:3000/", "localhost:3000"],
    ["https://evil.example/?u=http://nas:8080/", "nas:8080"],
    ["https://evil.example/?u=http://nas:8080/", "nas:*"],
  ])("%s does not match the site option %s", async (href, pattern) => {
    await expect(matched(href, [{ pattern }])).resolves.toBe(
      GLOBLA_RULE.pattern
    );
  });

  test("one site-only piece of a pattern list is enough", async () => {
    const pattern = "twitter.com, https://x.com";
    await expect(matched("https://x.com/home", [{ pattern }])).resolves.toBe(
      pattern
    );
    await expect(
      matched("https://twitter.com/home", [{ pattern }])
    ).resolves.toBe(pattern);
    await expect(
      matched("https://www.google.com/search?q=twitter.com", [{ pattern }])
    ).resolves.toBe(GLOBLA_RULE.pattern);
  });
});

describe("remote rule sanitisation", () => {
  const SUBS = [{ url: "https://rules.example/main.json", selected: true }];
  const scripted = {
    injectJs: "alert(document.cookie)",
    transStartHook: "() => {}",
    transEndHook: "() => {}",
    injectCss: "p { line-height: 1.8; }",
  };

  beforeEach(() => {
    jest.clearAllMocks();
    getDisabledSubRules.mockResolvedValue([]);
  });

  test("strips executable fields from subscription rules but keeps their CSS", async () => {
    getRulesWithDefault.mockResolvedValue([{ pattern: "*", selector: "p" }]);
    loadOrFetchSubRules.mockResolvedValue([
      { pattern: "example.com", selector: ".sub-rule", ...scripted },
    ]);

    const rule = await matchRule("https://example.com/post", {
      injectRules: true,
      subrulesList: SUBS,
    });

    expect(rule.selector).toBe(".sub-rule");
    expect(rule.injectJs).toBe("");
    expect(rule.transStartHook).toBe("");
    expect(rule.transEndHook).toBe("");
    expect(rule.injectCss).toBe(scripted.injectCss);
  });

  test("keeps scripts the user wrote in their own personal rules", async () => {
    getRulesWithDefault.mockResolvedValue([
      { pattern: "example.com", selector: "article", ...scripted },
      { pattern: "*", selector: "p" },
    ]);
    loadOrFetchSubRules.mockResolvedValue([]);

    const rule = await matchRule("https://example.com/post", {
      injectRules: true,
      subrulesList: SUBS,
    });

    expect(rule.injectJs).toBe(scripted.injectJs);
    expect(rule.transStartHook).toBe(scripted.transStartHook);
  });

  // 🔒 訂閱規則的 CSS 會注入使用者造訪的網頁：可以排版，不能載入或外送任何資源
  test("subscription CSS keeps its declarations but cannot load external resources", async () => {
    getRulesWithDefault.mockResolvedValue([{ pattern: "*", selector: "p" }]);
    loadOrFetchSubRules.mockResolvedValue([
      {
        pattern: "example.com",
        injectCss: [
          '@import "https://evil.example/a.css";',
          ".title { -webkit-line-clamp: unset; max-height: none; }",
          'input[value^="a"] { background: url(https://evil.example/?v=a); }',
        ].join("\n"),
        selectStyle:
          "line-height: 1.8; background: url(https://evil.example/b);",
        textExtStyle: "color: red;",
      },
    ]);

    const rule = await matchRule("https://example.com/post", {
      injectRules: true,
      subrulesList: SUBS,
    });

    expect(rule.injectCss).toBe(
      [
        "",
        ".title { -webkit-line-clamp: unset; max-height: none; }",
        'input[value^="a"] { background: none; }',
      ].join("\n")
    );
    expect(rule.selectStyle).toBe("line-height: 1.8; background: none;");
    expect(rule.textExtStyle).toBe("color: red;");
  });

  test("CSS in the user's own personal rules is not changed", async () => {
    const css = ".hero { background: url(https://cdn.example/bg.png); }";
    getRulesWithDefault.mockResolvedValue([
      { pattern: "example.com", injectCss: css },
      { pattern: "*", selector: "p" },
    ]);
    loadOrFetchSubRules.mockResolvedValue([]);

    const rule = await matchRule("https://example.com/post", {
      injectRules: true,
      subrulesList: SUBS,
    });

    expect(rule.injectCss).toBe(css);
  });

  test("a personal rule cannot be overridden by scripts from a subscription", async () => {
    getRulesWithDefault.mockResolvedValue([{ pattern: "*", selector: "p" }]);
    loadOrFetchSubRules.mockResolvedValue([
      { pattern: "example.com", transStartHook: "() => ({ text: 'pwned' })" },
    ]);

    const rule = await matchRule("https://example.com/post", {
      injectRules: true,
      subrulesList: SUBS,
    });

    expect(rule.transStartHook).toBe("");
  });
});

// 每個頁面（每個 frame）啟動都要比對規則：三個讀取同時開始，結果、優先順序與錯誤處理照舊
describe("matchRule reads personal rules, subscription rules and the disabled list together", () => {
  const HREF = "https://example.com/post";
  const SUB_URL = "https://rules.example/main.json";
  const SUBS = [{ url: SUB_URL, selected: true }];
  const PERSONAL = [
    { pattern: "example.com", selector: "article" },
    { pattern: "*", selector: "p", toLang: "ja" },
  ];
  const SUB_RULES = [
    { pattern: "example.com", selector: ".sub", transOnly: "true" },
  ];

  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    getRulesWithDefault.mockResolvedValue(PERSONAL);
    loadOrFetchSubRules.mockResolvedValue(SUB_RULES);
    getDisabledSubRules.mockResolvedValue([]);
  });

  test("starts all three reads before any of them finishes; precedence is unchanged", async () => {
    const personal = deferred();
    const sub = deferred();
    const disabled = deferred();
    getRulesWithDefault.mockReturnValue(personal.promise);
    loadOrFetchSubRules.mockReturnValue(sub.promise);
    getDisabledSubRules.mockReturnValue(disabled.promise);

    const pending = matchRule(HREF, { injectRules: true, subrulesList: SUBS });

    expect(getRulesWithDefault).toHaveBeenCalledTimes(1);
    expect(loadOrFetchSubRules).toHaveBeenCalledWith(SUB_URL);
    expect(getDisabledSubRules).toHaveBeenCalledWith(SUB_URL);

    // 倒過來的順序回來，結果仍是個人規則 > 訂閱規則 > 全域規則
    disabled.resolve([]);
    sub.resolve(SUB_RULES);
    personal.resolve(PERSONAL);
    const rule = await pending;

    expect(rule.pattern).toBe("example.com");
    expect(rule.selector).toBe("article");
    expect(rule.transOnly).toBe("true");
    expect(rule.toLang).toBe("ja");
  });

  test("a subscription rule on the disabled list is still ignored", async () => {
    getDisabledSubRules.mockResolvedValue(["example.com"]);

    const rule = await matchRule(HREF, {
      injectRules: true,
      subrulesList: SUBS,
    });

    expect(rule.selector).toBe("article");
    expect(rule.transOnly).not.toBe("true");
  });

  test("a failed subscription read is logged once and falls back; a failed disabled list is then not logged", async () => {
    const err = new Error("subscription unavailable");
    loadOrFetchSubRules.mockRejectedValue(err);
    getDisabledSubRules.mockRejectedValue(new Error("disabled list broken"));
    getRulesWithDefault.mockResolvedValue([{ pattern: "*", selector: "p" }]);

    const rule = await matchRule(HREF, {
      injectRules: true,
      subrulesList: SUBS,
    });

    expect(rule.pattern).toBe("*");
    expect(rule.selector).toBe("p");
    expect(kissLog).toHaveBeenCalledTimes(1);
    expect(kissLog).toHaveBeenCalledWith("load injectRules", err);
  });

  test("a failed disabled list is logged and the matched subscription rule is kept", async () => {
    const err = new Error("disabled list broken");
    getDisabledSubRules.mockRejectedValue(err);
    getRulesWithDefault.mockResolvedValue([{ pattern: "*", selector: "p" }]);

    const rule = await matchRule(HREF, {
      injectRules: true,
      subrulesList: SUBS,
    });

    expect(rule.selector).toBe(".sub");
    expect(kissLog).toHaveBeenCalledTimes(1);
    expect(kissLog).toHaveBeenCalledWith("getDisabledSubRules", err);
  });

  test("a broken subscription list is logged and reads nothing remote", async () => {
    const rule = await matchRule(HREF, {
      injectRules: true,
      subrulesList: undefined,
    });

    expect(rule.selector).toBe("article");
    expect(loadOrFetchSubRules).not.toHaveBeenCalled();
    expect(getDisabledSubRules).not.toHaveBeenCalled();
    expect(kissLog).toHaveBeenCalledTimes(1);
    expect(kissLog.mock.calls[0][0]).toBe("load injectRules");
  });

  test("subscriptions are not read at all when they are turned off", async () => {
    const rule = await matchRule(HREF, {
      injectRules: false,
      subrulesList: SUBS,
    });

    expect(rule.selector).toBe("article");
    expect(loadOrFetchSubRules).not.toHaveBeenCalled();
    expect(getDisabledSubRules).not.toHaveBeenCalled();
  });

  test("a failed personal rules read still rejects, without logging the subscription", async () => {
    const err = new Error("storage unavailable");
    getRulesWithDefault.mockRejectedValue(err);
    loadOrFetchSubRules.mockRejectedValue(
      new Error("subscription unavailable")
    );

    await expect(
      matchRule(HREF, { injectRules: true, subrulesList: SUBS })
    ).rejects.toBe(err);
    expect(kissLog).not.toHaveBeenCalled();
  });
});

describe("saveRule cloud sync", () => {
  // 存規則改成「頁面網址 + 網域 + 要存的欄位」（見下方 saveRule from the Popup）
  const SAVE = {
    href: "https://example.com/a",
    pattern: "example.com",
    values: { transOpen: "true" },
  };

  beforeEach(() => {
    getRulesWithDefault.mockResolvedValue([{ pattern: "*", selector: "p" }]);
    setRules.mockResolvedValue(undefined);
    getSettingWithDefault.mockResolvedValue({
      injectRules: false,
      subrulesList: [],
    });
  });

  // rules.js 會被打包進 content.js，不能直接呼叫 sync.js（會連同 webdav 一起打包），
  // 預設改走 syncPolyfill：擴充功能前台請背景頁代為同步，油猴則在本地同步
  test("syncs through the cross-context entry after saving", async () => {
    await saveRule(SAVE);

    expect(setRules).toHaveBeenCalledTimes(1);
    expect(trySyncRulesPolyfill).toHaveBeenCalledTimes(1);
    expect(trySyncRules).not.toHaveBeenCalled();
  });

  test("the background passes its own sync function", async () => {
    const syncRules = jest.fn();

    await saveRule(SAVE, syncRules);

    expect(syncRules).toHaveBeenCalledTimes(1);
    expect(trySyncRulesPolyfill).not.toHaveBeenCalled();
  });

  test("syncs only after the rules are stored", async () => {
    const order = [];
    setRules.mockImplementation(async () => {
      order.push("setRules");
    });
    const syncRules = jest.fn(() => order.push("sync"));

    await saveRule(SAVE, syncRules);

    expect(order).toEqual(["setRules", "sync"]);
  });
});

// Popup／網頁面板的「儲存本站規則」與「一律翻譯這個網站」都走 saveRule：
// 只存面板改得到的欄位、跟「沒有個人規則時會沿用的值」比、寫進這個網址實際套用的那條個人規則
describe("saveRule from the Popup", () => {
  const SUB_URL = "https://rules.example/sub.json";
  const SETTING = {
    injectRules: true,
    subrulesList: [{ url: SUB_URL, selected: true }],
  };
  const READER = "https://readnow.kobo.com/book/123";
  const STORE = "https://www.kobo.com/tw/zh/ebook/some-book";
  const NEWS = "https://news.example.com/a";
  // 內建的 Kobo 規則（ignoreSelector 用 + 追加），外加一條像 ON 訂閱源那樣把自動翻譯打開的規則
  const ON_RULE = { pattern: "news.example.com", transOpen: "true" };
  const SUB_RULES = [...COCOGO_ONLY_RULES, ON_RULE];
  const GLOBAL = Object.freeze({ ...GLOBLA_RULE });

  let stored;

  beforeEach(() => {
    jest.clearAllMocks();
    stored = [GLOBAL];
    getRulesWithDefault.mockImplementation(async () => stored);
    setRules.mockImplementation(async (rules) => {
      stored = rules;
    });
    getSettingWithDefault.mockResolvedValue(SETTING);
    loadOrFetchSubRules.mockResolvedValue(SUB_RULES);
    getDisabledSubRules.mockResolvedValue([]);
  });

  const personal = (rule) => Object.freeze({ ...DEFAULT_RULE, ...rule });

  test("stores only what the panel can change, so later fixes to the built-in Kobo rule still apply", async () => {
    // 面板手上是分頁裡合併後的整份規則，還帶著分頁當下的 isPlainText
    const merged = await matchRule(READER, SETTING);
    expect(merged.ignoreSelector).toContain("#root");

    await saveRule({
      href: READER,
      pattern: "readnow.kobo.com",
      values: { ...merged, transOnly: "true", isPlainText: true },
    });

    const [saved] = stored;
    expect(saved.pattern).toBe("readnow.kobo.com");
    // 選擇器、樣式都留給全域與內建規則，不凍結成個人規則
    [
      "selector",
      "keepSelector",
      "blockSelector",
      "rootsSelector",
      "ignoreSelector",
      "selectStyle",
      "terms",
    ].forEach((key) => expect(saved[key]).toBe(""));
    expect(saved.injectCss).toBeUndefined();
    expect(saved.isPlainText).toBeUndefined();
    // 改了的那一項才存，其他跟沿用值一樣的存成 *
    expect(saved.transOnly).toBe("true");
    ["apiSlug", "fromLang", "toLang", "textStyle", "transOpen"].forEach((key) =>
      expect(saved[key]).toBe("*")
    );
    // 每個 DEFAULT_RULE 欄位都在，設定頁的規則編輯器看到的形狀不變
    expect(Object.keys(saved)).toEqual(
      expect.arrayContaining(Object.keys(DEFAULT_RULE))
    );

    // 之後內建規則加了新的忽略項目：存過規則的網站也會套到
    loadOrFetchSubRules.mockResolvedValue([
      {
        ...COCOGO_ONLY_RULES[0],
        ignoreSelector: `${COCOGO_ONLY_RULES[0].ignoreSelector}, +.new-overlay`,
      },
      ...COCOGO_ONLY_RULES.slice(1),
    ]);
    const after = await matchRule(READER, SETTING);
    expect(after.ignoreSelector).toContain(".new-overlay");
    expect(after.ignoreSelector).toContain("#root");
    expect(after.transOnly).toBe("true");
  });

  test("a value that differs only from the subscription rule is kept, not turned into *", async () => {
    // *.kobo.com 的內建規則把自動掃描關掉；使用者打開（剛好等於全域值）後存檔
    expect((await matchRule(STORE, SETTING)).autoScan).toBe("false");

    await saveRule({
      href: STORE,
      pattern: "www.kobo.com",
      values: { autoScan: "true" },
    });

    expect(stored[0].autoScan).toBe("true");
    expect((await matchRule(STORE, SETTING)).autoScan).toBe("true");
  });

  test("turning translation off is kept on a site the subscription translates automatically", async () => {
    await saveRule({
      href: NEWS,
      pattern: "news.example.com",
      values: { transOpen: "false" },
    });

    expect(stored[0].transOpen).toBe("false");
    expect((await matchRule(NEWS, SETTING)).transOpen).toBe("false");
  });

  test("values equal to what the site inherits are stored as *", async () => {
    const merged = await matchRule(NEWS, SETTING);

    await saveRule({ href: NEWS, pattern: "news.example.com", values: merged });

    SITE_RULE_KEYS.forEach((key) => expect(stored[0][key]).toBe("*"));
  });

  test("saving a subdomain leaves a broader personal rule alone and keeps its other settings", async () => {
    const broad = personal({
      pattern: "kobo.com",
      terms: "Kobo=樂天",
      apiSlug: "deepl",
    });
    stored = [broad, GLOBAL];

    const result = await saveRule({
      href: READER,
      pattern: "readnow.kobo.com",
      values: { toLang: "ja" },
    });

    expect(result).toEqual({ pattern: "readnow.kobo.com", removed: false });
    expect(stored).toHaveLength(3);
    expect(stored[0]).toMatchObject({
      pattern: "readnow.kobo.com",
      terms: "Kobo=樂天",
      apiSlug: "deepl",
      toLang: "ja",
    });
    // 原本那條一個字都沒改
    expect(stored[1]).toBe(broad);
    expect((await matchRule(READER, SETTING)).terms).toBe("Kobo=樂天");
  });

  test("an existing rule with exactly this pattern is updated where it is", async () => {
    const other = personal({ pattern: "example.org" });
    const exact = personal({
      pattern: "readnow.kobo.com",
      terms: "a=b",
      toLang: "ja",
      transOnly: "true",
    });
    stored = [other, exact, GLOBAL];

    await saveRule({
      href: READER,
      pattern: "readnow.kobo.com",
      values: { toLang: "ko" },
    });

    expect(stored).toHaveLength(3);
    expect(stored[0]).toBe(other);
    expect(stored[1]).toEqual({ ...exact, toLang: "ko" });
  });

  test("a same-pattern rule hidden behind a broader one keeps its own content and moves to the front", async () => {
    const broad = personal({ pattern: "kobo.com", terms: "Kobo=樂天" });
    const hidden = personal({
      pattern: "readnow.kobo.com",
      terms: "old",
      selector: "p.mine",
    });
    stored = [broad, hidden, GLOBAL];

    await saveRule({
      href: READER,
      pattern: "readnow.kobo.com",
      values: { toLang: "ja" },
    });

    // 網域不能重複；改的是使用者自己那條，搬到前面才真的生效
    expect(stored.map((rule) => rule.pattern)).toEqual([
      "readnow.kobo.com",
      "kobo.com",
      "*",
    ]);
    expect(stored[0]).toEqual({ ...hidden, toLang: "ja" });
    expect(stored[1]).toBe(broad);
    expect((await matchRule(READER, SETTING)).toLang).toBe("ja");
  });

  describe("a same-pattern rule the user disabled", () => {
    const disabled = personal({
      pattern: "readnow.kobo.com",
      enabled: false,
      selector: "p.frozen",
      terms: "mine",
    });

    test.each([
      // 第三欄：前面有沒有一條比較寬、正在套用的個人規則（每一列都要給齊，test.each 才不會把它當成 done）
      ["儲存本站規則", { values: { toLang: "ja" } }, false],
      ["儲存本站規則 under a broader rule", { values: { toLang: "ja" } }, true],
      [
        "the switch turned on",
        { values: { transOpen: "true" }, inPlace: true },
        false,
      ],
    ])(
      "%s: refuses instead of re-enabling or dropping it",
      async (_, extra, withBroad) => {
        const broad = personal({ pattern: "kobo.com", terms: "Kobo=樂天" });
        stored = withBroad ? [broad, disabled, GLOBAL] : [disabled, GLOBAL];
        const before = stored;
        const syncRules = jest.fn();

        await expect(
          saveRule(
            { href: READER, pattern: "readnow.kobo.com", ...extra },
            syncRules
          )
        ).rejects.toThrow(SAVE_RULE_DISABLED_ERROR);

        expect(setRules).not.toHaveBeenCalled();
        expect(syncRules).not.toHaveBeenCalled();
        expect(stored).toBe(before);
        expect((await matchRule(READER, SETTING)).selector).not.toContain(
          "p.frozen"
        );
      }
    );

    test("the switch on a broader rule that applies still edits that rule only", async () => {
      const broad = personal({ pattern: "*.kobo.com" });
      stored = [broad, disabled, GLOBAL];

      await saveRule({
        href: READER,
        pattern: "readnow.kobo.com",
        values: { transOpen: "true" },
        inPlace: true,
      });

      expect(stored).toEqual([
        { ...broad, transOpen: "true" },
        disabled,
        GLOBAL,
      ]);
    });
  });

  test.each([
    ["no page url", { pattern: "example.com", values: { toLang: "ja" } }],
    [
      "the global pattern",
      { href: NEWS, pattern: "*", values: { toLang: "ja" } },
    ],
    [
      "nothing the panel can change",
      { href: NEWS, pattern: "news.example.com", values: { injectCss: "x" } },
    ],
  ])("refuses %s and stores nothing", async (_, params) => {
    const syncRules = jest.fn();

    await expect(saveRule(params, syncRules)).rejects.toThrow();

    expect(setRules).not.toHaveBeenCalled();
    expect(syncRules).not.toHaveBeenCalled();
  });

  describe("the always-translate switch (inPlace)", () => {
    const turn = (href, pattern, on) =>
      saveRule({
        href,
        pattern,
        values: { transOpen: on ? "true" : "false" },
        inPlace: true,
      });

    test("adds a minimal rule; the built-in Kobo selectors keep applying", async () => {
      expect(await getSiteRuleState(READER)).toEqual({
        transOpen: false,
        pattern: "",
      });

      await turn(READER, "readnow.kobo.com", true);

      expect(stored).toEqual([
        { ...DEFAULT_RULE, pattern: "readnow.kobo.com", transOpen: "true" },
        GLOBAL,
      ]);
      expect(await getSiteRuleState(READER)).toEqual({
        transOpen: true,
        pattern: "readnow.kobo.com",
      });
      const rule = await matchRule(READER, SETTING);
      expect(rule.transOpen).toBe("true");
      expect(rule.ignoreSelector).toContain("#root");
    });

    test("changes only transOpen on the broader personal rule that applies to the page", async () => {
      const broad = personal({ pattern: "*.kobo.com", terms: "Kobo=樂天" });
      const other = personal({ pattern: "example.org" });
      stored = [other, broad, GLOBAL];

      const result = await turn(READER, "readnow.kobo.com", true);

      expect(result).toEqual({ pattern: "*.kobo.com", removed: false });
      expect(stored).toEqual([other, { ...broad, transOpen: "true" }, GLOBAL]);
    });

    test("off writes false where the subscription would translate automatically", async () => {
      expect((await getSiteRuleState(NEWS)).transOpen).toBe(true);

      await turn(NEWS, "news.example.com", false);

      expect(stored[0]).toMatchObject({
        pattern: "news.example.com",
        transOpen: "false",
      });
      expect((await getSiteRuleState(NEWS)).transOpen).toBe(false);
      expect((await matchRule(NEWS, SETTING)).transOpen).toBe("false");
    });

    test("off removes a rule that only the switch had set", async () => {
      await turn(READER, "readnow.kobo.com", true);

      const result = await turn(READER, "readnow.kobo.com", false);

      expect(result).toEqual({ pattern: "readnow.kobo.com", removed: true });
      expect(stored).toEqual([GLOBAL]);
      expect((await getSiteRuleState(READER)).transOpen).toBe(false);
    });

    test("off with no personal rule and nothing to override stores nothing", async () => {
      const syncRules = jest.fn();

      const result = await saveRule(
        {
          href: READER,
          pattern: "readnow.kobo.com",
          values: { transOpen: "false" },
          inPlace: true,
        },
        syncRules
      );

      expect(result).toEqual({ pattern: "readnow.kobo.com", removed: false });
      expect(setRules).not.toHaveBeenCalled();
      expect(syncRules).not.toHaveBeenCalled();
      expect(stored).toEqual([GLOBAL]);
    });

    test("off keeps a rule that has other settings and just inherits again", async () => {
      stored = [
        personal({
          pattern: "readnow.kobo.com",
          transOpen: "true",
          toLang: "ja",
        }),
        GLOBAL,
      ];

      const result = await turn(READER, "readnow.kobo.com", false);

      expect(result.removed).toBe(false);
      expect(stored[0]).toMatchObject({ transOpen: "*", toLang: "ja" });
    });
  });

  // Popup「隱藏原文」底下的「滑鼠停留時顯示原文」：和其他面板上的開關一樣存得進去，
  // 重新整理之後（含新的章節）照樣打開；延遲秒數面板改不到，不存
  test("the hover-to-show-original switch is saved like the other panel switches", async () => {
    const merged = await matchRule(READER, SETTING);
    expect(merged.transOnlyRevert).toBe("false");

    await saveRule({
      href: READER,
      pattern: "readnow.kobo.com",
      values: {
        ...merged,
        transOnly: "true",
        transOnlyRevert: "true",
        transOnlyRevertDelay: "0",
      },
    });

    expect(stored[0]).toMatchObject({
      pattern: "readnow.kobo.com",
      transOnly: "true",
      transOnlyRevert: "true",
      transOnlyRevertDelay: DEFAULT_RULE.transOnlyRevertDelay,
    });
    const after = await matchRule(READER, SETTING);
    expect(after.transOnlyRevert).toBe("true");
    expect(after.transOnlyRevertDelay).toBe(GLOBAL.transOnlyRevertDelay);

    // 關掉再存：和沿用的值一樣，存成 *（沿用）
    await saveRule({
      href: READER,
      pattern: "readnow.kobo.com",
      values: { transOnlyRevert: "false" },
    });
    expect(stored[0].transOnlyRevert).toBe("*");
    expect((await matchRule(READER, SETTING)).transOnlyRevert).toBe("false");
  });

  test("matchRule can leave out the personal rule to show what the site inherits", async () => {
    stored = [personal({ pattern: "readnow.kobo.com", toLang: "ja" }), GLOBAL];

    const full = await matchRule(READER, SETTING);
    const baseline = await matchRule(READER, SETTING, { skipPersonal: true });

    expect(full.toLang).toBe("ja");
    expect(baseline.toLang).toBe(GLOBAL.toLang);
    expect(baseline.ignoreSelector).toContain("#root");
  });
});

describe("pickSiteRuleValues", () => {
  test("keeps only the panel's fields with valid values", () => {
    expect(
      pickSiteRuleValues({
        apiSlug: "openai",
        fromLang: "en",
        toLang: "zh-TW",
        textStyle: "reading",
        transOpen: "true",
        transOnly: "false",
        autoScan: true, // 不是字串
        scanAll: "yes",
        hasRichText: "false",
        isPlainText: true,
        selector: "p",
        injectCss: "body{}",
        injectJs: "alert(1)",
      })
    ).toEqual({
      apiSlug: "openai",
      fromLang: "en",
      toLang: "zh-TW",
      textStyle: "reading",
      transOpen: "true",
      transOnly: "false",
      hasRichText: "false",
    });
  });

  test("drops unknown languages, empty or overlong names and non-objects", () => {
    expect(
      pickSiteRuleValues({
        fromLang: "<img>",
        toLang: "xx-YY",
        apiSlug: " ",
        textStyle: "s".repeat(201),
      })
    ).toEqual({});
    expect(pickSiteRuleValues(null)).toEqual({});
    expect(pickSiteRuleValues("transOpen=true")).toEqual({});
  });

  test("keeps the hover-to-show-original switch only as a flag string", () => {
    expect(
      pickSiteRuleValues({ transOnlyRevert: "true", transOnlyRevertDelay: "1" })
    ).toEqual({ transOnlyRevert: "true" });
    expect(pickSiteRuleValues({ transOnlyRevert: true })).toEqual({});
    expect(pickSiteRuleValues({ transOnlyRevert: "*" })).toEqual({});
  });
});
