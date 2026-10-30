import {
  UNAVAILABLE_REASON,
  canCheckFileAccess,
  getUnavailableReason,
  isRestrictedPageUrl,
  isRuleResponse,
  looksLikeNonHtmlDocument,
  needsFileAccessHint,
  shouldProbeDocument,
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

  test("an HTML page confirmed by the probe still needs a reload", () => {
    expect(
      getUnavailableReason({
        url: "https://example.com/data.json",
        contentType: "text/html",
      })
    ).toBe(UNAVAILABLE_REASON.NOT_READY);
  });

  test.each(["application/json", "application/xml", "image/png", "video/mp4"])(
    "a %s document is unsupported (reloading never helps)",
    (contentType) => {
      expect(
        getUnavailableReason({
          url: "https://api.example.com/v1/users",
          contentType,
        })
      ).toBe(UNAVAILABLE_REASON.UNSUPPORTED_DOCUMENT);
    }
  );

  test("falls back to the file extension when the probe is unavailable", () => {
    expect(
      getUnavailableReason({ url: "https://cdn.example.com/photo.JPG?w=800" })
    ).toBe(UNAVAILABLE_REASON.UNSUPPORTED_DOCUMENT);
    expect(
      getUnavailableReason({ url: "https://example.com/report.pdf" })
    ).toBe(UNAVAILABLE_REASON.NOT_READY);
  });

  test("a local file with file access off asks for the permission", () => {
    expect(
      getUnavailableReason({
        url: "file:///Users/me/book.html",
        fileAccessAllowed: false,
      })
    ).toBe(UNAVAILABLE_REASON.FILE_ACCESS);
  });

  test("a local file with file access on behaves like any page", () => {
    expect(
      getUnavailableReason({
        url: "file:///Users/me/book.html",
        fileAccessAllowed: true,
      })
    ).toBe(UNAVAILABLE_REASON.NOT_READY);
    // 不知道權限狀態（例如 Firefox、Safari）時不亂猜
    expect(getUnavailableReason({ url: "file:///Users/me/book.html" })).toBe(
      UNAVAILABLE_REASON.NOT_READY
    );
  });

  test("the blacklist wins over the document type", () => {
    expect(
      getUnavailableReason({
        url: "https://example.com/data.json",
        blacklist: "example.com",
        contentType: "application/json",
      })
    ).toBe(UNAVAILABLE_REASON.BLACKLISTED);
  });
});

describe("looksLikeNonHtmlDocument", () => {
  test.each([
    "https://example.com/data.json",
    "https://example.com/a/b/photo.webp",
    "https://example.com/clip.MP4",
    "https://example.com/song.mp3",
    "https://example.com/archive.zip",
    "https://example.com/icon.svg#frag",
  ])("%s looks like a file", (url) => {
    expect(looksLikeNonHtmlDocument(url)).toBe(true);
  });

  test.each([
    "https://example.com/",
    "https://example.com/article.html",
    "https://example.com/book.pdf",
    "https://example.com/notes.txt",
    "https://example.com/feed.xml",
    "https://example.com/json-guide",
    "not a url",
    undefined,
  ])("%p does not", (url) => {
    expect(looksLikeNonHtmlDocument(url)).toBe(false);
  });
});

describe("shouldProbeDocument", () => {
  test("only probes ordinary web pages and local files", () => {
    expect(shouldProbeDocument("https://example.com/")).toBe(true);
    expect(shouldProbeDocument("http://localhost:3000/")).toBe(true);
    expect(shouldProbeDocument("file:///Users/me/a.html")).toBe(true);
    expect(shouldProbeDocument("chrome://newtab/")).toBe(false);
    expect(
      shouldProbeDocument("https://chromewebstore.google.com/detail/x")
    ).toBe(false);
    expect(shouldProbeDocument(undefined)).toBe(false);
  });
});

describe("needsFileAccessHint", () => {
  test("hints at file access when Chrome hides the url and access is off", () => {
    expect(needsFileAccessHint({ url: undefined, fileAccessAllowed: false })).toBe(
      true
    );
  });

  test("stays quiet otherwise", () => {
    expect(needsFileAccessHint({ url: undefined, fileAccessAllowed: true })).toBe(
      false
    );
    expect(needsFileAccessHint({ url: undefined })).toBe(false);
    expect(
      needsFileAccessHint({ url: "chrome://newtab/", fileAccessAllowed: false })
    ).toBe(false);
  });
});

describe("canCheckFileAccess", () => {
  test("trusts the file-access API only on Chromium builds", () => {
    expect(canCheckFileAccess("chrome")).toBe(true);
    expect(canCheckFileAccess("edge")).toBe(true);
    // Firefox 153 以前與 Safari 一律回傳 false，不能拿來判斷
    expect(canCheckFileAccess("firefox")).toBe(false);
    expect(canCheckFileAccess("safari")).toBe(false);
    expect(canCheckFileAccess(undefined)).toBe(false);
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
