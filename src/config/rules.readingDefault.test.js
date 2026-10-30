import {
  DEFAULT_RULES,
  GLOBAL_KEY,
  GLOBLA_RULE,
  INSTALL_DEFAULT_RULES,
} from "./rules";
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

  test("程式內的退路（沒存過規則時用的那份）維持「無」", () => {
    expect(GLOBLA_RULE.textStyle).toBe(OPT_STYLE_NONE);
    expect(DEFAULT_RULES[0].textStyle).toBe(OPT_STYLE_NONE);
  });

  test("只有新安裝寫進儲存的那份規則用閱讀樣式，其他欄位與全域規則相同", () => {
    expect(INSTALL_DEFAULT_RULES).toHaveLength(1);
    expect(INSTALL_DEFAULT_RULES[0]).toEqual({
      ...GLOBLA_RULE,
      textStyle: OPT_STYLE_READING,
    });
    // 不能動到退路那份
    expect(INSTALL_DEFAULT_RULES[0]).not.toBe(GLOBLA_RULE);
  });

  test("新安裝（儲存裡是安裝時寫入的規則）時，網頁套用閱讀樣式", async () => {
    getRulesWithDefault.mockResolvedValue(INSTALL_DEFAULT_RULES);
    const rule = await match();
    expect(rule.textStyle).toBe(OPT_STYLE_READING);
  });

  test("儲存裡沒有規則時拿到的是退路規則，網頁維持「無」", async () => {
    getRulesWithDefault.mockResolvedValue(DEFAULT_RULES);
    const rule = await match();
    expect(rule.textStyle).toBe(OPT_STYLE_NONE);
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
      { ...GLOBLA_RULE, textStyle: OPT_STYLE_READING },
    ]);
    const rule = await match();
    expect(rule.pattern).toBe("example.com");
    expect(rule.textStyle).toBe(OPT_STYLE_READING);
  });
});
