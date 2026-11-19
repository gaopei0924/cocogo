// 打包 ZIP 的共用邏輯。用 CommonJS 寫，讓 zx 腳本（archive.mjs）與 Jest 測試都能直接載入。

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// build:edge 只是把當下的 build/chrome 複製一份（見 build-task.mjs），
// 之後重建 chrome 不會更新 edge，所以 edge 必須和 chrome 一模一樣才算最新
const COPY_SOURCES = Object.freeze({ edge: "chrome" });

/**
 * 打包任務。
 * - flat: true 代表進到資料夾裡面打包，ZIP 根目錄就是 manifest.json（商店規定）。
 * - requireManifest: 上傳到商店的套件必須在根目錄有 manifest.json，也會檢查版本號。
 * - copyOf: 這個目標是另一個目標的複本，打包前要確認兩者內容一致。
 */
const ARCHIVE_TASKS = Object.freeze(
  [
    ...["chrome", "edge", "firefox", "thunderbird"].map((name) => ({
      name,
      source: name,
      output: `${name}.zip`,
      flat: true,
      requireManifest: true,
      copyOf: COPY_SOURCES[name] || null,
    })),
    {
      name: "userscript",
      source: "userscript",
      output: "userscript.zip",
      flat: false,
      requireManifest: false,
      copyOf: null,
    },
  ].map((task) => Object.freeze(task))
);

// Finder 與 Windows 檔案總管會偷偷產生的檔案；Chrome 也會拒絕載入 __MACOSX
const JUNK_NAMES = new Set(["__MACOSX", ".DS_Store", "Thumbs.db"]);
const APPLE_DOUBLE_PREFIX = "._";
// Chrome 保留以底線開頭的根目錄名稱，只有 _locales 可以用
const ALLOWED_RESERVED_ROOT_NAMES = new Set(["_locales"]);

// 差異太多時只列前幾個檔名，避免洗版
const MAX_LISTED_DIFFS = 5;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const EOCD_MIN_SIZE = 22;
const CENTRAL_HEADER_SIZE = 46;
const MAX_ZIP_COMMENT_SIZE = 0xffff;

function toPosixPath(entry) {
  return entry.replace(/\\/g, "/");
}

function pathSegments(entry) {
  return toPosixPath(entry).split("/").filter(Boolean);
}

function isJunkName(name) {
  return JUNK_NAMES.has(name) || name.startsWith(APPLE_DOUBLE_PREFIX);
}

/**
 * 判斷 ZIP 內的一個路徑是不是系統暫存檔（任何一層命中都算）。
 * @param {string} entry
 * @returns {boolean}
 */
function isJunkEntry(entry) {
  return pathSegments(entry).some(isJunkName);
}

function manifestProblems(entries) {
  if (entries.includes("manifest.json")) return [];
  const nested = entries.filter((entry) => entry.endsWith("/manifest.json"));
  const where = nested.length
    ? `，實際位置：${nested.join("、")}`
    : "，整個 ZIP 裡都找不到";
  return [`manifest.json 必須在 ZIP 根目錄${where}`];
}

function reservedRootProblems(entries) {
  const roots = [...new Set(entries.map((entry) => pathSegments(entry)[0]))];
  const reserved = roots.filter(
    (name) =>
      name &&
      name.startsWith("_") &&
      !ALLOWED_RESERVED_ROOT_NAMES.has(name) &&
      !isJunkName(name)
  );
  return reserved.length
    ? [`根目錄有以底線開頭的項目，Chrome 會拒絕載入：${reserved.join("、")}`]
    : [];
}

/**
 * 檢查 ZIP 內容是否符合商店上傳規格。
 * @param {string[]} rawEntries ZIP 內的所有路徑
 * @param {{ requireManifest: boolean }} task
 * @returns {string[]} 問題清單；空陣列代表合格
 */
function findZipProblems(rawEntries, { requireManifest }) {
  const entries = rawEntries.map(toPosixPath);
  const junk = entries.filter(isJunkEntry);
  return [
    ...(requireManifest ? manifestProblems(entries) : []),
    ...(junk.length ? [`含有系統暫存檔：${junk.join("、")}`] : []),
    ...reservedRootProblems(entries),
  ];
}

function findEndOfCentralDirectory(buffer) {
  const lowest = Math.max(
    0,
    buffer.length - EOCD_MIN_SIZE - MAX_ZIP_COMMENT_SIZE
  );
  for (let offset = buffer.length - EOCD_MIN_SIZE; offset >= lowest; offset--) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  throw new Error("不是有效的 ZIP 檔：找不到中央目錄結尾記錄");
}

