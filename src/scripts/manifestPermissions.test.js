/**
 * @jest-environment node
 */
import fs from "fs";
import path from "path";

const ROOT_DIR = path.resolve(__dirname, "../..");
const SRC_DIR = path.join(ROOT_DIR, "src");

// Chrome / Edge 直接用這份 manifest（Edge 建置是直接複製 Chrome 的輸出）。
// Safari 也從這份建置，但 build-safari.mjs 會用 patchSafariManifest 補回 declarativeNetRequest
// （Safari 16 才認得只有 WithHostAccess 的寫法），測試在 safariProject.test.js。
const chromeManifest = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "public/manifest.json"), "utf8")
);

/**
 * 只靠 declarativeNetRequestWithHostAccess 就能呼叫的 DNR 方法。
 * 依據：Chromium extensions/common/api/_api_features.json 讓整個
 * chrome.declarativeNetRequest 命名空間在只有 WithHostAccess 時也可使用；
 * getMatchedRules / onRuleMatchedDebug 另外需要 declarativeNetRequestFeedback，不在此列。
 * 要用新方法前，先確認它不需要額外權限，再加進來。
 */
const DNR_METHODS_COVERED_BY_HOST_ACCESS = [
  "getDynamicRules",
  "updateDynamicRules",
  "getSessionRules",
  "updateSessionRules",
];

function listSourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(fullPath);
    const isSource = /\.(js|jsx|mjs)$/.test(entry.name);
    const isTest = /\.test\.(js|jsx|mjs)$/.test(entry.name);
    return isSource && !isTest ? [fullPath] : [];
  });
}

function findDnrCalls() {
  return listSourceFiles(SRC_DIR).flatMap((file) => {
    const source = fs.readFileSync(file, "utf8");
    return [...source.matchAll(/declarativeNetRequest\.(\w+)/g)].map(
      (match) => ({ file: path.relative(ROOT_DIR, file), method: match[1] })
    );
  });
}

describe("Chrome / Edge manifest 權限", () => {
  test("移除會跳安裝警告的 declarativeNetRequest，只保留 WithHostAccess", () => {
    expect(chromeManifest.permissions).not.toContain("declarativeNetRequest");
    expect(chromeManifest.permissions).toContain(
      "declarativeNetRequestWithHostAccess"
    );
  });

  test("WithHostAccess 需要網址與發起端的 host 權限，因此必須保有 <all_urls>", () => {
    expect(chromeManifest.host_permissions).toContain("<all_urls>");
  });

  test("程式裡用到的 DNR 方法都在 WithHostAccess 的涵蓋範圍內", () => {
    const calls = findDnrCalls();
    const uncovered = calls.filter(
      ({ method }) => !DNR_METHODS_COVERED_BY_HOST_ACCESS.includes(method)
    );

    // 確認掃描真的有掃到 background.js 的 CSP / Origin 規則
    expect(calls.map(({ method }) => method)).toEqual(
      expect.arrayContaining(["getDynamicRules", "updateDynamicRules"])
    );
    expect(uncovered).toEqual([]);
  });

  // 🔒 網頁可以試著讀 chrome-extension://<固定 ID>/injector-shadowroot.js，讀得到就知道裝了 Cocogo。
  //    use_dynamic_url 讓網址裡的 ID 每次啟動都不同，只有擴充功能自己（runtime.getURL）拿得到
  test("網頁讀得到的檔案都用動態網址，網站不能用固定網址偵測有沒有裝 Cocogo", () => {
    const entries = chromeManifest.web_accessible_resources;
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.filter((entry) => entry.use_dynamic_url !== true)).toEqual(
      []
    );
  });
});

// YouTube 打開影片時 CC 已經開著，播放器在網頁載入初期就要字幕；內容腳本（網頁載入完、讀完設定才啟動）
// 常常來不及攔到，選單停在「等待字幕中 [0%]」。所以 Chrome 版讓字幕攔截器在網頁一開始就裝上，
// 但不寫成 manifest 的靜態腳本：那樣每個 YouTube 網頁都會裝，關掉字幕翻譯、字幕用的服務被刪除、
// YouTube 在黑名單裡也一樣，和隱私權政策寫的「不會攔截」不符。改由背景頁照設定登記
// （見 subtitle/youtubeCaptionHook.js），用的是原本就有的 scripting 權限
describe("YouTube 字幕攔截器照設定提早裝上，不寫成靜態腳本", () => {
  test("manifest 沒有在網頁環境（MAIN world）執行的靜態腳本，也沒有靜態執行 injector-subtitle.js", () => {
    expect(
      chromeManifest.content_scripts.filter((entry) => entry.world === "MAIN")
    ).toEqual([]);
    expect(
      chromeManifest.content_scripts.flatMap((entry) => entry.js || [])
    ).not.toContain("injector-subtitle.js");
  });

  test("內容腳本照舊能用 <script> 注入同一個檔案（只給 YouTube 讀、網址每次啟動都不同）", () => {
    const entry = chromeManifest.web_accessible_resources.find((item) =>
      item.resources.includes("injector-subtitle.js")
    );
    expect(entry).toEqual({
      resources: ["injector-subtitle.js"],
      matches: ["https://www.youtube.com/*"],
      use_dynamic_url: true,
    });
  });

  test("權限沒有變（背景頁登記用的 scripting 原本就有）", () => {
    expect(chromeManifest.permissions).toEqual([
      "storage",
      "tts",
      "contextMenus",
      "scripting",
      "declarativeNetRequestWithHostAccess",
    ]);
    expect(chromeManifest.host_permissions).toEqual(["<all_urls>"]);
  });
});
