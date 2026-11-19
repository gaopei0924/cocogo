/**
 * @jest-environment node
 */
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import bestzip from "bestzip";
import { isJunkEntry, readZipEntryNames } from "./archiveUtils";
import { extensionIdFromKey } from "./manifestKey";
import {
  localZipName,
  noteNameFor,
  packChromeBuild,
  removePackLeftovers,
  // 換個名字：testing-library 的 lint 規則會把 render 開頭的函式當成 React 的 render
  renderUpdateNote as updateNoteText,
} from "./packLocalUtils";

// 模擬 package.json 目前的版本號
const VERSION = "2.0.28";
// 用本地時間建立日期，zip 檔名的日期不受時區影響
const BUILT_AT = new Date(2026, 10, 17, 9, 5, 0);

function writeFile(root, relPath, content = "x") {
  const filePath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

// 模擬 build-task.mjs 產生的完整 build/chrome（含 build-info.json 與 Finder 暫存檔）
function makeChromeBuild(buildRoot, { key, dirty = false } = {}) {
  const dir = path.join(buildRoot, "chrome");
  const manifest = {
    manifest_version: 3,
    name: "__MSG_app_name__",
    version: VERSION,
    version_name: `${VERSION} (2026-11-17 8b55d32)`,
    default_locale: "en",
    background: { service_worker: "background.js" },
    content_scripts: [{ js: ["content.js"], matches: ["<all_urls>"] }],
    icons: { 16: "images/logo16.png" },
    action: { default_popup: "popup.html" },
    options_ui: { page: "options.html" },
    ...(key ? { key } : {}),
  };
  writeFile(dir, "manifest.json", JSON.stringify(manifest, null, 2));
  [
    "background.js",
    "content.js",
    "popup.html",
    "options.html",
    "images/logo16.png",
  ].forEach((file) => writeFile(dir, file));
  writeFile(
    dir,
    "_locales/en/messages.json",
    JSON.stringify({ app_name: { message: "Cocogo" } })
  );
  writeFile(
    dir,
    "build-info.json",
    JSON.stringify({
      version: VERSION,
      commit: "8b55d32",
      dirty,
      builtAt: BUILT_AT.toISOString(),
      id: "2026-11-17 8b55d32",
    })
  );
  writeFile(dir, ".DS_Store", "junk");
  writeFile(dir, "images/._logo16.png", "junk");
  return dir;
}

let tmpRoot;
let buildRoot;
let releaseDir;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cocogo-pack-"));
  buildRoot = path.join(tmpRoot, "build");
  releaseDir = path.join(tmpRoot, "release");
  fs.mkdirSync(buildRoot);
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function pack(options = {}) {
  return packChromeBuild({
    buildRoot,
    releaseDir,
    expectedVersion: VERSION,
    zip: bestzip,
    stamp: "1",
    ...options,
  });
}

function releaseFiles() {
  return fs.existsSync(releaseDir) ? fs.readdirSync(releaseDir) : [];
}

function packLeftovers() {
  return fs.readdirSync(buildRoot).filter((name) => name.startsWith(".pack-"));
}

describe("localZipName", () => {
  test("版本、日期（不含連字號）與 commit", () => {
    expect(
      localZipName({ version: VERSION, date: "2026-11-17", sha: "8b55d32" })
    ).toBe("cocogo-chrome-2.0.28-20261117-8b55d32.zip");
  });

  test("有沒提交的修改時加上 -dirty", () => {
    expect(
      localZipName({
        version: VERSION,
        date: "2026-11-17",
        sha: "8b55d32",
        dirty: true,
      })
    ).toBe("cocogo-chrome-2.0.28-20261117-8b55d32-dirty.zip");
  });

  test("拒絕會變成奇怪檔名的值", () => {
    expect(() =>
      localZipName({ version: "../x", date: "2026-11-17", sha: "8b55d32" })
    ).toThrow();
  });
});

describe("noteNameFor", () => {
  test("說明檔和 zip 同名，結尾是「-如何更新.txt」", () => {
    expect(noteNameFor("cocogo-chrome-2.0.28-20261117-8b55d32.zip")).toBe(
      "cocogo-chrome-2.0.28-20261117-8b55d32-如何更新.txt"
    );
  });
});

describe("renderUpdateNote", () => {
  const base = { version: VERSION, date: "2026-11-17", sha: "8b55d32" };
  const noteFor = (overrides = {}) => updateNoteText({ ...base, ...overrides });

  test("寫出版本、commit 與更新步驟（資料夾位置不要換）", () => {
    const note = noteFor();

    expect(note).toContain(VERSION);
    expect(note).toContain("8b55d32");
    expect(note).toContain("位置不要換");
    expect(note).toContain("cocogo");
    expect(note).toContain("chrome://extensions");
    expect(note).toContain("重新載入");
    expect(note).toContain("不要按「移除」");
    expect(note).toContain("Alt+Q");
  });

  test("附上第一次安裝的步驟", () => {
    const note = noteFor();

    expect(note).toContain("第一次安裝");
    expect(note).toContain("開發人員模式");
    expect(note).toContain("載入未封裝項目");
    expect(note).toContain("API");
  });

  test("只有給了擴充功能 ID 才寫出 ID", () => {
    const id = "abcdefghijklmnopabcdefghijklmnop";

    expect(noteFor({ extensionId: id })).toContain(id);
    expect(noteFor()).not.toMatch(/擴充功能 ID/);
  });

  // 第一次交接用手動複製的 build/chrome 時，舊資料夾多半叫 chrome；改了路徑就是另一個擴充功能
  test("舊資料夾名稱和 cocogo 不同時，要先改成舊的名字，完整路徑維持一樣", () => {
    const note = noteFor();

    expect(note).toContain("完整路徑");
    expect(note).toContain("先把它改成舊資料夾的名字");
  });

  // 第一次換成固定 ID 的版本：Chrome 會把它當成新的擴充功能，資料不會跟過去
  test("有固定 ID 時，說明第一次換成固定 ID 前要先匯出、之後再匯入", () => {
    const note = noteFor({ extensionId: "abcdefghijklmnopabcdefghijklmnop" });

    expect(note).toContain("第一次換成固定 ID");
    // 用設定頁上的實際名稱
    expect(note).toContain("包含金鑰（明文）");
    expect(note).toContain("個人規則");
    expect(note).toContain("收藏詞彙");
    expect(note).not.toContain("生字本");
    // 先匯出、再換資料夾、最後才匯入與移除舊卡片
    const block = note.slice(note.indexOf("第一次換成固定 ID"));
    const order = ["匯出", "重新載入", "匯入", "移除"].map((word) =>
      block.indexOf(word)
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // 🔒 含明文金鑰的匯出檔用完要刪
    expect(block).toMatch(/明文金鑰.*刪掉/);
  });

  test("沒有固定 ID 時，不出現換成固定 ID 的段落", () => {
    expect(noteFor()).not.toContain("第一次換成固定 ID");
  });
});

describe("removePackLeftovers", () => {
  test("只刪 build 底下上次中斷留下的 .pack-* 資料夾", () => {
    ["chrome", ".pack-1", ".pack-2", ".staging-chrome-1"].forEach((name) =>
      writeFile(path.join(buildRoot, name), "a.js")
    );

    expect(removePackLeftovers(buildRoot).sort()).toEqual([
      ".pack-1",
      ".pack-2",
    ]);
    expect(fs.readdirSync(buildRoot).sort()).toEqual([
      ".staging-chrome-1",
      "chrome",
    ]);
  });
});

describe("packChromeBuild", () => {
  test("產生解壓縮後是 cocogo/ 資料夾的 zip 與更新說明，不改動 build/chrome", async () => {
    const chromeDir = makeChromeBuild(buildRoot);

    const result = await pack();

    const zipName = "cocogo-chrome-2.0.28-20261117-8b55d32.zip";
    expect(result.zipPath).toBe(path.join(releaseDir, zipName));
    expect(releaseFiles().sort()).toEqual(
      [zipName, "cocogo-chrome-2.0.28-20261117-8b55d32-如何更新.txt"].sort()
    );
    const entries = readZipEntryNames(fs.readFileSync(result.zipPath));
    expect(entries).toContain("cocogo/manifest.json");
    expect(entries).toContain("cocogo/build-info.json");
    expect(entries.every((entry) => entry.startsWith("cocogo/"))).toBe(true);
    expect(entries.filter(isJunkEntry)).toEqual([]);
    expect(fs.readFileSync(result.notePath, "utf8")).toContain("位置不要換");
    // 只清複本裡的暫存檔，Chrome 正在讀的 build/chrome 原封不動
    expect(fs.existsSync(path.join(chromeDir, ".DS_Store"))).toBe(true);
    expect(packLeftovers()).toEqual([]);
    expect(result.extensionId).toBeNull();
  });

  test("build-info.json 記錄有沒提交的修改時，檔名加上 -dirty", async () => {
    makeChromeBuild(buildRoot, { dirty: true });

    const result = await pack({ zip: bestzip.nodeZip });

    expect(path.basename(result.zipPath)).toBe(
      "cocogo-chrome-2.0.28-20261117-8b55d32-dirty.zip"
    );
  });

  test("manifest 帶有固定 ID 的 key 時，回傳並在說明裡寫出 ID", async () => {
    const key = crypto
      .generateKeyPairSync("rsa", { modulusLength: 2048 })
      .publicKey.export({ type: "spki", format: "der" })
      .toString("base64");
    makeChromeBuild(buildRoot, { key });

    const result = await pack({ zip: bestzip.nodeZip });

    expect(result.extensionId).toBe(extensionIdFromKey(key));
    expect(fs.readFileSync(result.notePath, "utf8")).toContain(
      result.extensionId
    );
  });

  test("建置不完整時失敗，不產生 zip，也不留下 .pack-*", async () => {
    const chromeDir = makeChromeBuild(buildRoot);
    fs.rmSync(path.join(chromeDir, "background.js"));

    await expect(pack()).rejects.toThrow(/background\.js/);
    expect(releaseFiles()).toEqual([]);
    expect(packLeftovers()).toEqual([]);
  });

  test("版本號和 package.json 不同時失敗", async () => {
    makeChromeBuild(buildRoot);

    await expect(pack({ expectedVersion: "9.9.9" })).rejects.toThrow(/9\.9\.9/);
    expect(releaseFiles()).toEqual([]);
  });

  test("沒有 build-info.json（舊的建置）時失敗並說明要重建", async () => {
    const chromeDir = makeChromeBuild(buildRoot);
    fs.rmSync(path.join(chromeDir, "build-info.json"));

    await expect(pack()).rejects.toThrow(/build-info\.json/);
    expect(releaseFiles()).toEqual([]);
  });

  test("打包失敗時刪掉不完整的 zip，也不留下 .pack-*", async () => {
    makeChromeBuild(buildRoot);
    const brokenZip = async ({ destination }) => {
      fs.writeFileSync(destination, "partial");
      throw new Error("zip 被中斷");
    };

    await expect(pack({ zip: brokenZip })).rejects.toThrow(/zip 被中斷/);
    expect(releaseFiles()).toEqual([]);
    expect(packLeftovers()).toEqual([]);
  });

  test("zip 裡沒有 cocogo/manifest.json 時失敗並刪掉 zip", async () => {
    makeChromeBuild(buildRoot);
    // 模擬打包方式錯誤：進到資料夾裡平鋪打包，根目錄就沒有 cocogo/
    const flatZip = ({ cwd, source, destination }) =>
      bestzip.nodeZip({
        cwd: path.join(cwd, source),
        source: "*",
        destination,
      });

    await expect(pack({ zip: flatZip })).rejects.toThrow(
      /cocogo\/manifest\.json/
    );
    expect(releaseFiles()).toEqual([]);
  });

  test("release/ 裡同名的舊 zip 會被取代，不會被追加進去", async () => {
    makeChromeBuild(buildRoot);
    writeFile(tmpRoot, "stale/stale.txt", "old");
    fs.mkdirSync(releaseDir);
    await bestzip.nodeZip({
      cwd: path.join(tmpRoot, "stale"),
      source: "*",
      destination: path.join(
        releaseDir,
        "cocogo-chrome-2.0.28-20261117-8b55d32.zip"
      ),
    });

    const result = await pack();

    expect(readZipEntryNames(fs.readFileSync(result.zipPath))).not.toContain(
      "stale.txt"
    );
  });
});
