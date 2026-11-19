/**
 * @jest-environment node
 */
import fs from "fs";
import os from "os";
import path from "path";
import {
  removeLeftovers,
  stagingDirFor,
  swapDirectory,
  verifyExtensionBuild,
} from "./buildStaging";

// 模擬 package.json 目前的版本號
const VERSION = "2.0.28";

function writeFile(root, relPath, content = "x") {
  const filePath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function readFile(root, relPath) {
  return fs.readFileSync(path.join(root, relPath), "utf8");
}

// 和 public/manifest.json 同樣結構的 MV3 manifest（Chrome、Edge、Safari）
function chromeManifest(overrides = {}) {
  return {
    manifest_version: 3,
    name: "__MSG_app_name__",
    description: "__MSG_app_description__",
    version: VERSION,
    default_locale: "en",
    background: { service_worker: "background.js", type: "module" },
    content_scripts: [{ js: ["content.js"], matches: ["<all_urls>"] }],
    web_accessible_resources: [
      { resources: ["injector-subtitle.js"], matches: ["<all_urls>"] },
      { resources: ["injector-shadowroot.js"], matches: ["<all_urls>"] },
    ],
    commands: {
      toggleTranslate: { description: "__MSG_toggle_translate__" },
    },
    icons: { 16: "images/logo16.png", 128: "images/logo128.png" },
    action: {
      default_icon: { 128: "images/logo128.png" },
      default_title: "__MSG_app_name__",
      default_popup: "popup.html",
    },
    options_ui: { page: "options.html", open_in_tab: true },
    ...overrides,
  };
}

// 和 public/manifest.firefox.json 同樣結構的 MV2 manifest（Firefox、Thunderbird）
function firefoxManifest() {
  const { action, ...rest } = chromeManifest({
    manifest_version: 2,
    background: { scripts: ["background.js"] },
    web_accessible_resources: [
      "injector-subtitle.js",
      "injector-shadowroot.js",
    ],
  });
  return { ...rest, browser_action: action };
}

const BUILT_FILES = [
  "background.js",
  "content.js",
  "injector-subtitle.js",
  "injector-shadowroot.js",
  "popup.html",
  "options.html",
  "images/logo16.png",
  "images/logo128.png",
];

const MESSAGES = {
  app_name: { message: "Cocogo" },
  app_description: { message: "Bilingual reading" },
  toggle_translate: { message: "Toggle Translation" },
};

// 模擬一份完整的擴充功能建置輸出
function makeExtensionBuild(dir, manifest = chromeManifest()) {
  writeFile(dir, "manifest.json", JSON.stringify(manifest, null, 2));
  BUILT_FILES.forEach((file) => writeFile(dir, file));
  writeFile(dir, "_locales/en/messages.json", JSON.stringify(MESSAGES));
}

let buildRoot;

beforeEach(() => {
  buildRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cocogo-staging-"));
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(buildRoot, { recursive: true, force: true });
});

describe("stagingDirFor", () => {
  test("暫存資料夾放在 build 底下（和正式資料夾同一個磁碟，改名才是一瞬間完成）", () => {
    const dir = stagingDirFor(buildRoot, "chrome", "123");

    expect(path.dirname(dir)).toBe(buildRoot);
    expect(path.basename(dir)).toBe(".staging-chrome-123");
  });
});

describe("swapDirectory", () => {
  test("用新建置整個取代舊的，不留下 .old-* 備份", () => {
    const target = path.join(buildRoot, "chrome");
    const staging = stagingDirFor(buildRoot, "chrome", "1");
    writeFile(target, "background.js", "old");
    writeFile(target, "only-in-old.js", "old");
    writeFile(staging, "background.js", "new");

    swapDirectory(staging, target, "1");

    expect(readFile(target, "background.js")).toBe("new");
    expect(fs.existsSync(path.join(target, "only-in-old.js"))).toBe(false);
    expect(fs.existsSync(staging)).toBe(false);
    expect(fs.readdirSync(buildRoot)).toEqual(["chrome"]);
  });

  test("原本沒有正式資料夾時，直接改名過去", () => {
    const target = path.join(buildRoot, "chrome");
    const staging = stagingDirFor(buildRoot, "chrome", "1");
    writeFile(staging, "background.js", "new");

    swapDirectory(staging, target, "1");

    expect(readFile(target, "background.js")).toBe("new");
    expect(fs.readdirSync(buildRoot)).toEqual(["chrome"]);
  });

  test("新建置改名失敗（例如 Windows 檔案被鎖住）時，把舊建置放回原位並丟出原本的錯誤", () => {
    const target = path.join(buildRoot, "chrome");
    const staging = stagingDirFor(buildRoot, "chrome", "1");
    writeFile(target, "background.js", "old");
    writeFile(staging, "background.js", "new");
    const realRename = fs.renameSync;
    let calls = 0;
    jest.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      calls += 1;
      if (calls === 2) {
        throw Object.assign(new Error("EPERM: operation not permitted"), {
          code: "EPERM",
        });
      }
      return realRename(from, to);
    });

    expect(() => swapDirectory(staging, target, "1")).toThrow(/EPERM/);
    expect(readFile(target, "background.js")).toBe("old");
    expect(
      fs.readdirSync(buildRoot).filter((name) => name.includes(".old-"))
    ).toEqual([]);
  });

  test("連放回去都失敗時，錯誤訊息要指出舊建置的備份位置", () => {
    const target = path.join(buildRoot, "chrome");
    const staging = stagingDirFor(buildRoot, "chrome", "1");
    writeFile(target, "background.js", "old");
    writeFile(staging, "background.js", "new");
    const realRename = fs.renameSync;
    let calls = 0;
    jest.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      calls += 1;
      if (calls >= 2) throw new Error("EBUSY: resource busy or locked");
      return realRename(from, to);
    });

    let error;
    try {
      swapDirectory(staging, target, "1");
    } catch (err) {
      error = err;
    }

    expect(error.message).toMatch(/chrome\.old-1/);
    // 標記備份位置，build-task.mjs 才不會誤報「build/chrome 沒有被改動」
    expect(error.backupDir).toBe(`${target}.old-1`);
    expect(readFile(`${target}.old-1`, "background.js")).toBe("old");
  });

  test("連放回去都失敗之後重跑，下一次的 removeLeftovers 會把備份放回原位，不會刪掉它", () => {
    const target = path.join(buildRoot, "chrome");
    const staging = stagingDirFor(buildRoot, "chrome", "1");
    writeFile(target, "background.js", "old");
    writeFile(staging, "background.js", "new");
    const realRename = fs.renameSync;
    let calls = 0;
    const spy = jest.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      calls += 1;
      if (calls >= 2) throw new Error("EBUSY: resource busy or locked");
      return realRename(from, to);
    });
    expect(() => swapDirectory(staging, target, "1")).toThrow();
    spy.mockRestore();
    // build-task.mjs 失敗時會刪掉暫存資料夾
    fs.rmSync(staging, { recursive: true, force: true });

    const result = removeLeftovers(buildRoot, "chrome");

    expect(result.restored).toBe("chrome.old-1");
    expect(readFile(target, "background.js")).toBe("old");
    expect(fs.readdirSync(buildRoot)).toEqual(["chrome"]);
  });
});

