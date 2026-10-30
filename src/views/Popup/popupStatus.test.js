import {
  UNAVAILABLE_REASON,
  getUnavailableReason,
  isRestrictedPageUrl,
  isRuleResponse,
  removeMatchingBlacklistEntries,
} from "./popupStatus";

describe("isRestrictedPageUrl", () => {
  test.each([
    "chrome://newtab/",
    "chrome://extensions/",
    "chrome-search://local-ntp/local-ntp.html",
    "edge://newtab/",
    "brave://settings/",
    "about:blank",
    "about:newtab",
    "chrome-extension://abcdefghijklmnop/options.html",
    "moz-extension://1234/popup.html",
    "view-source:https://example.com/",
    "devtools://devtools/bundled/inspector.html",
    "https://chromewebstore.google.com/detail/cocogo/abc",
    "https://chrome.google.com/webstore/detail/abc",
    "https://microsoftedge.microsoft.com/addons/detail/abc",
    "https://addons.mozilla.org/zh-TW/firefox/",
  ])("treats %s as a page extensions cannot run on", (url) => {
    expect(isRestrictedPageUrl(url)).toBe(true);
  });

  test.each([
    "https://example.com/article",
    "http://localhost:3000/",
    "file:///Users/me/book.html",
    "https://chrome.google.com/search?q=x",
    "https://chromewebstore.google.com.evil.example/detail/x",
    "https://read.kobo.com/ReadNow/abc",
  ])("treats %s as a normal page", (url) => {
    expect(isRestrictedPageUrl(url)).toBe(false);
  });

  test("treats a missing or malformed url as restricted", () => {
    expect(isRestrictedPageUrl(undefined)).toBe(true);
    expect(isRestrictedPageUrl("")).toBe(true);
    expect(isRestrictedPageUrl("not a url")).toBe(true);
  });
});

describe("getUnavailableReason", () => {
  test("browser pages are restricted", () => {
    expect(getUnavailableReason({ url: "chrome://newtab/" })).toBe(
      UNAVAILABLE_REASON.RESTRICTED
    );
  });

  test("a blacklisted site explains the blacklist", () => {
    expect(
      getUnavailableReason({
        url: "https://translate.google.com/?sl=en",
        blacklist: "https://translate.google.com,\nhttps://www.deepl.com",
      })
    ).toBe(UNAVAILABLE_REASON.BLACKLISTED);
  });

  test("any other page needs a reload (content script not injected yet)", () => {
    expect(
      getUnavailableReason({ url: "https://example.com/", blacklist: "" })
    ).toBe(UNAVAILABLE_REASON.NOT_READY);
    expect(getUnavailableReason({ url: "https://example.com/" })).toBe(
      UNAVAILABLE_REASON.NOT_READY
    );
  });
});

describe("isRuleResponse", () => {
  test("accepts a content-script response that carries a rule", () => {
    expect(isRuleResponse({ rule: { transOpen: "false" }, setting: {} })).toBe(
      true
    );
  });

  test.each([
    undefined,
    null,
    {},
    { error: "Message action is unavailable" },
    { rule: null },
  ])("rejects %p", (res) => {
    expect(isRuleResponse(res)).toBe(false);
  });
});

describe("removeMatchingBlacklistEntries", () => {
  test("drops every entry that matches the page and keeps the rest", () => {
    const blacklist =
      "https://translate.google.com,\nhttps://www.deepl.com/translator,\nexample.com";
    expect(
      removeMatchingBlacklistEntries(
        blacklist,
        "https://www.example.com/news/1"
      )
    ).toBe("https://translate.google.com,\nhttps://www.deepl.com/translator");
  });

  test("cleans empty entries left by mixed separators", () => {
    expect(
      removeMatchingBlacklistEntries("a.com,\n\n,b.com\nc.com", "https://b.com/")
    ).toBe("a.com,\nc.com");
  });

  test("tolerates an empty blacklist", () => {
    expect(removeMatchingBlacklistEntries("", "https://a.com/")).toBe("");
    expect(removeMatchingBlacklistEntries(undefined, "https://a.com/")).toBe(
      ""
    );
  });
});
