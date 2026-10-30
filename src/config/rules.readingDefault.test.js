import { DEFAULT_RULES, GLOBAL_KEY, GLOBLA_RULE } from "./rules";
import { OPT_STYLE_NONE, OPT_STYLE_READING } from "./styles";
import { matchRule } from "../libs/rules";
import { getRulesWithDefault } from "../libs/storage";

jest.mock("../libs/storage", () => ({
  getRulesWithDefault: jest.fn(),
  setRules: jest.fn(),
  getDisabledSubRules: jest.fn(),
}));

jest.mock("../libs/subRules", () => ({
  loadOrFetchSubRules: jest.fn(),
}));

jest.mock("../libs/sync", () => ({
  trySyncRules: jest.fn(),
}));

jest.mock("../libs/log", () => ({
  kissLog: jest.fn(),
  LogLevel: { INFO: { value: 3 } },
}));

const match = (href = "https://example.com/book") =>
  matchRule(href, { injectRules: false, subrulesList: [] });

describe("閱讀樣式只當新安裝的預設", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("全域規則預設改為閱讀樣式（新安裝會寫入這份）", () => {
    expect(GLOBLA_RULE.textStyle).toBe(OPT_STYLE_READING);
    expect(DEFAULT_RULES[0].textStyle).toBe(OPT_STYLE_READING);
  });

  test("新安裝（儲存裡還是預設規則）時，網頁套用閱讀樣式", async () => {
    getRulesWithDefault.mockResolvedValue(DEFAULT_RULES);
    const rule = await match();
    expect(rule.textStyle).toBe(OPT_STYLE_READING);
  });

  test("舊使用者已存的全域規則維持原本的「無」樣式", async () => {
    getRulesWithDefault.mockResolvedValue([
      { ...GLOBLA_RULE, textStyle: OPT_STYLE_NONE },
    ]);
    const rule = await match();
    expect(rule.textStyle).toBe(OPT_STYLE_NONE);
  });

  test("網站規則選「跟隨全域」時，跟的是使用者存的全域樣式", async () => {
    getRulesWithDefault.mockResolvedValue([
      { pattern: "example.com", textStyle: GLOBAL_KEY },
      { ...GLOBLA_RULE, textStyle: OPT_STYLE_NONE },
    ]);
    const rule = await match();
    expect(rule.pattern).toBe("example.com");
    expect(rule.textStyle).toBe(OPT_STYLE_NONE);
  });
});
