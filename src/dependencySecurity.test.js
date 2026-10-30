// 依賴安全底線（pkg/deps）：鎖定檔裡每一份列管套件都必須是已修補版本。
// 讀的是 pnpm-lock.yaml（實際安裝、打包進擴充功能的版本），而不是 package.json 的範圍字串，
// 這樣其他分支合併時若把鎖定檔帶回舊版，或有人又加回整條釘死的 override，這裡會立刻變紅。
// 底線版本依 2026-10-30 查到的 GitHub Advisory 首個修補版訂定；新公告出現時請一併調高。
//
// 注意 webdav：webpack 依 exports 的 "browser" 條件載入 webdav/dist/web/index.js，
// 那是 webdav 作者發佈時就打包好的單檔，裡面自帶 fast-xml-parser、minimatch 的副本。
// 所以真正出貨的 XML 解析器版本由 webdav 的版本決定（5.8.0 內含 fast-xml-parser 4.5.1，
// 5.11.0 內含 5.11.1），pnpm overrides 改不到它。fast-xml-parser 的底線只保護 Node 端
// （測試、腳本）；出貨端靠的是 webdav 的底線。
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "..");

const readRootFile = (name) => fs.readFileSync(path.join(ROOT, name), "utf8");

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
];

const lockedPackages = listLockedPackages(readRootFile("pnpm-lock.yaml"));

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
  test.each(SECURITY_FLOORS)(
    "$name 每一份副本都 >= $min（$why）",
    (floor) => {
      const copies = copiesOf(floor);
      if (floor.required) {
        expect(copies.length).toBeGreaterThan(0);
      }
      const outdated = copies
        .filter((pkg) => compareVersions(pkg.version, floor.min) < 0)
        .map((pkg) => `${pkg.name}@${pkg.version}`);
      expect(outdated).toEqual([]);
    }
  );

  test("不可再用整條釘死的 fast-xml-parser override 把 webdav 的 5.x 壓回 4.x", () => {
    const { pnpm = {} } = JSON.parse(readRootFile("package.json"));
    const overrides = pnpm.overrides || {};
    const pinned = overrides["fast-xml-parser"];
    if (pinned !== undefined) {
      expect(parseVersion(pinned.replace(/^[^\d]*/, ""))[0]).toBeGreaterThanOrEqual(
        5
      );
    }
  });
});
