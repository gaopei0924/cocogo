#!/usr/bin/env zx
// 自用交接包：重建 Chrome 版 → 檢查 → 打包成 release/ 裡的 zip（解壓縮後是 cocogo/ 資料夾），
// 旁邊附上中文的「如何更新」說明，拿到另一台電腦照著做就能更新。
// 用法：pnpm pack:local
//
// 重建由 build-task.mjs 負責：新建置檢查通過後才會換上 build/chrome，建置失敗時 build/chrome 不受影響。
// 和 pnpm zip（商店上傳用）分開：交接包放在 build/ 外面的 release/，pnpm zip 不會刪到它。
import fs from "node:fs";
import path from "node:path";
import { $, chalk, echo, quote } from "zx";
import bestzip from "bestzip";
import packLocalUtils from "./packLocalUtils.js";

const { packChromeBuild, removePackLeftovers } = packLocalUtils;

// 在 Windows 上使用 cmd.exe，避免 zx 預設使用 WSL bash 導致找不到 node
if (process.platform === "win32") {
  $.shell = "cmd.exe";
  $.prefix = "";
  $.quote = quote;
}

// 建置過程的輸出直接顯示出來
$.verbose = true;

const buildRoot = path.resolve("build");
const releaseDir = path.resolve("release");
const packageJsonPath = path.resolve("package.json");

function readPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(packageJsonPath, "utf8")).version;
  } catch (err) {
    throw new Error(`讀不到 package.json 的版本號：${err.message}`);
  }
}

function relative(filePath) {
  return path.relative(process.cwd(), filePath);
}

async function main() {
  const expectedVersion = readPackageVersion();
  echo(chalk.cyan(`\n開始產生自用交接包（Cocogo ${expectedVersion}）...\n`));

  const leftovers = removePackLeftovers(buildRoot);
  if (leftovers.length) {
    echo(chalk.gray(`已清掉上次中斷留下的資料夾：${leftovers.join("、")}`));
  }

  await $`zx src/scripts/build-task.mjs --target=chrome`;

  const result = await packChromeBuild({
    buildRoot,
    releaseDir,
    expectedVersion,
    zip: bestzip,
    stamp: `${Date.now()}-${process.pid}`,
  });

  echo(
    chalk.green(
      `\n✅ 已產生 ${relative(result.zipPath)}（${result.entries.length} 個項目）`
    )
  );
  echo(chalk.green(`✅ 更新說明：${relative(result.notePath)}`));
  if (result.info.dirty) {
    echo(chalk.yellow("⚠️ 建置時有還沒提交的修改，檔名加上了 -dirty"));
  }
  if (result.extensionId) {
    echo(chalk.cyan(`擴充功能 ID：${result.extensionId}`));
  }
}

try {
  await main();
} catch (err) {
  console.error(chalk.red("❌ 打包失敗："), err.message || err);
  process.exit(1);
}
