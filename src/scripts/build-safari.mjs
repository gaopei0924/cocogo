#!/usr/bin/env zx
// 建置 Safari 版：產出 Web Extension → 轉成 Xcode 工程 → 修補版本號與 Info.plist。
// 用法：pnpm build:safari（需要 macOS 與 Xcode）
import { $, chalk, echo, globby } from "zx";
import path from "node:path";
import fs from "node:fs/promises";
import dotenv from "dotenv";
import { findUp } from "find-up";
import safariProject from "./safariProject.js";

const { SAFARI_CONFIG, patchInfoPlist, patchPbxproj } = safariProject;

// 打開詳細日誌，方便除錯
$.verbose = true;

async function loadConfig() {
  const packageJsonPath = await findUp("package.json");
  if (!packageJsonPath) throw new Error("找不到 package.json");

  const rootPath = path.dirname(packageJsonPath);
  // DEVELOPMENT_TEAM 放在 .env.local，不進版控
  dotenv.config({ path: path.join(rootPath, ".env.local") });
  const pkg = JSON.parse(await fs.readFile(packageJsonPath, "utf-8"));

  return {
    ...SAFARI_CONFIG,
    rootPath,
    version: pkg.version,
    developmentTeam: process.env.DEVELOPMENT_TEAM,
    distPath: "build",
    sourcePath: "build/safari", // Web Extension 產物位置
  };
}

async function updateProjectConfig(config) {
  const projectPbxPath = path.join(
    config.rootPath,
    config.distPath,
    config.projectName,
    `${config.projectName}.xcodeproj`,
    "project.pbxproj"
  );
  const content = await fs.readFile(projectPbxPath, "utf-8");
  await fs.writeFile(projectPbxPath, patchPbxproj(content, config));
  echo(chalk.green("✅ Xcode 工程設定已更新"));
}

async function updateInfoPlist(config) {
  const projectDir = path.join(
    config.rootPath,
    config.distPath,
    config.projectName
  );
  const files = await globby("**/*.plist", { cwd: projectDir, absolute: true });
  for (const file of files) {
    const content = await fs.readFile(file, "utf-8");
    const patched = patchInfoPlist(content);
    if (patched !== content) await fs.writeFile(file, patched);
  }
  echo(chalk.green(`✅ 已檢查 ${files.length} 個 Info.plist`));
}

async function main() {
  const config = await loadConfig();
  // https://github.com/vitejs/vite/issues/5885
  process.env.NODE_ENV = "production";

  echo(chalk.cyan(`🚀 開始建置：${config.projectName} v${config.version}`));

  await $`pnpm build:safari-output`;

  // 明確指定 App 名稱，工程資料夾才會是 build/<projectName>（--force 會覆蓋既有工程）
  await $`xcrun safari-web-extension-converter --app-name ${config.projectName} --bundle-identifier ${config.identifier} --force --project-location ${config.distPath} ${config.sourcePath}`;

  await updateProjectConfig(config);
  await updateInfoPlist(config);

  echo(chalk.green("🎉 建置完成！"));
}

main().catch((err) => {
  console.error(chalk.red("❌ 建置失敗："), err.message || err);
  process.exit(1);
});
