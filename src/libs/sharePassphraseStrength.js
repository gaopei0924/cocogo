/**
 * @file sharePassphraseStrength.js
 * @description 分享密碼的「明顯太弱」檢查。
 *
 * 分享字串常被貼到聊天室，拿到字串的人可以離線反覆猜密碼（PBKDF2 只能拖慢、擋不住），
 * 所以產生字串時要擋掉一猜就中的密碼。這裡不估算熵值，只認得幾種最常見的弱密碼：
 *
 * - 單一字元重複（aaaaaaaaaaaa）、整串是某段的重複（abcabcabcabc、passwordpassword）
 * - 連續字元：字母、數字（可繞回，如 1234567890 12）、鍵盤排列（qwerty、asdfgh、按住 Shift 的
 *   !@#$%^，以及直行的 qazwsx、1qaz2wsx、q1w2e3）
 * - 常見密碼字根，以及「字根＋連續數字或 4 位數以內的數字＋單一符號」這類組合（Password123!）
 *
 * 比對前先轉小寫並去掉空白；呼叫端要先做 NFKC 正規化，全形字元才會一起被認出來。
 */

// 整串最多由幾段「弱片段」組成時算太弱，例如 "password" + "123" + "!"
const MAX_WEAK_SEGMENTS = 3;

// 切段比對是 O(n³)，只對這個長度以內的密碼做；更長的密碼只檢查整串是否重複或連續
const MAX_SEGMENTED_CHECK_LENGTH = 64;

// 美式鍵盤由上到下的四列（字母已轉小寫），分成沒按 Shift 與按住 Shift 兩種
const KEYBOARD_LAYOUTS = Object.freeze([
  ["1234567890-=", "qwertyuiop[]\\", "asdfghjkl;'", "zxcvbnm,./"],
  ["!@#$%^&*()_+", "qwertyuiop{}|", 'asdfghjkl:"', "zxcvbnm<>?"],
]);

// 所有「相鄰兩列以上」的列組合：第 1–2 列、第 1–3 列……第 3–4 列
const rowBands = (rows) =>
  rows.flatMap((_, first) =>
    rows.slice(first + 1).map((__, i) => rows.slice(first, first + 2 + i))
  );

// 把一組列逐直行串起來：由上往下（1qaz2wsx、1q2w3e）與由下往上（zaq1xsw2、q1w2e3）各一份
const columnWalks = (band) => {
  const width = Math.max(...band.map((row) => row.length));
  const columns = Array.from({ length: width }, (_, i) =>
    band.map((row) => row[i] || "").join("")
  );
  const upward = columns.map((column) => Array.from(column).reverse().join(""));
  return [columns.join(""), upward.join("")];
};

// 視為連續的字元表，相鄰（可繞回）就算連續；鍵盤表把各列接起來，涵蓋 qwertyuiopasdf 這類跨列輸入，
// 另外加上按住 Shift 的同一張表（!@#$%^）與直行走法（qazwsx、1q2w3e）
const SEQUENCE_ALPHABETS = Object.freeze(
  [
    "0123456789",
    "abcdefghijklmnopqrstuvwxyz",
    ...KEYBOARD_LAYOUTS.flatMap((rows) => [
      rows.join(""),
      ...rowBands(rows).flatMap(columnWalks),
    ]),
  ].map((alphabet) => {
    // 每個字元在表中只出現一次，事先建好「字元 → 位置」對照，比對時不必逐一搜尋
    const chars = Array.from(alphabet);
    return Object.freeze({
      size: chars.length,
      positions: new Map(chars.map((char, i) => [char, i])),
    });
  })
);

// 常見外洩密碼排行前段的字根（已轉小寫），加上本擴充功能自己的名稱
const COMMON_PASSWORD_PARTS = new Set([
  "password",
  "passw0rd",
  "p@ssword",
  "p@ssw0rd",
  "iloveyou",
  "qwerty",
  "admin",
  "welcome",
  "letmein",
  "monkey",
  "dragon",
  "football",
  "baseball",
  "sunshine",
  "princess",
  "superman",
  "master",
  "shadow",
  "secret",
  "trustno1",
  "qazwsx",
  "qweasdzxc",
  "zaq12wsx",
  "1qaz2wsx",
  "1qaz2wsx3edc",
  "1q2w3e4r",
  "1q2w3e4r5t",
  "1q2w3e4r5t6y",
  "woaini",
  "5201314",
  "cocogo",
  "kisstranslator",
]);

const isSingleRun = (chars) => chars.every((char) => char === chars[0]);

// 整串是否為較短片段的重複（片段長度須能整除總長）
const isRepeatedUnit = (chars) => {
  for (let unit = 1; unit <= chars.length / 2; unit += 1) {
    if (
      chars.length % unit === 0 &&
      chars.every((char, i) => char === chars[i % unit])
    ) {
      return true;
    }
  }
  return false;
};

// 每一步都往同一方向走一格（Unicode 碼位 ±1），涵蓋各種文字的連續字元
const isCodePointRun = (chars, step) =>
  chars.every(
    (char, i) =>
      i === 0 || char.codePointAt(0) - chars[i - 1].codePointAt(0) === step
  );

// 在字元表裡每一步都往同一方向走一格（可繞回表頭或表尾）；遇到第一個不符的字元就停
const isAlphabetRun = (chars, { size, positions }, step) => {
  const start = positions.get(chars[0]);
  if (start === undefined) return false;
  return chars.every(
    (char, i) =>
      positions.get(char) === (((start + step * i) % size) + size) % size
  );
};

const isSequence = (chars) =>
  [1, -1].some(
    (step) =>
      isCodePointRun(chars, step) ||
      SEQUENCE_ALPHABETS.some((alphabet) =>
        isAlphabetRun(chars, alphabet, step)
      )
  );

// 4 位數以內的數字（年份、生日、PIN）常被接在字根後面湊長度
const isShortNumber = (chars) => /^[0-9]{1,4}$/.test(chars.join(""));

const isWeakWhole = (chars) =>
  isSingleRun(chars) || isRepeatedUnit(chars) || isSequence(chars);

const isWeakSegment = (chars) =>
  chars.length > 0 &&
  (isWeakWhole(chars) ||
    isShortNumber(chars) ||
    COMMON_PASSWORD_PARTS.has(chars.join("")));

/**
 * 最少要切成幾段弱片段才能拼出整串；超過 limit 就提早放棄並回傳 Infinity。
 * @param {string[]} chars
 * @param {number} limit
 * @returns {number}
 */
const minWeakSegments = (chars, limit) => {
  // best[i]：前 i 個字元最少由幾段弱片段組成
  const best = [0, ...Array(chars.length).fill(Infinity)];
  for (let end = 1; end <= chars.length; end += 1) {
    for (let start = 0; start < end; start += 1) {
      if (best[start] < limit && isWeakSegment(chars.slice(start, end))) {
        best[end] = Math.min(best[end], best[start] + 1);
      }
    }
  }
  return best[chars.length];
};

/**
 * 分享密碼是否明顯太弱（重複、連續、常見密碼或它們的簡單組合）。
 * @param {string} normalized 已經 NFKC 正規化的分享密碼
 * @returns {boolean}
 */
export const isObviouslyWeakPassphrase = (normalized) => {
  const chars = Array.from(normalized.toLowerCase().replace(/\s+/g, ""));
  if (chars.length === 0) return true;
  if (isWeakWhole(chars)) return true;
  if (chars.length > MAX_SEGMENTED_CHECK_LENGTH) return false;
  return minWeakSegments(chars, MAX_WEAK_SEGMENTS) <= MAX_WEAK_SEGMENTS;
};
