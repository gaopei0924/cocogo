// 依賴安全底線（pkg/deps）：鎖定檔裡每一份列管套件都必須是已修補版本。
// 讀的是 pnpm-lock.yaml（實際安裝、打包進擴充功能的版本），而不是 package.json 的範圍字串，
// 這樣其他分支合併時若把鎖定檔帶回舊版，或有人又加回整條釘死的 override，這裡會立刻變紅。
// 底線版本依 2026-10-30 查到的 GitHub Advisory 首個修補版訂定；新公告出現時請一併調高。
// 修補版裝不上、但確認出貨程式碼碰不到受影響功能的公告，列在 ACCEPTED_ADVISORIES，
// 綁住目前版本並以用法守門測試把關（有人開始用到受影響的 API 就變紅）。
//
// 注意 webdav：webpack 依 exports 的 "browser" 條件載入 webdav/dist/web/index.js，
// 那是 webdav 作者發佈時就打包好的單檔，裡面自帶 fast-xml-parser、minimatch 的副本。
// 所以真正出貨的 XML 解析器版本由 webdav 的版本決定（5.8.0 內含 fast-xml-parser 4.5.1，
// 5.11.0 內含 5.11.1），pnpm overrides 改不到它。fast-xml-parser 的底線只保護 Node 端
// （測試、腳本）；出貨端靠的是 webdav 的底線。
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "..");
const SRC = __dirname;

const readRootFile = (name) => fs.readFileSync(path.join(ROOT, name), "utf8");

/**
 * 列出 src 底下所有非測試的原始碼檔（出貨的程式碼）。
 *
 * @param {string} dir
 * @returns {{file: string, text: string}[]}
 */
const listSourceFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    if (!/\.jsx?$/.test(entry.name) || /\.test\.jsx?$/.test(entry.name)) {
      return [];
    }
    return [
      { file: path.relative(SRC, full), text: fs.readFileSync(full, "utf8") },
    ];
  });

/**
 * 找出從某個套件 import 進來的名稱。
 *
 * @param {string} text 原始碼
 * @param {string[]} packages 套件名稱
 * @returns {{defaults: string[], named: string[], namespace: boolean, required: boolean}}
 */
const importsFrom = (text, packages) => {
  const from = packages
    .map((name) => name.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&"))
    .join("|");
  const importRe = new RegExp(
    `import\\s+([^;]*?)\\s+from\\s+["'](?:${from})["']`,
    "g"
  );
  const clauses = [...text.matchAll(importRe)].map(([, clause]) => clause);
  const named = clauses.flatMap((clause) => {
    const braces = clause.match(/\{([^}]*)\}/);
    return braces
      ? braces[1]
          .split(",")
          .map((part) => part.trim().split(/\s+as\s+/)[0])
          .filter(Boolean)
      : [];
  });
  const defaults = clauses
    .map((clause) =>
      clause
        .replace(/\{[^}]*\}/, "")
        .split(",")[0]
        .trim()
    )
    .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
  return {
    defaults,
    named,
    namespace: clauses.some((clause) => /\*\s+as\s+/.test(clause)),
    required: new RegExp(`require\\(\\s*["'](?:${from})["']`).test(text),
  };
};

/**
 * 把 "1.2.3" 或 "1.2.3-beta.1" 轉成數字陣列，只比較主版號.次版號.修訂號。
 *
 * @param {string} version
 * @returns {number[]}
 */
const parseVersion = (version) =>
  version
    .split(/[-+]/)[0]
    .split(".")
    .map((part) => Number(part));

/**
 * 比較兩個版本號，a 較新回傳正數、相同回傳 0、較舊回傳負數。
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
const compareVersions = (a, b) => {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

/**
 * 從 lockfile v9 的 packages: 區段列出每個 name@version。
 *
 * @param {string} lockText
 * @returns {{name: string, version: string}[]}
 */
const listLockedPackages = (lockText) => {
  const start = lockText.indexOf("\npackages:\n");
  const end = lockText.indexOf("\nsnapshots:\n");
  if (start === -1) {
    throw new Error("pnpm-lock.yaml 找不到 packages: 區段，格式可能已變更");
  }
  const section = lockText.slice(start, end === -1 ? undefined : end);
  const entry = /^ {2}'?((?:@[^@/\s']+\/)?[^@\s']+)@([^\s:'(]+)'?:/gm;
  return [...section.matchAll(entry)].map(([, name, version]) => ({
    name,
    version,
  }));
};

