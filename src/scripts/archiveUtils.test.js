/**
 * @jest-environment node
 */
import fs from "fs";
import os from "os";
import path from "path";
import bestzip from "bestzip";
import {
  ARCHIVE_TASKS,
  archiveTask,
  findZipProblems,
  isJunkEntry,
  readZipEntryNames,
  removeJunkFiles,
  removeStaleZips,
} from "./archiveUtils";

const STORE_TARGETS = ["chrome", "edge", "firefox", "thunderbird"];
// 模擬 package.json 目前的版本號
const VERSION = "2.0.28";

function writeFile(root, relPath, content = "x") {
  const filePath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

// 模擬一份被 Finder 汙染過的擴充功能建置輸出
function makeExtensionBuild(
  buildRoot,
  name,
  { withManifest = true, version = VERSION, key } = {}
) {
  if (withManifest) {
    writeFile(
      buildRoot,
      `${name}/manifest.json`,
      JSON.stringify({ manifest_version: 3, version, ...(key ? { key } : {}) })
    );
  }
  writeFile(buildRoot, `${name}/background.js`, "");
  writeFile(buildRoot, `${name}/images/logo16.png`, "png");
  writeFile(buildRoot, `${name}/_locales/en/messages.json`, "{}");
  writeFile(buildRoot, `${name}/.DS_Store`, "junk");
  writeFile(buildRoot, `${name}/images/.DS_Store`, "junk");
  writeFile(buildRoot, `${name}/images/._logo16.png`, "junk");
  writeFile(buildRoot, `${name}/__MACOSX/._background.js`, "junk");
}

function taskOf(name) {
  return ARCHIVE_TASKS.find((task) => task.name === name);
}

// 模擬 build-task.mjs 的 edge 建置：整包複製 chrome
function copyBuild(from, to) {
  fs.cpSync(path.join(buildRoot, from), path.join(buildRoot, to), {
    recursive: true,
  });
}

function runTask(name, { zip = bestzip, expectedVersion = VERSION } = {}) {
  return archiveTask({ buildRoot, task: taskOf(name), zip, expectedVersion });
}

function zipEntries(zipPath) {
  return readZipEntryNames(fs.readFileSync(zipPath));
}

let buildRoot;

beforeEach(() => {
  buildRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cocogo-archive-"));
});

afterEach(() => {
  fs.rmSync(buildRoot, { recursive: true, force: true });
});

describe("ARCHIVE_TASKS", () => {
  test.each(STORE_TARGETS)(
    "%s 以平鋪方式打包，且要求 manifest.json 在 ZIP 根目錄",
    (name) => {
      const task = taskOf(name);
      expect(task).toMatchObject({
        source: name,
        output: `${name}.zip`,
        flat: true,
        requireManifest: true,
      });
    }
  );

  test("edge 標記為 chrome 的複本，其他目標沒有", () => {
    expect(taskOf("edge").copyOf).toBe("chrome");
    ["chrome", "firefox", "thunderbird", "userscript"].forEach((name) => {
      expect(taskOf(name).copyOf).toBeNull();
    });
  });

  test("userscript 維持整個資料夾打包，不要求 manifest", () => {
    expect(taskOf("userscript")).toMatchObject({
      source: "userscript",
      output: "userscript.zip",
      flat: false,
      requireManifest: false,
    });
  });
});

describe("isJunkEntry", () => {
  test.each([
    "__MACOSX/._chrome",
    "chrome/__MACOSX/foo.js",
    ".DS_Store",
    "images/.DS_Store",
    "images/._logo16.png",
    "Thumbs.db",
  ])("把 %s 判定為系統暫存檔", (entry) => {
    expect(isJunkEntry(entry)).toBe(true);
  });

  test.each([
    "manifest.json",
    "images/logo16.png",
    "_locales/en/messages.json",
  ])("不把 %s 誤判為系統暫存檔", (entry) => {
    expect(isJunkEntry(entry)).toBe(false);
  });
});

describe("findZipProblems", () => {
  const storeTask = { requireManifest: true };

  test("乾淨且 manifest 在根目錄時沒有問題", () => {
    expect(
      findZipProblems(
        ["manifest.json", "images/", "images/logo16.png", "_locales/en/x.json"],
        storeTask
      )
    ).toEqual([]);
  });

  test("manifest 在子資料夾時回報，並指出實際位置", () => {
    const problems = findZipProblems(
      ["chrome/", "chrome/manifest.json", "chrome/background.js"],
      storeTask
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/manifest\.json/);
    expect(problems[0]).toMatch(/chrome\/manifest\.json/);
  });

  test("回報 __MACOSX 與 .DS_Store", () => {
    const problems = findZipProblems(
      ["manifest.json", "__MACOSX/._manifest.json", "images/.DS_Store"],
      storeTask
    );
    expect(problems.join("\n")).toMatch(/__MACOSX\/\._manifest\.json/);
    expect(problems.join("\n")).toMatch(/images\/\.DS_Store/);
  });

  test("回報根目錄以底線開頭、會被 Chrome 拒絕載入的項目（_locales 除外）", () => {
    const problems = findZipProblems(
      ["manifest.json", "_build/x.js", "_locales/en/messages.json"],
      storeTask
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/_build/);
  });

  test("不要求 manifest 的任務只檢查暫存檔", () => {
    expect(
      findZipProblems(["userscript/a.user.js"], { requireManifest: false })
    ).toEqual([]);
  });

  test("Windows 反斜線路徑也能正確判斷", () => {
    expect(
      findZipProblems(["chrome\\manifest.json"], storeTask).join("\n")
    ).toMatch(/chrome\/manifest\.json/);
  });
});

describe("readZipEntryNames", () => {
  test("讀出 ZIP 中央目錄裡的所有路徑", async () => {
    writeFile(buildRoot, "src/manifest.json", "{}");
    writeFile(buildRoot, "src/images/logo16.png", "png");
    const zipPath = path.join(buildRoot, "out.zip");
    await bestzip.nodeZip({
      cwd: path.join(buildRoot, "src"),
      source: "*",
      destination: zipPath,
    });

    expect(zipEntries(zipPath)).toEqual(
      expect.arrayContaining(["manifest.json", "images/logo16.png"])
    );
  });

  test("不是 ZIP 的內容會丟出明確錯誤", () => {
    expect(() =>
      readZipEntryNames(Buffer.from("not a zip file at all"))
    ).toThrow(/ZIP/);
  });
});

describe("removeJunkFiles", () => {
  test("遞迴刪除 .DS_Store、._* 與 __MACOSX，並回傳刪了哪些", () => {
    makeExtensionBuild(buildRoot, "chrome");
    const dir = path.join(buildRoot, "chrome");

    const removed = removeJunkFiles(dir);

    expect(removed.sort()).toEqual(
      [
        ".DS_Store",
        "__MACOSX",
        "images/.DS_Store",
        "images/._logo16.png",
      ].sort()
    );
    expect(fs.existsSync(path.join(dir, "images/logo16.png"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "__MACOSX"))).toBe(false);
  });
});

describe("removeStaleZips", () => {
  test("只刪 build 根目錄的舊 zip，不動資料夾與其他檔案", () => {
    writeFile(buildRoot, "chrome.zip", "stale");
    writeFile(buildRoot, "edge.zip", "stale");
    writeFile(buildRoot, "notes.txt", "keep");
    writeFile(buildRoot, "chrome/keep.zip", "keep");

    const removed = removeStaleZips(buildRoot);

    expect(removed.sort()).toEqual(["chrome.zip", "edge.zip"]);
    expect(fs.existsSync(path.join(buildRoot, "notes.txt"))).toBe(true);
    expect(fs.existsSync(path.join(buildRoot, "chrome/keep.zip"))).toBe(true);
  });
});

describe("archiveTask", () => {
  // bestzip 預設有原生 zip 就用原生，沒有才用 archiver；兩條路都要符合規格
  test.each([
    ["預設（原生 zip 優先）", bestzip],
    ["node 版 archiver", bestzip.nodeZip],
  ])(
    "%s：chrome.zip 根目錄就是 manifest.json，且沒有暫存檔",
    async (_, zip) => {
      makeExtensionBuild(buildRoot, "chrome");

      const result = await runTask("chrome", { zip });

      expect(result.status).toBe("zipped");
      const entries = zipEntries(path.join(buildRoot, "chrome.zip"));
      expect(entries).toContain("manifest.json");
      expect(entries).toContain("_locales/en/messages.json");
      expect(entries.some((entry) => entry.startsWith("chrome/"))).toBe(false);
      expect(entries.filter(isJunkEntry)).toEqual([]);
    }
  );

  test("已存在的舊 zip 會被取代，不會被原生 zip 追加進去", async () => {
    makeExtensionBuild(buildRoot, "chrome");
    writeFile(buildRoot, "stale/stale.txt", "old");
    await bestzip.nodeZip({
      cwd: path.join(buildRoot, "stale"),
      source: "*",
      destination: path.join(buildRoot, "chrome.zip"),
    });

    await runTask("chrome");

    expect(zipEntries(path.join(buildRoot, "chrome.zip"))).not.toContain(
      "stale.txt"
    );
  });

  test("沒有建置輸出的目標會略過，不產生 zip", async () => {
    const result = await runTask("edge");

    expect(result.status).toBe("skipped");
    expect(fs.existsSync(path.join(buildRoot, "edge.zip"))).toBe(false);
  });

  test("缺少根目錄 manifest 時失敗，並刪掉不合格的 zip", async () => {
    makeExtensionBuild(buildRoot, "chrome", { withManifest: false });

    await expect(runTask("chrome")).rejects.toThrow(/manifest\.json/);
    expect(fs.existsSync(path.join(buildRoot, "chrome.zip"))).toBe(false);
  });

  test("userscript 保留資料夾結構", async () => {
    writeFile(buildRoot, "userscript/cocogo.user.js", "// script");

    await runTask("userscript");

    expect(zipEntries(path.join(buildRoot, "userscript.zip"))).toContain(
      "userscript/cocogo.user.js"
    );
  });
});

describe("archiveTask 過期建置檢查", () => {
  test("沒給 package.json 版本號時直接報錯，不會跳過檢查", async () => {
    makeExtensionBuild(buildRoot, "chrome");

    await expect(
      archiveTask({ buildRoot, task: taskOf("chrome"), zip: bestzip })
    ).rejects.toThrow(/版本/);
    expect(fs.existsSync(path.join(buildRoot, "chrome.zip"))).toBe(false);
  });

  test("manifest 版本和 package.json 不同時不打包，並刪掉舊 zip", async () => {
    makeExtensionBuild(buildRoot, "chrome", { version: "2.0.27" });
    writeFile(buildRoot, "chrome.zip", "stale");

    const result = await runTask("chrome");

    expect(result.status).toBe("stale");
    expect(result.reasons.join("\n")).toMatch(/2\.0\.27/);
    expect(result.reasons.join("\n")).toMatch(/2\.0\.28/);
    expect(fs.existsSync(path.join(buildRoot, "chrome.zip"))).toBe(false);
  });

  test("manifest 沒有 version 也當成過期", async () => {
    makeExtensionBuild(buildRoot, "chrome");
    writeFile(buildRoot, "chrome/manifest.json", '{"manifest_version":3}');

    const result = await runTask("chrome");

    expect(result.status).toBe("stale");
  });

  test("manifest.json 不是有效的 JSON 時明確報錯", async () => {
    makeExtensionBuild(buildRoot, "chrome");
    writeFile(buildRoot, "chrome/manifest.json", "{oops");

    await expect(runTask("chrome")).rejects.toThrow(/manifest\.json/);
  });

  test("edge 和 chrome 內容一致時正常打包（Finder 暫存檔不算差異）", async () => {
    makeExtensionBuild(buildRoot, "chrome");
    copyBuild("chrome", "edge");
    // 依 archive.mjs 的順序先打包 chrome，這一步會清掉 chrome 裡的暫存檔
    await runTask("chrome");

    const result = await runTask("edge");

    expect(result.status).toBe("zipped");
    expect(zipEntries(path.join(buildRoot, "edge.zip"))).toContain(
      "manifest.json"
    );
  });

  test("重建 chrome 後沒重建 edge：不打包 edge，並指出不同的檔案", async () => {
    makeExtensionBuild(buildRoot, "chrome");
    copyBuild("chrome", "edge");
    writeFile(buildRoot, "chrome/background.js", "// 新版程式碼");
    writeFile(buildRoot, "chrome/options.js", "");
    writeFile(buildRoot, "edge.zip", "stale");

    const result = await runTask("edge");

    expect(result.status).toBe("stale");
    const reasons = result.reasons.join("\n");
    expect(reasons).toMatch(/build\/chrome/);
    expect(reasons).toMatch(/background\.js/);
    expect(reasons).toMatch(/options\.js/);
    expect(fs.existsSync(path.join(buildRoot, "edge.zip"))).toBe(false);
  });

  test("改了版本號、重建 chrome 但沒重建 edge：edge 的版本與內容都會被指出", async () => {
    makeExtensionBuild(buildRoot, "chrome", { version: "2.0.27" });
    copyBuild("chrome", "edge");
    makeExtensionBuild(buildRoot, "chrome", { version: "2.0.28" });

    expect((await runTask("chrome")).status).toBe("zipped");
    const result = await runTask("edge");

    expect(result.status).toBe("stale");
    expect(result.reasons.join("\n")).toMatch(/2\.0\.27/);
    expect(result.reasons.join("\n")).toMatch(/manifest\.json/);
  });

  test("只有 build/edge、沒有 build/chrome 時無法確認，不打包", async () => {
    makeExtensionBuild(buildRoot, "edge");

    const result = await runTask("edge");

    expect(result.status).toBe("stale");
    expect(result.reasons.join("\n")).toMatch(/build\/chrome/);
    expect(fs.existsSync(path.join(buildRoot, "edge.zip"))).toBe(false);
  });

  // 自用的固定 ID（.env.local 的 COCOGO_EXTENSION_KEY）不能跟著商店版上傳
  test("chrome 的 manifest 帶有自用的 key 時不打包，並說明怎麼拿掉", async () => {
    makeExtensionBuild(buildRoot, "chrome", { key: "MIIBIjANBgkq-test" });
    writeFile(buildRoot, "chrome.zip", "stale");

    const result = await runTask("chrome");

    expect(result.status).toBe("stale");
    const reasons = result.reasons.join("\n");
    expect(reasons).toMatch(/key/);
    expect(reasons).toMatch(/COCOGO_EXTENSION_KEY/);
    // 在同一份專案拿掉 key 重建，會改到這台 Chrome 正在用的 build/chrome 的 ID
    expect(reasons).toMatch(/另一個 ID/);
    expect(reasons).toMatch(/另一份 clone/);
    expect(fs.existsSync(path.join(buildRoot, "chrome.zip"))).toBe(false);
  });

  test("edge 是帶 key 的 chrome 的複本時，也不打包", async () => {
    makeExtensionBuild(buildRoot, "chrome", { key: "MIIBIjANBgkq-test" });
    copyBuild("chrome", "edge");

    const result = await runTask("edge");

    expect(result.status).toBe("stale");
    expect(result.reasons.join("\n")).toMatch(/COCOGO_EXTENSION_KEY/);
    expect(fs.existsSync(path.join(buildRoot, "edge.zip"))).toBe(false);
  });

  test("userscript 沒有 manifest，不做版本檢查", async () => {
    writeFile(buildRoot, "userscript/cocogo.user.js", "// script");

    const result = await runTask("userscript", { expectedVersion: "9.9.9" });

    expect(result.status).toBe("zipped");
  });
});
