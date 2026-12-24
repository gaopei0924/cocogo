/**
 * Bing 字典查詢（選字翻譯框與 YouTube 字幕查字都用它）：
 * 不附 bing.com 的 Cookie，查過的字才不會跟使用者的 Microsoft 帳號連在一起；單字要編碼後才放進網址。
 */
import { apiMicrosoftDict } from "./index";
import { fetchData } from "../libs/fetch";
import { getHttpCachePolyfill } from "../libs/cache";

// jest.mock 會被提升到 import 之前執行，放在後面只是為了閱讀
// query-string 是 ES 模組，Jest 不轉譯 node_modules；快取網址只要能組出字串就好
jest.mock("query-string", () => ({
  stringify: (obj) => new URLSearchParams(obj).toString(),
}));
jest.mock("../libs/fetch", () => ({
  fetchData: jest.fn(),
  fnPolyfill: jest.fn(),
}));
jest.mock("../libs/cache", () => ({
  getHttpCachePolyfill: jest.fn(),
  putHttpCachePolyfill: jest.fn(),
}));

const BING_PAGE = `
  <html><body>
    <div id="headword"><h1>hello</h1></div>
  </body></html>
`;

describe("apiMicrosoftDict", () => {
  beforeEach(() => {
    getHttpCachePolyfill.mockResolvedValue(null);
    fetchData.mockResolvedValue(BING_PAGE);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("does not send bing.com cookies", async () => {
    await apiMicrosoftDict("hello");

    expect(fetchData).toHaveBeenCalledWith(
      "https://www.bing.com/dict/search?q=hello&FORM=BDVSP6&cc=cn",
      { credentials: "omit" },
      { useCache: false }
    );
  });

  // 🔒 發音檔的網址是網頁寫的：不能讓它指定別的網站，隱私權政策寫的對象只有 www.bing.com
  test.each([
    [
      "/dict/mediamp3?blob=hello",
      "https://www.bing.com/dict/mediamp3?blob=hello",
    ],
    ["https://www.bing.com/hello.mp3", "https://www.bing.com/hello.mp3"],
    [
      ".evil.example.test/hello.mp3",
      "https://www.bing.com/.evil.example.test/hello.mp3",
    ],
    [
      "@evil.example.test/hello.mp3",
      "https://www.bing.com/@evil.example.test/hello.mp3",
    ],
    ["//evil.example.test/hello.mp3", ""],
    ["https://evil.example.test/hello.mp3", ""],
    ["http://www.bing.com/hello.mp3", ""],
    ["https://", ""],
    ["", ""],
  ])("asks only www.bing.com for the audio: %s", async (link, expected) => {
    fetchData.mockResolvedValue(
      BING_PAGE.replace(
        "</body>",
        () =>
          `<div><div>UK [həˈləʊ]</div><div><a id="bigaud_uk" data-mp3link="${link}"></a></div></div>
           <div><div>US [həˈloʊ]</div><div><a id="bigaud_us" data-mp3link="${link}"></a></div></div></body>`
      )
    );

    const { aus } = await apiMicrosoftDict("hello");

    expect(aus).toEqual([
      { key: "英", audio: expected, phonetic: "həˈləʊ" },
      { key: "美", audio: expected, phonetic: "həˈloʊ" },
    ]);
  });

  test("encodes the word so it cannot add other query parameters", async () => {
    await apiMicrosoftDict("a&cc=us#x");

    const [url] = fetchData.mock.calls[0];
    expect(url).toBe(
      `https://www.bing.com/dict/search?q=${encodeURIComponent("a&cc=us#x")}&FORM=BDVSP6&cc=cn`
    );
    expect(new URL(url).searchParams.get("q")).toBe("a&cc=us#x");
    expect(new URL(url).searchParams.getAll("cc")).toEqual(["cn"]);
  });
});
