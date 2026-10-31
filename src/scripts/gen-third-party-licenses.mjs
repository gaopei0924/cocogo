#!/usr/bin/env node
// 重新產生 public/THIRD-PARTY-LICENSES.txt（建置時會原樣複製進每個瀏覽器的產物）。
// 用法：pnpm licenses:gen
// 依賴有任何變動（升級、新增、移除）都要重跑；thirdPartyLicenses.test.js 會在檔案過期時變紅。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import thirdPartyLicenses from "./thirdPartyLicenses.js";

const { PREBUILT_BUNDLES, collectPackages, buildReport } = thirdPartyLicenses;

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const OUTPUT_FILE = path.join(ROOT_DIR, "public/THIRD-PARTY-LICENSES.txt");

const readPnpmLicenses = () => {
  const stdout = execFileSync(
    "pnpm",
    ["licenses", "list", "--prod", "--json"],
    {
      cwd: ROOT_DIR,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      shell: process.platform === "win32",
    }
  );
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(`pnpm licenses list 的輸出不是 JSON：${error.message}`);
  }
};

/**
 * 讀預先打包檔自帶的 LICENSE.txt；先確認安裝的 host 版本就是 PREBUILT_BUNDLES 核對過的版本。
 *
 * @param {object} bundle PREBUILT_BUNDLES 的一筆
 */
const readBundle = (bundle) => {
  const hostDir = path.join(ROOT_DIR, "node_modules", bundle.host);
  const { version } = JSON.parse(
    fs.readFileSync(path.join(hostDir, "package.json"), "utf8")
  );
  if (version !== bundle.hostVersion) {
    throw new Error(
      `已安裝的 ${bundle.host} 是 ${version}，PREBUILT_BUNDLES 核對的是 ${bundle.hostVersion}。` +
        `請依新版的 package-lock.json 與 webpack 設定重新核對 ${bundle.file} 內含的套件，再更新 thirdPartyLicenses.js`
    );
  }
  return {
    ...bundle,
    licenseFileText: fs.readFileSync(
      path.join(hostDir, bundle.licenseFileName),
      "utf8"
    ),
  };
};

const nodeFs = {
  readdir: (dir) => fs.readdirSync(dir),
  readFile: (file) => fs.readFileSync(file, "utf8"),
};

try {
  const groups = collectPackages(readPnpmLicenses(), nodeFs);
  const report = buildReport({
    groups,
    bundles: PREBUILT_BUNDLES.map(readBundle),
    generatedAt: new Date().toISOString().slice(0, 10),
  });
  fs.writeFileSync(OUTPUT_FILE, report);
  const total = groups.reduce((sum, group) => sum + group.packages.length, 0);
  process.stdout.write(
    `已寫入 ${path.relative(ROOT_DIR, OUTPUT_FILE)}：${groups.length} 種授權、${total} 個套件\n`
  );
} catch (error) {
  process.stderr.write(
    `產生 THIRD-PARTY-LICENSES.txt 失敗：${error.message}\n`
  );
  process.exitCode = 1;
}
