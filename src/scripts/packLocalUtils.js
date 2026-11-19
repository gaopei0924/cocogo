// pnpm pack:local 的共用邏輯：把驗證過的 build/chrome 打包成交給其他電腦用的 zip，
// 解壓縮後是一個 cocogo/ 資料夾，旁邊附上中文的「如何更新」說明。
// 用 CommonJS 寫，讓 zx 腳本（pack-local.mjs）與 Jest 測試都能直接載入。
//
// 和 pnpm zip 不同：pnpm zip 是給商店上傳的（平鋪、放在 build/、每次都會刪掉 build/*.zip）；
// 這裡的 zip 放在 release/，pnpm zip 不會碰到，檔名帶日期與 commit，看得出是哪一次建置。

const fs = require("fs");
const path = require("path");
const archiveUtils = require("./archiveUtils");
const { BUILD_INFO_FILE, formatLocalDate } = require("./buildInfo");
const { verifyExtensionBuild } = require("./buildStaging");
const { extensionIdFromKey, parseExtensionKey } = require("./manifestKey");

const { findZipProblems, readZipEntryNames, removeJunkFiles } = archiveUtils;

// 解壓縮後的資料夾名稱
const PACK_FOLDER = "cocogo";
const PACK_DIR_PREFIX = ".pack-";
const NOTE_SUFFIX = "-如何更新.txt";
// 版本號與 commit 只允許安全的檔名字元，避免組出 ../ 之類的路徑
const SAFE_PART = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;
const DATE_PART = /^\d{4}-?\d{2}-?\d{2}$/;

/**
 * 交接用 zip 的檔名，例如 cocogo-chrome-2.0.28-20261117-8b55d32.zip（有沒提交的修改時加 -dirty）。
 * @param {{ version: string, date: string, sha: string, dirty?: boolean }} params date 是 YYYY-MM-DD
 * @returns {string}
 */
function localZipName({ version, date, sha, dirty = false }) {
  if (!SAFE_PART.test(String(version)) || !SAFE_PART.test(String(sha))) {
    throw new Error(
      `版本號或 commit 含有不能放進檔名的字元：${version}、${sha}`
    );
  }
  if (!DATE_PART.test(String(date))) {
    throw new Error(`日期格式不對（要 YYYY-MM-DD）：${date}`);
  }
  const day = String(date).replace(/-/g, "");
  return `cocogo-chrome-${version}-${day}-${sha}${dirty ? "-dirty" : ""}.zip`;
}

/**
 * 和 zip 同名的更新說明檔名。
 * @param {string} zipName
 * @returns {string}
 */
function noteNameFor(zipName) {
  return `${zipName.replace(/\.zip$/i, "")}${NOTE_SUFFIX}`;
}

/**
 * 給拿到 zip 的人看的更新說明（繁體中文）。
 * @param {object} params
 * @param {string} params.version
 * @param {string} params.date YYYY-MM-DD
 * @param {string} params.sha
 * @param {boolean} [params.dirty]
 * @param {string} [params.versionName] 擴充功能卡片上顯示的版本（manifest 的 version_name）
 * @param {string|null} [params.extensionId] 有固定 ID 時才給
 * @returns {string}
 */