describe("removeLeftovers", () => {
  test("只刪同一個目標上次中斷留下的暫存與備份資料夾", () => {
    [
      ".staging-chrome-1",
      ".staging-chrome-2",
      "chrome.old-1",
      "chrome",
      "chrome123",
      ".staging-chrome123-1",
      ".staging-edge-1",
      "edge.old-1",
      ".pack-1",
    ].forEach((name) => writeFile(path.join(buildRoot, name), "a.js"));
    writeFile(buildRoot, "chrome.zip", "zip");

    const { removed, restored } = removeLeftovers(buildRoot, "chrome");

    expect(restored).toBeNull();
    expect(removed.sort()).toEqual(
      [".staging-chrome-1", ".staging-chrome-2", "chrome.old-1"].sort()
    );
    expect(fs.readdirSync(buildRoot).sort()).toEqual(
      [
        "chrome",
        "chrome123",
        ".staging-chrome123-1",
        ".staging-edge-1",
        "edge.old-1",
        ".pack-1",
        "chrome.zip",
      ].sort()
    );
  });

  test("build 資料夾還不存在時什麼都不做", () => {
    expect(removeLeftovers(path.join(buildRoot, "missing"), "chrome")).toEqual({
      removed: [],
      restored: null,
    });
  });

  // 上次在兩次改名之間被中斷（或兩次改名都失敗）：正式資料夾不見了，唯一完整的是備份
  test("正式資料夾不見、只剩備份時，把最新的備份改名回去，不刪掉它", () => {
    writeFile(
      path.join(buildRoot, "chrome.old-1700000000000-11"),
      "a.js",
      "older"
    );
    writeFile(
      path.join(buildRoot, "chrome.old-1800000000000-22"),
      "a.js",
      "newest"
    );
    writeFile(path.join(buildRoot, ".staging-chrome-1800000000000-22"), "a.js");

    const { removed, restored } = removeLeftovers(buildRoot, "chrome");

    expect(restored).toBe("chrome.old-1800000000000-22");
    expect(readFile(path.join(buildRoot, "chrome"), "a.js")).toBe("newest");
    expect(removed.sort()).toEqual(
      [".staging-chrome-1800000000000-22", "chrome.old-1700000000000-11"].sort()
    );
    expect(fs.readdirSync(buildRoot)).toEqual(["chrome"]);
  });

  test("備份改名回去失敗時丟出錯誤，備份原封不動", () => {
    writeFile(path.join(buildRoot, "chrome.old-1"), "a.js", "old");
    jest.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("EBUSY: resource busy or locked");
    });

    expect(() => removeLeftovers(buildRoot, "chrome")).toThrow(/chrome\.old-1/);
    expect(readFile(path.join(buildRoot, "chrome.old-1"), "a.js")).toBe("old");
  });
});

