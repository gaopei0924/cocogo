/**
 * @file glossaryFilter.js
 * @description 整頁翻譯送出請求前，只留下這一批原文用得到的術語。
 *
 * 以前每個請求都帶整份術語表（規則的加上服務設定的）：一本書三十個人名，每一批都要付這三十條的
 * 輸入費用，就算這一頁只出現其中兩個。這裡只挑「原文裡看得到」的條目送出去。
 * 寧可多帶、不要漏帶：漏帶一條，那個名字就會被翻成別的寫法；多帶一條只是多幾個字。
 * 所以比對放得很寬（見 pickRelevantTerms）。
 *
 * 只影響送出的請求內容，不影響譯文快取簽章（apis/index.js 仍然用整份術語表計算）：
 * 術語表沒改，讀過的頁面就不會重新翻譯。
 * 字幕的 AI 斷句不經過這裡：那邊的術語寫在系統提示詞裡，每一段都不一樣的話，
 * 服務商的前綴快取就用不上了，反而更貴。
 */

// 原文是序列化過的 HTML，行內標籤以 <i1>…</i1>、<a i=1> 這類佔位標籤表示
const TAG_RE = /<\/?[a-zA-Z][^<>]*>/g;
// 軟連字號、零寬字元：排版用的，肉眼看不到，會把一個詞切開
// 用跳脫序列寫：這些字元在編輯器裡看不到，直接打進來的話沒辦法檢查，工具也可能悄悄把它們清掉
const INVISIBLE_RE = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g;
// 重音之類的組合符號（NFKD 拆開之後的部分）
const COMBINING_MARK_RE = /[\u0300-\u036F]/g;
const ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};
const ENTITY_RE = /&(?:amp|lt|gt|quot|apos|nbsp|#39);/g;
// 詞條裡的「單字」：連續的字母或數字
const WORD_RE = /[\p{L}\p{N}]+/gu;
// 單字至少要這麼長才單獨拿來比對：太短的（a、of、Mr）幾乎每一段都有，等於沒篩
const MIN_WORD_LENGTH = 3;
// 字尾變化（複數、所有格、格變化）：單字比這個長時，也拿「去掉最後兩個字母的開頭」來比，
// 開頭最少留這麼多個字母。術語寫 Muggles、內文是 Muggle，或寫 Weasleys、內文是 Weasley 都要帶
const MIN_STEM_LENGTH = 4;
// 英文複數的字尾與去掉之後補回的字：Orcs → Orc、boxes → box、fairies → fairy
const PLURAL_ENDINGS = [
  ["ies", "y"],
  ["es", ""],
  ["s", ""],
];
// f／fe 結尾的字複數變成 ves：Wolves ↔ wolf、Elves ↔ elf、knives ↔ knife。
// 兩個方向都要認（術語寫複數、內文是單數，或反過來），上面的規則兩邊都比不到
const VES_SINGULAR_ENDINGS = ["f", "fe"];

/**
 * 比對前的正規化：全形半形、重音、彎引號、大小寫、多餘空白的差異都不算。
 * 原文與詞條用同一套規則處理。
 */
const normalize = (text) =>
  String(text ?? "")
    .normalize("NFKD")
    .replace(COMBINING_MARK_RE, "")
    .replace(INVISIBLE_RE, "")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();

// 原文多兩步：拿掉標籤（「<i1>Her</i1>mione」要認得出 Hermione）、還原常見的 HTML 實體
const normalizeSource = (text) =>
  normalize(
    String(text ?? "")
      .replace(TAG_RE, "")
      .replace(ENTITY_RE, (entity) => ENTITIES[entity])
  );

// 縮寫的句點可有可無：「U.S.」與「US」算同一個詞
const dropDots = (text) => text.replace(/\./g, "");

/**
 * 詞條裡的一個單字有沒有出現在原文裡，字尾不一樣也算：
 * 原文比詞條長（Granger → Granger's）本來就比得到；這裡補上原文比詞條短的情況
 * （Muggles → Muggle、Weasleys → Weasley、Dementors → Dementor、Orcs → Orc、fairies → fairy）。
 * 以前每個請求都帶整份術語表，術語寫成複數也有作用；漏帶的話名字會被翻成別的寫法，
 * 而且會留在快取裡，所以這裡寧可比對得寬一點。
 */
const wordOccurs = (word, source) => {
  if (word.length < MIN_WORD_LENGTH) {
    return false;
  }
  if (source.includes(word)) {
    return true;
  }
  if (
    word.length > MIN_STEM_LENGTH &&
    source.includes(word.slice(0, Math.max(MIN_STEM_LENGTH, word.length - 2)))
  ) {
    return true;
  }
  // 去掉複數字尾後至少要剩三個字母（Orcs → Orc），再短就跟沒篩一樣
  if (
    PLURAL_ENDINGS.some(([ending, replacement]) => {
      const base = word.slice(0, -ending.length);
      return (
        word.endsWith(ending) &&
        base.length + replacement.length >= MIN_WORD_LENGTH &&
        source.includes(base + replacement)
      );
    })
  ) {
    return true;
  }
  // 不規則的 ves 複數：漏帶的名字會被翻成別的寫法，而且留在快取裡（保留時間可以長到 90 天）
  if (word.endsWith("ves")) {
    const base = word.slice(0, -3);
    return VES_SINGULAR_ENDINGS.some(
      (ending) =>
        base.length + ending.length >= MIN_WORD_LENGTH &&
        source.includes(base + ending)
    );
  }
  const ending = VES_SINGULAR_ENDINGS.find((item) => word.endsWith(item));
  return (
    Boolean(ending) && source.includes(`${word.slice(0, -ending.length)}ves`)
  );
};

/**
 * 這一條術語跟這批原文有沒有關係：
 * - 整個詞條出現在原文裡（不分大小寫，縮寫的句點有沒有都算）；沒有空格的詞條（中日文）就是這樣比；
 * - 或詞條裡任何一個三個字母以上的單字出現在原文裡——術語寫「Hermione Granger」，
 *   這一段只說「Hermione」或「Granger's」也算；單字的字尾不一樣也算（見 wordOccurs）。
 */
const isRelevant = (term, source, sourceNoDots) => {
  const key = normalize(term);
  if (!key) {
    return false;
  }
  if (source.includes(key)) {
    return true;
  }
  const keyNoDots = dropDots(key).trim();
  if (keyNoDots && sourceNoDots.includes(keyNoDots)) {
    return true;
  }
  const words = key.match(WORD_RE) || [];
  return words.some((word) => wordOccurs(word, source));
};

/**
 * 從術語表挑出這批原文用得到的條目。
 * @param {Record<string, string>} glossary 合併後的術語表（原文 → 譯文）
 * @param {string[]} texts 這個請求要翻譯的原文
 * @returns {Record<string, string>} 只含相關條目的新物件；順序不變，沒有相關條目時是空物件
 */
export const pickRelevantTerms = (glossary, texts) => {
  if (!glossary || typeof glossary !== "object") {
    return {};
  }
  const entries = Object.entries(glossary);
  if (entries.length === 0) {
    return glossary;
  }

  const source = normalizeSource((texts || []).join("\n"));
  const sourceNoDots = dropDots(source);
  return Object.fromEntries(
    entries.filter(([term]) => isRelevant(term, source, sourceNoDots))
  );
};