function renderUpdateNote({
  version,
  date,
  sha,
  dirty = false,
  versionName,
  extensionId,
}) {
  const shown =
    versionName || `${version} (${date} ${sha}${dirty ? " dirty" : ""})`;
  // 有固定 ID 時放在最前面：第一次換成固定 ID 的版本，一定要在換資料夾「之前」先匯出
  const keyedLines = extensionId
    ? [
        `擴充功能 ID：${extensionId}`,
        "",
        "【第一次換成固定 ID 的版本時，先看這裡】",
        "如果這台電腦已經裝過 Cocogo，而 chrome://extensions 的 Cocogo 卡片上顯示的 ID 和上面這串不一樣，",
        "這次更新後 Chrome 會把 Cocogo 當成新的擴充功能，設定、API 金鑰、個人規則和收藏詞彙都不會跟過去。請照這個順序做：",
        "1. 換資料夾之前，打開目前的 Cocogo 設定頁，匯出設定（勾「包含金鑰（明文）」）、個人規則與收藏詞彙，存到桌面。",
        "2. 照下面的【如何更新】換好資料夾、按「重新載入」；卡片沒有更新的話，按「載入未封裝項目」再選一次這個資料夾。",
        "   新的 Cocogo 一開始是空的，也會再出現一次 API 金鑰提示，這是正常的。",
        "3. 在新的 Cocogo 設定頁匯入剛剛存的檔案，確認 API 金鑰、個人規則和收藏詞彙都在。",
        "4. 如果還看得到舊的 Cocogo 卡片，等新的確認沒問題後才移除舊的。",
        // 🔒 匯出檔含明文 API 金鑰，不能一直留在桌面
        "5. 匯出的設定檔裡有明文金鑰，匯入完成後請把它刪掉。",
        "之後的更新 ID 都不會再變，就算資料夾換了位置也還是同一個擴充功能；照樣放回原位最省事。",
        "",
      ]
    : [];
  const lines = [
    `Cocogo 自用版 ${shown}`,
    "",
    ...keyedLines,
    "【如何更新】",
    `1. 解壓縮這個 zip，會得到一個「${PACK_FOLDER}」資料夾。`,
    `2. 用它整個取代上次放 Cocogo 的那個資料夾：完整路徑（位置和資料夾名稱）都要和上次一模一樣，位置不要換。`,
    `   舊資料夾的名字不是「${PACK_FOLDER}」（例如是「chrome」），或解壓縮出來變成「${PACK_FOLDER} 2」時，先把它改成舊資料夾的名字，再放回去。`,
    "   不確定上次放在哪裡，可以在 chrome://extensions 按 Cocogo 卡片的「詳細資料」，看它是從哪個資料夾載入的。",
    "   （沒有固定 ID 時，Chrome 用資料夾的位置認擴充功能；換了位置就會變成另一個擴充功能，",
    "   設定和 API 金鑰都還留在舊的那張卡片裡。看到兩張 Cocogo 卡片時，不要按「移除」，先問一下。）",
    "3. 打開 chrome://extensions，在 Cocogo 卡片上按「重新載入」（圓形箭頭）。",
    `4. 確認卡片上的版本是「${shown}」。`,
    "5. 打開一本 Kobo 的書，在書頁上按 Alt+Q，試翻一段。",
    "",
    "【第一次安裝】",
    `1. 把「${PACK_FOLDER}」資料夾放在固定的地方（例如「文件」裡），之後每次更新都放回同一個地方。`,
    "2. 打開 chrome://extensions，打開右上角的「開發人員模式」。",
    `3. 按「載入未封裝項目」，選這個「${PACK_FOLDER}」資料夾。`,
    "4. 按工具列的拼圖圖示，把 Cocogo 釘選起來。",
    "5. 打開 Cocogo 的設定頁，在「API 設定」填入自己的金鑰。",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * 這次打包用的暫存資料夾：build/.pack-<stamp>。
 * @param {string} buildRoot
 * @param {string} stamp
 * @returns {string}
 */
function packWorkDirFor(buildRoot, stamp) {
  return path.join(buildRoot, `${PACK_DIR_PREFIX}${stamp}`);
}

/**
 * 刪掉上次打包被中斷留下的 build/.pack-* 資料夾。
 * @param {string} buildRoot
 * @returns {string[]} 刪掉的名稱
 */
function removePackLeftovers(buildRoot) {
  if (!fs.existsSync(buildRoot)) return [];
  return fs
    .readdirSync(buildRoot)
    .filter((name) => name.startsWith(PACK_DIR_PREFIX))
    .map((name) => {
      fs.rmSync(path.join(buildRoot, name), { recursive: true, force: true });
      return name;
    });
}

function readJson(filePath, label) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    const reason = err.code === "ENOENT" ? "找不到檔案" : err.message;
    throw new Error(
      `讀不到 ${label}（${reason}），可能是舊的建置，請重新執行 pnpm pack:local`
    );
  }
}

