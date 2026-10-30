/**
 * @jest-environment node
 */
// sync.test.js 等測試把 webdav 整個 mock 掉，看不到真正出貨的 web 版行為。
// 這裡另開一個 Node 行程執行 webdav-smoke.mjs：它載入 node_modules/webdav/dist/web/index.js
// （webpack 依 "browser" 條件打包進擴充功能的就是這個檔），對本機假 WebDAV 伺服器跑一輪
// 與 syncByWebdav 相同的呼叫。升級 webdav 後這裡變紅，就代表同步流程可能壞了。
import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { listProdPackages } from "./thirdPartyLicenses";

const SCRIPT = path.join(__dirname, "webdav-smoke.mjs");
const LOCKED_WEBDAV = listProdPackages(
  fs.readFileSync(path.resolve(__dirname, "../../pnpm-lock.yaml"), "utf8")
).filter((key) => key.startsWith("webdav@"));

const runSmoke = () => {
  const result = spawnSync(process.execPath, [SCRIPT], {
    encoding: "utf8",
    timeout: 60000,
  });
  return {
    status: result.status,
    stderr: result.stderr,
    report: result.stdout ? JSON.parse(result.stdout) : null,
  };
};

describe("webdav web 版實測（webdav-smoke.mjs）", () => {
  const { status, stderr, report } = runSmoke();

  test("腳本正常結束", () => {
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(report.ok).toBe(true);
  });

  test("載入的是與 pnpm-lock.yaml 相同版本的 web 版", () => {
    expect(report.target).toMatch(/webdav[/\\]dist[/\\]web[/\\]index\.js$/);
    expect(LOCKED_WEBDAV).toEqual([`webdav@${report.webdavVersion}`]);
  });

  test.each(["d", "D", "default"])(
    "%s: 命名空間的 PROPFIND 回應都能走完 exists → createDirectory → put → get → stat",
    (style) => {
      const result = report.styles[style];
      expect(result.error).toBeUndefined();
      expect(result).toMatchObject({
        dirExistsBefore: false,
        dirExistsAfter: true,
        fileExistsBefore: false,
        fileExistsAfter: true,
        roundTripEqual: true,
        stat: { type: "file", basename: expect.any(String) },
      });
      expect(result.stat.size).toBeGreaterThan(0);
      // sync.js 靠 getPatcher().patch("request") 加上 cache: "no-store"；
      // 伺服器收到的每個請求都必須經過這個補丁，否則 no-store 會默默失效
      expect(result.patchedRequests).toBeGreaterThan(0);
      expect(result.patchedRequests).toBe(result.serverRequests);
    }
  );

  test("PROPFIND 回應裡的 DOCTYPE 實體不會被展開（實體炸彈）", () => {
    expect(report.entityExpansion.error).toBeUndefined();
    expect(report.entityExpansion.displaynameLength).toBeLessThan(1000);
  });
});
