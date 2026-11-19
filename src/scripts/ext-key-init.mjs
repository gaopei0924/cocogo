#!/usr/bin/env node
// 產生自用版的固定擴充功能 ID：在 .env.local 加上 COCOGO_EXTENSION_KEY（RSA 公鑰）。
// 用法：pnpm ext-key:init（.env.local 已經有這個變數就不會覆寫，只印出目前的 ID）
//
// ⚠️ 第一次改用固定 ID 時，每台電腦的 Chrome 都會把它當成「新的」擴充功能（ID 和原本用路徑算的不同）：
//   1. 先在舊的 Cocogo 設定頁匯出設定（勾「包含金鑰（明文）」）、個人規則與收藏詞彙
//   2. pnpm build:chrome，載入新的 build/chrome；因為是全新安裝，會再出現一次 API 金鑰提示
//   3. 匯入剛剛匯出的資料，確認都在了，最後才移除舊的那張卡片
//   其他電腦用 pnpm pack:local 的交接包，附的「如何更新」說明裡有同樣的步驟。
// 之後同一把公鑰從任何路徑載入，都會被當成同一個擴充功能的更新。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { findUp } from "find-up";
import manifestKey from "./manifestKey.js";

const {
  EXTENSION_KEY_ENV,
  appendKeyLine,
  extensionIdFromKey,
  parseExtensionKey,
  readLocalExtensionKey,
} = manifestKey;

const MIGRATION_STEPS = [
  "第一次改用固定 ID 前（每台電腦都要做一次）：",
  "  1. 在舊的 Cocogo 設定頁匯出設定（勾「包含金鑰（明文）」）、個人規則與收藏詞彙",
  "  2. pnpm build:chrome，載入新的 build/chrome（會再出現一次 API 金鑰提示，這是正常的）",
  "  3. 匯入剛剛匯出的資料，確認都在了，最後才移除舊的那張 Cocogo 卡片；含明文金鑰的匯出檔用完就刪掉",
  "  其他電腦：用 pnpm pack:local 產生交接包，附的「如何更新」說明裡有同樣的步驟。",
  "商店版不能帶這把 key（pnpm zip 會擋下）。請在另一份沒有這一行的 clone 建商店版：",
  "在這份專案拿掉這一行重建，這台 Chrome 載入的 build/chrome 會換成另一個 ID，設定和金鑰會像不見一樣。",
];

async function main() {
  const packageJsonPath = await findUp("package.json");
  if (!packageJsonPath) {
    throw new Error("找不到 package.json，請在專案資料夾裡執行");
  }
  const rootPath = path.dirname(packageJsonPath);
  const envPath = path.join(rootPath, ".env.local");

  const existing = readLocalExtensionKey(rootPath);
  if (existing) {
    const id = extensionIdFromKey(parseExtensionKey(existing));
    console.log(`.env.local 已經有 ${EXTENSION_KEY_ENV}，不會覆寫。`);
    console.log(`擴充功能 ID：${id}`);
    return;
  }

  const content = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, "utf8")
    : "";
  // 變數存在但是空的：不自動處理，避免蓋掉使用者原本想放的值
  const emptyEntry = new RegExp(
    `^\\s*(?:export\\s+)?${EXTENSION_KEY_ENV}\\s*=`,
    "m"
  );
  if (emptyEntry.test(content)) {
    throw new Error(
      `.env.local 裡的 ${EXTENSION_KEY_ENV} 是空的，請先刪掉那一行再執行`
    );
  }

  // 🔒 只保留公鑰：ID 只由公鑰決定，私鑰用不到，不寫到任何地方
  const { publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const key = publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64");
  fs.writeFileSync(envPath, appendKeyLine(content, key));

  console.log(`✅ 已在 .env.local 加上 ${EXTENSION_KEY_ENV}`);
  console.log(`擴充功能 ID：${extensionIdFromKey(key)}`);
  console.log(
    "請備份 .env.local 的這一行：換電腦或重灌時要用同一把，ID 才會一樣。" +
      '弄丟了也能從任何一份 build/chrome/manifest.json 的 "key" 找回來。'
  );
  console.log(MIGRATION_STEPS.join("\n"));
}

main().catch((err) => {
  console.error("❌ 產生失敗：", err.message || err);
  process.exit(1);
});