/**
 * 讀出 ZIP 中央目錄記錄的所有路徑（不解壓縮）。不支援 ZIP64。
 * @param {Buffer} buffer
 * @returns {string[]}
 */
function readZipEntryNames(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < EOCD_MIN_SIZE) {
    throw new Error("不是有效的 ZIP 檔：檔案太小");
  }
  const eocd = findEndOfCentralDirectory(buffer);
  const count = buffer.readUInt16LE(eocd + 10);
  const start = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || start === 0xffffffff) {
    throw new Error("不支援 ZIP64 格式的 ZIP 檔");
  }

  const names = [];
  let offset = start;
  for (let index = 0; index < count; index++) {
    const headerEnd = offset + CENTRAL_HEADER_SIZE;
    if (
      headerEnd > buffer.length ||
      buffer.readUInt32LE(offset) !== CENTRAL_HEADER_SIGNATURE
    ) {
      throw new Error(`ZIP 中央目錄損毀（第 ${index + 1} 筆）`);
    }
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    names.push(buffer.toString("utf8", headerEnd, headerEnd + nameLength));
    offset = headerEnd + nameLength + extraLength + commentLength;
  }
  return names;
}

/**
 * 遞迴刪除資料夾裡的系統暫存檔，回傳刪掉的相對路徑。
 * bestzip 沒有排除選項，只能打包前先清掉。
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {string[]}
 */
function removeJunkFiles(dir, prefix = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = path.join(dir, entry.name);
    if (isJunkName(entry.name)) {
      fs.rmSync(fullPath, { recursive: true, force: true });
      return [relPath];
    }
    return entry.isDirectory() ? removeJunkFiles(fullPath, relPath) : [];
  });
}

/**
 * 刪掉 build 根目錄殘留的舊 zip（例如以前用 Finder 壓的 chrome.zip），
 * 避免只建了部分目標時，誤把過期的套件拿去上傳。
 * @param {string} buildRoot
 * @returns {string[]} 刪掉的檔名
 */
function removeStaleZips(buildRoot) {
  return fs
    .readdirSync(buildRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".zip"))
    .map((entry) => {
      fs.rmSync(path.join(buildRoot, entry.name), { force: true });
      return entry.name;
    });
}

function isDirectory(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

/**
 * 讀出建置輸出裡的 manifest.json。
 * @returns {object|null} 沒有 manifest 時回傳 null，交給 ZIP 驗證回報實際位置
 */
function readManifest(sourceDir, label) {
  const manifestPath = path.join(sourceDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, "utf8")) || {};
  } catch (err) {
    throw new Error(`${label}/manifest.json 不是有效的 JSON：${err.message}`);
  }
}

function versionProblems(manifest, expectedVersion) {
  const { version } = manifest;
  if (version === expectedVersion) return [];
  return [
    `manifest.json 的版本是 ${version || "（沒有填）"}，package.json 是 ${expectedVersion}`,
  ];
}

// 🔒 自用版的固定 ID（.env.local 的 COCOGO_EXTENSION_KEY）不能跟著商店版上傳：
// 商店會拒收，也會讓公開版本沿用個人的擴充功能 ID。edge 是 chrome 的複本，一樣會被擋下。
// 在同一份專案拿掉 key 重建會改寫這台 Chrome 正在讀的 build/chrome，ID 跟著變，所以要提醒
function keyProblems(manifest) {
  if (!Object.prototype.hasOwnProperty.call(manifest, "key")) return [];
  return [
    "manifest.json 含自用的 key，商店版請拿掉 .env.local 的 COCOGO_EXTENSION_KEY 後重建。" +
      "注意：在這份專案拿掉 key 重建，這台 Chrome 載入的 build/chrome 會換成另一個 ID" +
      "（設定和 API 金鑰會像不見一樣）；建議在另一份 clone 建商店版，" +
      "或打包完先把 key 放回去重建，再重新載入或重開 Chrome",
  ];
}

function builtManifestProblems(sourceDir, label, expectedVersion) {
  const manifest = readManifest(sourceDir, label);
  if (!manifest) return [];
  return [
    ...versionProblems(manifest, expectedVersion),
    ...keyProblems(manifest),
  ];
}

