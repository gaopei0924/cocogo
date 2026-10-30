// Safari 建置的設定與 Xcode 工程檔修補邏輯。
// 用 CommonJS 寫，讓 build-safari.mjs 與 Jest 測試都能直接載入。
"use strict";

/**
 * Safari App 的固定設定。
 * identifier 是 App Store 上的唯一識別，上架後就不能再改，
 * 所以刻意寫死在這裡，不從 BRAND_NAME 推導。
 */
const SAFARI_CONFIG = Object.freeze({
  projectName: "Cocogo",
  identifier: "io.github.gaopei0924.cocogo",
  appCategory: "public.app-category.productivity",
});

// Xcode build settings 的縮排（4 個 tab）
const SETTING_INDENT = "\n\t\t\t\t";
// Apple Developer Team ID：10 碼英數字
const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;
// converter 產生的工程裡既有的 DEVELOPMENT_TEAM 設定（包含空字串 ""）
const EXISTING_TEAM_PATTERN = /DEVELOPMENT_TEAM = [^;\n]*;/g;
// 沒有既有設定時，加在專案層級的 Debug / Release 設定裡（所有目標都會繼承）
const TEAM_ANCHOR_PATTERN = /(COPY_PHASE_STRIP = NO;)/g;

/**
 * Safari 版要額外補回的權限。
 * public/manifest.json 為了不讓 Chrome 跳安裝警告，只保留 declarativeNetRequestWithHostAccess；
 * 但依 MDN browser-compat-data，Safari 16 才認得這個權限，updateDynamicRules 卻是 Safari 15.4 就有。
 * converter 產生的工程最低支援 iOS 15.0 / macOS 10.14，不補回的話，Safari 15.4～15.x 拿不到
 * browser.declarativeNetRequest，CSP 移除與 Origin 改寫（百度、有道）會默默失效。
 */
const SAFARI_EXTRA_PERMISSIONS = Object.freeze(["declarativeNetRequest"]);

/**
 * 檢查 DEVELOPMENT_TEAM（來自 .env.local）。
 * @param {unknown} value
 * @returns {string|undefined} 沒有設定（或空字串）時回傳 undefined
 * @throws 格式不對時
 */
function normalizeDevelopmentTeam(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !TEAM_ID_PATTERN.test(value)) {
    throw new Error(
      `DEVELOPMENT_TEAM 格式不對（應為 10 碼大寫英數字）：${value}`
    );
  }
  return value;
}

/**
 * 把 1.2.3 轉成 10203，給 CURRENT_PROJECT_VERSION 用。
 * @param {string} version
 * @returns {number}
 */
function parseProjectVersion(version) {
  const [major, minor, patch] = String(version).split(".").map(Number);
  return (major || 0) * 10000 + (minor || 0) * 100 + (patch || 0);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function setVersions(content, version) {
  return content
    .replace(/MARKETING_VERSION = .*?;/g, `MARKETING_VERSION = ${version};`)
    .replace(
      /CURRENT_PROJECT_VERSION = \d+;/g,
      `CURRENT_PROJECT_VERSION = ${parseProjectVersion(version)};`
    );
}

// 有設定 DEVELOPMENT_TEAM 就以 .env.local 為準：工程檔已有這個設定就改寫，沒有就加上去
function setDevelopmentTeam(content, developmentTeam) {
  const team = normalizeDevelopmentTeam(developmentTeam);
  if (!team) return content;

  const setting = `DEVELOPMENT_TEAM = ${team};`;
  const patched = content.includes("DEVELOPMENT_TEAM = ")
    ? content.replace(EXISTING_TEAM_PATTERN, setting)
    : content.replace(TEAM_ANCHOR_PATTERN, `$1${SETTING_INDENT}${setting}`);
  if (!patched.includes(setting)) {
    throw new Error(
      "工程檔裡找不到可以寫入 DEVELOPMENT_TEAM 的位置（COPY_PHASE_STRIP = NO;），converter 的輸出格式可能變了"
    );
  }
  return patched;
}

// 只對 App 目標注入（Extension 目標的顯示名稱是「Cocogo Extension」）。
// 名稱沒有空白時 Xcode 不加引號，所以引號要當成可有可無。
function addAppInfoKeys(content, { projectName, appCategory }) {
  if (content.includes("INFOPLIST_KEY_LSApplicationCategoryType")) {
    return content;
  }
  const displayName = new RegExp(
    `INFOPLIST_KEY_CFBundleDisplayName = ("?)${escapeRegExp(projectName)}\\1;`,
    "g"
  );
  const extraKeys = [
    `INFOPLIST_KEY_LSApplicationCategoryType = "${appCategory}";`,
    "INFOPLIST_KEY_ITSAppUsesNonExemptEncryption = NO;",
  ];
  return content.replace(displayName, (match) =>
    [match, ...extraKeys].join(SETTING_INDENT)
  );
}

/**
 * 修補 safari-web-extension-converter 產生的 project.pbxproj，回傳新內容。
 * 可重複執行，不會重複注入。
 * @param {string} content
 * @param {{ projectName: string, appCategory: string, version: string, developmentTeam?: string }} options
 * @returns {string}
 */
function patchPbxproj(content, options) {
  const withVersions = setVersions(content, options.version);
  const withTeam = setDevelopmentTeam(withVersions, options.developmentTeam);
  return addAppInfoKeys(withTeam, options);
}

/**
 * 替 Safari 版的 manifest 補上 SAFARI_EXTRA_PERMISSIONS，回傳新物件；已經有就原樣回傳。
 * @param {object} manifest
 * @returns {object}
 */
function patchSafariManifest(manifest) {
  if (!manifest || !Array.isArray(manifest.permissions)) {
    throw new Error("Safari 的 manifest.json 缺少 permissions 陣列");
  }
  const missing = SAFARI_EXTRA_PERMISSIONS.filter(
    (permission) => !manifest.permissions.includes(permission)
  );
  if (!missing.length) return manifest;
  return { ...manifest, permissions: [...manifest.permissions, ...missing] };
}

/**
 * 在 Info.plist 補上 CFBundleVersion；已經有就原樣回傳。
 * @param {string} content
 * @returns {string}
 */
function patchInfoPlist(content) {
  if (content.includes("<key>CFBundleVersion</key>")) return content;
  return content.replace(
    /\s*<\/dict>\s*<\/plist>\s*$/,
    "\n\t<key>CFBundleVersion</key>\n\t<string>$(CURRENT_PROJECT_VERSION)</string>\n</dict>\n</plist>\n"
  );
}

module.exports = {
  SAFARI_CONFIG,
  normalizeDevelopmentTeam,
  parseProjectVersion,
  patchInfoPlist,
  patchPbxproj,
  patchSafariManifest,
};
