import {
  DEFAULT_API_LIST,
  OPT_ADDABLE_TRANS_TYPES,
  UI_LANGS,
  newI18n,
} from "../../config";
import {
  MAX_SEARCH_RESULTS,
  createSettingsSearch,
  foldText,
  matchRange,
} from "./searchSettings";
import { settingPath } from "./settingsIndex";

// 頁名與圖示取自側欄（Navigator.js），它用的 hook 會載入只能在擴充功能裡跑的程式
jest.mock("../../hooks/I18n", () => ({ useI18n: () => (key) => key }));

const searchIn = (uiLang, options) =>
  createSettingsSearch({ i18n: newI18n(uiLang), isExt: true, ...options });

const ids = (query, search = searchIn("zh_TW")) =>
  search(query).map(({ id }) => id);

describe("一定要找得到的詞（繁中介面）", () => {
  // [打的字, 應該出現的項目, 至少排在第幾名以內]
  test.each([
    ["字典", "/tranbox:aiDictApiSlug", 1],
    ["AI 字典", "/tranbox:aiDictApiSlug", 1],
    ["查單字", "/tranbox:aiDictApiSlug", 1],
    ["字級", "/tranbox:textSize", 1],
    ["字體大小", "/tranbox:textSize", 1],
    ["快速鍵", "/:shortcuts", 1],
    ["金鑰", "/apis:key", 1],
    ["OpenAI", "/apis", 1],
    ["隱藏原文", "/rules:transOnly", 1],
    ["只顯示中文", "/rules:transOnly", 1],
    ["黑名單", "/:blacklist", 1],
    ["不要翻譯", "/:blacklist", 1],
    ["深色", "*:darkMode", 1],
    ["介面語言", "/:uiLang", 1],
    ["字幕", "/subtitle", 1],
    ["快取", "/:cacheDays", 1],
    ["備份", "/:backup", 1],
    ["匯出", "/:backup", 1],
    ["收藏", "/words", 1],
    ["懸浮球", "/:isHide", 1],
    // 沒有「語音」這個設定；字典查到的單字有發音鈕，所以指到英文字典
    ["語音", "/tranbox:enDict", 1],
    ["上下文", "/subtitle:aiContextSlug", 2],
    ["斷句", "/subtitle:segSlug", 1],
    ["同步", "/sync", 1],
    ["樣式", "/styles", 1],
    ["顏色", "/rules:textStyle", 1],
    ["顏色", "/styles", 2],
  ])("打「%s」找得到 %s（前 %i 名）", (query, id, within) => {
    const found = ids(query);
    expect(found).toContain(id);
    expect(found.indexOf(id)).toBeLessThan(within);
  });

  // 隱私權政策、更新說明提到的名稱都要找得到
  test.each([
    ["彙整請求最大段落數", "/apis:batchSize"],
    ["彙整請求最大文字長度", "/apis:batchLength"],
    ["提前翻譯的距離", "/apis:rootMargin"],
    ["自訂 Header 參數", "/apis:customHeader"],
    ["最大輸出 Token", "/apis:maxTokens"],
  ])("一般不用改的「%s」打名稱也找得到 %s", (query, id) => {
    expect(ids(query)[0]).toBe(id);
  });

  test("一般不用改的排在常用的後面，打出完整名稱才往前", () => {
    const context = ids("上下文");
    expect(context.at(-1)).toBe("/apis:contextSize");
    expect(context.slice(0, 2)).toEqual([
      "/apis:useContext",
      "/subtitle:aiContextSlug",
    ]);
    expect(ids("停用")).toContain("/apis:isDisabled");
    expect(ids("停用")[0]).toBe("/:blacklist");
  });

  test.each([
    ["快捷鍵", "/:shortcuts"],
    ["緩存", "/:cacheDays"],
    ["密鑰", "/apis:key"],
    ["劃詞", "/tranbox"],
    ["只顯示譯文", "/rules:transOnly"],
    ["界面語言", "/:uiLang"],
    ["字號", "/tranbox:textSize"],
  ])("介面不用的說法「%s」也找得到 %s", (query, id) => {
    expect(ids(query)).toContain(id);
  });

  test.each([
    ["词典", "/tranbox:aiDictApiSlug"],
    ["快捷键", "/:shortcuts"],
    ["缓存", "/:cacheDays"],
    ["字体大小", "/tranbox:textSize"],
    ["dark mode", "*:darkMode"],
    ["dictionary", "/tranbox:aiDictApiSlug"],
    ["font size", "/tranbox:textSize"],
  ])("繁中介面打別的語言「%s」也找得到 %s", (query, id) => {
    expect(ids(query)).toContain(id);
  });
});