function readBuildInfo(chromeDir) {
  const label = `build/chrome/${BUILD_INFO_FILE}`;
  const info = readJson(path.join(chromeDir, BUILD_INFO_FILE), label);
  if (
    !info ||
    typeof info.version !== "string" ||
    typeof info.commit !== "string" ||
    Number.isNaN(Date.parse(info.builtAt))
  ) {
    throw new Error(`${label} 缺少 version、commit 或 builtAt，請重新建置`);
  }
  return info;
}

/**
 * 檢查 build/chrome、複製成 cocogo/ 資料夾後打包到 release/，再寫入更新說明。
 * 任何一步失敗都會刪掉不完整的 zip 與說明；暫存資料夾一律刪掉；build/chrome 本身不會被改動。
 * @param {object} params
 * @param {string} params.buildRoot build 目錄
 * @param {string} params.releaseDir 輸出目錄（release/，在 build/ 外面）
 * @param {string} params.expectedVersion package.json 的版本號
 * @param {(options: {cwd: string, source: string, destination: string}) => Promise<void>} params.zip
 *   bestzip 相容的打包函式
 * @param {string} [params.stamp]
 * @returns {Promise<{zipPath: string, notePath: string, entries: string[], removed: string[], info: object, extensionId: string|null}>}
 */
async function packChromeBuild({
  buildRoot,
  releaseDir,
  expectedVersion,
  zip,
  stamp = String(Date.now()),
}) {
  const chromeDir = path.join(buildRoot, "chrome");
  const problems = verifyExtensionBuild(chromeDir, { expectedVersion });
  if (problems.length) {
    throw new Error(
      `build/chrome 不完整，沒有打包：\n- ${problems.join("\n- ")}`
    );
  }
  const info = readBuildInfo(chromeDir);
  const manifest = readJson(
    path.join(chromeDir, "manifest.json"),
    "build/chrome/manifest.json"
  );
  const extensionId = manifest.key
    ? extensionIdFromKey(parseExtensionKey(manifest.key))
    : null;

  const date = formatLocalDate(new Date(info.builtAt));
  const zipName = localZipName({
    version: info.version,
    date,
    sha: info.commit,
    dirty: info.dirty,
  });
  const zipPath = path.join(releaseDir, zipName);
  const notePath = path.join(releaseDir, noteNameFor(zipName));
  const workDir = packWorkDirFor(buildRoot, stamp);

  fs.mkdirSync(releaseDir, { recursive: true });
  // 原生 zip 遇到既有檔案會「追加」而不是覆蓋，一定要先刪
  fs.rmSync(zipPath, { force: true });
  fs.rmSync(notePath, { force: true });

  try {
    // 在複本上清暫存檔，Chrome 正在讀的 build/chrome 不動
    const folder = path.join(workDir, PACK_FOLDER);
    fs.cpSync(chromeDir, folder, { recursive: true });
    const removed = removeJunkFiles(folder);

    await zip({ cwd: workDir, source: PACK_FOLDER, destination: zipPath });

    const entries = readZipEntryNames(fs.readFileSync(zipPath));
    const manifestEntry = `${PACK_FOLDER}/manifest.json`;
    const zipProblems = [
      ...(entries.includes(manifestEntry)
        ? []
        : [
            `zip 裡找不到 ${manifestEntry}，解壓縮後不會是 ${PACK_FOLDER} 資料夾`,
          ]),
      ...findZipProblems(entries, { requireManifest: false }),
    ];
    if (zipProblems.length) {
      throw new Error(`${zipName} 內容不對：\n- ${zipProblems.join("\n- ")}`);
    }

    fs.writeFileSync(
      notePath,
      renderUpdateNote({
        version: info.version,
        date,
        sha: info.commit,
        dirty: info.dirty,
        versionName: manifest.version_name,
        extensionId,
      })
    );
    return { zipPath, notePath, entries, removed, info, extensionId };
  } catch (err) {
    fs.rmSync(zipPath, { force: true });
    fs.rmSync(notePath, { force: true });
    throw err;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = {
  PACK_FOLDER,
  localZipName,
  noteNameFor,
  packChromeBuild,
  packWorkDirFor,
  removePackLeftovers,
  renderUpdateNote,
};
