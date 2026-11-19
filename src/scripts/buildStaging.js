// 建置用的暫存資料夾與「一次換上」邏輯。用 CommonJS 寫，讓 zx 腳本（build-task.mjs、
// pack-local.mjs）與 Jest 測試都能直接載入。
//
// 為什麼要這樣做：Chrome 直接讀 build/chrome。以前建置一開始就清空它，CRA 編譯的一兩分鐘內
// （編譯失敗的話就是一直）資料夾裡只有 manifest.json，沒有 background.js、popup.html，
// 這時按「重新載入」或重開瀏覽器就會載入壞掉的擴充功能。現在先建在暫存資料夾、檢查完整後
// 才改名換上，build/chrome 只會是「上一版完整的」或「這一版完整的」。

const fs = require("fs");
const path = require("path");

const STAGING_PREFIX = ".staging-";
const BACKUP_MARK = ".old-";
const MANIFEST = "manifest.json";

/**
 * 某個目標這次建置用的暫存資料夾：build/.staging-<target>-<stamp>。
 * 放在 build 底下，和 build/<target> 在同一個磁碟，改名才是一瞬間完成。
 * @param {string} buildRoot
 * @param {string} target
 * @param {string} stamp 這次建置的識別碼（時間戳記等）
 * @returns {string}
 */
function stagingDirFor(buildRoot, target, stamp) {
  return path.join(buildRoot, `${STAGING_PREFIX}${target}-${stamp}`);
}

function backupDirFor(targetDir, stamp) {
  return `${targetDir}${BACKUP_MARK}${stamp}`;
}

// 備份名稱裡的 stamp 開頭是 Date.now()，數字越大越新；解析不出數字的排最後
function newestBackup(names, backupPrefix) {
  const stampOf = (name) => parseInt(name.slice(backupPrefix.length), 10);
  return [...names].sort((a, b) => {
    const diff = (stampOf(b) || 0) - (stampOf(a) || 0);
    return diff || (a < b ? 1 : -1);
  })[0];
}

/**
 * 整理同一個目標上次被中斷（例如按了 Ctrl+C）留下的暫存與備份資料夾。
 * 只比對 .staging-<target>- 與 <target>.old- 開頭的名稱，其他目標和 build/<target> 本身都不碰。
 * build/<target> 不見、只剩備份時（上次在兩次改名之間中斷，或兩次改名都失敗），
 * 備份就是唯一完整的上一版：先把最新的備份改名回 build/<target>，不能刪掉它。
 * @param {string} buildRoot
 * @param {string} target
 * @returns {{ removed: string[], restored: string|null }} 刪掉的名稱，以及改名放回去的備份
 */
function removeLeftovers(buildRoot, target) {
  if (!fs.existsSync(buildRoot)) return { removed: [], restored: null };
  const stagingPrefix = `${STAGING_PREFIX}${target}-`;
  const backupPrefix = `${target}${BACKUP_MARK}`;
  const names = fs.readdirSync(buildRoot);
  const backups = names.filter((name) => name.startsWith(backupPrefix));

  let restored = null;
  const targetDir = path.join(buildRoot, target);
  if (backups.length && !fs.existsSync(targetDir)) {
    restored = newestBackup(backups, backupPrefix);
    try {
      fs.renameSync(path.join(buildRoot, restored), targetDir);
    } catch (err) {
      // 放不回去就停下來，什麼都不刪，備份留著讓人手動處理
      throw new Error(
        `build/${target} 不見了，上一版完整的建置在 ${path.join(buildRoot, restored)}，` +
          `但沒辦法把它改名回 ${targetDir}（${err.message}），請手動改名後再建置`
      );
    }
  }

  const removed = names
    .filter(
      (name) =>
        name !== restored &&
        (name.startsWith(stagingPrefix) || name.startsWith(backupPrefix))
    )
    .map((name) => {
      fs.rmSync(path.join(buildRoot, name), { recursive: true, force: true });
      return name;
    });
  return { removed, restored };
}

/**
 * 把暫存資料夾換成正式資料夾：舊的先改名成 <target>.old-<stamp>，新的再改名過去，最後刪掉舊的。
 * 第二次改名失敗時（例如 Windows 上檔案被鎖住），把舊的改回原名再丟出原本的錯誤，
 * 正式資料夾維持上一版完整的內容。連改回原名都失敗時，丟出的錯誤帶有 backupDir
 * （這時正式資料夾不存在，上一版在備份資料夾裡；下次建置的 removeLeftovers 會自動放回去）。
 * @param {string} stagingDir
 * @param {string} targetDir
 * @param {string} [stamp]
 */
function swapDirectory(stagingDir, targetDir, stamp = String(Date.now())) {
  const backupDir = backupDirFor(targetDir, stamp);
  const hadTarget = fs.existsSync(targetDir);
  if (hadTarget) fs.renameSync(targetDir, backupDir);

  try {
    fs.renameSync(stagingDir, targetDir);
  } catch (err) {
    if (!hadTarget) throw err;
    try {
      fs.renameSync(backupDir, targetDir);
    } catch (restoreErr) {
      throw Object.assign(
        new Error(
          `換上新建置失敗（${err.message}），也沒辦法把舊建置放回去（${restoreErr.message}）。` +
            `舊建置還在 ${backupDir}，請手動改名回 ${targetDir}，或直接重跑建置（開始時會自動放回去）`
        ),
        { backupDir }
      );
    }
    throw err;
  }

  // 新建置已經就位；舊的刪不掉（例如被鎖住）不影響結果，下次建置的 removeLeftovers 會再清
  if (hadTarget) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch (err) {
      // 忽略
    }
  }
}

function asArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

// default_icon 可以是字串，也可以是 { 尺寸: 路徑 }
function iconFiles(value) {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value) : [];
}

function warResources(entries) {
  // MV2 是字串陣列；MV3 是 [{ resources: [...] }]
  return asArray(entries).flatMap((entry) =>
    typeof entry === "string" ? [entry] : asArray(entry && entry.resources)
  );
}

/**
 * 列出 manifest 指向的所有檔案：[欄位名稱, 相對路徑]。
 */
function referencedFiles(manifest) {
  const background = manifest.background || {};
  const actions = ["action", "browser_action", "page_action"];
  const refs = [
    ...asArray(background.service_worker).map((f) => [
      "background.service_worker",
      f,
    ]),
    ...asArray(background.scripts).map((f) => ["background.scripts", f]),
    ...asArray(background.page).map((f) => ["background.page", f]),
    ...asArray(manifest.content_scripts).flatMap((script) => [
      ...asArray(script && script.js).map((f) => ["content_scripts.js", f]),
      ...asArray(script && script.css).map((f) => ["content_scripts.css", f]),
    ]),
    ...warResources(manifest.web_accessible_resources).map((f) => [
      "web_accessible_resources",
      f,
    ]),
    ...iconFiles(manifest.icons).map((f) => ["icons", f]),
    ...actions.flatMap((key) => {
      const action = manifest[key] || {};
      return [
        ...asArray(action.default_popup).map((f) => [
          `${key}.default_popup`,
          f,
        ]),
        ...iconFiles(action.default_icon).map((f) => [
          `${key}.default_icon`,
          f,
        ]),
      ];
    }),
    ...asArray(manifest.options_ui && manifest.options_ui.page).map((f) => [
      "options_ui.page",
      f,
    ]),
    ...asArray(manifest.options_page).map((f) => ["options_page", f]),
  ];
  // 萬用字元（例如 "images/*"）沒辦法逐一檢查，略過
  return refs.filter(
    ([, file]) => typeof file === "string" && file && !file.includes("*")
  );
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch (err) {
    return false;
  }
}

function missingFileProblems(dir, manifest) {
  return referencedFiles(manifest)
    .filter(([, file]) => !isFile(path.join(dir, file.replace(/^\/+/, ""))))
    .map(
      ([field, file]) =>
        `manifest.json 的 ${field} 指向 ${file}，但建置輸出裡沒有這個檔案`
    );
}

// manifest 用到的 __MSG_xxx__；@@ 開頭的是 Chrome 內建字串（例如 @@extension_id），不用檢查
function messageNames(manifest) {
  const names = new Set();
  const pattern = /__MSG_([A-Za-z0-9_@]+?)__/g;
  const text = JSON.stringify(manifest);
  let match;
  while ((match = pattern.exec(text))) {
    if (!match[1].startsWith("@@")) names.add(match[1]);
  }
  return [...names];
}

function messageProblems(dir, manifest) {
  const names = messageNames(manifest);
  if (!names.length) return [];
  const locale = manifest.default_locale;
  if (!locale) {
    return [`manifest.json 用了 __MSG_ 字串，卻沒有設定 default_locale`];
  }
  const label = `_locales/${locale}/messages.json`;
  let messages;
  try {
    messages = JSON.parse(fs.readFileSync(path.join(dir, label), "utf8"));
  } catch (err) {
    return [
      `讀不到 ${label}，manifest 的 __MSG_ 字串會顯示不出來：${err.message}`,
    ];
  }
  // 內容是 null、陣列或字串時 Object.keys 會出錯或比對不出東西，直接回報
  if (!messages || typeof messages !== "object" || Array.isArray(messages)) {
    return [`${label} 的內容不是物件，manifest 的 __MSG_ 字串會顯示不出來`];
  }
  // Chrome 比對訊息名稱時不分大小寫
  const known = new Set(Object.keys(messages).map((key) => key.toLowerCase()));
  const missing = names.filter((name) => !known.has(name.toLowerCase()));
  return missing.length
    ? [`${label} 裡找不到這些字串：${missing.join("、")}`]
    : [];
}

function versionProblems(manifest, expectedVersion) {
  if (!expectedVersion || manifest.version === expectedVersion) return [];
  return [
    `manifest.json 的版本是 ${manifest.version || "（沒有填）"}，package.json 是 ${expectedVersion}`,
  ];
}

/**
 * 檢查擴充功能建置輸出是不是完整、能被瀏覽器載入。
 * @param {string} dir 建置輸出資料夾
 * @param {{ expectedVersion?: string }} [options] expectedVersion 是 package.json 的版本號
 * @returns {string[]} 問題清單；空陣列代表完整
 */
function verifyExtensionBuild(dir, { expectedVersion } = {}) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), "utf8"));
  } catch (err) {
    const reason =
      err.code === "ENOENT"
        ? "找不到這個檔案"
        : `不是有效的 JSON：${err.message}`;
    return [`${MANIFEST} ${reason}`];
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return [`${MANIFEST} 的內容不是物件`];
  }
  return [
    ...versionProblems(manifest, expectedVersion),
    ...missingFileProblems(dir, manifest),
    ...messageProblems(dir, manifest),
  ];
}

module.exports = {
  removeLeftovers,
  stagingDirFor,
  swapDirectory,
  verifyExtensionBuild,
};