// 面板以前就叫「自動掃描」「保留富文字」「網域」；「生詞本」「Bing」是別的畫面上看得到的字
describe("以前的名稱、別的畫面上的名稱", () => {
  test.each([
    ["zh_TW", "自動掃描", "/rules:autoScan"],
    ["zh_TW", "自動掃描頁面", "/rules:autoScan"],
    ["zh_TW", "保留富文字", "/rules:hasRichText"],
    ["zh_TW", "富文字", "/rules:hasRichText"],
    ["zh_TW", "啟用富文字翻譯", "/rules:hasRichText"],
    // 全域規則的「比對網址」固定是 *，網域要填在「個人規則」
    ["zh_TW", "網域", "/rules:personalRules"],
    ["zh_TW", "比對網址", "/rules:personalRules"],
    ["zh_TW", "新增規則", "/rules:personalRules"],
    ["zh_TW", "生詞本", "/words"],
    ["zh_TW", "單字本", "/words"],
    ["zh_TW", "中英對照", "/rules:transOnly"],
    ["zh_TW", "Bing", "/tranbox:enDict"],
    ["zh_TW", "有道", "/tranbox:enDict"],
    ["zh_TW", "預設字典", "/tranbox:enDict"],
    // 點浮動按鈕是不是打開面板，在這一格選
    ["zh_TW", "面板", "/:fabClickAction"],
    ["zh", "自动扫描", "/rules:autoScan"],
    ["zh", "富文本", "/rules:hasRichText"],
    ["zh", "域名", "/rules:personalRules"],
    ["zh", "生词本", "/words"],
    ["zh", "中英对照", "/rules:transOnly"],
    ["zh", "必应", "/tranbox:enDict"],
    ["zh", "面板", "/:fabClickAction"],
    ["en", "auto scan", "/rules:autoScan"],
    ["en", "rich text", "/rules:hasRichText"],
    ["en", "domain", "/rules:personalRules"],
    ["en", "vocabulary", "/words"],
    ["en", "side by side", "/rules:transOnly"],
    ["en", "Bing", "/tranbox:enDict"],
    ["en", "panel", "/:fabClickAction"],
    ["ja", "自動スキャン", "/rules:autoScan"],
    ["ja", "リッチテキスト", "/rules:hasRichText"],
    ["ja", "ドメイン", "/rules:personalRules"],
    ["ja", "単語帳", "/words"],
    ["ja", "対訳", "/rules:transOnly"],
    ["ja", "Bing", "/tranbox:enDict"],
    ["ja", "パネル", "/:fabClickAction"],
    ["ko", "자동 스캔", "/rules:autoScan"],
    ["ko", "리치 텍스트", "/rules:hasRichText"],
    ["ko", "도메인", "/rules:personalRules"],
    ["ko", "단어장", "/words"],
    ["ko", "Bing", "/tranbox:enDict"],
    ["ko", "패널", "/:fabClickAction"],
  ])("%s 介面打「%s」，第一筆是 %s", (uiLang, query, id) => {
    expect(ids(query, searchIn(uiLang))[0]).toBe(id);
  });

  test.each([
    ["zh_TW", "雙語"],
    ["zh", "双语"],
    ["en", "bilingual"],
    ["ja", "バイリンガル"],
    ["ko", "이중 언어"],
  ])(
    "%s 介面打「%s」：網頁的隱藏原文、譯文放上面還是下面，和字幕的雙語顯示都列出來",
    (uiLang, query) => {
      expect(ids(query, searchIn(uiLang)).sort()).toEqual([
        "/rules:transOnly",
        "/rules:transOrder",
        "/subtitle:isBilingual",
      ]);
    }
  );

  test("只在面板上做得到的事不硬湊一筆", () => {
    expect(ids("記住本站設定")).toEqual([]);
    expect(ids("套用到哪個網站")).toEqual([]);
  });
});

