#!/usr/bin/env zx
// chalk、fs（fs-extra）、path 就是 zx 原本注入的全域變數，明確匯入讓 ESLint 認得
import { argv, quote, $, chalk, fs, path } from "zx";
import buildStaging from "./buildStaging.js";
import buildInfoUtils from "./buildInfo.js";
import manifestKey from "./manifestKey.js";

const { removeLeftovers, stagingDirFor, swapDirectory, verifyExtensionBuild } =
  buildStaging;
const { BUILD_INFO_FILE, makeBuildInfo, readGitState, withVersionName } =
  buildInfoUtils;
const {
  extensionIdFromKey,
  parseExtensionKey,
  readLocalExtensionKey,
  withManifestKey,
} = manifestKey;

// 在 Windows 上使用 cmd.exe，避免 zx 默认使用 WSL bash 导致 node not found
if (process.platform === "win32") {
  $.shell = "cmd.exe";
  $.prefix = "";
  $.quote = quote
}

// 用法: zx src/scripts/build-task.mjs --target=chrome
const target = argv.target;

if (!target) {
  console.error(
    chalk.red("Error: Please specify a target, e.g., --target=chrome")
  );
  process.exit(1);
}

const buildRoot = "build";
const targetDir = path.join(buildRoot, target);
// 這次建置的識別碼：暫存資料夾與舊建置備份的名稱都用它
const stamp = `${Date.now()}-${process.pid}`;
// 先建在暫存資料夾，檢查完整後才一次換上 build/<target>（見 buildStaging.js）。
// Chrome 直接讀 build/chrome，建置途中或失敗時都不能讓它變成缺檔的半成品。
const stagingDir = stagingDirFor(buildRoot, target, stamp);
// 要檢查 manifest 與檔案是否齊全的擴充功能目標（web 是油猴腳本，沒有 manifest）
const EXTENSION_TARGETS = [
  "chrome",
  "edge",
  "firefox",
  "thunderbird",
  "safari",
];
const RELOAD_HINTS = {
  chrome: "，請到 chrome://extensions 按重新載入",
  edge: "，請到 edge://extensions 按重新載入",
};

// 輔助：取得建置目錄下的檔案路徑（一律指向暫存資料夾）
const inDest = (file) => path.join(stagingDir, file);

console.log(chalk.blue(`\n🚀 Starting build task for: ${chalk.bold(target)}`));

let swapped = false;

