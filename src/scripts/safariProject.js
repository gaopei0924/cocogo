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

function addDevelopmentTeam(content, developmentTeam) {
  if (!developmentTeam || content.includes("DEVELOPMENT_TEAM = ")) {
    return content;
  }
  if (!TEAM_ID_PATTERN.test(developmentTeam)) {
    throw new Error(
      `DEVELOPMENT_TEAM 格式不對（應為 10 碼大寫英數字）：${developmentTeam}`
    );
  }
  return content.replace(
    /(COPY_PHASE_STRIP = NO;)/g,
    `$1${SETTING_INDENT}DEVELOPMENT_TEAM = ${developmentTeam};`
  );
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
  const withTeam = addDevelopmentTeam(withVersions, options.developmentTeam);
  return addAppInfoKeys(withTeam, options);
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
  parseProjectVersion,
  patchInfoPlist,
  patchPbxproj,
};