// 中文、日文不打空白，「字幕大小」整串不在任何標籤裡：要找的是「字幕翻譯」那一頁寫著「字型大小」的欄位
describe("頁名和要找的東西連在一起打", () => {
  test.each([
    ["zh_TW", "字幕大小", "/subtitle:originTextStyle"],
    ["zh_TW", "字幕太小", "/subtitle:originTextStyle"],
    ["zh_TW", "字幕字體", "/subtitle:originTextStyle"],
    ["zh_TW", "字幕背景", "/subtitle:backgroundStyle"],
    ["zh_TW", "字幕顏色", "/subtitle:originTextStyle"],
    // 位置是在播放器上拖的，設定頁沒有這一格，帶到那一頁
    ["zh_TW", "字幕位置", "/subtitle"],
    ["zh_TW", "調整字幕大小", "/subtitle:originTextStyle"],
    ["zh_TW", "怎麼調字幕大小", "/subtitle:originTextStyle"],
    ["zh", "字幕大小", "/subtitle:originTextStyle"],
    ["zh", "字幕位置", "/subtitle"],
    ["ja", "字幕サイズ", "/subtitle:originTextStyle"],
    ["ja", "字幕の大きさ", "/subtitle:originTextStyle"],
    ["ja", "字幕の位置", "/subtitle"],
    ["ko", "자막 크기", "/subtitle:originTextStyle"],
    ["en", "subtitle size", "/subtitle:originTextStyle"],
    ["en", "subtitles", "/subtitle"],
  ])("%s 介面打「%s」，第一筆是 %s", (uiLang, query, id) => {
    expect(ids(query, searchIn(uiLang))[0]).toBe(id);
  });

  test.each([
    ["字幕陰影", ["/subtitle:backgroundStyle"]],
    ["翻譯框大小", ["/tranbox:textSize"]],
    ["翻譯框的大小", ["/tranbox:textSize"]],
    ["输入框快捷键", ["/input:triggerShortcut", "/input:triggerCount"]],
    ["翻訳ボックスの大きさ", ["/tranbox:textSize"]],
  ])("沒有同義詞的「%s」拆成兩段找，只列兩段都有的", (query, expected) => {
    expect(ids(query)).toEqual(expected);
    // 注音已經自動選好字、還沒按 Enter 時也一樣
    expect(
      searchIn("zh_TW")(query, { guess: false }).map(({ id }) => id)
    ).toEqual(expected);
  });

  test("要找的東西就在名稱裡的排前面，少用的欄位排最後", () => {
    // 「翻譯服務」的名稱裡有「服務」，「API 設定」只有同義詞裡有
    const services = ids("AI服務");
    expect(services[0]).toBe("/rules:apiSlug");
    expect(services.indexOf("/apis")).toBeGreaterThan(0);

    const styles = ids("規則樣式");
    expect(styles[0]).toBe("/rules:textStyle");
    expect(styles.slice(-3)).toEqual([
      "/rules:selectStyle",
      "/rules:parentStyle",
      "/rules:grandStyle",
    ]);
  });

  test("前面那一段可以是那一頁的說法，後面那一段要在名稱裡", () => {
    expect(ids("OpenAI模型")[0]).toBe("/apis:model");
    expect(ids("Claude金鑰")).toEqual(["/apis:key"]);
    expect(ids("翻譯框語言").slice(0, 3)).toEqual([
      "/tranbox:toLang",
      "/tranbox:toLang2",
      "/tranbox:fromLang",
    ]);
  });

  test("「設定」不算線索，這裡每一筆都是設定", () => {
    const subtitle = ids("字幕");
    expect(subtitle[0]).toBe("/subtitle");
    for (const query of ["字幕設定", "字幕的設定", "設定字幕", "字幕 設定"]) {
      expect([query, ids(query)]).toEqual([query, subtitle]);
    }
    expect(ids("subtitle settings", searchIn("en"))[0]).toBe("/subtitle");
    expect(ids("字幕大小設定")).toEqual(ids("字幕大小"));
    // 本來就是名稱的、剩下的太短的照原樣找
    expect(ids("API設定")[0]).toBe("/apis");
    expect(ids("AI設定")[0]).toBe("/apis");
  });

  test.each([
    "字幕蘋果",
    "蘋果字幕",
    "蘋果大小",
    "背景音樂",
    "電視遊戲",
    "中文輸入法",
    "大小小大",
    "設定鬧鐘",
    "字幕ㄉㄚ",
    "ㄉㄊㄋㄌ",
    "哈哈哈哈",
    "asdfqwer",
    "12345678",
    "りんごパイ",
    "가나다라",
    // 英文說法裡有 line height、word lookup，和「翻譯」湊不成一對
    "LINE翻譯",
    "Word翻譯",
  ])("亂打的、不相干的「%s」還是 0 筆", (query) => {
    expect(ids(query)).toEqual([]);
  });

  test("貼進很長的一段字也馬上找完", () => {
    expect(ids("字幕大小".repeat(10000))).toEqual(ids("字幕大小"));
  });
});