try {
  // 1. 【清理】 只清掉上次中斷留下的暫存/備份資料夾；build/<target> 維持原樣，直到新建置檢查完畢。
  // build/<target> 不見、只剩備份時，先把備份放回去（那是唯一完整的上一版）
  const leftovers = removeLeftovers(buildRoot, target);
  if (leftovers.restored) {
    console.log(
      chalk.yellow(
        `build/${target} 不見了，已把上次留下的備份 ${leftovers.restored} 放回原位`
      )
    );
  }
  if (leftovers.removed.length) {
    console.log(
      chalk.gray(`已清掉上次中斷留下的資料夾：${leftovers.removed.join("、")}`)
    );
  }
  const { version: packageVersion } = await fs.readJson("package.json");

  // 建置識別（日期 + commit）：要在 react-app-rewired 之前設好，CRA 才會把它寫進設定頁標題。
  // 讀不到 git 時記成 unknown，不讓建置失敗。
  const git = readGitState();
  if (!git.sha) {
    console.log(
      chalk.yellow(
        `讀不到 git 的 commit（${git.error || "沒有輸出"}），建置識別記成 unknown`
      )
    );
  }
  const buildInfo = makeBuildInfo({
    version: packageVersion,
    sha: git.sha,
    dirty: git.dirty,
  });
  process.env.REACT_APP_BUILD_ID = buildInfo.id;

  // 自用的固定擴充功能 ID（選用，只給 chrome；edge 透過複製沿用）：.env.local 有設
  // COCOGO_EXTENSION_KEY 才會寫進 manifest.key。編譯前先驗證，格式不對立刻失敗。
  const localKey =
    target === "chrome" ? readLocalExtensionKey(process.cwd()) : null;
  const extensionKey = localKey ? parseExtensionKey(localKey) : null;

  // 2. 【构建】 区分普通构建和特殊构建（如 Edge）
  if (target === "edge") {
    // Edge 特殊逻辑：直接复制 Chrome 构建结果
    const chromeDir = path.join(buildRoot, "chrome");
    if (!(await fs.pathExists(chromeDir))) {
      throw new Error(
        'Chrome build not found! Please run "pnpm build:chrome" first.'
      );
    }
    await fs.copy(chromeDir, stagingDir);
    console.log(chalk.green("✅ Copied Chrome build to Edge."));
  } else {
    // 标准 React 构建流程
    const clientEnv = target === "web" ? "userscript" : target;

    process.env.BUILD_PATH = `./${stagingDir}`;
    process.env.REACT_APP_CLIENT = clientEnv;
    process.env.FORCE_COLOR = "1";
    process.env.NODE_OPTIONS = [
      process.env.NODE_OPTIONS,
      "--disable-warning=DEP0176",
    ]
      .filter(Boolean)
      .join(" ");

    console.log(chalk.gray(`Running react-app-rewired build...`));
    await $`react-app-rewired build`;
  }

  // 3. 【後處理】 檔案清理與搬移（全部在暫存資料夾裡進行）
  console.log(chalk.gray(`Running post-build cleanups...`));

  // -----------------------------------------------------------------------
  // 场景 A: Chrome, Edge, Safari (标准扩展)
  // -----------------------------------------------------------------------
  if (["chrome", "edge", "safari"].includes(target)) {
    // 1. 清理 HTML
    await fs.remove(inDest("content.html"));

    // 2. 清理多余的 Firefox/Thunderbird manifest
    await fs.remove(inDest("manifest.firefox.json"));
    await fs.remove(inDest("manifest.thunderbird.json"));
  }

  // -----------------------------------------------------------------------
  // 场景 B: Firefox, Thunderbird (需要替换 Manifest)
  // -----------------------------------------------------------------------
  if (["firefox", "thunderbird"].includes(target)) {
    await fs.remove(inDest("content.html"));

    const specificManifest = inDest(`manifest.${target}.json`);
    const finalManifest = inDest("manifest.json");

    if (await fs.pathExists(specificManifest)) {
      await fs.move(specificManifest, finalManifest, { overwrite: true });
    }

    // 清理所有残留的 manifest.*.json
    const files = await fs.readdir(stagingDir);
    for (const f of files) {
      if (f.startsWith("manifest.") && f !== "manifest.json") {
        await fs.remove(inDest(f));
      }
    }
  }

  // -----------------------------------------------------------------------
  // 场景 C: Web (Userscript)
  // -----------------------------------------------------------------------
  if (target === "web") {
    // Web 版不需要任何 manifest 檔案
    const filesInDir = await fs.readdir(stagingDir);
    for (const f of filesInDir) {
      if (f.startsWith("manifest") && f.endsWith(".json")) {
        await fs.remove(inDest(f));
      }
    }
  }

  // -----------------------------------------------------------------------
  // 建置識別：build-info.json 與 Chrome 卡片上的 version_name
  // edge 是 chrome 的複本，兩者都直接沿用，內容才會和 chrome 一模一樣（pnpm zip 會比對）
  // -----------------------------------------------------------------------
  if (EXTENSION_TARGETS.includes(target) && target !== "edge") {
    await fs.writeFile(
      inDest(BUILD_INFO_FILE),
      `${JSON.stringify(buildInfo.file, null, 2)}\n`
    );
  }
  if (target === "chrome") {
    let manifest = withVersionName(
      await fs.readJson(inDest("manifest.json")),
      buildInfo.versionName
    );
    // 🔒 manifest 只會帶公鑰（已驗證是 RSA SPKI）；沒有設定就不寫，預設建置維持原樣
    if (extensionKey) manifest = withManifestKey(manifest, extensionKey);
    await fs.writeFile(
      inDest("manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
  }

  // 4. 【檢查】 擴充功能缺檔、版本不對、__MSG_ 字串找不到，就不換上，保留上一版
  if (EXTENSION_TARGETS.includes(target)) {
    const problems = verifyExtensionBuild(stagingDir, {
      expectedVersion: packageVersion,
    });
    if (problems.length) {
      throw new Error(`建置輸出不完整：\n- ${problems.join("\n- ")}`);
    }
  }

  // 5. 【換上】 舊的改名備份 → 新的改名過去 → 刪掉舊的；失敗會把舊的放回原位
  swapDirectory(stagingDir, targetDir, stamp);
  swapped = true;

  // 6. Web：把產生的一般 userscript 複製到 userscript 彙整目錄
  if (target === "web") {
    const userscriptDir = path.join(buildRoot, "userscript");
    await fs.ensureDir(userscriptDir);

    for (const f of await fs.readdir(targetDir)) {
      if (f.endsWith(".user.js")) {
        await fs.copy(path.join(targetDir, f), path.join(userscriptDir, f));
      }
    }
  }

  console.log(
    chalk.green(`✅ 已更新 build/${target}${RELOAD_HINTS[target] || ""}`)
  );
  console.log(chalk.gray(`建置識別：${buildInfo.id}`));
  if (extensionKey) {
    console.log(chalk.cyan(`擴充功能 ID：${extensionIdFromKey(extensionKey)}`));
  }
} catch (err) {
  console.error(chalk.red(`\n❌ Build failed for ${target}:`));
  console.error(err);
  // 暫存資料夾沒有換上去，直接刪掉
  await fs.remove(stagingDir).catch(() => {});
  if (err && err.backupDir) {
    // 換上與放回都失敗：build/<target> 現在不存在，上一版只在備份資料夾裡，不能說「沒有被改動」
    console.error(
      chalk.yellow(
        `build/${target} 目前不存在，上一版完整的建置在 ${err.backupDir}。` +
          `請手動改名回 build/${target}，或直接重跑建置（開始時會自動放回去）。`
      )
    );
  } else if (!swapped && (await fs.pathExists(targetDir))) {
    console.error(
      chalk.yellow(`build/${target} 維持上一次成功的建置，沒有被改動。`)
    );
  }
  process.exit(1);
}
