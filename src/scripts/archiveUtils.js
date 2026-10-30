// 打包 ZIP 的共用邏輯。用 CommonJS 寫，讓 zx 腳本（archive.mjs）與 Jest 測試都能直接載入。
"use strict";

const fs = require("fs");
const path = require("path");

/**
 * 打包任務。
 * - flat: true 代表進到資料夾裡面打包，ZIP 根目錄就是 manifest.json（商店規定）。
 * - requireManifest: 上傳到商店的套件必須在根目錄有 manifest.json。
 */
const ARCHIVE_TASKS = Object.freeze(
  [
    ...["chrome", "edge", "firefox", "thunderbird"].map((name) => ({
      name,
      source: name,
      output: `${name}.zip`,
      flat: true,
      requireManifest: true,
    })),
    {
      name: "userscript",
      source: "userscript",
      output: "userscript.zip",
      flat: false,
      requireManifest: false,
    },
  ].map((task) => Object.freeze(task))
);

// Finder 與 Windows 檔案總管會偷偷產生的檔案；Chrome 也會拒絕載入 __MACOSX
const JUNK_NAMES = new Set(["__MACOSX", ".DS_Store", "Thumbs.db"]);
const APPLE_DOUBLE_PREFIX = "._";
// Chrome 保留以底線開頭的根目錄名稱，只有 _locales 可以用
const ALLOWED_RESERVED_ROOT_NAMES = new Set(["_locales"]);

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
 * 打包單一目標並驗證結果；不合格的 zip 會被刪掉並丟出錯誤。
 * @param {object} params
 * @param {string} params.buildRoot build 目錄的絕對路徑
 * @param {object} params.task ARCHIVE_TASKS 其中一項
 * @param {(options: {cwd: string, source: string, destination: string}) => Promise<void>} params.zip
 *   bestzip 相容的打包函式
 * @returns {Promise<{status: "zipped"|"skipped", task: object, outputPath?: string, entries?: string[], removed?: string[]}>}
 */
async function archiveTask({ buildRoot, task, zip }) {
  const sourceDir = path.join(buildRoot, task.source);
  if (!isDirectory(sourceDir)) return { status: "skipped", task };

  const outputPath = path.join(buildRoot, task.output);
  // 原生 zip 遇到既有檔案會「追加」而不是覆蓋，一定要先刪
  fs.rmSync(outputPath, { force: true });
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
