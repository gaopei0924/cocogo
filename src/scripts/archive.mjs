#!/usr/bin/env zx
// 把 build/ 底下各平台的建置輸出打包成可上傳商店的 ZIP。
// 用法：pnpm build:chrome && pnpm zip（沒建置的平台會自動略過）
import fs from "node:fs";
import path from "node:path";
import { chalk, echo } from "zx";
import bestzip from "bestzip";
import archiveUtils from "./archiveUtils.js";

const { ARCHIVE_TASKS, archiveTask, removeStaleZips } = archiveUtils;

const buildRoot = path.resolve("build");
const NOTHING_BUILT = "找不到任何建置輸出，請先執行 pnpm build:chrome";

async function main() {
  echo(chalk.cyan("\n開始打包 ZIP...\n"));
  if (!fs.existsSync(buildRoot)) throw new Error(NOTHING_BUILT);

  const stale = removeStaleZips(buildRoot);
  if (stale.length) {
    echo(chalk.gray(`已刪除舊的 zip：${stale.join("、")}`));
  }

  const results = [];
  for (const task of ARCHIVE_TASKS) {
    const result = await archiveTask({ buildRoot, task, zip: bestzip });
    results.push(result);
    reportResult(result);
  }

  if (!results.some(({ status }) => status === "zipped")) {
    throw new Error(NOTHING_BUILT);
  }
  echo(chalk.green("\n✅ ZIP 打包完成，並已檢查 manifest 位置與系統暫存檔。"));
}

function reportResult({ status, task, entries, removed }) {
  if (status === "skipped") {
    echo(chalk.yellow(`略過 ${task.output}：找不到 build/${task.source}`));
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