describe("要做什麼和要找的東西連在一起打", () => {
  test.each([
    ["zh_TW", "開啟浮動按鈕", "/:isHide"],
    ["zh_TW", "浮動按鈕關閉", "/:isHide"],
    ["zh_TW", "關閉選取文字翻譯", "/tranbox"],
    ["zh_TW", "停用滑鼠懸停翻譯", "/mousehover"],
    ["zh_TW", "停用輸入框翻譯", "/input"],
    ["zh_TW", "不要字幕翻譯", "/subtitle"],
    ["zh_TW", "停用字幕", "/subtitle"],
    ["zh_TW", "停用規則", "/rules"],
    ["zh_TW", "停用廣告", "/subtitle:skipAd"],
    ["zh_TW", "新增術語", "/rules:terms"],
    ["zh_TW", "新增提示詞", "/prompts"],
    ["zh_TW", "更改模型", "/apis:model"],
    ["zh_TW", "模型名稱", "/apis:model"],
    ["zh", "关闭字幕", "/subtitle"],
    ["zh", "禁用输入框翻译", "/input"],
    ["en", "disable input translation", "/input"],
    ["en", "Turn off floating button", "/:isHide"],
    ["en", "model name", "/apis:model"],
    ["ja", "字幕を無効にする", "/subtitle"],
    ["ja", "フローティングボタンをオフ", "/:isHide"],
    ["ko", "자막 끄기", "/subtitle"],
    ["ko", "모델 이름", "/apis:model"],
  ])("%s 介面打「%s」，第一筆是 %s", (uiLang, query, id) => {
    expect(ids(query, searchIn(uiLang))[0]).toBe(id);
  });

  // 「API 設定」裡有一格就叫「停用」，停的是翻譯服務
  test("「停用」後面接的東西找不到時，不列停用翻譯服務的開關", () => {
    expect(ids("停用擴充功能")).toEqual([]);
    expect(ids("拡張機能を無効にする", searchIn("ja"))).toEqual([]);
    for (const query of ["停用", "停用服務", "停用翻譯服務"]) {
      expect([query, ids(query)]).toEqual([
        query,
        expect.arrayContaining(["/apis:isDisabled"]),
      ]);
    }
  });

  test("名稱裡本來就有的動作照樣算", () => {
    expect(ids("關閉翻譯框")).toEqual(["/tranbox:hideClickAway"]);
    expect(ids("停用翻譯名單")[0]).toBe("/:blacklist");
    // address 不是 add
    expect(ids("address", searchIn("en"))).toEqual([]);
  });
});

