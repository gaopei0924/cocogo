#!/usr/bin/env zx
// chalk、fs（fs-extra）、path 就是 zx 原本注入的全域變數，明確匯入讓 ESLint 認得
import { chalk, fs, path } from "zx";

/**
 * 版本号同步脚本
 * 从 package.json 读取版本号，自动同步到其他配置文件
 */

const rootDir = path.resolve(__dirname, "../..");

// 读取 package.json 中的版本号
const pkgPath = path.join(rootDir, "package.json");
const pkg = await fs.readJSON(pkgPath);
const version = pkg.version;

console.log(chalk.blue(`📦 从 package.json 读取版本号: ${chalk.bold(version)}`));

// 需要同步的文件列表
const filesToSync = [
    {
        path: path.join(rootDir, ".env"),
        type: "env",
        pattern: /^REACT_APP_VERSION=.+$/m,
        replacement: `REACT_APP_VERSION=${version}`,
    },
    {
        path: path.join(rootDir, "public/manifest.json"),
        type: "json",
        key: "version",
    },
    {
        path: path.join(rootDir, "public/manifest.firefox.json"),
        type: "json",
        key: "version",
    },
    {
        path: path.join(rootDir, "public/manifest.thunderbird.json"),
        type: "json",
        key: "version",
    },
];

let syncCount = 0;
// 同步失敗的檔案。只要有一個失敗，結束碼就設為 1，讓 pnpm build 與 pnpm version:* 停下來，
// 不會帶著對不上的版本號繼續建置
const failedFiles = [];

// 遍历并更新每个文件
for (const file of filesToSync) {
    try {
        if (file.type === "env") {
            // 处理 .env 文件
            let content = await fs.readFile(file.path, "utf-8");
            // 找不到 REACT_APP_VERSION 那一行就等於沒有同步到，當成失敗而不是「無需更新」
            if (!file.pattern.test(content)) {
                throw new Error(`找不到符合 ${file.pattern} 的那一行`);
            }
            const newContent = content.replace(file.pattern, file.replacement);

            if (content !== newContent) {
                await fs.writeFile(file.path, newContent, "utf-8");
                console.log(chalk.green(`✅ 已更新: ${path.relative(rootDir, file.path)}`));
                syncCount++;
            } else {
                console.log(chalk.gray(`⏭️  无需更新: ${path.relative(rootDir, file.path)}`));
            }
        } else if (file.type === "json") {
            // 处理 JSON 文件
            const jsonData = await fs.readJSON(file.path);

            if (jsonData[file.key] !== version) {
                jsonData[file.key] = version;
                await fs.writeJSON(file.path, jsonData, { spaces: 2 });
                console.log(chalk.green(`✅ 已更新: ${path.relative(rootDir, file.path)}`));
                syncCount++;
            } else {
                console.log(chalk.gray(`⏭️  无需更新: ${path.relative(rootDir, file.path)}`));
            }
        }
    } catch (err) {
        console.error(chalk.red(`❌ 更新失败: ${path.relative(rootDir, file.path)}`));
        console.error(err.message);
        failedFiles.push(path.relative(rootDir, file.path));
    }
}

if (failedFiles.length > 0) {
    console.error(
        chalk.red(
            `\n❌ 版本號同步失敗：${failedFiles.length} 個檔案沒有同步（${failedFiles.join("、")}），其餘共更新 ${syncCount} 個檔案到版本 ${chalk.bold(version)}`
        )
    );
    // 用 exitCode 而不是 process.exit()，前面的訊息才會完整輸出
    process.exitCode = 1;
} else {
    console.log(chalk.blue(`\n🎉 版本号同步完成！共更新 ${syncCount} 个文件到版本 ${chalk.bold(version)}`));
}
