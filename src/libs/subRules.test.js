/**
 * 預設訂閱源的內建規則退路。
 *
 * 安裝時 tryInitDefaultData 會把 BUILTIN_RULES 寫進預設訂閱源的快取，但接著背景頁的
 * trySyncAllSubRules 就拿遠端檔案整份覆寫。遠端檔案只有上游的規則，沒有 Kobo 這類
 * Cocogo 自己加的內建規則，所以裝完沒多久 Kobo 規則就不見了。
 *
 * 修法：快取只存遠端下載的原始資料；讀取（loadOrFetchSubRules / syncSubRules）時，
 * 預設的三個訂閱源再補上 COCOGO_ONLY_RULES（遠端沒有的 Cocogo 規則），同 pattern 一律以遠端為準。
 * 上游規則的本機副本不補，遠端檔案刪掉或改名的規則才不會被加回來。
 */
import {
  BUILTIN_RULES,
  COCOGO_ONLY_RULES,
  DEFAULT_IGNORE_SELECTOR,
  GLOBAL_KEY,
  GLOBLA_RULE,
} from "../config";
import {
  getSubRules,
  setSubRules,
  getSyncWithDefault,
  putSync,
  getRulesWithDefault,
  getDisabledSubRules,
} from "./storage";
import { apiFetch } from "../apis";
import { kissLog } from "./log";
import { checkRules, matchRule } from "./rules";
import {
  withBuiltinRules,
  syncSubRules,
  loadOrFetchSubRules,
} from "./subRules";

jest.mock("./storage", () => ({
  getSubRules: jest.fn(),
  setSubRules: jest.fn(),
  getSyncWithDefault: jest.fn(),
  putSync: jest.fn(),
  getRulesWithDefault: jest.fn(),
  setRules: jest.fn(),
  getDisabledSubRules: jest.fn(),
}));