describe("每一種介面語言", () => {
  test.each([
    ["zh", "词典", "/tranbox:aiDictApiSlug"],
    ["en", "dictionary", "/tranbox:aiDictApiSlug"],
    ["ja", "辞書", "/tranbox:aiDictApiSlug"],
    ["ko", "사전", "/tranbox:aiDictApiSlug"],
    ["zh", "缓存", "/:cacheDays"],
    ["en", "cache", "/:cacheDays"],
    ["ja", "キャッシュ", "/:cacheDays"],
    ["ko", "캐시", "/:cacheDays"],
  ])("%s 介面打「%s」找得到 %s", (uiLang, query, id) => {
    expect(ids(query, searchIn(uiLang))).toContain(id);
  });

  test.each(UI_LANGS.map(([code]) => code))(
    "%s 介面的每一筆結果都寫出在哪裡",
    (uiLang) => {
      const found = searchIn(uiLang)("AI");
      expect(found.length).toBeGreaterThan(0);
      for (const { id, title, place } of found) {
        expect([id, Boolean(title && place)]).toEqual([id, true]);
      }
    }
  );

  // 油猴腳本版沒有快取設定，拿它當例子的話，照著打還是找不到
  test.each(UI_LANGS.map(([code]) => code))(
    "%s 介面找不到時舉的例子，擴充功能版與油猴腳本版都真的找得到",
    (uiLang) => {
      const examples = [
        ...newI18n(uiLang)("settings_search_empty").matchAll(
          /[「“‘](.+?)[」”’]/g
        ),
      ].map(([, word]) => word);
      expect(examples).toHaveLength(3);
      for (const isExt of [true, false]) {
        const search = searchIn(uiLang, { isExt });
        expect(examples.filter((word) => search(word).length === 0)).toEqual(
          []
        );
      }
    }
  );

  test("欄位寫頁名，頁面本身寫它在側欄的哪一組", () => {
    const search = searchIn("zh_TW");
    expect(search("字典")[0].place).toBe("選取文字翻譯");
    expect(search("字幕翻譯")[0]).toMatchObject({
      title: "字幕翻譯",
      place: "其他翻譯方式",
    });
    expect(search("深色")[0].place).toBe("每一頁右上角的按鈕");
  });
});

describe("比對", () => {
  test("大小寫、全形半形、空白、標點都不影響", () => {
    const expected = ids("AI 字典");
    expect(expected.length).toBeGreaterThan(0);
    for (const query of ["ai字典", "ＡＩ　字典", " Ai 字典 ", "「AI 字典」"]) {
      expect(ids(query)).toEqual(expected);
    }
    expect(foldText("Font-Size")).toBe(foldText("font size"));
  });

  test("排序：標籤開頭相同＞標籤包含＞同義詞＞頁名", () => {
    const at = (query, id) => ids(query).indexOf(id);
    // 開頭相同在包含前面
    expect(at("字幕", "/subtitle")).toBe(0);
    expect(at("字幕", "/subtitle:showLoadNotification")).toBe(1);
    expect(at("字幕", "/subtitle:enabled")).toBeGreaterThan(1);
    // 標籤包含在同義詞前面：「英文字典」有這兩個字，「滑鼠懸停查字」是同義詞
    expect(at("字典", "/tranbox:enDict")).toBeLessThan(
      at("字典", "/subtitle:hoverLookupMode")
    );
    // 只有頁名符合的排最後
    expect(at("滑鼠懸停", "/mousehover:blacklist")).toBeGreaterThan(
      at("滑鼠懸停", "/mousehover:useMouseHover")
    );
  });

  test("括號裡的補充說明不當成名稱：打「字典」不會先出現第三方服務的開關", () => {
    const found = ids("字典");
    expect(found.slice(0, 3)).toEqual([
      "/tranbox:aiDictApiSlug",
      "/tranbox:enDict",
      "/tranbox:aiDictPromptSlug",
    ]);
    expect(found.indexOf("/:thirdPartyConsent")).toBeGreaterThan(2);
  });

  test("分開打的詞可以分別符合標籤與頁名", () => {
    expect(ids("字幕 顏色")).toContain("/subtitle:originTextStyle");
    expect(ids("字幕 目標語言")).toEqual(["/subtitle:toLang"]);
  });

  test("打成一句話時，認得出句子裡的說法", () => {
    expect(ids("怎麼把字體大小調大")[0]).toBe("/tranbox:textSize");
    expect(ids("懸浮球要怎麼關掉")[0]).toBe("/:isHide");
    // 輸入法還在選字時不用這一招（「字體大小ㄉ」不算一句話）
    expect(searchIn("zh_TW")("字體大小ㄉ", { guess: false })).toEqual([]);
  });

  test.each(["", "   ", "「」", "蘋果派食譜"])("打「%s」沒有結果", (query) => {
    expect(ids(query)).toEqual([]);
  });

  test("最多只列幾筆", () => {
    expect(ids("翻譯").length).toBe(MAX_SEARCH_RESULTS);
  });
});

