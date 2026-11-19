/**
 * @jest-environment node
 */
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import {
  EXTENSION_KEY_ENV,
  appendKeyLine,
  extensionIdFromKey,
  parseExtensionKey,
  readLocalExtensionKey,
  withManifestKey,
} from "./manifestKey";

// 測試用的 RSA 公鑰（每次跑測試現場產生，不是真的金鑰）
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const KEY_BASE64 = publicKey
  .export({ type: "spki", format: "der" })
  .toString("base64");

// 另外照 Chrome 的規則算一次 ID：sha256 的前 32 個十六進位字，0-f 對應到 a-p
function expectedId(base64) {
  const hex = crypto
    .createHash("sha256")
    .update(Buffer.from(base64, "base64"))
    .digest("hex")
    .slice(0, 32);
  const table = "abcdefghijklmnop";
  return hex
    .split("")
    .map((char) => table["0123456789abcdef".indexOf(char)])
    .join("");
}

describe("parseExtensionKey", () => {
  test("接受 base64 的 RSA 公鑰（SPKI DER），原樣傳回", () => {
    expect(parseExtensionKey(KEY_BASE64)).toBe(KEY_BASE64);
  });

  test("接受 PEM 格式與換行、前後空白，傳回單行 base64", () => {
    const pem = publicKey.export({ type: "spki", format: "pem" });

    expect(parseExtensionKey(`  ${pem}\n`)).toBe(KEY_BASE64);
  });

  test.each([
    ["空字串", ""],
    ["只有空白", "   "],
    ["不是 base64", "not base64 !!"],
    ["被截斷的金鑰", KEY_BASE64.slice(0, 120)],
  ])("拒絕%s", (_, value) => {
    expect(() => parseExtensionKey(value)).toThrow(EXTENSION_KEY_ENV);
  });

  test("拒絕非 RSA 的金鑰（例如 EC）", () => {
    const ec = crypto
      .generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .publicKey.export({ type: "spki", format: "der" })
      .toString("base64");

    expect(() => parseExtensionKey(ec)).toThrow(/RSA/);
  });

  test("拒絕私鑰，錯誤訊息裡不會出現私鑰內容", () => {
    const pem = privateKey.export({ type: "pkcs8", format: "pem" });
    const body = pem.split("\n")[1];

    let message = "";
    try {
      parseExtensionKey(pem);
    } catch (err) {
      message = err.message;
    }

    expect(message).toMatch(/私鑰/);
    expect(message).not.toContain(body);
  });

  test("拒絕不是字串的值", () => {
    expect(() => parseExtensionKey(undefined)).toThrow(EXTENSION_KEY_ENV);
  });
});

describe("extensionIdFromKey", () => {
  test("ID 是 32 個 a-p 字母，和 Chrome 的算法一致", () => {
    const id = extensionIdFromKey(KEY_BASE64);

    expect(id).toMatch(/^[a-p]{32}$/);
    expect(id).toBe(expectedId(KEY_BASE64));
  });

  test("同一把公鑰永遠得到同一個 ID", () => {
    expect(extensionIdFromKey(KEY_BASE64)).toBe(
      extensionIdFromKey(parseExtensionKey(KEY_BASE64))
    );
  });
});

describe("withManifestKey", () => {
  test("回傳加上 key 的新 manifest，不改動傳入的物件", () => {
    const manifest = Object.freeze({ version: "2.0.28" });

    const result = withManifestKey(manifest, KEY_BASE64);

    expect(result).toEqual({ version: "2.0.28", key: KEY_BASE64 });
    expect(manifest).toEqual({ version: "2.0.28" });
  });
});

describe("readLocalExtensionKey", () => {
  let root;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cocogo-envlocal-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("從 .env.local 讀出 COCOGO_EXTENSION_KEY", () => {
    fs.writeFileSync(
      path.join(root, ".env.local"),
      `DEVELOPMENT_TEAM=ABCDE12345\n${EXTENSION_KEY_ENV}=${KEY_BASE64}\n`
    );

    expect(readLocalExtensionKey(root)).toBe(KEY_BASE64);
  });

  test("沒有這個變數時回傳 null", () => {
    fs.writeFileSync(
      path.join(root, ".env.local"),
      "DEVELOPMENT_TEAM=ABCDE12345\n"
    );

    expect(readLocalExtensionKey(root)).toBeNull();
  });

  test("變數是空的也當成沒有設定", () => {
    fs.writeFileSync(path.join(root, ".env.local"), `${EXTENSION_KEY_ENV}=\n`);

    expect(readLocalExtensionKey(root)).toBeNull();
  });

  test("沒有 .env.local 時回傳 null", () => {
    expect(readLocalExtensionKey(root)).toBeNull();
  });

  test("不會把變數放進 process.env（CRA 只會內嵌 REACT_APP_ 開頭的變數，這裡也不該外流）", () => {
    fs.writeFileSync(
      path.join(root, ".env.local"),
      `${EXTENSION_KEY_ENV}=${KEY_BASE64}\n`
    );
    const before = process.env[EXTENSION_KEY_ENV];

    readLocalExtensionKey(root);

    expect(process.env[EXTENSION_KEY_ENV]).toBe(before);
    expect(EXTENSION_KEY_ENV.startsWith("REACT_APP_")).toBe(false);
  });
});

describe("appendKeyLine", () => {
  test("空檔案：只寫入說明與金鑰這一行", () => {
    const result = appendKeyLine("", KEY_BASE64);

    expect(result).toMatch(new RegExp(`^#.*\\n${EXTENSION_KEY_ENV}=`));
    expect(result.endsWith(`${EXTENSION_KEY_ENV}=${KEY_BASE64}\n`)).toBe(true);
  });

  test("保留原本的內容；原本最後沒有換行時先補上", () => {
    const result = appendKeyLine("DEVELOPMENT_TEAM=ABCDE12345", KEY_BASE64);

    expect(result.startsWith("DEVELOPMENT_TEAM=ABCDE12345\n")).toBe(true);
    expect(result.endsWith(`${EXTENSION_KEY_ENV}=${KEY_BASE64}\n`)).toBe(true);
  });
});