describe("verifyExtensionBuild", () => {
  const verify = (dir = buildRoot) =>
    verifyExtensionBuild(dir, { expectedVersion: VERSION });

  test("完整的 MV3 建置沒有問題", () => {
    makeExtensionBuild(buildRoot);

    expect(verify()).toEqual([]);
  });

  test("完整的 MV2 建置（Firefox、Thunderbird）沒有問題", () => {
    makeExtensionBuild(buildRoot, firefoxManifest());

    expect(verify()).toEqual([]);
  });

  test("指出缺少的 service worker 檔案", () => {
    makeExtensionBuild(buildRoot);
    fs.rmSync(path.join(buildRoot, "background.js"));

    const problems = verify();

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/background\.js/);
  });

  test("指出缺少的 options.html", () => {
    makeExtensionBuild(buildRoot);
    fs.rmSync(path.join(buildRoot, "options.html"));

    expect(verify().join("\n")).toMatch(/options\.html/);
  });

  test.each(["content.js", "injector-shadowroot.js", "images/logo16.png"])(
    "指出缺少的 %s",
    (file) => {
      makeExtensionBuild(buildRoot);
      fs.rmSync(path.join(buildRoot, file));

      expect(verify().join("\n")).toContain(file);
    }
  );

  test("MV2 建置缺少 popup.html 也會被指出", () => {
    makeExtensionBuild(buildRoot, firefoxManifest());
    fs.rmSync(path.join(buildRoot, "popup.html"));

    expect(verify().join("\n")).toMatch(/popup\.html/);
  });

  test("指出 _locales 裡找不到的 __MSG_ 字串", () => {
    makeExtensionBuild(
      buildRoot,
      chromeManifest({ short_name: "__MSG_missing_key__" })
    );

    const problems = verify();

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/missing_key/);
  });

  test("__MSG_ 字串大小寫不同也算找得到（Chrome 比對不分大小寫），@@ 開頭的內建字串不檢查", () => {
    makeExtensionBuild(
      buildRoot,
      chromeManifest({
        short_name: "__MSG_App_Name__",
        homepage_url: "https://example.com/__MSG_@@extension_id__",
      })
    );

    expect(verify()).toEqual([]);
  });

  test("用了 __MSG_ 卻沒有 default_locale 的語系檔時指出來", () => {
    makeExtensionBuild(buildRoot);
    fs.rmSync(path.join(buildRoot, "_locales"), { recursive: true });

    expect(verify().join("\n")).toMatch(/_locales\/en\/messages\.json/);
  });

  test.each(["null", "[]", '"text"'])(
    "語系檔的內容是 %s（不是物件）時回報問題，不丟出例外",
    (content) => {
      makeExtensionBuild(buildRoot);
      writeFile(buildRoot, "_locales/en/messages.json", content);

      expect(verify()).toEqual([
        expect.stringMatching(/_locales\/en\/messages\.json.*不是物件/),
      ]);
    }
  );

  test("版本號和 package.json 不同時指出兩邊的版本", () => {
    makeExtensionBuild(buildRoot, chromeManifest({ version: "2.0.27" }));

    const problems = verify();

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/2\.0\.27/);
    expect(problems[0]).toMatch(/2\.0\.28/);
  });

  test("沒有 manifest.json 時回報問題，不丟出例外", () => {
    expect(verify()).toEqual([expect.stringMatching(/manifest\.json/)]);
  });

  test("manifest.json 不是有效的 JSON 時回報問題，不丟出例外", () => {
    makeExtensionBuild(buildRoot);
    writeFile(buildRoot, "manifest.json", "{oops");

    expect(verify()).toEqual([expect.stringMatching(/manifest\.json/)]);
  });
});
