import {
  fetchLatestVersion,
  isNewerVersion,
  parseVersionText,
  updatesItself,
} from "./versionCheck";
import { kissLog } from "./log";

jest.mock("./log", () => ({
  kissLog: jest.fn(),
}));

const VERSION_URL = "https://example.com/cocogo/version.txt";

// GitHub Pages 找不到檔案時回的 404 頁面
const NOT_FOUND_HTML =
  "<!DOCTYPE html>\n<html><head><title>Page not found · GitHub Pages</title></head></html>";

const response = ({ ok = true, status = 200, body = "" } = {}) => ({
  ok,
  status,
  text: jest.fn(() => Promise.resolve(body)),
});

describe("parseVersionText", () => {
  test.each([
    ["2.0.28\n", "2.0.28"],
    ["  2.1 ", "2.1"],
    ["3", "3"],
    ["1.2.3.4", "1.2.3.4"],
  ])("accepts %j", (text, expected) => {
    expect(parseVersionText(text)).toBe(expected);
  });

  test.each([
    ["an HTML page", NOT_FOUND_HTML],
    ["an empty string", ""],
    ["only whitespace", " \n"],
    ["a v prefix", "v2"],
    ["more than four parts", "2.0.28.1.5"],
    ["an empty part", "2..0"],
    ["trailing text", "2.0.28 beta"],
    ["a string over 32 characters", "1".repeat(33)],
  ])("rejects %s", (label, text) => {
    expect(parseVersionText(text)).toBeNull();
  });

  test.each([undefined, null, 2, {}])("rejects the non-string %p", (value) => {
    expect(parseVersionText(value)).toBeNull();
  });
});

describe("isNewerVersion", () => {
  test.each([
    ["2.0.29", "2.0.28", true],
    ["2.0.28", "2.0.29", false],
    ["2.0.10", "2.0.9", true],
    ["2.0.9", "2.0.10", false],
    ["2.0.28", "2.0.28", false],
    ["2.1", "2.0.28", true],
    ["3", "2.9.9", true],
    ["2.0.1", "2", true],
    // 少的段數當成 0
    ["2.0.0", "2", false],
    ["2", "2.0.0", false],
  ])("isNewerVersion(%j, %j) is %p", (remote, local, expected) => {
    expect(isNewerVersion(remote, local)).toBe(expected);
  });

  test("is false when either side is not a version", () => {
    expect(isNewerVersion(NOT_FOUND_HTML, "2.0.28")).toBe(false);
    expect(isNewerVersion("2.0.29", undefined)).toBe(false);
    expect(isNewerVersion("2.0.29", "")).toBe(false);
  });
});

describe("fetchLatestVersion", () => {
  beforeEach(() => {
    kissLog.mockReset();
  });

  test.each([[""], [undefined]])(
    "does not fetch when the version url is %p",
    async (url) => {
      const fetchImpl = jest.fn();

      await expect(fetchLatestVersion(url, fetchImpl)).resolves.toBeNull();
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  );

  test("returns the trimmed version and bypasses caches", async () => {
    const fetchImpl = jest.fn(() =>
      Promise.resolve(response({ body: "2.0.29\n" }))
    );

    await expect(fetchLatestVersion(VERSION_URL, fetchImpl)).resolves.toBe(
      "2.0.29"
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toMatch(
      /^https:\/\/example\.com\/cocogo\/version\.txt\?t=\d+$/
    );
    // 隱私權政策寫了：下載這些檔案不附 Cookie
    expect(fetchImpl.mock.calls[0][1]).toEqual({ credentials: "omit" });
  });

  test("keeps an existing query string when adding the cache buster", async () => {
    const fetchImpl = jest.fn(() =>
      Promise.resolve(response({ body: "2.0.29" }))
    );

    await fetchLatestVersion(`${VERSION_URL}?ref=main`, fetchImpl);
    expect(fetchImpl.mock.calls[0][0]).toMatch(/\?ref=main&t=\d+$/);
  });

  test("returns null and logs when the server answers with an error status", async () => {
    const res = response({ ok: false, status: 404, body: NOT_FOUND_HTML });
    const fetchImpl = jest.fn(() => Promise.resolve(res));

    await expect(
      fetchLatestVersion(VERSION_URL, fetchImpl)
    ).resolves.toBeNull();
    // 錯誤頁的內容不當成版本號，也不必讀
    expect(res.text).not.toHaveBeenCalled();
    expect(kissLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(kissLog.mock.calls)).toContain("404");
  });

  test("returns null and logs when the body is not a version", async () => {
    const fetchImpl = jest.fn(() =>
      Promise.resolve(response({ body: NOT_FOUND_HTML }))
    );

    await expect(
      fetchLatestVersion(VERSION_URL, fetchImpl)
    ).resolves.toBeNull();
    expect(kissLog).toHaveBeenCalledTimes(1);
    // 不把整頁 HTML 寫進記錄
    expect(JSON.stringify(kissLog.mock.calls)).not.toContain("DOCTYPE");
  });

  test("returns null and logs when the request fails", async () => {
    const fetchImpl = jest.fn(() => Promise.reject(new Error("offline")));

    await expect(
      fetchLatestVersion(VERSION_URL, fetchImpl)
    ).resolves.toBeNull();
    expect(kissLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(kissLog.mock.calls)).toContain("offline");
  });
});

describe("updatesItself", () => {
  const management = (installType) => ({
    getSelf: jest.fn(() => Promise.resolve({ id: "abc", installType })),
  });

  test.each(["normal", "admin", "sideload", "other"])(
    "is true for an %s install (Chrome keeps it updated)",
    async (installType) => {
      await expect(updatesItself(management(installType))).resolves.toBe(true);
    }
  );

  test("is false for an unpacked (development) install", async () => {
    await expect(updatesItself(management("development"))).resolves.toBe(false);
  });

  test("is false when the install type is missing", async () => {
    await expect(updatesItself(management(undefined))).resolves.toBe(false);
  });

  test("is false when the management API is not there (web options page)", async () => {
    await expect(updatesItself(undefined)).resolves.toBe(false);
    await expect(updatesItself({})).resolves.toBe(false);
  });

  test("is false and logs when getSelf fails", async () => {
    const failing = {
      getSelf: jest.fn(() => Promise.reject(new Error("no access"))),
    };

    await expect(updatesItself(failing)).resolves.toBe(false);
    expect(kissLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(kissLog.mock.calls)).toContain("no access");
  });

  test("reads chrome.management by default", async () => {
    const saved = globalThis.chrome;
    globalThis.chrome = { management: management("normal") };
    try {
      await expect(updatesItself()).resolves.toBe(true);
    } finally {
      if (saved === undefined) {
        delete globalThis.chrome;
      } else {
        globalThis.chrome = saved;
      }
    }
  });
});
