/**
 * @jest-environment node
 */
import fs from "fs";
import os from "os";
import path from "path";
import {
  BUILD_INFO_FILE,
  formatLocalDate,
  makeBuildInfo,
  readGitState,
  withVersionName,
} from "./buildInfo";

// 用本地時間建立日期，測試結果不受時區影響
const BUILT_AT = new Date(2026, 10, 17, 9, 5, 0);

describe("formatLocalDate", () => {
  test("用本地日期，月與日補零", () => {
    expect(formatLocalDate(new Date(2026, 0, 7, 23, 59))).toBe("2026-01-07");
    expect(formatLocalDate(BUILT_AT)).toBe("2026-11-17");
  });
});

describe("makeBuildInfo", () => {
  test("乾淨的工作目錄：日期 + 短 commit", () => {
    const info = makeBuildInfo({
      version: "2.0.28",
      sha: "8b55d32",
      dirty: false,
      date: BUILT_AT,
    });

    expect(info.id).toBe("2026-11-17 8b55d32");
    expect(info.versionName).toBe("2.0.28 (2026-11-17 8b55d32)");
    expect(info.file).toEqual({
      version: "2.0.28",
      commit: "8b55d32",
      dirty: false,
      builtAt: BUILT_AT.toISOString(),
      id: "2026-11-17 8b55d32",
    });
  });

  test("有沒提交的修改時加上 dirty", () => {
    const info = makeBuildInfo({
      version: "2.0.28",
      sha: "8b55d32",
      dirty: true,
      date: BUILT_AT,
    });

    expect(info.id).toBe("2026-11-17 8b55d32 dirty");
    expect(info.versionName).toBe("2.0.28 (2026-11-17 8b55d32 dirty)");
    expect(info.file.dirty).toBe(true);
  });

  test("讀不到 git 時 commit 記成 unknown，不會失敗", () => {
    const info = makeBuildInfo({
      version: "2.0.28",
      sha: null,
      dirty: false,
      date: BUILT_AT,
    });

    expect(info.id).toBe("2026-11-17 unknown");
    expect(info.file.commit).toBe("unknown");
  });

  test("build-info.json 的檔名固定", () => {
    expect(BUILD_INFO_FILE).toBe("build-info.json");
  });
});

describe("withVersionName", () => {
  test("回傳加上 version_name 的新物件，不改動傳入的 manifest", () => {
    const manifest = Object.freeze({ version: "2.0.28", name: "Cocogo" });

    const result = withVersionName(manifest, "2.0.28 (2026-11-17 8b55d32)");

    expect(result).toEqual({
      version: "2.0.28",
      name: "Cocogo",
      version_name: "2.0.28 (2026-11-17 8b55d32)",
    });
    expect(result).not.toBe(manifest);
    expect(manifest).toEqual({ version: "2.0.28", name: "Cocogo" });
  });
});

describe("readGitState", () => {
  function fakeGit(outputs) {
    return jest.fn((args) => {
      const output = outputs[args[0]];
      if (output instanceof Error) throw output;
      return output;
    });
  }

  test("讀出短 commit，工作目錄乾淨時 dirty 為 false", () => {
    const run = fakeGit({ "rev-parse": "8b55d32\n", status: "" });

    expect(readGitState({ run })).toEqual({ sha: "8b55d32", dirty: false });
    expect(run).toHaveBeenCalledWith(["rev-parse", "--short", "HEAD"]);
    expect(run).toHaveBeenCalledWith(["status", "--porcelain"]);
  });

  test("git status 有輸出時 dirty 為 true", () => {
    const run = fakeGit({
      "rev-parse": "8b55d32\n",
      status: " M src/background.js\n",
    });

    expect(readGitState({ run })).toEqual({ sha: "8b55d32", dirty: true });
  });

  test("沒有 git 時回傳 sha: null 與錯誤原因，不丟出例外", () => {
    const run = fakeGit({
      "rev-parse": new Error("spawn git ENOENT"),
      status: new Error("spawn git ENOENT"),
    });

    const state = readGitState({ run });

    expect(state.sha).toBeNull();
    expect(state.dirty).toBe(false);
    expect(state.error).toMatch(/ENOENT/);
  });

  test("在不是 git 儲存庫的資料夾執行真正的 git 也不會丟出例外", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cocogo-nogit-"));
    try {
      expect(readGitState({ cwd: dir }).sha).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
