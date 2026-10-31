#!/usr/bin/env zx
// 把 build/ 底下各平台的建置輸出打包成可上傳商店的 ZIP。
// 用法：pnpm build:chrome && pnpm zip（沒建置的平台會自動略過）
// 要上架 Edge：pnpm build:chrome && pnpm build:edge && pnpm zip
// 版本號和 package.json 不同、或 build/edge 和 build/chrome 不一致的建置輸出，
// 會當成過期而不打包，避免把舊程式碼上傳到商店。
import fs from "node:fs";
import path from "node:path";
import { chalk, echo } from "zx";
import bestzip from "bestzip";
import archiveUtils from "./archiveUtils.js";

const { ARCHIVE_TASKS, archiveTask, removeStaleZips } = archiveUtils;

const buildRoot = path.resolve("build");
const packageJsonPath = path.resolve("package.json");
const NOTHING_BUILT = "找不到任何建置輸出，請先執行 pnpm build:chrome";
const ALL_STALE = "建置輸出都已過期，沒有產生任何 ZIP，請重新建置後再打包";

function readPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(packageJsonPath, "utf8")).version;
  } catch (err) {
    throw new Error(`讀不到 package.json 的版本號：${err.message}`);
  }
}

async function main() {
  echo(chalk.cyan("\n開始打包 ZIP...\n"));
  if (!fs.existsSync(buildRoot)) throw new Error(NOTHING_BUILT);
  const expectedVersion = readPackageVersion();

  const oldZips = removeStaleZips(buildRoot);
  if (oldZips.length) {
    echo(chalk.gray(`已刪除舊的 zip：${oldZips.join("、")}`));
  }

  const results = [];
  for (const task of ARCHIVE_TASKS) {
    const result = await archiveTask({
      buildRoot,
      task,
      zip: bestzip,
      expectedVersion,
    });
    results.push(result);
    reportResult(result);
  }

  const staleResults = results.filter(({ status }) => status === "stale");
  if (!results.some(({ status }) => status === "zipped")) {
    throw new Error(staleResults.length ? ALL_STALE : NOTHING_BUILT);
  }
  echo(
    chalk.green(
      "\n✅ ZIP 打包完成，並已檢查版本號、manifest 位置與系統暫存檔。"
    )
  );
  if (staleResults.length) {
    const names = staleResults.map(({ task }) => task.output).join("、");
    echo(chalk.yellow(`⚠️ 這些目標的建置已過期，沒有打包：${names}`));
  }
}

function reportResult({ status, task, entries, removed, reasons }) {
  if (status === "skipped") {
    echo(chalk.yellow(`略過 ${task.output}：找不到 build/${task.source}`));
    return;
  }
  if (status === "stale") {
    const details = reasons.map((reason) => `\n  - ${reason}`).join("");
    echo(
      chalk.yellow(
        `略過 ${task.output}：build/${task.source} 是過期的建置，請重新執行 pnpm build:${task.name}${details}`
      )
    );
    return;
  }
  const cleaned = removed.length ? `，清掉 ${removed.length} 個系統暫存檔` : "";
  echo(`已產生 ${task.output}（${entries.length} 個項目${cleaned}）`);
}

try {
  await main();
} catch (err) {
  console.error(chalk.red("❌ 打包失敗："), err.message || err);
  process.exit(1);
}