// 列出資料夾裡所有檔案的 [相對路徑, sha256]，略過系統暫存檔
function hashFiles(dir, prefix = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (isJunkName(entry.name)) return [];
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return hashFiles(fullPath, relPath);
    const digest = crypto
      .createHash("sha256")
      .update(fs.readFileSync(fullPath))
      .digest("hex");
    return [[relPath, digest]];
  });
}

// 回傳兩個資料夾之間內容不同、或只存在其中一邊的檔案
function diffDirectories(dirA, dirB) {
  const filesA = new Map(hashFiles(dirA));
  const filesB = new Map(hashFiles(dirB));
  const allPaths = new Set([...filesA.keys(), ...filesB.keys()]);
  return [...allPaths]
    .filter((relPath) => filesA.get(relPath) !== filesB.get(relPath))
    .sort();
}

function copyProblems(buildRoot, sourceDir, label, copyOf) {
  const originLabel = `build/${copyOf}`;
  const originDir = path.join(buildRoot, copyOf);
  if (!isDirectory(originDir)) {
    return [`找不到 ${originLabel}，無法確認 ${label} 是不是最新的複本`];
  }
  const diffs = diffDirectories(originDir, sourceDir);
  if (!diffs.length) return [];
  const listed = diffs.slice(0, MAX_LISTED_DIFFS).join("、");
  const more = diffs.length > MAX_LISTED_DIFFS ? " 等" : "";
  return [
    `和 ${originLabel} 有 ${diffs.length} 個檔案不同（${listed}${more}），可能是重建 ${copyOf} 之後沒有重新複製`,
  ];
}

/**
 * 檢查建置輸出是不是過期了：版本號要和 package.json 一致、不能帶自用的 key，複本要和來源一致。
 * @returns {string[]} 過期的原因；空陣列代表是最新的
 */
function findStaleReasons({ buildRoot, task, expectedVersion }) {
  const sourceDir = path.join(buildRoot, task.source);
  const label = `build/${task.source}`;
  return [
    ...(task.requireManifest
      ? builtManifestProblems(sourceDir, label, expectedVersion)
      : []),
    ...(task.copyOf
      ? copyProblems(buildRoot, sourceDir, label, task.copyOf)
      : []),
  ];
}

/**
 * 打包單一目標並驗證結果；不合格的 zip 會被刪掉並丟出錯誤。
 * 過期的建置輸出不打包（status 為 "stale"），避免把舊程式碼當成新版上傳。
 * @param {object} params
 * @param {string} params.buildRoot build 目錄的絕對路徑
 * @param {object} params.task ARCHIVE_TASKS 其中一項
 * @param {(options: {cwd: string, source: string, destination: string}) => Promise<void>} params.zip
 *   bestzip 相容的打包函式
 * @param {string} params.expectedVersion package.json 的版本號
 * @returns {Promise<{status: "zipped"|"skipped"|"stale", task: object, outputPath?: string, entries?: string[], removed?: string[], reasons?: string[]}>}
 */
async function archiveTask({ buildRoot, task, zip, expectedVersion }) {
  if (typeof expectedVersion !== "string" || !expectedVersion) {
    throw new Error("缺少 package.json 的版本號，無法檢查建置輸出是否過期");
  }
  const sourceDir = path.join(buildRoot, task.source);
  if (!isDirectory(sourceDir)) return { status: "skipped", task };

  const outputPath = path.join(buildRoot, task.output);
  // 原生 zip 遇到既有檔案會「追加」而不是覆蓋，一定要先刪
  fs.rmSync(outputPath, { force: true });

  const reasons = findStaleReasons({ buildRoot, task, expectedVersion });
  if (reasons.length) return { status: "stale", task, reasons };

  const removed = removeJunkFiles(sourceDir);

  await zip(
    task.flat
      ? { cwd: sourceDir, source: "*", destination: outputPath }
      : { cwd: buildRoot, source: task.source, destination: outputPath }
  );

  const entries = readZipEntryNames(fs.readFileSync(outputPath));
  const problems = findZipProblems(entries, task);
  if (problems.length) {
    fs.rmSync(outputPath, { force: true });
    throw new Error(
      `${task.output} 不符合上傳規格：\n- ${problems.join("\n- ")}`
    );
  }
  return { status: "zipped", task, outputPath, entries, removed };
}

module.exports = {
  ARCHIVE_TASKS,
  archiveTask,
  findZipProblems,
  isJunkEntry,
  readZipEntryNames,
  removeJunkFiles,
  removeStaleZips,
};
