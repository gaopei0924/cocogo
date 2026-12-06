/**
 * 術語表的相關性篩選：只把這批原文用得到的術語帶進請求。
 * 寧可多帶、不要漏帶：漏帶的名字會被翻成別的寫法，多帶只是多幾個字。
 */
import { pickRelevantTerms } from "./glossaryFilter";

const GLOSSARY = {
  "Hermione Granger": "妙麗·格蘭傑",
  Ron: "榮恩",
  Hogwarts: "霍格華茲",
  "Diagon Alley": "斜角巷",
  Dumbledore: "鄧不利多",
};

const pick = (texts, glossary = GLOSSARY) =>
  Object.keys(pickRelevantTerms(glossary, texts));

describe("pickRelevantTerms", () => {
  test("keeps only the terms that occur in the texts", () => {
    expect(
      pickRelevantTerms(GLOSSARY, [
        "Ron went back to Hogwarts.",
        "It was raining.",
      ])
    ).toEqual({ Ron: "榮恩", Hogwarts: "霍格華茲" });
  });

  test("returns an empty glossary when nothing matches", () => {
    expect(pickRelevantTerms(GLOSSARY, ["It was raining."])).toEqual({});
  });

  test("looks at every text of the request", () => {
    expect(pick(["It was raining.", "Dumbledore smiled."])).toEqual([
      "Dumbledore",
    ]);
  });

  test("keeps the original order and values", () => {
    const picked = pickRelevantTerms(GLOSSARY, [
      "Dumbledore, Ron and Hermione Granger.",
    ]);

    expect(Object.entries(picked)).toEqual([
      ["Hermione Granger", "妙麗·格蘭傑"],
      ["Ron", "榮恩"],
      ["Dumbledore", "鄧不利多"],
    ]);
  });

  test("is case-insensitive", () => {
    expect(pick(["HOGWARTS! said ron."])).toEqual(["Ron", "Hogwarts"]);
  });

  // 術語寫全名，這一段只提到名或姓：照樣要帶
  test("a multi-word term matches when one of its words occurs", () => {
    expect(pick(["Hermione raised her hand."])).toEqual(["Hermione Granger"]);
    expect(pick(["Miss Granger's essay"])).toEqual(["Hermione Granger"]);
    expect(pick(["They met in the alley."])).toEqual(["Diagon Alley"]);
  });

  // 術語寫複數、內文是單數（小說的術語表常這樣寫）：以前整份都帶所以有作用，篩選後也要帶
  test("a term matches when the text uses a shorter form of its word", () => {
    const glossary = {
      Muggles: "麻瓜",
      Weasleys: "衛斯理一家",
      Dementors: "催狂魔",
      Fairies: "仙子",
      "Death Eaters": "食死人",
    };

    expect(pick(["A Muggle walked in."], glossary)).toEqual(["Muggles"]);
    expect(pick(["Mr Weasley smiled."], glossary)).toEqual(["Weasleys"]);
    expect(pick(["The Dementor turned."], glossary)).toEqual(["Dementors"]);
    expect(pick(["A fairy appeared."], glossary)).toEqual(["Fairies"]);
    expect(pick(["One Death Eater ran."], glossary)).toEqual(["Death Eaters"]);
    expect(pick(["It was raining again."], glossary)).toEqual([]);
  });

  // 短的複數（Orcs、boxes）只去掉複數字尾；不是複數的短字還是要整個字出現
  test("short plurals lose only their ending, other short words match whole", () => {
    const glossary = {
      Orcs: "半獸人",
      Boxes: "盒子",
      Lily: "莉莉",
      Mrs: "太太",
    };

    expect(pick(["An Orc in a box."], glossary)).toEqual(["Orcs", "Boxes"]);
    expect(pick(["A lilac bush for Mr Jones."], glossary)).toEqual([]);
    expect(pick(["Lily met Mrs Jones."], glossary)).toEqual(["Lily", "Mrs"]);
  });

  // 不規則的 ves 複數（wolf／wolves、elf／elves、knife／knives）：術語寫哪一種、內文是另一種都要帶
  test("f/fe plurals ending in -ves match in both directions", () => {
    expect(pick(["A wolf howled."], { Wolves: "狼族" })).toEqual(["Wolves"]);
    expect(pick(["The wolves howled."], { Wolf: "狼族" })).toEqual(["Wolf"]);
    expect(pick(["The elves came."], { Elf: "精靈" })).toEqual(["Elf"]);
    expect(pick(["An elf came."], { Elves: "精靈" })).toEqual(["Elves"]);
    expect(pick(["Two knives."], { Knife: "刀" })).toEqual(["Knife"]);
    expect(pick(["A knife."], { Knives: "刀" })).toEqual(["Knives"]);
    // 其他字照舊不帶
    expect(pick(["The wolfram mine."], { Elves: "精靈" })).toEqual([]);
    expect(pick(["It was raining."], { Wolf: "狼族", Elves: "精靈" })).toEqual(
      []
    );
  });

  // 縮寫的句點可有可無
  test("dots in abbreviations are optional on both sides", () => {
    expect(pick(["The US economy"], { "U.S.": "美國" })).toEqual(["U.S."]);
    expect(pick(["The U.S. economy"], { US: "美國" })).toEqual(["US"]);
    expect(pick(["The U.S. economy"], { "U.S.": "美國" })).toEqual(["U.S."]);
    expect(pick(["The UK economy"], { "U.S.": "美國" })).toEqual([]);
    // 只有句點的詞條：去掉句點後是空的，不能因此每一段都算
    expect(pick(["Anything at all."], { "...": "…" })).toEqual([]);
    expect(pick(["Wait..."], { "...": "…" })).toEqual(["..."]);
  });

  // 太短的單字（of、Mr、St）幾乎每段都有，不單獨拿來比對；整個詞條出現時還是算
  test("words shorter than three letters do not match on their own", () => {
    const glossary = { "Mr Ed": "艾德先生", "Order of Merlin": "梅林勳章" };

    expect(pick(["Mr Jones is of age."], glossary)).toEqual([]);
    expect(pick(["Here comes Mr Ed."], glossary)).toEqual(["Mr Ed"]);
    expect(pick(["An order was given."], glossary)).toEqual([
      "Order of Merlin",
    ]);
  });

  test("short single-word terms still match as a whole", () => {
    expect(pick(["Go to AI lab"], { AI: "人工智慧", UK: "英國" })).toEqual([
      "AI",
    ]);
  });

  // 原文是序列化過的 HTML：佔位標籤可能把一個詞或一個名字切開
  test("ignores placeholder tags in the source text", () => {
    expect(pick(["<i1>Her</i1>mione smiled at <b2>Dumble</b2>dore."])).toEqual([
      "Hermione Granger",
      "Dumbledore",
    ]);
    expect(
      pick(['Welcome to <a i=1 href="x">Diagon</a> <i2>Alley</i2>!'])
    ).toEqual(["Diagon Alley"]);
    // 標籤名稱本身不算原文
    expect(pick(["<ron>hello</ron>"])).toEqual([]);
  });

  test("ignores soft hyphens, zero-width characters and extra white space", () => {
    expect(pick(["Hog­warts and Dumble​dore"])).toEqual([
      "Hogwarts",
      "Dumbledore",
    ]);
    expect(pick(["Diagon  \n Alley"], { "Diagon Alley": "斜角巷" })).toEqual([
      "Diagon Alley",
    ]);
  });

  test("ignores accents, curly quotes and full-width forms", () => {
    const glossary = {
      Beyoncé: "碧昂絲",
      "Rock 'n' Roll": "搖滾",
      "O'Brien": "歐布萊恩",
      ABC: "ＡＢＣ",
    };

    expect(pick(["Beyonce sang."], glossary)).toEqual(["Beyoncé"]);
    expect(pick(["Mr O’Brien"], glossary)).toEqual(["O'Brien"]);
    expect(pick(["ＡＢＣ news"], glossary)).toEqual(["ABC"]);
    expect(pick(["Café"], { Cafe: "咖啡館" })).toEqual(["Cafe"]);
  });

  test("decodes common HTML entities in the source text", () => {
    expect(pick(["AT&amp;T said"], { "AT&T": "美國電話電報公司" })).toEqual([
      "AT&T",
    ]);
  });

  // 中日文沒有空格：整個詞條以子字串比對
  test("terms without spaces match as substrings", () => {
    const glossary = { 東京: "Tokyo", ハリー: "Harry", 霍格華茲: "Hogwarts" };

    expect(pick(["昨日、東京に行きました。ハリーも。"], glossary)).toEqual([
      "東京",
      "ハリー",
    ]);
    expect(pick(["大阪に行きました。"], glossary)).toEqual([]);
  });

  test("terms that keep the original (no translation) are filtered the same way", () => {
    const glossary = { Hogwarts: "", Quidditch: "" };

    expect(pickRelevantTerms(glossary, ["Quidditch practice"])).toEqual({
      Quidditch: "",
    });
  });

  test("handles empty and missing input", () => {
    expect(pickRelevantTerms({}, ["Ron"])).toEqual({});
    expect(pickRelevantTerms(undefined, ["Ron"])).toEqual({});
    expect(pickRelevantTerms(null, ["Ron"])).toEqual({});
    expect(pickRelevantTerms(GLOSSARY, [])).toEqual({});
    expect(pickRelevantTerms(GLOSSARY, undefined)).toEqual({});
    expect(pickRelevantTerms({ "  ": "x" }, ["anything"])).toEqual({});
  });

  test("does not modify the glossary it was given", () => {
    const glossary = { ...GLOSSARY };

    pickRelevantTerms(glossary, ["Ron"]);

    expect(glossary).toEqual(GLOSSARY);
  });
});
