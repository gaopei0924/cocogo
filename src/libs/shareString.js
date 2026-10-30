/**
 * @file shareString.js
 * @description 同步設定「分享字串」的編碼與解碼。
 *
 * 分享字串內含同步服務的網址、帳號、密碼／權杖與同步加密密碼，等於整組雲端資料的鑰匙，
 * 常被貼到聊天室或筆記裡。所以新格式一律以使用者另外設定的分享密碼加密：
 *
 *   cg2_<base64url( salt[16] ‖ iv[12] ‖ AES-GCM 密文 ‖ 驗證標籤[16] )>
 *
 * - 金鑰：PBKDF2-SHA-256，600,000 次迭代，每次隨機 16 位元組鹽。迭代次數跟著版本前綴
 *   固定，不寫進字串，避免被竄改成極大值拖垮頁面。
 * - 分享密碼先做 NFKC 正規化再編碼：字串會在不同裝置間傳遞，同一組密碼可能以 NFC 或 NFD
 *   送出，中文輸入法也常切換全形／半形，不正規化會被誤判成「密碼錯誤」。
 * - 加密：AES-GCM-256，每次隨機 12 位元組 IV；前綴當作附加驗證資料（AAD），
 *   字串任何一處被改動（含前綴）都無法解開。
 * - 前綴 "cg2_" 與舊版 "cg_" 不會互相混淆（第三個字元不同）。
 * - 產生字串時，分享密碼至少 12 個字元，且不能是明顯的弱密碼（見 sharePassphraseStrength.js）：
 *   字串常被貼到聊天室，拿到的人可以離線反覆猜。解開字串時不檢查，舊版（只要求 8 個字元）
 *   產生的字串照樣能匯入。
 *
 * 舊版格式 cg_<base64(JSON)> 只是編碼、沒有加密。為了相容仍可匯入，但呼叫端必須提醒
 * 使用者它是明文。
 */
import {
  OPT_SYNCTOKEN_PERFIX,
  OPT_SYNCTYPE_ALL,
  OPT_SYNCTYPE_GIST,
} from "../config";
import { isObviouslyWeakPassphrase } from "./sharePassphraseStrength";

export const SHARE_STRING_PREFIX = "cg2_";
const LEGACY_PREFIX = OPT_SYNCTOKEN_PERFIX;

export const SHARE_FORMAT_ENCRYPTED = "encrypted";
export const SHARE_FORMAT_LEGACY = "legacy";

export const SHARE_PASSPHRASE_MIN_LENGTH = 12;

const PBKDF2_ITERATIONS = 600000;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const GCM_TAG_LENGTH = 16;
const MAX_FIELD_LENGTH = 4096;

// 分享字串只攜帶同步連線所需的欄位，其餘一律丟棄
const SHARE_FIELDS = Object.freeze([
  "syncType",
  "syncUrl",
  "syncUser",
  "syncKey",
  "syncEncryptKey",
]);

/**
 * 分享字串錯誤；code 供介面挑選提示文字：
 * invalid（不是分享字串或內容不合法）、decrypt_failed（密碼錯誤或遭竄改）、
 * passphrase_too_short、passphrase_too_weak、crypto_unavailable。
 */
export class ShareStringError extends Error {
  constructor(code) {
    super(`Share string error: ${code}`);
    this.name = "ShareStringError";
    this.code = code;
  }
}

const invalid = () => new ShareStringError("invalid");

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// 聊天軟體常在長字串中插入換行；base64 / base64url 都不含空白，去掉是安全的
const compact = (text) =>
  typeof text === "string" ? text.replace(/\s+/g, "") : "";

