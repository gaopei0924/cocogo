import fs from "fs";
import path from "path";

/**
 * 隱私權政策的承諾：除了 YouTube 之外，Cocogo 的連線不附使用者的 Cookie，也不存對方給的 Cookie。
 *
 * 擴充功能有 <all_urls> 權限，fetch 沒指定時，瀏覽器會把使用者在那個網站的 Cookie（連登入用的也是）一起送出去；
 * 在擴充功能自己的頁面，圖片、影音這類標籤更是沒有辦法指定（寫了 crossorigin="anonymous" 也照樣附上）。
 *
 * 這裡看過 src/ 裡的程式，連線、載入檔案、寫 HTML 各有一份確認過的清單。之後新增、或從上游合併進來的程式
 * 用了這幾種寫法，要先看過、加進清單才會過；會自己連線的檔案，每一次 fetch 都要寫明 credentials: "omit"。
 * 看的是程式的寫法，所以有看不出來的：npm 套件、用變數組出來的標籤名稱和網址、CSS 檔案。
 * 實際送出的請求由 E2E 第 30 組檢查。
 */
const SRC = path.resolve(__dirname, "..");

const WITHOUT_COOKIES = [
  "hooks/Fetch.js",
  "libs/request.js",
  "libs/requestStream.js",
  "libs/versionCheck.js",
];
// 影片頁與字幕檔要用使用者自己的 YouTube 登入狀態才拿得到（政策寫了會附上 YouTube Cookie）
const WITH_COOKIES = "subtitle/youtubeCaptionTracks.js";

// 也寫到連線相關的字，但確認過不會自己連線
const NOT_CONNECTING = {
  "injectors/xmlhttp.js": "只看著 YouTube 網頁自己送出的請求",
  "libs/gm.js": "油猴版專用：經由 GM.xmlHttpRequest 連線，擴充功能不會用到",
  "libs/pageErrorText.js": "比對瀏覽器的錯誤訊息",
};

// 會讓瀏覽器去載入檔案的標籤和屬性
const LOADING_FILES = {
  "components/Logo/index.js": "圖示就包在程式裡（data: 網址）",
  "homepage/App.js": "圖示包在程式裡",
  "hooks/Audio.js": "先用 fetchData 抓好發音檔，放進來的是 data: 網址",
  "hooks/Theme.js": "字型檔包在擴充功能裡",
  "libs/injector.js": "放進網頁的程式和樣式都包在擴充功能裡",
  "views/Options/Apis.js": "翻譯服務的圖示包在擴充功能裡",
};

// 把字串當成 HTML：DOMPurify 的預設設定會留著圖片和 style，內容從外面來的要先清理或跳脫
const WRITING_HTML = {
  "apis/index.js": "只用 DOMParser 取字典網頁的文字，不放進畫面",
  "apis/zdic.js": "同上",
  "libs/html.js": "同上",
  "libs/translator.js":
    "譯文先經過 cleanServiceHtml，術語跳脫，其餘是網頁自己的",
  "libs/trustedTypes.js": "createHTML 本身",
  "libs/xmlDocument.js": "寫進網頁的是 translator.js 給的",
  "subtitle/BilingualSubtitleManager.js": "字幕先經過 wrapWordsWithSpans",
  "subtitle/YouTubeSubtitleList.js": "字幕先經過 wrapWordsWithSpans",
  "subtitle/wordHover.js": "字典的內容先跳脫",
};

const LOADING_TAGS =
  "img|image|picture|video|audio|source|track|iframe|frame|object|embed|script|link";

// 會連線（或把連線的函式交給別人）的寫法
const CAN_CONNECT = new RegExp(
  [
    "(?<![\\w$])fetch\\b",
    "\\b(?:XMLHttpRequest|EventSource|WebSocket|sendBeacon|axios)\\b",
  ].join("|")
);
const CAN_LOAD = new RegExp(
  [
    "\\bnew (?:[\\w$]+\\.)?(?:Image|Audio)\\b",
    `<(?:${LOADING_TAGS}|Avatar|CardMedia)\\b`,
    `\\bcomponent=\\{?\\s*["'](?:${LOADING_TAGS})["']`,
    `\\bcreateElement(?:NS)?\\([^()]*["'](?:${LOADING_TAGS})["']`,
    "\\.(?:src|srcset|poster|srcdoc)\\s*=(?!=)",
    "(?<![\\w$.])url\\(\\s*[\"'$]",
  ].join("|")
);
const CAN_WRITE_HTML =
  /\b(?:innerHTML|outerHTML)\s*=(?!=)|\b(?:insertAdjacentHTML|dangerouslySetInnerHTML|createHTML|createContextualFragment|setHTMLUnsafe)\b|\bdocument\.write/;

const FETCH_CALL =
  /(?<![\w$])(?:(?:globalThis|window|self)\.)?fetch(?:Impl)?\(/g;

// 拿掉註解和字串的內容：說明文字裡也會寫到 fetch()、<img>。"fetch" 和標籤名稱留著，
// globalThis["fetch"]、createElement("img") 才看得出來。
// 字串和註解一起找，字串裡的 /* 才不會被當成註解的開頭
const CODE_ONLY =
  /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\/\*[\s\S]*?\*\/|(?<![:\\"'`])\/\/.*$/gm;
const KEPT_STRING = new RegExp(`^["'](?:fetch|omit|${LOADING_TAGS})["']$`);
const codeOnly = (code) =>
  code.replace(CODE_ONLY, (match, string) => {
    if (!string) return " ";
    return KEPT_STRING.test(string) ? string : '""';
  });

// scripts/ 是開發時在 Node 裡跑的工具，不會包進擴充功能
const sourceFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (file === path.join(SRC, "scripts")) return [];
    if (entry.isDirectory()) return sourceFiles(file);
    return /(?<!\.test)\.(?:js|jsx|mjs|ts|tsx)$/.test(entry.name) ? [file] : [];
  });

// 從左括號開始，取出這次呼叫的所有參數
const callArguments = (code, open) => {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "(") depth += 1;
    if (code[i] === ")") depth -= 1;
    if (depth === 0) return code.slice(open, i + 1);
  }
  return code.slice(open);
};

