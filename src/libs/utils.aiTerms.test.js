/**
 * AI 術語表的解析（parseAITerms）。
 *
 * 規則的術語表解析後會寫進譯文快取簽章與批次佇列鍵（apis/index.js 的 serializeGlossary）：
 * 已經寫對的術語表只要解析結果變了一個字，那條規則底下讀過的頁面就全部重新翻譯、重新計費。
 * 所以「對照表」這一組測試是在改解析方式之前，先照 2.2.2 的實際輸出寫下來的；
 * 支援全形標點之後，這些輸入的結果必須一模一樣。
 */
import { parseAITerms, summarizeAITerms } from "./utils";

// 跟 apis/index.js 的 serializeGlossary 相同的序列化方式：簽章實際吃到的字串
const signed = (glossary) => {
  const entries = Object.entries(glossary).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  return entries.length ? JSON.stringify(entries) : "";
};

describe("parseAITerms golden outputs (2.2.2)", () => {
  const GOLDEN = [
    ["one entry", "Hermione,妙麗", { Hermione: "妙麗" }],
    [
      "entries separated by a semicolon",
      "Hermione,妙麗;Ron,榮恩",
      { Hermione: "妙麗", Ron: "榮恩" },
    ],
    [
      "entries separated by new lines",
      "Hermione,妙麗\nRon,榮恩\nHogwarts,霍格華茲",
      { Hermione: "妙麗", Ron: "榮恩", Hogwarts: "霍格華茲" },
    ],
    [
      "spaces, blank lines and a trailing separator",
      "  Hermione Granger , 妙麗·格蘭傑 \n\n Ron,榮恩 ;\n",
      { "Hermione Granger": "妙麗·格蘭傑", Ron: "榮恩" },
    ],
    ["Windows line endings", "a,1\r\nb,2\r\n", { a: "1", b: "2" }],
    ["a term without a translation", "Hogwarts", { Hogwarts: "" }],
    ["a trailing comma", "Hogwarts,", { Hogwarts: "" }],
    ["an entry without a term is dropped", ",妙麗\nRon,榮恩", { Ron: "榮恩" }],
    // 第三段以後一直都是被丟掉的
    ["extra comma parts are dropped", "a,b,c", { a: "b" }],
    ["the last duplicate wins", "a,1\na,2", { a: "2" }],
    // 半形逗號的條目裡有全形逗號：全形逗號是內容的一部分
    [
      "a full-width comma inside the term",
      "東京，大阪,Tokyo and Osaka",
      { "東京，大阪": "Tokyo and Osaka" },
    ],
    [
      "a full-width comma inside the translation",
      "Tokyo,東京，日本",
      { Tokyo: "東京，日本" },
    ],
    [
      "other punctuation is part of the text",
      "Mr. Smith: Jr.,史密斯先生（二世）\nU.S.=美國",
      { "Mr. Smith: Jr.": "史密斯先生（二世）", "U.S.=美國": "" },
    ],
    [
      "terms with inline spaces and digits",
      "GPT 4,GPT 4\n2024 Q1,2024 年第一季",
      { "GPT 4": "GPT 4", "2024 Q1": "2024 年第一季" },
    ],
  ];

  test.each(GOLDEN)("%s", (_, input, expected) => {
    expect(parseAITerms(input)).toEqual(expected);
  });

  // 2.2.2 對這些輸入算出來的簽章字串，逐字比對
  test.each([
    ["Hermione,妙麗;Ron,榮恩", '[["Hermione","妙麗"],["Ron","榮恩"]]'],
    ["b,2\na,1", '[["a","1"],["b","2"]]'],
    ["Hogwarts", '[["Hogwarts",""]]'],
    ["東京，大阪,Tokyo", '[["東京，大阪","Tokyo"]]'],
    ["a,b,c", '[["a","b"]]'],
    ["", ""],
  ])("cache signature text for %j is unchanged", (input, expected) => {
    expect(signed(parseAITerms(input))).toBe(expected);
  });

  test.each([[""], ["   \n  "], [null], [undefined], [123], [{}], [[]]])(
    "%j gives an empty glossary",
    (input) => {
      expect(parseAITerms(input)).toEqual({});
    }
  );
});

describe("parseAITerms with full-width punctuation", () => {
  // 中文輸入法直接打出來的寫法：以前整條被當成「不翻譯的術語」，等於沒作用
  test("a full-width comma separates the term and its translation", () => {
    expect(parseAITerms("Hermione，妙麗")).toEqual({ Hermione: "妙麗" });
    expect(parseAITerms(" Hermione Granger ， 妙麗·格蘭傑 ")).toEqual({
      "Hermione Granger": "妙麗·格蘭傑",
    });
  });

  test("a full-width semicolon separates entries", () => {
    expect(parseAITerms("Hermione，妙麗；Ron，榮恩")).toEqual({
      Hermione: "妙麗",
      Ron: "榮恩",
    });
    expect(parseAITerms("Hermione,妙麗；Ron,榮恩")).toEqual({
      Hermione: "妙麗",
      Ron: "榮恩",
    });
  });

  test("half-width and full-width styles can be mixed", () => {
    expect(
      parseAITerms(
        "Hermione，妙麗；Ron,榮恩\nHogwarts，\nDumbledore;Snape，石內卜"
      )
    ).toEqual({
      Hermione: "妙麗",
      Ron: "榮恩",
      Hogwarts: "",
      Dumbledore: "",
      Snape: "石內卜",
    });
  });

  // 只有全形逗號的條目以第一個為界，後面的全形逗號屬於譯文
  test("only the first full-width comma splits", () => {
    expect(parseAITerms("Tokyo，東京，日本")).toEqual({ Tokyo: "東京，日本" });
  });

  test("an entry without a term is dropped", () => {
    expect(parseAITerms("，妙麗\nRon，榮恩")).toEqual({ Ron: "榮恩" });
  });

  // 會讓規則的快取重新計算一次的兩種情況（寫進更新說明）：解析結果跟 2.2.2 不同
  test("documented changes from 2.2.2", () => {
    // 2.2.2：{ "Hermione，妙麗": "" }
    expect(signed(parseAITerms("Hermione，妙麗"))).toBe(
      '[["Hermione","妙麗"]]'
    );
    // 2.2.2：{ Hermione: "妙麗；Ron" }
    expect(signed(parseAITerms("Hermione,妙麗；Ron,榮恩"))).toBe(
      '[["Hermione","妙麗"],["Ron","榮恩"]]'
    );
  });
});

describe("summarizeAITerms", () => {
  test("counts the recognised terms and lists the ones without a translation", () => {
    expect(
      summarizeAITerms("Hermione，妙麗；Ron,榮恩\nHogwarts\nMuggle: 麻瓜")
    ).toEqual({
      count: 4,
      untranslated: ["Hogwarts", "Muggle: 麻瓜"],
    });
  });

  test("duplicates count once", () => {
    expect(summarizeAITerms("a,1\na,2\nb")).toEqual({
      count: 2,
      untranslated: ["b"],
    });
  });

  test.each([[""], ["  \n "], [null], [undefined]])(
    "%j has nothing to report",
    (input) => {
      expect(summarizeAITerms(input)).toEqual({ count: 0, untranslated: [] });
    }
  );
});