const isHttpUrl = (value) => {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

const isShareField = (value) =>
  typeof value === "string" && value.length <= MAX_FIELD_LENGTH;

/**
 * 驗證並只保留同步連線欄位。
 * @param {unknown} raw
 * @returns {{syncType: string, syncUrl: string, syncUser: string, syncKey: string, syncEncryptKey: string}}
 */
const pickShareConfig = (raw) => {
  if (!isPlainObject(raw)) throw invalid();
  const config = Object.fromEntries(
    SHARE_FIELDS.map((key) => [key, raw[key] ?? ""])
  );
  const fieldsValid = SHARE_FIELDS.every((key) => isShareField(config[key]));
  if (!fieldsValid || !OPT_SYNCTYPE_ALL.includes(config.syncType)) {
    throw invalid();
  }
  if (config.syncType !== OPT_SYNCTYPE_GIST && !isHttpUrl(config.syncUrl)) {
    throw invalid();
  }
  return config;
};

const getSubtle = () => {
  const webCrypto = globalThis.crypto;
  if (!webCrypto?.subtle || typeof webCrypto.getRandomValues !== "function") {
    throw new ShareStringError("crypto_unavailable");
  }
  return webCrypto.subtle;
};

const encodeText = (text) => new TextEncoder().encode(text);

/**
 * 分享密碼的正規化（NFKC）。加密、解密與介面上的長度檢查都必須用同一個結果。
 * @param {unknown} passphrase
 * @returns {string} 不是字串時回傳空字串
 */
export const normalizeSharePassphrase = (passphrase) =>
  typeof passphrase === "string" ? passphrase.normalize("NFKC") : "";

/**
 * 分享密碼是否達到最低長度（以正規化後的字元數計算，一個表情符號算一個字元）。
 * @param {unknown} passphrase
 * @returns {boolean}
 */
export const isSharePassphraseLongEnough = (passphrase) =>
  [...normalizeSharePassphrase(passphrase)].length >=
  SHARE_PASSPHRASE_MIN_LENGTH;

/**
 * 檢查要用來「產生」分享字串的密碼，先看長度再看強度。
 * 解開既有字串時不要呼叫：舊版只要求 8 個字元，那些字串仍要能匯入。
 * @param {unknown} passphrase
 * @returns {"passphrase_too_short"|"passphrase_too_weak"|null} 沒有問題時回傳 null
 */
export const getSharePassphraseProblem = (passphrase) => {
  if (!isSharePassphraseLongEnough(passphrase)) return "passphrase_too_short";
  return isObviouslyWeakPassphrase(normalizeSharePassphrase(passphrase))
    ? "passphrase_too_weak"
    : null;
};

const bytesToBase64Url = (bytes) => {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

const base64UrlToBytes = (text) => {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw invalid();
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  try {
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    throw invalid();
  }
};

const deriveShareKey = async (subtle, passphrase, salt) => {
  const keyMaterial = await subtle.importKey(
    "raw",
    encodeText(normalizeSharePassphrase(passphrase)),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
};

const aesParams = (iv) => ({
  name: "AES-GCM",
  iv,
  additionalData: encodeText(SHARE_STRING_PREFIX),
});

/**
 * 判斷文字是哪一種分享字串。
 * @param {unknown} text
 * @returns {"encrypted"|"legacy"|null}
 */
export function detectShareStringFormat(text) {
  const body = compact(text);
  if (body.startsWith(SHARE_STRING_PREFIX)) return SHARE_FORMAT_ENCRYPTED;
  if (body.startsWith(LEGACY_PREFIX)) return SHARE_FORMAT_LEGACY;
  return null;
}

/**
 * 以分享密碼加密同步設定，產生新版分享字串。
 * @param {object} config 同步設定（只會取用連線欄位）
 * @param {string} passphrase 分享密碼，須通過 getSharePassphraseProblem 的檢查
 * @returns {Promise<string>}
 */
export async function encodeShareString(config, passphrase) {
  const problem = getSharePassphraseProblem(passphrase);
  if (problem) {
    throw new ShareStringError(problem);
  }
  const plaintext = encodeText(JSON.stringify(pickShareConfig(config)));
  const subtle = getSubtle();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const key = await deriveShareKey(subtle, passphrase, salt);
  const ciphertext = new Uint8Array(
    await subtle.encrypt(aesParams(iv), key, plaintext)
  );

  const payload = new Uint8Array(SALT_LENGTH + IV_LENGTH + ciphertext.length);
  payload.set(salt, 0);
  payload.set(iv, SALT_LENGTH);
  payload.set(ciphertext, SALT_LENGTH + IV_LENGTH);
  return `${SHARE_STRING_PREFIX}${bytesToBase64Url(payload)}`;
}

const decodeLegacy = (encoded) => {
  let raw;
  try {
    raw = JSON.parse(atob(encoded));
  } catch {
    throw invalid();
  }
  return pickShareConfig(raw);
};

const decryptPayload = async (encoded, passphrase) => {
  const bytes = base64UrlToBytes(encoded);
  if (bytes.length <= SALT_LENGTH + IV_LENGTH + GCM_TAG_LENGTH) {
    throw invalid();
  }
  const subtle = getSubtle();
  const salt = bytes.slice(0, SALT_LENGTH);
  const iv = bytes.slice(SALT_LENGTH, SALT_LENGTH + IV_LENGTH);
  const ciphertext = bytes.slice(SALT_LENGTH + IV_LENGTH);

  let plaintext;
  try {
    const key = await deriveShareKey(subtle, passphrase, salt);
    plaintext = await subtle.decrypt(aesParams(iv), key, ciphertext);
  } catch {
    // AES-GCM 無法分辨「密碼錯誤」與「內容遭竄改」，兩者都是驗證失敗
    throw new ShareStringError("decrypt_failed");
  }

  let raw;
  try {
    raw = JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    throw invalid();
  }
  return pickShareConfig(raw);
};

/**
 * 解碼分享字串（新版需要分享密碼；舊版不需要，但回傳 format: "legacy" 供呼叫端警告）。
 * @param {string} text 分享字串，可含前後空白或換行
 * @param {string} [passphrase] 新版分享字串的分享密碼
 * @returns {Promise<{config: object, format: "encrypted"|"legacy"}>}
 */
export async function decodeShareString(text, passphrase) {
  const format = detectShareStringFormat(text);
  const body = compact(text);
  if (format === SHARE_FORMAT_ENCRYPTED) {
    const config = await decryptPayload(
      body.slice(SHARE_STRING_PREFIX.length),
      passphrase
    );
    return { config, format };
  }
  if (format === SHARE_FORMAT_LEGACY) {
    return { config: decodeLegacy(body.slice(LEGACY_PREFIX.length)), format };
  }
  throw invalid();
}