jest.mock("../apis", () => ({
  apiFetch: jest.fn(),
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

const BASE_URL = process.env.REACT_APP_RULESURL;
const ON_URL = process.env.REACT_APP_RULESURL_ON;
const OFF_URL = process.env.REACT_APP_RULESURL_OFF;
const CUSTOM_URL = "https://example.com/my-rules.json";
const KOBO_HREF = "https://read.kobobooks.com/ebook/abc-123";

const KOBO_RULE = BUILTIN_RULES.find(({ pattern }) =>
  pattern.includes("read.kobobooks.com")
);
// Kobo 網頁閱讀器（readnow.kobo.com）的規則：章節 iframe 繼承上層網址後套用這條
const READER_PATTERN = "https://readnow.kobo.com/";
const READER_RULE = BUILTIN_RULES.find(
  ({ pattern }) => pattern === READER_PATTERN
);
const READER_HREF =
  "https://readnow.kobo.com/book/0f1e2d3c-1111-4222-8333-444455556666";
// 英文以外各語言的維基百科：忽略清單和英文版那條相同（沒有 nav，側欄目錄才翻得到）
const WIKI_PATTERN = "https://*.wikipedia.org/";
const WIKI_RULE = BUILTIN_RULES.find(({ pattern }) => pattern === WIKI_PATTERN);
const EN_WIKI_RULE = BUILTIN_RULES.find(
  ({ pattern }) => pattern === "en.wikipedia.org"
);
// Cocogo 自己的規則依序是：閱讀器規則（較精確，必須排在前面）、Kobo 全網域規則、各語言的維基百科
const COCOGO_PATTERNS = [READER_PATTERN, KOBO_RULE.pattern, WIKI_PATTERN];

const patternsOf = (rules) => rules.map(({ pattern }) => pattern);
const splitSelectors = (str) =>
  str
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const findKobo = (rules) =>
  rules.find(({ pattern }) => pattern === KOBO_RULE.pattern);

// 模擬遠端檔案：上游那批內建規則都有，唯獨缺 Cocogo 自己的規則（兩條 Kobo、各語言的維基百科），另外還有一條遠端獨有的規則
const remoteRules = (transOpen) =>
  checkRules([
    ...BUILTIN_RULES.filter(
      ({ pattern }) => !COCOGO_PATTERNS.includes(pattern)
    ).map((rule) => ({
      ...rule,
      selector: `remote-${rule.pattern}`,
      transOpen,
    })),
    { pattern: "man7.org", ignoreSelector: "pre", transOpen },
  ]);

const deepFreeze = (obj) => {
  Object.values(obj).forEach((value) => {
    if (value && typeof value === "object") {
      deepFreeze(value);
    }
  });
  return Object.freeze(obj);
};

describe("測試環境", () => {
  test("三個預設訂閱源網址都有設定，且彼此不同", () => {
    [BASE_URL, ON_URL, OFF_URL].forEach((url) => {
      expect(typeof url).toBe("string");
      expect(url.length).toBeGreaterThan(0);
    });
    expect(new Set([BASE_URL, ON_URL, OFF_URL]).size).toBe(3);
  });

  test("內建規則裡有 Kobo，且會穿透 Shadow DOM", () => {
    expect(KOBO_RULE).toBeDefined();
    expect(KOBO_RULE.hasShadowroot).toBe("true");
  });

  test("安裝時的快取初值仍是全部內建規則：上游那批加上 Cocogo 自己的規則", () => {
    expect(patternsOf(BUILTIN_RULES)).toEqual(
      expect.arrayContaining([
        "github.com",
        "web.telegram.org",
        "twitter.com, https://x.com",
        READER_PATTERN,
        KOBO_RULE.pattern,
        WIKI_PATTERN,
      ])
    );
  });

  test("COCOGO_ONLY_RULES 只放遠端訂閱檔沒有的 Cocogo 規則（兩條 Kobo、閱讀器規則在前，再來是各語言的維基百科）", () => {
    expect(READER_RULE).toBeDefined();
    expect(WIKI_RULE).toBeDefined();
    expect(patternsOf(COCOGO_ONLY_RULES)).toEqual(COCOGO_PATTERNS);
    expect(COCOGO_ONLY_RULES[0]).toEqual(READER_RULE);
    expect(COCOGO_ONLY_RULES[1]).toEqual(KOBO_RULE);
    expect(COCOGO_ONLY_RULES[2]).toEqual(WIKI_RULE);
  });

  test("各語言的維基百科規則：忽略清單和英文版那條一模一樣，不強制開關、不改其他欄位", () => {
    expect(EN_WIKI_RULE).toBeDefined();
    expect(WIKI_RULE).toEqual({
      pattern: WIKI_PATTERN,
      ignoreSelector: EN_WIKI_RULE.ignoreSelector,
    });
    // 英文版那條排在前面：安裝時的快取初值裡，en.wikipedia.org 也先比對到自己那一條
    expect(BUILTIN_RULES.indexOf(EN_WIKI_RULE)).toBeLessThan(
      BUILTIN_RULES.indexOf(WIKI_RULE)
    );
  });

  test("閱讀器規則沿用全域的自動掃描，不固定選擇器、不穿透 Shadow DOM", () => {
    expect(READER_RULE.selector).toBeUndefined();
    expect(READER_RULE.autoScan).toBeUndefined();
    expect(READER_RULE.hasShadowroot).toBeUndefined();
    expect(READER_RULE.transOpen).toBeUndefined();
    expect(READER_RULE.keepSelector).toBe(KOBO_RULE.keepSelector);
  });
});

describe("withBuiltinRules", () => {
  test("基本版：補上遠端沒有的 Cocogo 規則，遠端規則照原順序排在前面", () => {
    const remote = remoteRules(undefined);
    const merged = withBuiltinRules(BASE_URL, remote);

    expect(merged.length).toBe(remote.length + COCOGO_PATTERNS.length);
    expect(merged.slice(0, remote.length)).toEqual(remote);
    expect(patternsOf(merged.slice(remote.length))).toEqual(COCOGO_PATTERNS);

    const kobo = findKobo(merged);
    expect(kobo).toBeDefined();
    expect(kobo.hasShadowroot).toBe("true");
    expect(kobo.autoScan).toBe("false");
    expect(kobo.selector).toBe(KOBO_RULE.selector);
    expect(kobo.selectStyle).toBe(KOBO_RULE.selectStyle);
    // 基本版不覆寫 transOpen，經 checkRules 後與遠端規則一樣是「繼承全域」
    expect(kobo.transOpen).toBe(GLOBAL_KEY);
  });

  test("補上的內建規則與遠端規則同樣經過 checkRules，欄位形狀一致", () => {
    const kobo = findKobo(withBuiltinRules(BASE_URL, []));
    expect(kobo).toEqual(checkRules([KOBO_RULE])[0]);
    expect(kobo.enabled).toBe(true);
    expect(kobo.injectJs).toBe("");
    expect(kobo.transStartHook).toBe("");
    expect(kobo.transEndHook).toBe("");
  });

  test("全部翻譯版（ON）：補上的內建規則 transOpen 為 true", () => {
    const merged = withBuiltinRules(ON_URL, remoteRules("true"));
    expect(findKobo(merged).transOpen).toBe("true");
    expect(
      merged.find(({ pattern }) => pattern === READER_PATTERN).transOpen
    ).toBe("true");
  });

  test("關閉翻譯版（OFF）：補上的內建規則 transOpen 為 false", () => {
    const merged = withBuiltinRules(OFF_URL, remoteRules("false"));
    expect(findKobo(merged).transOpen).toBe("false");
    expect(
      merged.find(({ pattern }) => pattern === READER_PATTERN).transOpen
    ).toBe("false");
  });

  test("使用者自己加的訂閱源：原樣回傳，不補內建規則", () => {
    const remote = remoteRules(undefined);
    const result = withBuiltinRules(CUSTOM_URL, remote);
    expect(result).toEqual(remote);
    expect(findKobo(result)).toBeUndefined();
  });

  test("空的或未設定的網址不算預設訂閱源", () => {
    expect(withBuiltinRules("", [])).toEqual([]);
    expect(withBuiltinRules(undefined, [])).toEqual([]);
  });

  test("同 pattern 以遠端為準，比對時忽略前後空白", () => {
    const remote = [
      { pattern: " github.com ", selector: "remote-only" },
      { pattern: KOBO_RULE.pattern, selector: "remote-kobo" },
    ];
    const merged = withBuiltinRules(BASE_URL, remote);

    const githubRules = merged.filter(
      ({ pattern }) => pattern.trim() === "github.com"
    );
    expect(githubRules).toHaveLength(1);
    expect(githubRules[0].selector).toBe("remote-only");

    const koboRules = merged.filter(
      ({ pattern }) => pattern === KOBO_RULE.pattern
    );
    expect(koboRules).toHaveLength(1);
    expect(koboRules[0].selector).toBe("remote-kobo");
  });

  test("清單裡已經有 *.kobo.com（舊版建置留下的快取）時，閱讀器規則插在它前面", () => {
    // 11/01 的建置把當時的內建規則寫進快取初值，裡面只有 *.kobo.com。
    // 之後一直沒同步成功就升級的話，快取還是這一份；閱讀器規則補在最後會被它搶先比對到
    const cached = checkRules([
      { pattern: "github.com", selector: "h1" },
      { pattern: KOBO_RULE.pattern, selector: "cached-kobo" },
      { pattern: "man7.org", ignoreSelector: "pre" },
    ]);
    const merged = withBuiltinRules(BASE_URL, cached);

    expect(patternsOf(merged)).toEqual([
      "github.com",
      READER_PATTERN,
      KOBO_RULE.pattern,
      "man7.org",
      WIKI_PATTERN,
    ]);
    // 已經在清單裡的那一條不換掉（同 pattern 以遠端為準）
    expect(findKobo(merged).selector).toBe("cached-kobo");
  });

  test("清單裡只有閱讀器規則時，*.kobo.com 補在最後", () => {
    const remote = checkRules([
      { pattern: READER_PATTERN, selector: "remote-reader" },
      { pattern: "github.com", selector: "h1" },
    ]);
    const merged = withBuiltinRules(BASE_URL, remote);

    expect(patternsOf(merged)).toEqual([
      READER_PATTERN,
      "github.com",
      KOBO_RULE.pattern,
      WIKI_PATTERN,
    ]);
    expect(merged[0].selector).toBe("remote-reader");
  });

  test("遠端是空陣列時，只補 Cocogo 自己的規則，不補上游規則的本機副本", () => {
    const merged = withBuiltinRules(BASE_URL, []);
    expect(patternsOf(merged)).toEqual(COCOGO_PATTERNS);
  });

  test("傳入的不是陣列時視同空陣列，不會拋錯", () => {
    expect(patternsOf(withBuiltinRules(BASE_URL, null))).toEqual(
      COCOGO_PATTERNS
    );
    expect(patternsOf(withBuiltinRules(BASE_URL, undefined))).toEqual(
      COCOGO_PATTERNS
    );
  });

  test("遠端刪掉或改名上游規則時，不會把本機的舊副本加回來", () => {
    const remote = remoteRules(undefined)
      .filter(({ pattern }) => pattern !== "web.telegram.org")
      .map((rule) =>
        rule.pattern === "twitter.com, https://x.com"
          ? { ...rule, pattern: "x.com, twitter.com" }
          : rule
      );

    const merged = withBuiltinRules(BASE_URL, remote);

    expect(patternsOf(merged)).toEqual([
      ...patternsOf(remote),
      ...COCOGO_PATTERNS,
    ]);
  });

  test("不變更傳入的陣列，也不變更 BUILTIN_RULES", () => {
    const remote = deepFreeze(remoteRules(undefined));
    const remoteSnapshot = JSON.parse(JSON.stringify(remote));
    const builtinSnapshot = JSON.parse(JSON.stringify(BUILTIN_RULES));

    const merged = withBuiltinRules(ON_URL, remote);

    expect(merged).not.toBe(remote);
    expect(JSON.parse(JSON.stringify(remote))).toEqual(remoteSnapshot);
    expect(JSON.parse(JSON.stringify(BUILTIN_RULES))).toEqual(builtinSnapshot);
    expect(KOBO_RULE.transOpen).toBeUndefined();
  });
});

describe("syncSubRules", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("快取只存遠端下載的資料，回傳值才補上內建規則", async () => {
    const remote = remoteRules(undefined);
    apiFetch.mockResolvedValue(remote);

    const rules = await syncSubRules(BASE_URL);

    expect(setSubRules).toHaveBeenCalledTimes(1);
    expect(setSubRules).toHaveBeenCalledWith(BASE_URL, remote);
    expect(findKobo(setSubRules.mock.calls[0][1])).toBeUndefined();
    expect(findKobo(rules).hasShadowroot).toBe("true");
  });

  test("使用者自己加的訂閱源：回傳值與存入快取的內容相同", async () => {
    const remote = remoteRules(undefined);
    apiFetch.mockResolvedValue(remote);

    const rules = await syncSubRules(CUSTOM_URL);

    expect(setSubRules).toHaveBeenCalledWith(CUSTOM_URL, remote);
    expect(rules).toEqual(remote);
  });

  test("遠端回傳空清單時不寫快取，預設訂閱源仍回傳 Cocogo 自己的規則", async () => {
    apiFetch.mockResolvedValue([]);

    const rules = await syncSubRules(BASE_URL);

    expect(setSubRules).not.toHaveBeenCalled();
    expect(patternsOf(rules)).toEqual(COCOGO_PATTERNS);
  });

  test("網路失敗時照舊拋錯，讓設定頁的手動同步顯示錯誤", async () => {
    apiFetch.mockRejectedValue(new Error("offline"));

    await expect(syncSubRules(BASE_URL)).rejects.toThrow("offline");
    expect(setSubRules).not.toHaveBeenCalled();
  });
});

describe("loadOrFetchSubRules", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getSyncWithDefault.mockResolvedValue({ dataCaches: {} });
  });

  test("有快取時直接用快取並補上內建規則，不連網也不改寫快取", async () => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    const rules = await loadOrFetchSubRules(BASE_URL);

    expect(apiFetch).not.toHaveBeenCalled();
    expect(setSubRules).not.toHaveBeenCalled();
    expect(putSync).not.toHaveBeenCalled();
    expect(findKobo(rules).hasShadowroot).toBe("true");
  });

  test("沒有快取時下載：快取存原始資料、記錄同步時間、回傳補過的清單", async () => {
    const remote = remoteRules("true");
    const dataCaches = Object.freeze({ [CUSTOM_URL]: 1 });
    getSubRules.mockResolvedValue(null);
    getSyncWithDefault.mockResolvedValue({ dataCaches });
    apiFetch.mockResolvedValue(remote);

    const rules = await loadOrFetchSubRules(ON_URL);

    expect(setSubRules).toHaveBeenCalledWith(ON_URL, remote);
    expect(putSync).toHaveBeenCalledTimes(1);
    const saved = putSync.mock.calls[0][0].dataCaches;
    expect(saved[CUSTOM_URL]).toBe(1);
    expect(typeof saved[ON_URL]).toBe("number");
    expect(findKobo(rules).transOpen).toBe("true");
  });

  test("快取是空陣列時也會重新下載", async () => {
    getSubRules.mockResolvedValue([]);
    apiFetch.mockResolvedValue(remoteRules(undefined));

    await loadOrFetchSubRules(BASE_URL);

    expect(apiFetch).toHaveBeenCalledWith(BASE_URL);
  });

  test("沒有快取又離線：記錄錯誤並退回 Cocogo 自己的規則，不更新同步時間", async () => {
    getSubRules.mockResolvedValue(null);
    apiFetch.mockRejectedValue(new Error("offline"));

    const rules = await loadOrFetchSubRules(OFF_URL);

    expect(kissLog).toHaveBeenCalled();
    expect(setSubRules).not.toHaveBeenCalled();
    expect(putSync).not.toHaveBeenCalled();
    expect(patternsOf(rules)).toEqual(COCOGO_PATTERNS);
    expect(findKobo(rules).transOpen).toBe("false");
  });

  test("自訂訂閱源離線且沒有快取：記錄錯誤並回傳空陣列", async () => {
    getSubRules.mockResolvedValue(null);
    apiFetch.mockRejectedValue(new Error("offline"));

    await expect(loadOrFetchSubRules(CUSTOM_URL)).resolves.toEqual([]);
    expect(kissLog).toHaveBeenCalled();
  });
});

