/**
 * 自動同步訂閱規則（trySyncAllSubRules）一天最多一次。以前每個訂閱源都失敗（例如開瀏覽器時剛好離線）
 * 也記成剛同步過，要等到隔天以後才會再試；現在一個都沒成功時大約一小時後就能再試，
 * 有任何一個成功才照常記下同步時間。
 */
import { getSyncWithDefault, putSync, setSubRules } from "./storage";
import { apiFetch } from "../apis";
import {
  SUB_RULES_RETRY_AFTER,
  SUB_RULES_SYNC_INTERVAL,
  syncAllSubRules,
  trySyncAllSubRules,
} from "./subRules";

jest.mock("./storage", () => ({
  getSubRules: jest.fn(),
  setSubRules: jest.fn(),
  getSyncWithDefault: jest.fn(),
  putSync: jest.fn(),
  getRulesWithDefault: jest.fn(),
  setRules: jest.fn(),
  getDisabledSubRules: jest.fn(),
}));
jest.mock("../apis", () => ({ apiFetch: jest.fn() }));
jest.mock("./sync", () => ({ trySyncRules: jest.fn() }));
jest.mock("./syncPolyfill", () => ({ trySyncRulesPolyfill: jest.fn() }));
jest.mock("./log", () => ({
  kissLog: jest.fn(),
  LogLevel: { INFO: { value: 3 } },
}));

const NOW = Date.UTC(2026, 11, 6, 8);
const HOUR = 60 * 60 * 1000;
const LIST = [
  { url: "https://example.com/a.json" },
  { url: "https://example.com/b.json" },
];
const REMOTE = [{ pattern: "example.org", transOpen: "true" }];

// 上次寫進同步資料的 subRulesSyncAt
const lastStamp = () => {
  const calls = putSync.mock.calls.filter(([obj]) => "subRulesSyncAt" in obj);
  return calls[calls.length - 1]?.[0].subRulesSyncAt;
};

describe("trySyncAllSubRules", () => {
  let syncData;

  beforeEach(() => {
    syncData = { subRulesSyncAt: 0, dataCaches: {} };
    jest.spyOn(Date, "now").mockImplementation(() => NOW);
    getSyncWithDefault.mockImplementation(async () => syncData);
    putSync.mockImplementation(async (obj) => {
      syncData = { ...syncData, ...obj };
    });
    setSubRules.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("one source succeeding stamps the sync time as now", async () => {
    apiFetch
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(REMOTE);

    await trySyncAllSubRules({ subrulesList: LIST });

    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(lastStamp()).toBe(NOW);
  });

  test("every source failing allows another try about an hour later, not a day", async () => {
    apiFetch.mockRejectedValue(new TypeError("Failed to fetch"));

    await trySyncAllSubRules({ subrulesList: LIST });
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(lastStamp()).toBe(
      NOW - SUB_RULES_SYNC_INTERVAL + SUB_RULES_RETRY_AFTER
    );

    // 半小時後還不試
    Date.now.mockImplementation(() => NOW + HOUR / 2);
    await trySyncAllSubRules({ subrulesList: LIST });
    expect(apiFetch).toHaveBeenCalledTimes(2);

    // 一小時後再試，這次成功
    apiFetch.mockResolvedValue(REMOTE);
    Date.now.mockImplementation(() => NOW + HOUR);
    await trySyncAllSubRules({ subrulesList: LIST });
    expect(apiFetch).toHaveBeenCalledTimes(4);
    expect(lastStamp()).toBe(NOW + HOUR);
  });

  test("after a successful sync the next one waits about a day", async () => {
    apiFetch.mockResolvedValue(REMOTE);
    await trySyncAllSubRules({ subrulesList: LIST });
    expect(apiFetch).toHaveBeenCalledTimes(2);

    Date.now.mockImplementation(() => NOW + 23 * HOUR);
    await trySyncAllSubRules({ subrulesList: LIST });
    expect(apiFetch).toHaveBeenCalledTimes(2);

    Date.now.mockImplementation(() => NOW + 24 * HOUR);
    await trySyncAllSubRules({ subrulesList: LIST });
    expect(apiFetch).toHaveBeenCalledTimes(4);
  });

  // 背景頁每日整理在滿一天時呼叫；上次記下的同步時間比上次整理晚幾秒（先清快取才同步），不能因此拖到後天
  test("a call a few seconds short of a full day still syncs", async () => {
    syncData.subRulesSyncAt = NOW - 24 * HOUR + 30 * 1000;
    apiFetch.mockResolvedValue(REMOTE);

    await trySyncAllSubRules({ subrulesList: LIST });

    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  test("an empty subscription list stamps the time as usual", async () => {
    await trySyncAllSubRules({ subrulesList: [] });

    expect(apiFetch).not.toHaveBeenCalled();
    expect(lastStamp()).toBe(NOW);
  });
});

describe("syncAllSubRules", () => {
  test("returns how many sources synced", async () => {
    getSyncWithDefault.mockResolvedValue({ dataCaches: {} });
    putSync.mockResolvedValue(undefined);
    setSubRules.mockResolvedValue(undefined);
    apiFetch
      .mockResolvedValueOnce(REMOTE)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(syncAllSubRules(LIST)).resolves.toBe(1);
  });
});