// required：鎖定檔裡一定要有這個套件（直接依賴或已知的必經路徑），
// 避免套件改名或被移除後這份測試變成什麼都沒檢查。
// major：只檢查這個主版號的副本（例如 minimatch 在建置工具鏈裡還有別的主版號）。
const SECURITY_FLOORS = [
  {
    name: "webdav",
    min: "5.11.0",
    required: true,
    why: "出貨的 web 版內含 fast-xml-parser 5.11.1 與 minimatch 9.0.9",
  },
  {
    name: "fast-xml-parser",
    min: "5.10.1",
    required: true,
    why: "GHSA-m7jm-9gc2-mpf2、GHSA-8gc5-j5rx-235r、GHSA-gh4j-gqv2-49f6（4.x 無修補）、GHSA-8r6m-32jq-jx6q",
  },
  {
    name: "minimatch",
    major: 9,
    min: "9.0.7",
    required: false,
    why: "GHSA-3ppc-4f35-3m26、GHSA-7r86-cg39-jmmj、GHSA-23c5-xmqv-rm74",
  },
  {
    name: "dompurify",
    min: "3.4.17",
    required: true,
    why: "GHSA-cg2g-xh64-v4q7、GHSA-mrv2-3pqr-j5jr 等",
  },
  {
    name: "react-router-dom",
    min: "6.30.6",
    required: true,
    why: "GHSA-jjmj-jmhj-qwj2",
  },
  {
    name: "react-router",
    min: "6.30.4",
    required: true,
    why: "GHSA-2j2x-hqr9-3h42",
  },
  {
    name: "@remix-run/router",
    min: "1.23.3",
    required: true,
    why: "GHSA-2j2x-hqr9-3h42",
  },
  {
    name: "shell-quote",
    min: "1.11.0",
    required: true,
    why: "GHSA-w7jw-789q-3m8p、GHSA-395f-4hp3-45gv、GHSA-pqg4-j6r4-53mv（1.8.4 仍受影響）",
  },
  {
    name: "websocket-driver",
    min: "0.7.5",
    required: true,
    why: "GHSA-xv26-6w52-cph6、GHSA-mp7j-qc5w-4988",
  },
  {
    name: "proxy-addr",
    min: "2.0.8",
    required: true,
    why: "GHSA-jqcg-44mw-7w3h（dev server 的 express）",
  },
  // 以下都只在建置、測試或 dev server 時用到，出貨的 bundle 不含；
  // 修補版都在原本宣告的範圍內、且已發佈超過兩週，所以照樣守住底線。
  {
    name: "yaml",
    major: 1,
    min: "1.10.3",
    required: false,
    why: "GHSA-48c2-rrv3-qjmp（@emotion/css → babel-plugin-macros → cosmiconfig）",
  },
  {
    name: "diff",
    major: 5,
    min: "5.2.2",
    required: false,
    why: "GHSA-73rr-hh4g-fpgx（react-markdown → micromark → uvu）",
  },
  // 刻意不列 @babel/core（GHSA-4x5r-pxfx-6jf8，low）：7.29.x 雖在 ^7.22.20 範圍內，
  // 但會連帶換上新版 browserslist／caniuse-lite，實測四個出貨 bundle 都變小 30～60 KB（轉譯結果改變），
  // 和 browserslist 不動的理由相同，要等專門驗證轉譯差異時再一起升。
  {
    name: "ajv",
    major: 6,
    min: "6.14.0",
    required: false,
    why: "GHSA-2g4f-4pwh-qvx6（eslint、webpack 的 schema-utils）",
  },
  {
    name: "ajv",
    major: 8,
    min: "8.18.0",
    required: false,
    why: "GHSA-2g4f-4pwh-qvx6（webpack 的 schema-utils）",
  },
  {
    name: "colord",
    min: "2.9.4",
    required: false,
    why: "GHSA-2wm5-q62r-hmrv（cssnano 的 postcss-colormin）",
  },
  {
    name: "follow-redirects",
    min: "1.16.0",
    required: false,
    why: "GHSA-r4q5-vmmm-2653（dev server 的 http-proxy）",
  },
  {
    name: "http-proxy-middleware",
    major: 2,
    min: "2.0.10",
    required: false,
    why: "GHSA-64mm-vxmg-q3vj（webpack-dev-server）",
  },
  {
    name: "postcss-selector-parser",
    major: 6,
    min: "6.1.3",
    required: false,
    why: "GHSA-w9m9-85wc-3x92（GHSA-rj75-hqrm-r3gf 的 6.1.5 發佈未滿兩週，暫不升）",
  },
  {
    name: "postcss-selector-parser",
    major: 7,
    min: "7.1.6",
    required: false,
    why: "GHSA-w9m9-85wc-3x92、GHSA-rj75-hqrm-r3gf（css-loader）",
  },
  {
    name: "qs",
    major: 6,
    min: "6.14.2",
    required: false,
    why: "GHSA-w7fw-mjwx-w883（express ~6.14.0；其餘 qs 公告的修補版超出 ~6.14 範圍）",
  },
];

