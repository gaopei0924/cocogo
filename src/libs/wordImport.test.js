import { isFavWord, parseWordsImport, WORDS_CSV_HEADER } from "./wordImport";

// 設定頁「收藏詞彙」→「匯出（CSV）」產生的檔案長這樣（views/Options/FavWords.js handleExportCsv）：
// BOM、標題列、空白列、欄位名稱列，之後每個欄位都用雙引號包住
const COCOGO_CSV =
  "\uFEFF" +
  [
    `"生詞本匯出檔",,,,,,,`,
    `,,,,,,,,`,
    WORDS_CSV_HEADER,
    `"apple","[ˈæpəl]","n. 蘋果, 蘋果樹","","","","",""`,
    `"banana","","","","","","",""`,
  ].join("\n");

describe("parseWordsImport", () => {
  test("Cocogo 自己匯出的 CSV 匯得回來：拿到真正的單字，標題列和欄位名稱列不算", () => {
    expect(parseWordsImport(COCOGO_CSV)).toEqual({
      words: ["apple", "banana"],
      total: 2,
    });
  });

  test("原本的解析會把欄位名稱「Word」當成單字收進來，現在不會", () => {
    expect(parseWordsImport(COCOGO_CSV).words).not.toContain("Word");
  });

  test("CSV 欄位裡有換行、逗號與跳脫的雙引號，也不會被當成另一個單字", () => {
    const csv = [
      WORDS_CSV_HEADER,
      `"run","","v. 跑
n. 跑步, 奔跑","He said ""run"".","","","",""`,
      `"walk","","","","","","",""`,
    ].join("\r\n");
    expect(parseWordsImport(csv)).toEqual({
      words: ["run", "walk"],
      total: 2,
    });
  });

  test("YouTube 字幕清單匯出的 CSV（上面有兩列標題）也認得", () => {
    const csv =
      "\uFEFF" +
      [
        `"Some video title",,,,,,,`,
        `"https://www.youtube.com/watch?v=abc",,,,,,,`,
        `,,,,,,,,`,
        WORDS_CSV_HEADER,
        `"cherry","","","","","","","https://www.youtube.com/watch?v=abc&t=3s"`,
      ].join("\n");
    expect(parseWordsImport(csv)).toEqual({ words: ["cherry"], total: 1 });
  });

  test("txt 每一行一個字；Windows 的換行也可以，空白列不算", () => {
    expect(parseWordsImport("apple\r\nbanana\r\n\r\n  cherry  \r\n")).toEqual({
      words: ["apple", "banana", "cherry"],
      total: 3,
    });
  });

  test("不是單字的行算進總數但不匯入；重複的字只收一次；單一個中文字可以匯入", () => {
    expect(
      parseWordsImport("apple\nhello world\n你好\n學\napple\nwell-known")
    ).toEqual({
      words: ["apple", "學", "well-known"],
      total: 6,
    });
  });

  test("沒有完整欄位名稱列時，真的收藏了「Word」這個字也匯得進來", () => {
    expect(parseWordsImport("Word\nword\n")).toEqual({
      words: ["Word", "word"],
      total: 2,
    });
    expect(parseWordsImport("Word,Phonetic\nhello\n").words).toEqual([
      "Word",
      "hello",
    ]);
  });

  test("一般的 CSV（例如 Excel 存的）取第一欄，雙引號包住的也可以", () => {
    expect(
      parseWordsImport(`"apple",蘋果\nbanana,香蕉\n"say ""hi""",x`)
    ).toEqual({
      words: ["apple", "banana"],
      total: 3,
    });
  });

  test("空檔案、只有空白或只有 BOM：一個項目都沒有", () => {
    expect(parseWordsImport("")).toEqual({ words: [], total: 0 });
    expect(parseWordsImport(" \n\r\n ")).toEqual({ words: [], total: 0 });
    expect(parseWordsImport("\uFEFF")).toEqual({ words: [], total: 0 });
    expect(parseWordsImport(undefined)).toEqual({ words: [], total: 0 });
  });
});

describe("isFavWord", () => {
  test.each([
    ["apple", true],
    ["well-known", true],
    ["學", true],
    ["你好", false],
    ["hello world", false],
    ['"apple"', false],
    ["", false],
  ])("%p → %p", (word, expected) => {
    expect(isFavWord(word)).toBe(expected);
  });
});
