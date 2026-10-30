import {
  CSP_REMOVE_HEADERS,
  MAX_NETWORK_RULE_ENTRIES,
  buildCspRules,
  buildOriginRules,
  findIgnoredNetworkEntries,
  parseNetworkRuleList,
} from "./networkRules";
import { DEFAULT_SETTING } from "../config/setting";

/**
 * 依 declarativeNetRequest 的 urlFilter 語法比對網址（測試用的簡化版）：
 * 開頭 "||" 是網域錨點、開頭 "|" 是網址開頭、"^" 是分隔字元或網址結尾、"*" 是任意字元。
 */
const DOMAIN_ANCHOR = "^[a-z][a-z0-9+.-]*://(?:[^/?#]*\\.)?";
const SEPARATOR = "(?:[^A-Za-z0-9_\\-.%]|$)";
const escapeRegExp = (text) => text.replace(/[.+?${}()[\]\\/]/g, "\\$&");

function matchesUrlFilter(filter, url) {
  let rest = filter;
  let source = "";
  if (rest.startsWith("||")) {
    source = DOMAIN_ANCHOR;
    rest = rest.slice(2);
  } else if (rest.startsWith("|")) {
    source = "^";
    rest = rest.slice(1);
  }
  source += [...rest]
    .map((char) => {
      if (char === "^") return SEPARATOR;
      if (char === "*") return ".*";
      return escapeRegExp(char);
    })
    .join("");
  return new RegExp(source, "i").test(url);
}

const filtersOf = ({ rules }) => rules.map((rule) => rule.condition.urlFilter);

const matchesAny = (result, url) =>
  filtersOf(result).some((filter) => matchesUrlFilter(filter, url));

describe("parseNetworkRuleList", () => {
  test("splits the stored text on newlines and commas", () => {
    expect(
      parseNetworkRuleList(" https://a.example ,\nb.example\n\n,  ")
    ).toEqual(["https://a.example", "b.example"]);
  });

  test("accepts an array and ignores non-string items", () => {
    expect(parseNetworkRuleList(["a.example", 1, null, " b.example "])).toEqual(
      ["a.example", "b.example"]
    );
  });

  test.each([undefined, null, 42, {}])(
    "treats %p as an empty list",
    (value) => {
      expect(parseNetworkRuleList(value)).toEqual([]);
    }
  );
});

describe("the default lists keep working", () => {
  test("the default Origin list rewrites only requests to dict.youdao.com", () => {
    const result = buildOriginRules(DEFAULT_SETTING.orilist, 10000);

    expect(result.invalid).toEqual([]);
    expect(result.rules).toEqual([
      {
        id: 10000,
        action: {
          type: "modifyHeaders",
          requestHeaders: [
            {
              header: "Origin",
              operation: "set",
              value: "https://dict.youdao.com",
            },
          ],
        },
        condition: {
          urlFilter: "|https://dict.youdao.com^",
          resourceTypes: ["xmlhttprequest"],
          excludedInitiatorDomains: ["youdao.com"],
        },
      },
    ]);
    expect(matchesAny(result, "https://dict.youdao.com/jsonapi_s?q=hi")).toBe(
      true
    );
  });

  test("the default CSP list is empty and adds no rule", () => {
    expect(buildCspRules(DEFAULT_SETTING.csplist, 1)).toEqual({
      rules: [],
      invalid: [],
      overflow: [],
    });
  });

  test("a CSP entry removes the CSP headers on page and frame loads", () => {
    const result = buildCspRules("https://github.com", 1);

    expect(result.rules).toEqual([
      {
        id: 1,
        action: {
          type: "modifyHeaders",
          responseHeaders: CSP_REMOVE_HEADERS.map((header) => ({
            operation: "remove",
            header,
          })),
        },
        condition: {
          urlFilter: "|https://github.com^",
          resourceTypes: ["main_frame", "sub_frame"],
        },
      },
    ]);
  });
});