// 已評估、刻意接受的公告：修補版超出目前可升的範圍（或要跨主版號），而且出貨的程式碼
// 碰不到受影響的功能。每一筆都綁住目前鎖定的版本：版本一變（升級或被別的分支帶回）就變紅，
// 提醒重新評估、改列進 SECURITY_FLOORS；下方另有用法守門測試，有人開始用到受影響的
// API 時也會變紅。
const ACCEPTED_ADVISORIES = [
  {
    name: "decode-uri-component",
    version: "0.4.1",
    via: "query-string@8.2.0（宣告 ^0.4.1，修補版 0.5.0／0.5.1 超出範圍）",
    advisories: "GHSA-qr28-fpjm-wq7f、GHSA-vcc3-ghjq-m6fr",
    why: "解碼惡意百分比編碼字串時的阻斷服務。query-string 只有 parse／parseUrl／extract 與內部呼叫它們的 pick／exclude／stringifyUrl 會解碼，src 只用 queryString.stringify 組網址",
  },
  {
    name: "react-router",
    version: "6.30.6",
    via: "react-router-dom@6.30.6（兩則公告都只在 7.18.0 修補，6.x 沒有修補版）",
    advisories: "GHSA-wrjc-x8rr-h8h6、GHSA-337j-9hxr-rhxg",
    why: "前者是 <Link>／useNavigate 帶入反斜線網址的開放重新導向，後者是 data router 在 SSR hydration 還原錯誤物件。設定頁只用宣告式 HashRouter，沒有 navigate()、<Navigate>、data router 或 SSR；JSX 的 to= 只能是字串常值、同檔寫死的字串常數，或 REVIEWED_ROUTER_LINK_TARGETS 列出、已確認來源寫死的運算式",
  },
];

const lockedPackages = listLockedPackages(readRootFile("pnpm-lock.yaml"));
const sourceFiles = listSourceFiles(SRC);

// query-string 只允許 stringify：其餘函式（含 stringifyUrl、pick、exclude）都會走到解碼
const QUERY_STRING_ALLOWED = new Set(["stringify"]);

// react-router 白名單：宣告式 HashRouter 與固定路徑的連結元件。
// 新增的 API 要先確認不受 ACCEPTED_ADVISORIES 裡的公告影響，再加進來
const REACT_ROUTER_ALLOWED = new Set([
  "HashRouter",
  "Routes",
  "Route",
  "Outlet",
  "Link",
  "NavLink",
  "useLocation",
  "useMatch",
]);

const NAVIGATE_USAGE = /\bnavigate\s*\(|<Navigate\b|\buseNavigate\b/;

// GHSA-wrjc-x8rr-h8h6 要「不可信的路徑進到 Link／NavLink 的 to」才會發生，所以 JSX 的 to= 只放行
// 字串常值與同檔寫死的字串常數。其餘運算式要先確認來源寫死，再以「檔案 → 運算式」列進來；
// 改動這些運算式的來源（例如改成讀網址參數或儲存的資料）時，也要回來重新審查。
const REVIEWED_ROUTER_LINK_TARGETS = Object.freeze({
  // LinkItem 的 url 只來自同檔寫死的 NAV_GROUPS 選單
  "views/Options/Navigator.js": Object.freeze(["url"]),
  // 搜尋結果的路徑與欄位代號都寫死在 settingsIndex.js；翻譯服務的代號先過 optionsLink.js 的
  // isLinkableApiSlug（只有英數、底線與連字號），settingsIndex.test.js 有測試守著
  "views/Options/SettingsSearch.js": Object.freeze(["settingPath(item)"]),
});

const STATIC_STRING = /^"[^"]*"$|^'[^']*'$|^`[^`$]*`$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * 讀出 JSX 屬性值：引號字串保留引號，大括號運算式去掉外層大括號。
 *
 * @param {string} text 原始碼
 * @param {number} start 屬性值第一個字元的位置（= 號之後）
 * @returns {string}
 */
