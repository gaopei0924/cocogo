/**
 * @file wordImport.js
 * @description 設定頁「收藏詞彙」的匯入：讀 txt（每一行一個單字）或 CSV（第一欄是單字）。
 *
 * 原本只取每一行第一個逗號前的文字，Cocogo 自己匯出的 CSV 每個欄位都用雙引號包住，
 * 前面還有標題列與欄位名稱列，匯回來時真正的單字一個都進不來，反而多了一個叫「Word」的字。
 */
import { isSingleChineseChar, isValidWord } from "./utils";

/**
 * 生詞本 CSV 的欄位名稱列：設定頁「收藏詞彙」與 YouTube 字幕清單匯出的 CSV 都用這一列。
 * 匯入時看到一模一樣的一整列，才把它和上面的標題列當成表頭跳過；
 * 只比對第一欄的「Word」不夠，使用者真的收藏了「Word」這個字時會匯不進來。
 */
export const WORDS_CSV_HEADER =
  "Word,Phonetic,Definition,Example1,Translation1,Example2,Translation2,Video Link";

/**
 * 把 CSV 文字拆成一列一列的欄位：雙引號包住的欄位可以含逗號與換行，"" 代表一個雙引號。
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') {
        field += ch;
      } else if (text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        quoted = false;
      }
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * 可以收進生詞本的字：英文單字（可含連字號），或單一個中文字（設定頁會向漢典查）。
 * @param {string} word
 * @returns {boolean}
 */
export const isFavWord = (word) =>
  isValidWord(word) || isSingleChineseChar(word);

/**
 * 解析匯入的收藏詞彙檔。
 * - 去掉開頭的 BOM（匯出的 CSV 為了讓 Excel 認得中文會加上）；Windows 的換行（\r\n）也認得。
 * - 檔案裡有生詞本 CSV 的欄位名稱列時，照 CSV 的規則讀（欄位可能含逗號或換行），
 *   欄位名稱列與它上面的標題列都不算；其他檔案每一行取第一個欄位。
 * - 空白列、第一欄是空的列（例如匯出檔的空白分隔列）不算一個項目。
 * @param {string} text 檔案內容
 * @returns {{words: string[], total: number}}
 *   words：不重複、可以收藏的字（照檔案裡的順序）；total：檔案裡有幾個項目，用來算略過了幾個
 */
export function parseWordsImport(text) {
  const content = String(text ?? "").replace(/^\uFEFF/, "");
  const lines = content.split(/\r\n|\r|\n/);
  const headerAt = lines.findIndex((line) => line.trim() === WORDS_CSV_HEADER);

  const items =
    headerAt >= 0
      ? parseCsvRows(lines.slice(headerAt + 1).join("\n")).map(
          (row) => row[0] ?? ""
        )
      : lines.map((line) => parseCsvRows(line.trim())[0]?.[0] ?? "");

  const entries = items.map((item) => item.trim()).filter(Boolean);
  const words = [...new Set(entries.filter(isFavWord))];
  return { words, total: entries.length };
}