describe("不同版本的欄位", () => {
  test("油猴腳本版沒有快取設定，擴充功能版沒有翻譯框的快速鍵欄位", () => {
    const ext = searchIn("zh_TW");
    const userscript = searchIn("zh_TW", { isExt: false });

    expect(ids("快取保留時間", ext)).toContain("/:cacheDays");
    expect(ids("快取保留時間", userscript)).not.toContain("/:cacheDays");
    expect(ids("顯示翻譯框", ext)).not.toContain("/tranbox:tranboxShortcut");
    expect(ids("顯示翻譯框", userscript)).toContain("/tranbox:tranboxShortcut");
  });
});

describe("使用者自己的翻譯服務", () => {
  const transApis = [
    ...DEFAULT_API_LIST,
    { apiSlug: "OpenAI_1", apiType: "OpenAI", apiName: "公司的 GPT" },
    {
      apiSlug: "Claude_2",
      apiType: "Claude",
      apiName: "備用的 Claude",
      isDisabled: true,
    },
    { apiSlug: "bad slug", apiType: "OpenAI", apiName: "代號不合格的服務" },
  ];
  const search = searchIn("zh_TW", { transApis });

  test("打服務名稱，第一筆直接連到它的設定", () => {
    const [first] = search("OpenAI");
    expect(first).toMatchObject({
      apiSlug: "OpenAI",
      title: "OpenAI",
      place: "API 設定",
    });
    expect(settingPath(first)).toBe("/apis?api=OpenAI");
    expect(search("公司的")[0].apiSlug).toBe("OpenAI_1");
  });

  test("停用的服務也找得到，並標出已停用", () => {
    expect(search("備用的")[0]).toMatchObject({
      apiSlug: "Claude_2",
      title: "備用的 Claude（已停用）",
    });
  });

  test("符合的服務很多時，不會把設定擠出清單", () => {
    const found = search("AI");
    expect(found.map(({ id }) => id)).toContain("/tranbox:aiDictApiSlug");
    const firstService = found.findIndex(({ apiSlug }) => apiSlug);
    expect(found.slice(firstService).every(({ apiSlug }) => apiSlug)).toBe(
      true
    );
    expect(found.length - firstService).toBeLessThanOrEqual(3);
  });

  test("代號不能放進網址的服務不列，設定壞掉也不出錯", () => {
    expect(search("代號不合格")).toEqual([]);
    for (const broken of [
      undefined,
      null,
      "oops",
      [null, {}, { apiSlug: 1 }],
    ]) {
      expect(ids("字典", searchIn("zh_TW", { transApis: broken }))[0]).toBe(
        "/tranbox:aiDictApiSlug"
      );
    }
  });

  test.each(OPT_ADDABLE_TRANS_TYPES)(
    "服務清單裡沒有 %s 時，還是找得到「API 設定」",
    (type) => {
      expect(ids(type)).toContain("/apis");
    }
  );
});

describe("標出符合的字", () => {
  test.each([
    ["AI 字典使用的服務", "字典", "字典"],
    ["AI 字典使用的服務", "ai字典", "AI 字典"],
    ["AI 字典使用的服務", "ＡＩ 字典", "AI 字典"],
    ["Keep cached translations for", "cached trans", "cached trans"],
    ["CSS（進階）", "進階", "進階"],
  ])("「%s」裡的「%s」", (title, query, expected) => {
    const [from, to] = matchRange(title, query);
    expect(title.slice(from, to)).toBe(expected);
  });

  test("靠同義詞找到的沒有可以標的字", () => {
    expect(matchRange("隱藏原文", "只顯示中文")).toBe(null);
    expect(matchRange("隱藏原文", "")).toBe(null);
  });
});