const readJsxAttributeValue = (text, start) => {
  const quote = text[start];
  if (quote === '"' || quote === "'") {
    return text.slice(start, text.indexOf(quote, start + 1) + 1);
  }
  if (quote !== "{") return text.slice(start, start + 40).trim();
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    if (text[i] === "}") depth -= 1;
    if (depth === 0) return text.slice(start + 1, i).trim();
  }
  return text.slice(start + 1).trim();
};

/**
 * 列出一段原始碼裡每個 JSX 屬性 to= 的值。前面要有空白，網址裡的 ?to= 不算。
 *
 * @param {string} text
 * @returns {string[]}
 */
const jsxToValues = (text) =>
  [...text.matchAll(/(?<=\s)to=/g)].map(({ index }) =>
    readJsxAttributeValue(text, index + "to=".length)
  );

// 識別字是否為同檔頂層宣告、值為字串常值的常數，例如 const API_PAGE_PATH = "/apis";
const isModuleStringConstant = (text, name) =>
  new RegExp(
    `^(?:export\\s+)?const\\s+${name}\\s*=\\s*("[^"]*"|'[^']*'|\`[^\`$]*\`)\\s*;`,
    "m"
  ).test(text);

const normalizeFile = (file) => file.split(path.sep).join("/");

/**
 * 列出一個檔案裡來源未經確認的 to= 值。
 *
 * @param {{file: string, text: string}} source
 * @returns {string[]}
 */
const unreviewedLinkTargets = ({ file, text }) => {
  const reviewed = REVIEWED_ROUTER_LINK_TARGETS[normalizeFile(file)] || [];
  return jsxToValues(text)
    .filter(
      (value) =>
        !STATIC_STRING.test(value) &&
        !(IDENTIFIER.test(value) && isModuleStringConstant(text, value)) &&
        !reviewed.includes(value)
    )
    .map((value) => `${normalizeFile(file)}: to={${value}}`);
};

/**
 * 列出一個檔案裡 query-string 不在白名單內的用法。
 *
 * @param {{file: string, text: string}} source
 * @returns {string[]}
 */
const queryStringMisuse = ({ file, text }) => {
  const { defaults, named, namespace, required } = importsFrom(text, [
    "query-string",
  ]);
  const members = defaults.flatMap((binding) =>
    [...text.matchAll(new RegExp(`\\b${binding}\\.(\\w+)`, "g"))].map(
      ([, member]) => member
    )
  );
  return [
    ...[...named, ...members].filter((name) => !QUERY_STRING_ALLOWED.has(name)),
    ...(namespace ? ["import * as"] : []),
    ...(required ? ["require()"] : []),
  ].map((name) => `${file}: ${name}`);
};

/**
 * 列出一個檔案從 react-router(-dom) 取用的 API 名稱。
 *
 * @param {{file: string, text: string}} source
 * @returns {string[]}
 */
const reactRouterApis = ({ text }) => {
  const { defaults, named, namespace, required } = importsFrom(text, [
    "react-router-dom",
    "react-router",
  ]);
  return [
    ...named,
    ...defaults.map(() => "default"),
    ...(namespace ? ["import * as"] : []),
    ...(required ? ["require()"] : []),
  ];
};

const copiesOf = ({ name, major }) =>
  lockedPackages.filter(
    (pkg) =>
      pkg.name === name &&
      (major === undefined || parseVersion(pkg.version)[0] === major)
  );

describe("pnpm-lock.yaml 解析", () => {
  test("能讀出套件清單", () => {
    expect(lockedPackages.length).toBeGreaterThan(100);
    expect(lockedPackages).toContainEqual({
      name: "react",
      version: expect.any(String),
    });
  });

  test("能正確解析 scoped 套件名稱", () => {
    expect(lockedPackages.some((pkg) => pkg.name === "@mui/material")).toBe(
      true
    );
  });
});