const sources = sourceFiles(SRC).map((file) => {
  const text = fs.readFileSync(file, "utf8");
  return {
    file: path.relative(SRC, file).split(path.sep).join("/"),
    text,
    code: codeOnly(text),
  };
});
// 介面文字裡也會寫到 <img>、url()，那個檔案只有文字
const filesWith = (pattern) =>
  sources
    .filter(({ file, code }) => file !== "config/i18n.js" && pattern.test(code))
    .map(({ file }) => file)
    .sort();

const fetchCalls = (file) => {
  const { code } = sources.find((source) => source.file === file);
  return [...code.matchAll(FETCH_CALL)].map((match) =>
    callArguments(code, match.index + match[0].length - 1)
  );
};

describe("連線不附 Cookie", () => {
  test("會連線的檔案就是已知的這幾個", () => {
    expect(filesWith(CAN_CONNECT)).toEqual(
      [...WITHOUT_COOKIES, WITH_COOKIES, ...Object.keys(NOT_CONNECTING)].sort()
    );
  });

  test.each(WITHOUT_COOKIES)("%s：每一次呼叫都寫明不附 Cookie", (file) => {
    const calls = fetchCalls(file);
    expect(calls.length).toBeGreaterThan(0);
    // 要放在最後面，前面展開的參數才蓋不掉
    expect(
      calls.filter((args) => !/credentials: "omit",?\s*\}\s*\)$/.test(args))
    ).toEqual([]);
  });

  // 這個檔案附 Cookie 是例外，只有影片頁和字幕檔這兩次；多一次都要先想過要不要附
  test("附 Cookie 的只有 YouTube 的影片頁和字幕檔", () => {
    expect(fetchCalls(WITH_COOKIES)).toEqual(["(url)", "(potUrl.href)"]);
  });

  test.each(Object.keys(NOT_CONNECTING))("%s：沒有自己呼叫 fetch", (file) => {
    expect(fetchCalls(file)).toEqual([]);
  });

  test("會載入檔案的就是已知的這幾個", () => {
    expect(filesWith(CAN_LOAD)).toEqual(Object.keys(LOADING_FILES).sort());
  });

  test("把字串當成 HTML 的就是已知的這幾個", () => {
    expect(filesWith(CAN_WRITE_HTML)).toEqual(Object.keys(WRITING_HTML).sort());
  });

  // react-markdown 會照內容載入圖片；SafeMarkdown 不會
  test("顯示 Markdown 一律用不載入圖片的 SafeMarkdown", () => {
    expect(
      sources
        .filter(({ text }) => /["']react-markdown["']/.test(text))
        .map(({ file }) => file)
    ).toEqual(["components/SafeMarkdown.js"]);
  });

  // 對照：換個寫法也找得出來，上面的檢查才算數
  test.each([
    "const request = fetch; request(url)",
    "(url, doFetch = globalThis.fetch) => doFetch(url)",
    "fetch.call(globalThis, url)",
    'globalThis["fetch"](url)',
    "window.fetch?.(url)",
    "fetch (url)",
    "const { fetch: request } = globalThis; request(url)",
    "const Request = XMLHttpRequest; new Request()",
    "new window.WebSocket(url)",
    "navigator.sendBeacon(url)",
    'import axios from "axios"',
    'const type = "image/*"; fetch(url); // */',
  ])("找得出會連線的寫法：%s", (code) => {
    expect(CAN_CONNECT.test(codeOnly(code))).toBe(true);
  });

  test.each([
    "new Image().src = url",
    "new Audio(url).play()",
    '<img src={url} alt="" />',
    "el.append(`<img src=${url}>`)",
    '<Box component="img" src={url} />',
    "<Avatar src={url} />",
    'document.createElement("img")',
    'document.createElementNS(SVG, "image")',
    "video.poster = url",
    "node.style.background = `url(${url})`",
  ])("找得出會載入檔案的寫法：%s", (code) => {
    expect(CAN_LOAD.test(codeOnly(code))).toBe(true);
  });

  test.each([
    "el.innerHTML = reply",
    'el.insertAdjacentHTML("beforeend", reply)',
    "<div dangerouslySetInnerHTML={{ __html: reply }} />",
    "trustedTypesHelper.createHTML(reply)",
  ])("找得出把字串當成 HTML 的寫法：%s", (code) => {
    expect(CAN_WRITE_HTML.test(codeOnly(code))).toBe(true);
  });

  test("說明文字不算，讀取和比較也不算", () => {
    const code = codeOnly(
      '// 用 fetch() 抓\n/* <img> */ log("fetch failed <img>", el.innerHTML === "", img.src === url);'
    );
    [CAN_CONNECT, CAN_LOAD, CAN_WRITE_HTML].forEach((pattern) => {
      expect(pattern.test(code)).toBe(false);
    });
  });
});
