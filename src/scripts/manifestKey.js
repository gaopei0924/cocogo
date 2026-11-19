// 自用版的固定擴充功能 ID（manifest 的 "key"）。用 CommonJS 寫，讓 zx 腳本與 Jest 測試都能直接載入。
//
// 沒有 key 時，Chrome 用資料夾的完整路徑算出未封裝擴充功能的 ID；資料夾一換位置（例如解壓縮時
// Finder 自動加上「 2」），就會被當成另一個擴充功能，設定、API 金鑰和收藏詞彙都留在舊的那張卡片裡。
// 在 .env.local 放一把 RSA 公鑰（COCOGO_EXTENSION_KEY）後，Chrome 建置會帶上 key，ID 就固定了。
// 預設建置不受影響：沒有設定就不寫 key。
//
// 公鑰不是秘密，ID 只由公鑰決定；這裡不產生、不保存私鑰（沒有要封裝 .crx）。
// 變數名稱刻意不用 REACT_APP_ 開頭，CRA 不會把它內嵌進程式碼。

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

const EXTENSION_KEY_ENV = "COCOGO_EXTENSION_KEY";
const ENV_LOCAL = ".env.local";
const PEM_ARMOUR = /-----(?:BEGIN|END)[A-Z0-9 ]*-----/g;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function invalidKey(reason) {
  return new Error(
    `.env.local 的 ${EXTENSION_KEY_ENV} 不是有效的擴充功能公鑰：${reason}。` +
      `請刪掉這一行：要固定 ID 就重跑 pnpm ext-key:init，不需要就維持預設建置`
  );
}

/**
 * 驗證並正規化 COCOGO_EXTENSION_KEY：去掉 PEM 標頭與空白後必須是 RSA 的 SPKI 公鑰。
 * 錯誤訊息一律不印出原始內容。
 * @param {string} value
 * @returns {string} 單行 base64（可以直接放進 manifest.key）
 */
function parseExtensionKey(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw invalidKey("沒有填值");
  }
  // 🔒 私鑰絕對不能進 manifest：manifest 會跟著建置輸出與 zip 交給別人
  if (/PRIVATE KEY/i.test(value)) {
    throw new Error(
      `.env.local 的 ${EXTENSION_KEY_ENV} 看起來是私鑰，不能放進 manifest。` +
        `這裡只放公鑰（pnpm ext-key:init 產生的那一行）`
    );
  }
  const body = value.replace(PEM_ARMOUR, "").replace(/\s+/g, "");
  if (!BASE64.test(body) || body.length % 4 !== 0) {
    throw invalidKey("不是 base64");
  }
  const der = Buffer.from(body, "base64");
  let publicKey;
  try {
    publicKey = crypto.createPublicKey({
      key: der,
      format: "der",
      type: "spki",
    });
  } catch (err) {
    throw invalidKey("解不出公鑰（可能複製不完整或被截斷）");
  }
  if (publicKey.asymmetricKeyType !== "rsa") {
    throw invalidKey(
      `Chrome 只接受 RSA 公鑰，這把是 ${publicKey.asymmetricKeyType}`
    );
  }
  return der.toString("base64");
}

/**
 * 依 Chrome 的規則從公鑰算出擴充功能 ID：DER 的 sha256 取前 32 個十六進位字，0-f 對應到 a-p。
 * @param {string} base64 parseExtensionKey 的結果
 * @returns {string}
 */
function extensionIdFromKey(base64) {
  return crypto
    .createHash("sha256")
    .update(Buffer.from(base64, "base64"))
    .digest("hex")
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (char) =>
      String.fromCharCode(97 + parseInt(char, 16))
    );
}

/**
 * 回傳加上 key 的新 manifest，不改動傳入的物件。
 * @param {object} manifest
 * @param {string} key
 * @returns {object}
 */
function withManifestKey(manifest, key) {
  return { ...manifest, key };
}

/**
 * 從專案根目錄的 .env.local 讀出 COCOGO_EXTENSION_KEY（只解析，不寫進 process.env）。
 * @param {string} rootPath
 * @returns {string|null} 沒有檔案、沒有變數或值是空的都回傳 null
 */
function readLocalExtensionKey(rootPath) {
  let content;
  try {
    content = fs.readFileSync(path.join(rootPath, ENV_LOCAL), "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  const value = dotenv.parse(content)[EXTENSION_KEY_ENV];
  return value && value.trim() ? value.trim() : null;
}

/**
 * 在 .env.local 原本的內容後面加上金鑰這一行（附說明），原本的內容一字不改。
 * @param {string} content .env.local 目前的內容（沒有檔案時給空字串）
 * @param {string} key
 * @returns {string}
 */
function appendKeyLine(content, key) {
  const existing =
    content && !content.endsWith("\n") ? `${content}\n` : content;
  return (
    `${existing || ""}` +
    `# Cocogo 自用版的固定擴充功能 ID（公鑰，不是秘密；請備份這一行。商店版請在另一份沒有這一行的 clone 建置）\n` +
    `${EXTENSION_KEY_ENV}=${key}\n`
  );
}

module.exports = {
  EXTENSION_KEY_ENV,
  appendKeyLine,
  extensionIdFromKey,
  parseExtensionKey,
  readLocalExtensionKey,
  withManifestKey,
};