describe("依賴安全底線", () => {
  test.each(SECURITY_FLOORS)("$name 每一份副本都 >= $min（$why）", (floor) => {
    const copies = copiesOf(floor);
    if (floor.required) {
      expect(copies.length).toBeGreaterThan(0);
    }
    const outdated = copies
      .filter((pkg) => compareVersions(pkg.version, floor.min) < 0)
      .map((pkg) => `${pkg.name}@${pkg.version}`);
    expect(outdated).toEqual([]);
  });

  // fast-xml-parser 曾被 "4.5.4" 這種寫死版本的 override 凍住，日後的修補版升不上去，
  // pnpm update 也跨不過去，只有手動跑 pnpm audit 才會發現。override 一律寫成只設下限的範圍，
  // 例如 "shell-quote@<1.12.0": "^1.12.0"：只把低於下限的請求拉上來，之後的修補版照常可升。
  test("overrides 只設下限、不寫死單一版本", () => {
    const { pnpm = {} } = JSON.parse(readRootFile("package.json"));
    const exactPins = Object.entries(pnpm.overrides || {})
      .filter(([, spec]) =>
        /^=?\s*\d+\.\d+\.\d+([-+][\w.]+)?$/.test(spec.trim())
      )
      .map(([selector, spec]) => `${selector}: ${spec}`);
    expect(exactPins).toEqual([]);
  });

  test("不可再用整條釘死的 fast-xml-parser override 把 webdav 的 5.x 壓回 4.x", () => {
    const { pnpm = {} } = JSON.parse(readRootFile("package.json"));
    const overrides = pnpm.overrides || {};
    const pinned = overrides["fast-xml-parser"];
    if (pinned !== undefined) {
      expect(
        parseVersion(pinned.replace(/^[^\d]*/, ""))[0]
      ).toBeGreaterThanOrEqual(5);
    }
  });
});

