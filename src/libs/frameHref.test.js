/**
 * srcdoc / about:blank / blob: 的 frame 用嵌入它的頁面網址比對規則與黑名單。
 * Kobo 閱讀器的章節 iframe 網址是 about:srcdoc，任何網址規則都比對不到，
 * Kobo 規則與使用者存的個人規則只會套到閱讀器外殼，書的內文永遠跑全域規則；黑名單網站的 srcdoc 也照樣會跑。
 *
 * jsdom 沒有 location.ancestorOrigins，所以用假的 window 物件測試。
 */
import { resolveFrameHref } from "./frameHref";

const securityError = () =>
  Object.assign(
    new Error("Blocked a frame from accessing a cross-origin frame."),
    { name: "SecurityError" }
  );

/**
 * 假的 window：location 可讀（或讀取時丟 SecurityError），parent 預設是自己（頂層）。
 */
const fakeWindow = ({
  href,
  parent,
  ancestorOrigins,
  unreadable = false,
  document,
} = {}) => {
  const win = { document };
  Object.defineProperty(win, "location", {
    get() {
      if (unreadable) throw securityError();
      return { href, ancestorOrigins };
    },
  });
  win.parent = parent || win;
  return win;
};

const KOBO_READER = "https://readnow.kobo.com/book/0f1e2d3c";

describe("resolveFrameHref", () => {
  test.each([
    "https://readnow.kobo.com/book/abc",
    "http://localhost:3000/a.html",
    "file:///Users/me/book.html",
  ])("自己的網址是 %s 時原樣回傳", (href) => {
    const parent = fakeWindow({ href: "https://other.example/" });
    expect(resolveFrameHref(fakeWindow({ href, parent }))).toBe(href);
  });

  test("about:srcdoc 讀得到上層網址時用上層網址", () => {
    const top = fakeWindow({ href: KOBO_READER });
    const chapter = fakeWindow({ href: "about:srcdoc", parent: top });

    expect(resolveFrameHref(chapter)).toBe(KOBO_READER);
  });

  test("about:srcdoc 裡的 about:blank 往上走兩層找到網頁網址", () => {
    const top = fakeWindow({ href: KOBO_READER });
    const chapter = fakeWindow({ href: "about:srcdoc", parent: top });
    const blank = fakeWindow({ href: "about:blank", parent: chapter });

    expect(resolveFrameHref(blank)).toBe(KOBO_READER);
  });

  test("跨源 iframe 裡的 srcdoc 用最近一層讀得到的網頁網址", () => {
    const top = fakeWindow({ href: "https://top.example/", unreadable: true });
    const embed = fakeWindow({ href: "https://embed.example/x", parent: top });
    const inner = fakeWindow({ href: "about:srcdoc", parent: embed });

    expect(resolveFrameHref(inner)).toBe("https://embed.example/x");
  });

  test("上層讀不到（沙盒 srcdoc）時改用 ancestorOrigins 的第一個來源", () => {
    const top = fakeWindow({ unreadable: true });
    const chapter = fakeWindow({
      href: "about:srcdoc",
      parent: top,
      ancestorOrigins: ["https://readnow.kobo.com", "https://outer.example"],
    });

    expect(resolveFrameHref(chapter)).toBe("https://readnow.kobo.com/");
  });

  test("上層讀不到、也沒有 ancestorOrigins（Firefox）時用自己的網址", () => {
    const top = fakeWindow({ unreadable: true });
    const chapter = fakeWindow({ href: "about:srcdoc", parent: top });

    expect(resolveFrameHref(chapter)).toBe("about:srcdoc");
  });

  test('ancestorOrigins 是 opaque 來源（"null"）時不採用', () => {
    const top = fakeWindow({ unreadable: true });
    const chapter = fakeWindow({
      href: "about:srcdoc",
      parent: top,
      ancestorOrigins: ["null"],
    });

    expect(resolveFrameHref(chapter)).toBe("about:srcdoc");
  });

  test("頂層的 blob: 網址用網址裡內含的來源", () => {
    const blobPage = fakeWindow({
      href: "blob:https://readnow.kobo.com/1b2c3d4e-0000-4000-8000-123456789abc",
    });

    expect(resolveFrameHref(blobPage)).toBe("https://readnow.kobo.com/");
  });

  test("blob: iframe 讀得到上層時用上層網址（比來源更精確）", () => {
    const top = fakeWindow({ href: KOBO_READER });
    const chapter = fakeWindow({
      href: "blob:https://readnow.kobo.com/1b2c3d4e",
      parent: top,
    });

    expect(resolveFrameHref(chapter)).toBe(KOBO_READER);
  });

  test("blob: iframe 的上層讀不到時用 blob 網址自己的來源", () => {
    const top = fakeWindow({ unreadable: true });
    const chapter = fakeWindow({
      href: "blob:https://cdn.example/1b2c3d4e",
      parent: top,
      ancestorOrigins: ["https://top.example"],
    });

    expect(resolveFrameHref(chapter)).toBe("https://cdn.example/");
  });

  test("blob: 網址內的來源不是 http(s) 時不採用", () => {
    const blobPage = fakeWindow({ href: "blob:null/1b2c3d4e" });

    expect(resolveFrameHref(blobPage)).toBe("blob:null/1b2c3d4e");
  });

  test("頂層的 about:blank 沒有可以繼承的網址，原樣回傳", () => {
    expect(resolveFrameHref(fakeWindow({ href: "about:blank" }))).toBe(
      "about:blank"
    );
  });

  test("🔒 不採用網頁可控制的 document.baseURI 與 document.referrer", () => {
    const top = fakeWindow({ unreadable: true });
    const chapter = fakeWindow({
      href: "about:srcdoc",
      parent: top,
      document: {
        baseURI: "https://evil.example/",
        referrer: "https://evil.example/",
      },
    });

    expect(resolveFrameHref(chapter)).toBe("about:srcdoc");
  });

  test("🔒 真的 document 加了 <base href> 也不影響結果", () => {
    const base = document.createElement("base");
    base.href = "https://evil.example/";
    document.head.appendChild(base);

    try {
      expect(document.baseURI).toBe("https://evil.example/");
      expect(resolveFrameHref(window)).toBe(window.location.href);
    } finally {
      base.remove();
    }
  });

  test("自己的 location 讀不到時回傳空字串，不丟錯", () => {
    expect(resolveFrameHref(fakeWindow({ unreadable: true }))).toBe("");
  });

  test("上層一直不是網頁網址時，走到頂層就停", () => {
    const top = fakeWindow({ href: "about:blank" });
    const middle = fakeWindow({ href: "about:srcdoc", parent: top });
    const inner = fakeWindow({ href: "about:srcdoc", parent: middle });

    expect(resolveFrameHref(inner)).toBe("about:srcdoc");
  });

  test("沒傳 window 時用目前的 window", () => {
    expect(resolveFrameHref()).toBe(window.location.href);
  });
});
