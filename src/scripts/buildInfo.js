// 建置識別（日期 + commit）的共用邏輯。用 CommonJS 寫，讓 zx 腳本（build-task.mjs、
// pack-local.mjs）與 Jest 測試都能直接載入。
//
// 這個 fork 的版本號一直是同一個，光看「2.0.28」分不出某台電腦裝的是哪一次建置；
// 所以每次建置都在 manifest 的 version_name、設定頁標題與 build-info.json 記下日期和 commit。

const { execFileSync } = require("child_process");

const BUILD_INFO_FILE = "build-info.json";
const UNKNOWN_COMMIT = "unknown";

function pad2(value) {
  return String(value).padStart(2, "0");
}

/**
 * 本地日期 YYYY-MM-DD（用建置那台電腦的時區，和開發者看到的日期一致）。
 * @param {Date} date
 * @returns {string}
 */
function formatLocalDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate()
  )}`;
}

/**
 * 組出建置識別與 build-info.json 的內容。
 * @param {object} params
 * @param {string} params.version package.json 的版本號
 * @param {string|null} params.sha 短 commit；讀不到 git 時為 null
 * @param {boolean} [params.dirty] 建置時是否有還沒提交的修改
 * @param {Date} [params.date] 建置時間
 * @returns {{ id: string, versionName: string, file: object }}
 *   id 例如「2026-11-17 8b55d32」；versionName 例如「2.0.28 (2026-11-17 8b55d32)」
 */
function makeBuildInfo({ version, sha, dirty = false, date = new Date() }) {
  const commit = sha || UNKNOWN_COMMIT;
  const id = `${formatLocalDate(date)} ${commit}${dirty ? " dirty" : ""}`;
  return {
    id,
    versionName: `${version} (${id})`,
    file: {
      version,
      commit,
      dirty: Boolean(dirty),
      builtAt: date.toISOString(),
      id,
    },
  };
}

/**
 * 回傳加上 version_name 的新 manifest（Chrome 會在擴充功能卡片上顯示它，取代 version）。
 * @param {object} manifest
 * @param {string} versionName
 * @returns {object}
 */
function withVersionName(manifest, versionName) {
  return { ...manifest, version_name: versionName };
}

function runGit(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/**
 * 讀出目前的短 commit 與工作目錄是否有沒提交的修改。讀不到（沒裝 git、不是 git 儲存庫）
 * 也不會丟出例外，建置不該因為這個失敗。
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {(args: string[]) => string} [options.run] 測試用：取代真正執行 git
 * @returns {{ sha: string|null, dirty: boolean, error?: string }}
 */
function readGitState({ cwd = process.cwd(), run } = {}) {
  const git = run || ((args) => runGit(args, cwd));
  const errors = [];
  const attempt = (args) => {
    try {
      return String(git(args)).trim();
    } catch (err) {
      errors.push(err.message);
      return null;
    }
  };
  const sha = attempt(["rev-parse", "--short", "HEAD"]) || null;
  const status = attempt(["status", "--porcelain"]);
  const state = { sha, dirty: Boolean(status) };
  return errors.length ? { ...state, error: errors[0] } : state;
}

module.exports = {
  BUILD_INFO_FILE,
  formatLocalDate,
  makeBuildInfo,
  readGitState,
  withVersionName,
};