describe("matchRule 讀到補回的 Kobo 規則", () => {
  const KOBO_SETTING = {
    injectRules: true,
    subrulesList: [
      { url: BASE_URL, selected: true },
      { url: ON_URL, selected: false },
      { url: OFF_URL, selected: false },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    getRulesWithDefault.mockResolvedValue([{ ...GLOBLA_RULE }]);
    getDisabledSubRules.mockResolvedValue([]);
    getSyncWithDefault.mockResolvedValue({ dataCaches: {} });
  });

  test("快取的遠端訂閱沒有 Kobo 時，Kobo 閱讀器仍套用內建規則", async () => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    const rule = await matchRule(KOBO_HREF, KOBO_SETTING);

    expect(rule.pattern).toBe(KOBO_RULE.pattern);
    expect(rule.hasShadowroot).toBe("true");
    expect(rule.autoScan).toBe("false");
    expect(rule.selectStyle).toBe(KOBO_RULE.selectStyle);
    // 基本版不強制開關，沿用全域的 transOpen
    expect(rule.transOpen).toBe(GLOBLA_RULE.transOpen);
  });

  test("離線的全新安裝（ON 訂閱、沒有快取）也拿得到 Kobo 規則", async () => {
    getSubRules.mockResolvedValue(null);
    apiFetch.mockRejectedValue(new Error("offline"));

    const rule = await matchRule(KOBO_HREF, {
      injectRules: true,
      subrulesList: [{ url: ON_URL, selected: true }],
    });

    expect(rule.hasShadowroot).toBe("true");
    expect(rule.transOpen).toBe("true");
  });

  test("使用者在設定頁停用這條訂閱規則後，回到全域規則", async () => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    // 先確認沒停用時確實套到 Kobo 規則，否則「回到全域」可能只是因為根本沒補上 Kobo
    getDisabledSubRules.mockResolvedValue([]);
    const before = await matchRule(KOBO_HREF, KOBO_SETTING);
    expect(before.pattern).toBe(KOBO_RULE.pattern);
    expect(before.hasShadowroot).toBe("true");

    getDisabledSubRules.mockResolvedValue([KOBO_RULE.pattern]);
    const rule = await matchRule(KOBO_HREF, KOBO_SETTING);

    expect(getDisabledSubRules).toHaveBeenCalledWith(BASE_URL);
    expect(rule.pattern).toBe(GLOBAL_KEY);
    expect(rule.hasShadowroot).toBe(GLOBLA_RULE.hasShadowroot);
  });

  test("Kobo 規則在全域忽略清單上追加，pre / mark / svg 仍然不翻", async () => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    const rule = await matchRule(KOBO_HREF, KOBO_SETTING);
    const ignored = splitSelectors(rule.ignoreSelector);

    expect(rule.pattern).toBe(KOBO_RULE.pattern);
    expect(ignored).toEqual(
      expect.arrayContaining(splitSelectors(DEFAULT_IGNORE_SELECTOR))
    );
    expect(ignored).toEqual(
      expect.arrayContaining([
        "header",
        "[role='navigation']",
        "[role='toolbar']",
        "[aria-hidden='true']",
      ])
    );
  });

  test.each([
    "https://read.kobobooks.com/ebook/abc-123",
    "https://read.kobo.com/ReadNow/abc",
    "https://www.kobo.com/tw/zh/ebook/some-book",
    "https://kobo.com/",
  ])("Kobo 的網域 %s 套用 Kobo 規則", async (href) => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    const rule = await matchRule(href, KOBO_SETTING);

    expect(rule.pattern).toBe(KOBO_RULE.pattern);
  });

  test.each([
    READER_HREF,
    // 章節若是 blob: 網址，isMatch 兩端補 * 的子字串比對也會比對到閱讀器規則
    "blob:https://readnow.kobo.com/1b2c3d4e-0000-4000-8000-123456789abc",
  ])(
    "Kobo 網頁閱讀器 %s 套用閱讀器規則：沿用全域自動掃描、忽略 #root 外殼、不忽略 header",
    async (href) => {
      getSubRules.mockResolvedValue(remoteRules(undefined));

      const rule = await matchRule(href, KOBO_SETTING);
      const ignored = splitSelectors(rule.ignoreSelector);

      expect(rule.pattern).toBe(READER_PATTERN);
      expect(rule.autoScan).toBe("true");
      expect(rule.hasShadowroot).toBe(GLOBLA_RULE.hasShadowroot);
      expect(rule.selector).toBe(GLOBLA_RULE.selector);
      expect(rule.transOpen).toBe(GLOBLA_RULE.transOpen);
      expect(ignored).toEqual(
        expect.arrayContaining([
          ...splitSelectors(DEFAULT_IGNORE_SELECTOR),
          "#root",
          "[role='navigation']",
          "[role='toolbar']",
          "[aria-hidden='true']",
        ])
      );
      // 章節標題可能包在 <header> 裡，閱讀器規則不能忽略它
      expect(ignored).not.toContain("header");
    }
  );

  test("舊版建置留下的快取（只有 *.kobo.com）：閱讀器網址仍比對到閱讀器規則", async () => {
    getSubRules.mockResolvedValue(
      checkRules(
        BUILTIN_RULES.filter(({ pattern }) => pattern !== READER_PATTERN)
      )
    );

    const rule = await matchRule(READER_HREF, KOBO_SETTING);
    const ignored = splitSelectors(rule.ignoreSelector);

    expect(rule.pattern).toBe(READER_PATTERN);
    expect(rule.autoScan).toBe("true");
    expect(ignored).toContain("#root");
    expect(ignored).not.toContain("header");
    // 其他 Kobo 網域照舊比對到 *.kobo.com
    expect((await matchRule(KOBO_HREF, KOBO_SETTING)).pattern).toBe(
      KOBO_RULE.pattern
    );
  });

  test("ON 訂閱時閱讀器規則也會自動翻譯", async () => {
    getSubRules.mockResolvedValue(null);
    apiFetch.mockRejectedValue(new Error("offline"));

    const rule = await matchRule(READER_HREF, {
      injectRules: true,
      subrulesList: [{ url: ON_URL, selected: true }],
    });

    expect(rule.pattern).toBe(READER_PATTERN);
    expect(rule.transOpen).toBe("true");
  });

  test.each([
    "https://www.google.com/search?q=kobo.com",
    "https://www.google.com/search?q=read.kobobooks.com",
    "https://example.com/?ref=kobo.com",
    "https://www.kobo.com.evil.example/",
    "https://notkobo.com/",
  ])("網址只是提到 kobo.com 的 %s 不套用 Kobo 規則", async (href) => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    const rule = await matchRule(href, KOBO_SETTING);

    expect(rule.pattern).toBe(GLOBAL_KEY);
  });

  test.each([
    "https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC",
    "https://de.wikipedia.org/wiki/Berlin",
    "https://fr.m.wikipedia.org/wiki/Paris",
  ])(
    "英文以外的維基百科 %s 套用維基百科規則：忽略清單沒有 nav，側欄目錄會翻",
    async (href) => {
      getSubRules.mockResolvedValue(remoteRules(undefined));

      const rule = await matchRule(href, KOBO_SETTING);
      const ignored = splitSelectors(rule.ignoreSelector);

      expect(rule.pattern).toBe(WIKI_PATTERN);
      // 全域清單裡的 nav 不在了；清單和英文版那條一樣
      expect(splitSelectors(DEFAULT_IGNORE_SELECTOR)).toContain("nav");
      expect(ignored).not.toContain("nav");
      expect(ignored).toEqual(splitSelectors(EN_WIKI_RULE.ignoreSelector));
      // 其他欄位沿用全域
      expect(rule.selector).toBe(GLOBLA_RULE.selector);
      expect(rule.autoScan).toBe(GLOBLA_RULE.autoScan);
      expect(rule.transOpen).toBe(GLOBLA_RULE.transOpen);
    }
  );

  test("en.wikipedia.org 仍比對到遠端那一條，不會被寬的維基百科規則搶走", async () => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    const rule = await matchRule(
      "https://en.wikipedia.org/wiki/Tokyo",
      KOBO_SETTING
    );

    expect(rule.pattern).toBe("en.wikipedia.org");
    expect(rule.selector).toBe("remote-en.wikipedia.org");
  });

  test("ON 訂閱時各語言的維基百科也會自動翻譯，和遠端檔案對英文版的做法一樣", async () => {
    getSubRules.mockResolvedValue(remoteRules("true"));

    const setting = {
      injectRules: true,
      subrulesList: [{ url: ON_URL, selected: true }],
    };
    const ja = await matchRule("https://ja.wikipedia.org/wiki/X", setting);
    const en = await matchRule("https://en.wikipedia.org/wiki/X", setting);

    expect(ja.pattern).toBe(WIKI_PATTERN);
    expect(ja.transOpen).toBe("true");
    expect(en.transOpen).toBe("true");
  });

  test.each([
    "https://www.google.com/search?q=wikipedia.org",
    "https://wikipedia.org.evil.example/wiki/X",
    "https://notwikipedia.org/",
    "http://ja.wikipedia.org/wiki/X",
  ])("網址只是提到 wikipedia.org 的 %s 不套用維基百科規則", async (href) => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    const rule = await matchRule(href, KOBO_SETTING);

    expect(rule.pattern).toBe(GLOBAL_KEY);
  });

  // 已知的寬鬆之處（isMatch 是子字串比對，* 也吃斜線）：網址的路徑或參數裡帶著完整的
  // 「xx.wikipedia.org/」時也會套到這條規則。這裡把它釘住，行為變了測試會提醒
  test.each([
    "https://news.example.com/a?ref=ja.wikipedia.org/wiki/X",
    "https://www.google.com/url?q=https://ja.wikipedia.org/wiki/X",
  ])("網址裡帶著完整維基網址的 %s 也會套到維基百科規則", async (href) => {
    getSubRules.mockResolvedValue(remoteRules(undefined));

    const rule = await matchRule(href, KOBO_SETTING);

    expect(rule.pattern).toBe(WIKI_PATTERN);
  });

  test("關掉「注入訂閱規則」時不讀訂閱，也就沒有 Kobo 規則", async () => {
    const rule = await matchRule(KOBO_HREF, {
      ...KOBO_SETTING,
      injectRules: false,
    });

    expect(getSubRules).not.toHaveBeenCalled();
    expect(rule.hasShadowroot).toBe(GLOBLA_RULE.hasShadowroot);
  });
});
