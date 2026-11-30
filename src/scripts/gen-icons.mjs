/**
 * Cocogo 圖示產生器 — 零依賴（只用 Node 內建 zlib，光柵器見 iconRaster.js）。
 *
 * 設計：鸚鵡頭（2026-11-30 用 Higgsfield 產生，路徑在 config/brandMark.json）。
 *   青藍的頭與頭頂羽毛、白色臉、深色眼睛、橘色的嘴；頭和嘴圍成 Cocogo 的「C」。
 *   介面裡的標誌（libs/svg.js 的 BRAND_MARK）讀的是同一份路徑。
 *
 * 產生的檔案與用途見 iconRaster.js 的 brandIconFiles()：工具列的灰色／彩色兩種狀態、
 * 擴充功能頁與商店用的 128 圖示（照商店規格四周留 16px 透明）、分頁圖示 favicon.ico。
 * iconRaster.test.js 會檢查 public/ 裡的檔案和這裡產生的一模一樣，改了標記要記得重跑。
 *
 * 用法：node src/scripts/gen-icons.mjs public
 */
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const { brandIconFiles, buildBrandIconFile } = require("./iconRaster.js");
const BRAND_MARK = require("../config/brandMark.json");

const OUT = process.argv[2];
if (!OUT) {
  console.error("用法: node src/scripts/gen-icons.mjs <public 目錄>");
  process.exit(1);
}

const made = [];
for (const file of brandIconFiles()) {
  const target = join(OUT, file.path);
  const data = buildBrandIconFile(BRAND_MARK, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
  made.push(`${file.path} (${data.length}B)`);
}

console.log(made.join("\n"));
