/**
 * URL 處理工具函數
 */

/**
 * 檢查是否為 IP 位址 (v4 或 v6)
 * @param {string} hostname - 主機名稱
 * @returns {boolean}
 * @example
 * isIPAddress("192.168.1.1") -> true
 * isIPAddress("::1") -> true
 * isIPAddress("example.com") -> false
 */
export const isIPAddress = (hostname) => {
  const isIPv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname);
  const isIPv6 = hostname.includes(":");
  return isIPv4 || isIPv6;
};

/**
 * 拿掉網址裡的帳號密碼。分頁的網址（tab.url）會帶著它，網頁自己的 location.href 沒有：
 * 不拿掉的話，在 http://admin:pw@nas/ 打開工具列面板，會認不出這個網站存過的 http://nas/
 * @param {string} href - 完整 URL；不是字串時原樣回傳
 * @returns {string}
 * @example
 * "http://admin:pw@nas/photos" -> "http://nas/photos"
 * "https://example.com/@user" -> "https://example.com/@user"
 */
export const withoutLogin = (href) =>
  typeof href === "string"
    ? href.replace(/^(https?:\/\/)[^/?#]*@/i, "$1")
    : href;

/**
 * 中間截斷字串，保留頭尾
 * @param {string} str - 原始字串
 * @param {number} [maxLen=45] - 最大長度
 * @returns {string} 截斷後的字串
 * @example
 * truncateMiddle("short") -> "short"
 * truncateMiddle("/C:/Users/JohnDoe/Documents/Projects/article.txt", 30) -> "/C:/Users/Joh...cle/article.txt"
 */
export const truncateMiddle = (str, maxLen = 45) => {
  if (str.length <= maxLen) return str;
  const ellipsis = "...";
  const charsToShow = maxLen - ellipsis.length;
  const frontChars = Math.ceil(charsToShow / 2);
  const backChars = Math.floor(charsToShow / 2);
  return `${str.slice(0, frontChars)}${ellipsis}${str.slice(-backChars)}`;
};

/**
 * 從 file:// URL 提取檔案匹配選項
 * @param {string} href - file:// URL
 * @returns {string[]} 匹配選項陣列，由精確到寬鬆排序
 * @example
 * "file:///C:/docs/article.txt" -> ["/C:/docs/article.txt", "/C:/docs/*", "*.txt", "article.txt"]
 * "file:///home/user/test.md" -> ["/home/user/test.md", "/home/user/*", "*.md", "test.md"]
 */
const getFileOptions = (href) => {
  const path = href.replace(/^file:\/\//, "");
  const filename = path.substring(path.lastIndexOf("/") + 1);
  const dir = path.substring(0, path.lastIndexOf("/"));
  const ext = filename.includes(".")
    ? filename.substring(filename.lastIndexOf("."))
    : "";

  const options = [];

  // 完整路徑（最精確）
  if (path) {
    try {
      options.push(decodeURIComponent(path));
    } catch {
      options.push(path);
    }
  }
  // 目錄萬用
  if (dir) {
    options.push(`${dir}/*`);
  }
  // 副檔名萬用
  if (ext) {
    options.push(`*${ext}`);
  }
  // 檔名（最寬鬆）
  if (filename && filename !== path) {
    try {
      options.push(decodeURIComponent(filename));
    } catch {
      options.push(filename);
    }
  }

  return options;
};

// 國家網域底下再分一層的結尾（com.tw、co.jp、org.uk…）：不屬於哪一個網站。
// club.tw、gr.jp、me.uk 這幾種不是每個國家都這樣分，別的國家可能是一般的網站
const SHARED_SUFFIX =
  /^(?:(?:ac|co|com|edu|go|gob|gov|idv|mil|ne|net|or|org)\.[a-z]{2}|(?:club|ebiz|game)\.tw|(?:ad|ed|gr|lg)\.jp|(?:ltd|me|plc|sch)\.uk)$/;

/**
 * 從 hostname 生成通配符選項
 * @param {string} hostname - 主機名稱
 * @returns {string[]} 匹配選項陣列，由精確到寬鬆排序
 * @example
 * "localhost" -> ["localhost"]
 * "example.com" -> ["example.com"]
 * "example.com.tw" -> ["example.com.tw"]
 * "foo.example.com" -> ["foo.example.com", "*.example.com"]
 * "foo.bar.example.com" -> ["foo.bar.example.com", "*.bar.example.com"]
 * "a.b.c.example.com" -> ["a.b.c.example.com", "*.b.c.example.com", "*.*.c.example.com"]
 * "192.168.1.1" -> ["192.168.1.1"]
 */
const getWildcardOptions = (hostname) => {
  if (isIPAddress(hostname)) {
    return [hostname];
  }

  const parts = hostname.split(".");

  // example.com 本來就連子網域一起算，*.example.com 反而不包含 example.com 自己：
  // 給了這個選項，按「一律翻譯」會說已經記住，這一頁卻不會自動翻譯。
  // example.com.tw 也是主網域；它再往上一層是 *.com.tw，會連別人的網站一起自動翻譯
  if (
    parts.length <= 2 ||
    (parts.length === 3 && SHARED_SUFFIX.test(parts.slice(1).join(".")))
  ) {
    return [hostname];
  }

  // 逐層往上替換成 *
  // a.b.c.example.com -> [a.b.c.example.com, *.b.c.example.com, *.*.c.example.com]
  const options = [hostname];
  const mainDomain = parts.slice(-2).join(".");

  for (let i = 1; i <= parts.length - 2; i++) {
    const wildcards = "*.".repeat(i);
    const remainingParts = parts.slice(i).join(".");
    // 只剩主網域的（*.*.example.com）不列，除非上一層就是主網域（foo.example.com 的 *.example.com）
    if (remainingParts !== mainDomain || i === 1) {
      options.push(`${wildcards}${remainingParts}`);
    }
  }

  return options;
};

/**
 * 生成網域匹配選項
 * @param {string} href - 完整 URL
 * @returns {string[]} 可選的匹配模式陣列，由精確到寬鬆排序
 * @example
 * "https://example.com/page" -> ["example.com"]
 * "http://localhost:3000/" -> ["localhost:3000", "localhost:*", "localhost"]
 * "http://192.168.1.1:8080/" -> ["192.168.1.1:8080", "192.168.1.1:*", "192.168.1.1"]
 * "https://foo.bar.example.com/" -> ["foo.bar.example.com", "*.bar.example.com"]
 * "http://dev.example.com:8080/" -> ["dev.example.com:8080", "dev.example.com:*", "dev.example.com", "*.example.com"]
 * "http://nas/photos" -> ["http://nas/"]
 * "http://nas:8080/photos" -> ["nas:8080", "nas:*"]
 * "file:///C:/docs/article.txt" -> ["/C:/docs/article.txt", "/C:/docs/*", "*.txt", "article.txt"]
 * "chrome-extension://xxx/" -> []
 */
export const getDomainOptions = (href) => {
  if (!href || typeof href !== "string") {
    return [];
  }

  try {
    if (href.startsWith("file")) {
      return getFileOptions(href);
    }

    if (!href.startsWith("http")) {
      return [];
    }

    const url = new URL(href);
    const { port, protocol, origin } = url;
    // 結尾多一個點的（https://example.com./）是同一個網站
    const hostname = url.hostname.replace(/\.$/, "");
    const defaultPort = protocol === "https:" ? "443" : "80";
    const hasPort = Boolean(port) && port !== defaultPort;

    // 內網的主機名稱可以只有一個字（http://nas/）。只存 nas 的話看不出是網域，會比對整串網址
    // （見 libs/rules.js 的 HOST_ONLY_PATTERN_RE），連 nasa.gov 都算進去
    if (/^[^.:]+$/.test(hostname) && hostname !== "localhost") {
      return hasPort
        ? [`${hostname}:${port}`, `${hostname}:*`]
        : [`${origin}/`];
    }

    const wildcardOptions = getWildcardOptions(hostname);

    // 非預設 port 時，加入 port 相關選項
    if (hasPort) {
      const host = wildcardOptions[0];
      return [
        `${host}:${port}`,
        `${host}:*`,
        host,
        ...wildcardOptions.slice(1),
      ];
    }

    return wildcardOptions;
  } catch {
    return [];
  }
};