describe("valid entries become anchored filters", () => {
  test("a full URL matches only that origin", () => {
    const result = buildCspRules("https://github.com/", 1);

    expect(filtersOf(result)).toEqual(["|https://github.com^"]);
    expect(matchesAny(result, "https://github.com/")).toBe(true);
    expect(matchesAny(result, "https://github.com/foo?x=1")).toBe(true);
    expect(matchesAny(result, "https://github.com.evil.example/")).toBe(false);
    expect(matchesAny(result, "https://gist.github.com/")).toBe(false);
    expect(matchesAny(result, "http://github.com/")).toBe(false);
    expect(
      matchesAny(result, "https://evil.example/?next=https://github.com/")
    ).toBe(false);
  });

  test("a URL with a path matches that path on that origin", () => {
    const result = buildOriginRules("https://api.example.com/v1/translate", 0);

    expect(filtersOf(result)).toEqual([
      "|https://api.example.com/v1/translate",
    ]);
    expect(result.rules[0].action.requestHeaders[0].value).toBe(
      "https://api.example.com"
    );
    expect(matchesAny(result, "https://api.example.com/v1/translate?q=1")).toBe(
      true
    );
    expect(matchesAny(result, "https://api.example.com/other")).toBe(false);
  });

  test("a bare host matches that site and its subdomains over http and https", () => {
    const result = buildCspRules("example.com", 1);

    expect(filtersOf(result)).toEqual(["||example.com^"]);
    expect(matchesAny(result, "http://example.com/")).toBe(true);
    expect(matchesAny(result, "https://www.example.com/a")).toBe(true);
    expect(matchesAny(result, "https://notexample.com/")).toBe(false);
    expect(matchesAny(result, "https://example.com.evil.example/")).toBe(false);
    expect(matchesAny(result, "https://evil.example/?u=example.com/")).toBe(
      false
    );
  });

  test("a bare host sets an https Origin for the site", () => {
    const result = buildOriginRules("dict.youdao.com", 10000);

    expect(result.rules[0].action.requestHeaders[0].value).toBe(
      "https://dict.youdao.com"
    );
    expect(result.rules[0].condition.excludedInitiatorDomains).toEqual([
      "youdao.com",
    ]);
  });

  test("ports, upper case and IDN hosts are normalised", () => {
    const result = buildCspRules(
      ["HTTPS://Example.COM:8443", "localhost:3000", "https://例子.台灣"],
      1
    );

    expect(filtersOf(result)).toEqual([
      "|https://example.com:8443^",
      "||localhost:3000^",
      "|https://xn--fsqu00a.xn--kpry57d^",
    ]);
  });

  test("an IP address keeps the whole address as the excluded initiator", () => {
    const result = buildOriginRules("http://192.168.1.20:5000", 10000);

    expect(result.rules[0].condition).toEqual({
      urlFilter: "|http://192.168.1.20:5000^",
      resourceTypes: ["xmlhttprequest"],
      excludedInitiatorDomains: ["192.168.1.20"],
    });
  });

  test("duplicates collapse into one rule with consecutive ids", () => {
    const result = buildCspRules(
      "https://a.example\nhttps://a.example/\nb.example",
      5
    );

    expect(result.rules.map((rule) => rule.id)).toEqual([5, 6]);
    expect(filtersOf(result)).toEqual(["|https://a.example^", "||b.example^"]);
  });
});