describe("刻意接受的公告", () => {
  test.each(ACCEPTED_ADVISORIES)(
    "$name 只鎖在已評估的 $version（$advisories）",
    (accepted) => {
      const versions = copiesOf(accepted).map((pkg) => pkg.version);
      // 版本變了就重新評估：已升到修補版請移除這筆、改列 SECURITY_FLOORS
      expect(versions.length).toBeGreaterThan(0);
      expect([...new Set(versions)]).toEqual([accepted.version]);
    }
  );

  // decode-uri-component 只會被 query-string 的解析函式呼叫
  test("src 只用 query-string 的 stringify，不用任何會解碼的函式", () => {
    expect(sourceFiles.flatMap(queryStringMisuse)).toEqual([]);
    // 確認守門測試真的有檢查到東西
    expect(
      sourceFiles.some(({ text }) => /from\s+["']query-string["']/.test(text))
    ).toBe(true);
  });

  test("src 沒有用到 parse、parseUrl、extract 解析網址參數", () => {
    const offenders = sourceFiles
      .filter(({ text }) =>
        /\bqueryString\.(parse|parseUrl|extract)\b|import\s*\{[^}]*\b(parse|parseUrl|extract)\b[^}]*\}\s*from\s*["']query-string["']/.test(
          text
        )
      )
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  // react-router 兩則公告分別需要 navigate／Link 帶入不可信的網址、或 data router 的 SSR hydration
  test("src 沒有 navigate()、<Navigate> 或 useNavigate", () => {
    const offenders = sourceFiles
      .filter(({ text }) => NAVIGATE_USAGE.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  test("react-router 只用宣告式 HashRouter 與固定路徑的連結元件", () => {
    const used = sourceFiles.flatMap((source) =>
      reactRouterApis(source).map((name) => `${source.file}: ${name}`)
    );
    expect(
      used.filter((entry) => !REACT_ROUTER_ALLOWED.has(entry.split(": ")[1]))
    ).toEqual([]);
    expect(used.some((entry) => entry.endsWith(": HashRouter"))).toBe(true);
  });

  test("Link／NavLink 的 to= 只用寫死的路徑", () => {
    expect(sourceFiles.flatMap(unreviewedLinkTargets)).toEqual([]);
    // 確認守門測試真的有檢查到東西
    expect(sourceFiles.some(({ text }) => jsxToValues(text).length > 0)).toBe(
      true
    );
  });

  test("審查清單沒有過期的項目，Navigator 的選單網址也都寫死", () => {
    const findSource = (file) =>
      sourceFiles.find((source) => normalizeFile(source.file) === file);
    // 用不到的項目要刪掉，免得日後同名的運算式換了來源卻直接放行
    Object.entries(REVIEWED_ROUTER_LINK_TARGETS).forEach(([file, values]) => {
      const source = findSource(file);
      expect(source).toBeDefined();
      const used = jsxToValues(source.text);
      expect(values.filter((value) => !used.includes(value))).toEqual([]);
    });

    const urls = [
      ...findSource("views/Options/Navigator.js").text.matchAll(
        /\burl:\s*([^,\n}]+)/g
      ),
    ].map(([, value]) => value.trim());
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((value) => !STATIC_STRING.test(value))).toEqual([]);
  });

  // 守門測試本身要認得出違規寫法，否則永遠是綠的
  describe("守門測試認得出違規寫法", () => {
    const fixture = (text) => ({ file: "fixture.js", text });

    test("query-string：預設匯入的 parse、具名匯入的 parseUrl、namespace 與 require", () => {
      expect(
        queryStringMisuse(
          fixture(
            'import qs from "query-string";\nqs.stringify(a);\nqs.parse(location.search);'
          )
        )
      ).toEqual(["fixture.js: parse"]);
      expect(
        queryStringMisuse(
          fixture('import { stringify, parseUrl as p } from "query-string";')
        )
      ).toEqual(["fixture.js: parseUrl"]);
      expect(
        queryStringMisuse(fixture('import * as qs from "query-string";'))
      ).toEqual(["fixture.js: import * as"]);
      expect(
        queryStringMisuse(fixture('const qs = require("query-string");'))
      ).toEqual(["fixture.js: require()"]);
      expect(
        queryStringMisuse(
          fixture(
            'import queryString from "query-string";\nqueryString.stringify(a);'
          )
        )
      ).toEqual([]);
    });

    test("react-router：navigate、<Navigate> 與白名單外的 API", () => {
      expect(NAVIGATE_USAGE.test("const go = useNavigate();")).toBe(true);
      expect(NAVIGATE_USAGE.test("navigate(userInput)")).toBe(true);
      expect(NAVIGATE_USAGE.test('<Navigate to="/x" />')).toBe(true);
      expect(NAVIGATE_USAGE.test("window.navigator.clipboard")).toBe(false);
      expect(
        reactRouterApis(
          fixture(
            'import { createBrowserRouter, Link as RouterLink } from "react-router-dom";'
          )
        )
      ).toEqual(["createBrowserRouter", "Link"]);
    });

    test("react-router：to= 只放行字串常值、同檔字串常數與審查過的運算式", () => {
      const offenders = (text, file = "fixture.js") =>
        unreviewedLinkTargets({ file, text });

      expect(
        offenders('<RouterLink to={searchParams.get("next")}>x</RouterLink>')
      ).toEqual(['fixture.js: to={searchParams.get("next")}']);
      // 樣板字串裡帶變數的路徑；用跳脫的 \${ 寫出原始碼裡的 ${id}
      expect(offenders(`<NavLink to={\`/x/\${id}\`} />`)).toEqual([
        `fixture.js: to={\`/x/\${id}\`}`,
      ]);
      expect(offenders("<Link\n  to={{ pathname: next }}\n/>")).toEqual([
        "fixture.js: to={{ pathname: next }}",
      ]);
      expect(
        offenders("const NEXT = location.hash;\n<Link to={NEXT} />")
      ).toEqual(["fixture.js: to={NEXT}"]);
      expect(offenders("<NavLink to={url} />")).toEqual([
        "fixture.js: to={url}",
      ]);

      expect(
        offenders(
          '<NavLink to="/rules" />\n<Link to={"/apis"} />\n<a href="https://x.test/?to=1" />'
        )
      ).toEqual([]);
      expect(
        offenders(
          'const API_PAGE_PATH = "/apis";\n<Button component={RouterLink}\n  to={API_PAGE_PATH}\n/>'
        )
      ).toEqual([]);
      expect(
        offenders(
          "<NavLink to={url} />",
          path.join("views", "Options", "Navigator.js")
        )
      ).toEqual([]);
    });
  });
});
