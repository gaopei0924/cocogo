// content.js 會注入每個網頁的每個 frame（all_frames、match_about_blank），體積直接影響每次載入。
// 雲端同步（sync.js 與 webdav，約 68 KB）只該在背景頁與設定頁執行：content 端一律經由
// libs/syncPolyfill.js 請背景頁代為同步。這裡沿著靜態 import 走一遍 content.js 的相依圖，
// 有人又在 content 可達的模組直接 import sync.js 時會立刻變紅。
// syncPolyfill.js 給油猴版用的 require("./sync") 由建置期常數剪枝，不在這裡檢查，
// 改由 libs/syncPolyfill.test.js 逐一驗證各建置的名單。
import fs from "fs";
import path from "path";

const SRC = __dirname;

const IMPORT_PATTERN =
  /(?:^|[\s;])(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|(?:^|[\s;])import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

/**
 * 把相對路徑的 import 解析成實際檔案；套件名稱回傳 null。
 *
 * @param {string} fromFile 發出 import 的檔案
 * @param {string} specifier import 的目標字串
 * @returns {string|null}
 */
const resolveLocal = (fromFile, specifier) => {
  if (!specifier.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base, `${base}.js`, `${base}.jsx`, `${base}/index.js`];
  const found = candidates.find(
    (file) => fs.existsSync(file) && fs.statSync(file).isFile()
  );
  if (!found) {
    throw new Error(`無法解析 ${specifier}（來自 ${fromFile}）`);
  }
  return found;
};

/**
 * 從入口沿靜態 import 收集可達的本地檔案與第三方套件。
 *
 * @param {string} entry 入口檔案
 * @returns {{files: Set<string>, packages: Set<string>}}
 */
const collectGraph = (entry) => {
  const files = new Set([entry]);
  const packages = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift();
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT_PATTERN)) {
      const specifier = match[1] || match[2] || match[3];
      const local = resolveLocal(file, specifier);
      if (!local) {
        packages.add(specifier);
      } else if (!files.has(local)) {
        files.add(local);
        queue.push(local);
      }
    }
  }
  return { files, packages };
};

describe("content.js bundle", () => {
  const graph = collectGraph(path.join(SRC, "content.js"));

  test("the walker actually follows the content script's imports", () => {
    expect(graph.files).toContain(path.join(SRC, "libs", "rules.js"));
    expect(graph.files).toContain(path.join(SRC, "hooks", "Storage.js"));
  });

  test("does not import the cloud sync module", () => {
    expect(graph.files).not.toContain(path.join(SRC, "libs", "sync.js"));
  });

  test("does not import webdav", () => {
    expect(graph.packages).not.toContain("webdav");
  });
});