describe("entries that worked before the update keep working", () => {
  test.each([
    ["http://nas:5000", "|http://nas:5000^"],
    ["https://intranet/", "|https://intranet^"],
    ["https://my_host.example", "|https://my_host.example^"],
    ["my_host.example", "||my_host.example^"],
  ])(
    "%p (single-label host with a scheme, or underscores) is accepted",
    (entry, filter) => {
      expect(filtersOf(buildCspRules([entry], 1))).toEqual([filter]);
    }
  );

  test("a single-label host with a scheme matches only that host", () => {
    const result = buildOriginRules("http://nas:5000", 10000);

    expect(result.rules[0].condition.excludedInitiatorDomains).toEqual(["nas"]);
    expect(matchesAny(result, "http://nas:5000/api")).toBe(true);
    expect(matchesAny(result, "http://nas.evil.example:5000/")).toBe(false);
    expect(matchesAny(result, "http://evil.example/?nas:5000")).toBe(false);
  });

  test.each([
    ["*.example.com", "||example.com^"],
    ["https://*.example.com", "||example.com^"],
    ["https://*.example.com/*", "||example.com^"],
    ["example.com/*", "||example.com^"],
    ["https://example.com/*", "|https://example.com^"],
    ["*.example.com/api/*", "||example.com/api"],
  ])("the old wildcard form %p becomes %p", (entry, filter) => {
    expect(filtersOf(buildCspRules([entry], 1))).toEqual([filter]);
  });
});

describe("findIgnoredNetworkEntries (shown under the field in Options)", () => {
  test("lists invalid entries and entries over the limit", () => {
    const valid = Array.from(
      { length: MAX_NETWORK_RULE_ENTRIES + 1 },
      (_, i) => `site${i}.example`
    );

    expect(
      findIgnoredNetworkEntries(["http", ...valid, "*"].join("\n"))
    ).toEqual(["http", "*", valid.at(-1)]);
  });

  test("returns nothing for the default lists", () => {
    expect(findIgnoredNetworkEntries(DEFAULT_SETTING.csplist)).toEqual([]);
    expect(findIgnoredNetworkEntries(DEFAULT_SETTING.orilist)).toEqual([]);
  });
});

describe("hostile or malformed entries are dropped", () => {
  const HOSTILE = [
    "http",
    "https",
    "https://",
    "*",
    "*.com",
    "https://*.com/*",
    "*example.com",
    "https://a.*.example.com",
    "example.*",
    "nas",
    "|http",
    "||com^",
    "^",
    "com",
    ".com",
    "example.com^",
    "javascript:alert(1)",
    "data:text/html,hi",
    "ftp://files.example.com",
    "file:///etc/passwd",
    "chrome://settings",
    "//example.com",
    "https://evil.example/?u=https://dict.youdao.com",
    "https://example.com/#top",
    "https://user:pw@example.com",
    "https://evil.example@example.com",
    "https://[::1]:8080",
    "https://exa mple.com",
    "https://example.com\\@evil.example",
    "x".repeat(600) + ".example",
  ];

  test.each(HOSTILE)("%p adds no rule and is reported", (entry) => {
    const csp = buildCspRules([entry], 1);
    const ori = buildOriginRules([entry], 10000);

    expect(csp.rules).toEqual([]);
    expect(ori.rules).toEqual([]);
    expect(csp.invalid).toEqual([entry]);
    expect(ori.invalid).toEqual([entry]);
  });

  test("dropping bad entries keeps the valid ones next to them", () => {
    const result = buildCspRules(["http", "https://github.com", "*"], 1);

    expect(filtersOf(result)).toEqual(["|https://github.com^"]);
    expect(result.invalid).toEqual(["http", "*"]);
  });

  test("no produced filter can match an unrelated site", () => {
    const result = buildCspRules(HOSTILE, 1);

    expect(result.rules).toEqual([]);
    expect(matchesAny(result, "https://bank.example/")).toBe(false);
  });
});

describe("the number of rules is capped", () => {
  test(`only the first ${MAX_NETWORK_RULE_ENTRIES} valid entries are applied`, () => {
    const entries = Array.from(
      { length: MAX_NETWORK_RULE_ENTRIES + 20 },
      (_, i) => `site${i}.example`
    );

    const result = buildOriginRules(entries, 10000);

    expect(result.rules).toHaveLength(MAX_NETWORK_RULE_ENTRIES);
    expect(result.rules.at(-1).id).toBe(10000 + MAX_NETWORK_RULE_ENTRIES - 1);
    expect(result.overflow).toEqual(entries.slice(MAX_NETWORK_RULE_ENTRIES));
  });
});
