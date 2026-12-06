/**
 * 翻譯快取的保留時間可以設定（7／30／90 天，預設 7 天），以及設定頁顯示的快取用量。
 *
 * 過期是讀取時用寫入時間算的，所以改設定不必重寫快取：改長，舊項目繼續有效；改短，
 * 比新期限舊的在下次讀到或清理時刪掉。保留時間只由背景頁自己讀設定決定，
 * 🔒 內容腳本送來的查快取訊息帶什麼參數都不能改變它。
 *
 * jsdom 沒有 Request／Response／caches，這裡用最小的替身。
 */
import {
  CACHED_AT_HEADER,
  getHttpCache,
  pruneExpiredHttpCache,
  putHttpCache,
  tryClearCaches,
  tryGetCacheUsage,
} from "./cache";
import {
  createCacheMaxAgeReader,
  setCacheMaxAgeResolver,
} from "./cacheRetention";
import { MSG_CACHE_USAGE } from "../config";
import { sendBgMsg } from "./msg";
import { kissLog } from "./log";

let mockIsExt = true;
let mockIsBg = true;

jest.mock("./client", () => ({
  get isExt() {
    return mockIsExt;
  },
}));
jest.mock("./browser", () => ({ isBg: () => mockIsBg }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./response", () => ({
  parseResponse: (response) => JSON.parse(response.body),
}));

const DAY = 24 * 3600 * 1000;
const DAY_SECONDS = 24 * 3600;
const START = Date.UTC(2026, 11, 1);

class FakeRequest {
  constructor(input, init = {}) {
    this.url = String(input);
    this.method = init.method || "GET";
    this.body = init.body ?? "";
  }

  async text() {
    return this.body;
  }
}

class FakeResponse {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    const headers = new Map(
      Object.entries(init.headers || {}).map(([key, value]) => [
        key.toLowerCase(),
        String(value),
      ])
    );
    this.headers = { get: (name) => headers.get(name.toLowerCase()) ?? null };
  }
}

let store;
let cacheExists;
let opened;

const fakeCaches = {
  has: async () => cacheExists,
  open: async () => {
    cacheExists = true;
    opened += 1;
    return {
      match: async (request) => store.get(request.url),
      put: async (request, response) => {
        store.set(request.url, response);
      },
      delete: async (request) => store.delete(request.url),
      keys: async () => [...store.keys()].map((url) => ({ url })),
    };
  },
  // 清掉記住的 Cache 物件，各測試互不影響
  delete: async () => {
    cacheExists = false;
    store.clear();
    return true;
  },
};

const originals = {};
let now;

const useDays = (days) => setCacheMaxAgeResolver(() => days * DAY_SECONDS);

beforeEach(async () => {
  store = new Map();
  cacheExists = false;
  opened = 0;
  now = START;
  mockIsExt = true;
  mockIsBg = true;
  for (const name of ["Request", "Response", "caches"]) {
    originals[name] = globalThis[name];
  }
  globalThis.Request = FakeRequest;
  globalThis.Response = FakeResponse;
  globalThis.caches = fakeCaches;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  jest.clearAllMocks();
});

afterEach(async () => {
  // 背景頁會記住開啟的 Cache 物件：照正式流程清除快取，下一個測試才會重新開啟
  mockIsExt = true;
  mockIsBg = true;
  await tryClearCaches();
  setCacheMaxAgeResolver(null);
  for (const [name, value] of Object.entries(originals)) {
    globalThis[name] = value;
  }
  jest.restoreAllMocks();
});

const REQ = {
  input: "https://api.openai.com/v1/chat/completions",
  init: { method: "POST", body: '{"text":"hello"}' },
};

const putAt = async (cachedAt, req = REQ) => {
  now = cachedAt;
  await putHttpCache({ ...req, data: { trText: "你好" } });
};

describe("getHttpCache with a configurable lifetime", () => {
  test("a 10-day-old entry is a hit when the cache is kept for 30 days", async () => {
    useDays(30);
    await putAt(START);

    now = START + 10 * DAY;
    await expect(getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });
    expect(store.size).toBe(1);
  });

  test("the same entry is a miss, and is deleted, with the default 7 days", async () => {
    await putAt(START);

    now = START + 10 * DAY;
    await expect(getHttpCache(REQ)).resolves.toBeNull();
    expect(store.size).toBe(0);
  });

  test("90 days keeps an entry for 89 days but not 91", async () => {
    useDays(90);
    await putAt(START);

    now = START + 89 * DAY;
    await expect(getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });
    now = START + 91 * DAY;
    await expect(getHttpCache(REQ)).resolves.toBeNull();
  });

  test("shortening from 90 to 7 days expires older entries on the next read", async () => {
    useDays(90);
    await putAt(START);
    now = START + 20 * DAY;
    await expect(getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });

    useDays(7);
    await expect(getHttpCache(REQ)).resolves.toBeNull();
    expect(store.size).toBe(0);
  });

  test("lengthening the lifetime revives entries that were not deleted yet", async () => {
    await putAt(START);
    now = START + 10 * DAY;

    useDays(30);
    await expect(getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });
  });

  test("a maxAge smuggled in with the lookup message is ignored", async () => {
    await putAt(START);

    now = START + 10 * DAY;
    await expect(
      getHttpCache({ ...REQ, maxAge: 365 * DAY_SECONDS })
    ).resolves.toBeNull();
  });

  // 刪掉的快取救不回來：設定讀不到時不知道使用者選的是 7、30 還是 90 天，
  // 用最長的 90 天判斷，放了 10 天的快取照樣命中、不刪；超過 90 天的還是會過期
  test("a broken setting read does not delete entries a longer setting would keep", async () => {
    setCacheMaxAgeResolver(async () => {
      throw new Error("storage down");
    });
    await putAt(START);

    now = START + 10 * DAY;
    await expect(getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });
    expect(store.size).toBe(1);
    now = START + 91 * DAY;
    await expect(getHttpCache(REQ)).resolves.toBeNull();
  });

  // 背景頁實際登記的是 createCacheMaxAgeReader 做出來的函式：重新啟動後第一次讀設定就失敗時，
  // 選了 30 天的人放了 10 天的快取不能被刪；設定讀得到之後照設定來
  test("a first read that fails after a worker restart keeps a 10-day-old entry", async () => {
    const read = jest
      .fn()
      .mockRejectedValueOnce(new Error("storage down"))
      .mockResolvedValue(30 * DAY_SECONDS);
    setCacheMaxAgeResolver(createCacheMaxAgeReader(read));
    await putAt(START);

    now = START + 10 * DAY;
    await expect(getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });
    expect(store.size).toBe(1);

    // 下一次查詢就重讀設定（不等一分鐘），之後照 30 天判斷
    now = START + 31 * DAY;
    await expect(getHttpCache(REQ)).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("a miss does not need to read the setting at all", async () => {
    const resolver = jest.fn(() => 30 * DAY_SECONDS);
    setCacheMaxAgeResolver(resolver);

    await expect(getHttpCache(REQ)).resolves.toBeNull();

    expect(resolver).not.toHaveBeenCalled();
  });

  test("entries keep their write time, so nothing is rewritten when the setting changes", async () => {
    await putAt(START);

    const [response] = [...store.values()];
    expect(response.headers.get(CACHED_AT_HEADER)).toBe(String(START));
  });
});

describe("pruneExpiredHttpCache with a configurable lifetime", () => {
  const other = { ...REQ, init: { method: "POST", body: '{"text":"bye"}' } };

  test("uses the configured lifetime when none is passed", async () => {
    useDays(30);
    await putAt(START);
    await putAt(START + 25 * DAY, other);

    now = START + 35 * DAY;
    await expect(pruneExpiredHttpCache()).resolves.toBe(1);
    expect(store.size).toBe(1);
  });

  test("with the default 7 days both of those entries go", async () => {
    await putAt(START);
    await putAt(START + 25 * DAY, other);

    now = START + 35 * DAY;
    await expect(pruneExpiredHttpCache()).resolves.toBe(2);
    expect(store.size).toBe(0);
  });

  test("an explicit maxAge still wins (used by tests and one-off clean-ups)", async () => {
    useDays(90);
    await putAt(START);

    now = START + 2 * DAY;
    await expect(pruneExpiredHttpCache({ maxAge: DAY_SECONDS })).resolves.toBe(
      1
    );
  });

  // 瀏覽器啟動時的整批清理也一樣：設定讀不到時不照 7 天把 30／90 天的快取清掉
  test("a broken setting read does not prune entries a longer setting would keep", async () => {
    setCacheMaxAgeResolver(
      createCacheMaxAgeReader(async () => {
        throw new Error("storage down");
      })
    );
    await putAt(START);
    await putAt(START + 25 * DAY, other);

    now = START + 35 * DAY;
    await expect(pruneExpiredHttpCache()).resolves.toBe(0);
    expect(store.size).toBe(2);

    now = START + 100 * DAY;
    await expect(pruneExpiredHttpCache()).resolves.toBe(1);
    expect(store.size).toBe(1);
  });

  test("does not read the setting when there is no cache to prune", async () => {
    const resolver = jest.fn(() => 30 * DAY_SECONDS);
    setCacheMaxAgeResolver(resolver);

    await expect(pruneExpiredHttpCache()).resolves.toBe(0);

    expect(resolver).not.toHaveBeenCalled();
    expect(cacheExists).toBe(false);
  });
});

describe("tryGetCacheUsage", () => {
  const originalNavigatorStorage = Object.getOwnPropertyDescriptor(
    globalThis.navigator,
    "storage"
  );

  const setEstimate = (estimate) => {
    Object.defineProperty(globalThis.navigator, "storage", {
      value: estimate ? { estimate } : undefined,
      configurable: true,
    });
  };

  afterEach(() => {
    if (originalNavigatorStorage) {
      Object.defineProperty(
        globalThis.navigator,
        "storage",
        originalNavigatorStorage
      );
    } else {
      delete globalThis.navigator.storage;
    }
  });

  test("reports how many entries there are and the approximate size", async () => {
    setEstimate(async () => ({ usage: 12 * 1024 * 1024, quota: 1e12 }));
    await putAt(START);
    await putAt(START, {
      ...REQ,
      init: { method: "POST", body: '{"text":"bye"}' },
    });

    await expect(tryGetCacheUsage()).resolves.toEqual({
      count: 2,
      bytes: 12 * 1024 * 1024,
    });
  });

  test("an absent cache counts as empty and is not created", async () => {
    setEstimate(async () => ({ usage: 4096 }));

    await expect(tryGetCacheUsage()).resolves.toEqual({
      count: 0,
      bytes: 4096,
    });
    expect(cacheExists).toBe(false);
    expect(opened).toBe(0);
  });

  test.each([
    ["navigator.storage is missing", null],
    [
      "the estimate fails",
      async () => {
        throw new Error("denied");
      },
    ],
    ["the estimate has no usage", async () => ({})],
  ])("still reports the count when %s", async (_, estimate) => {
    setEstimate(estimate);
    await putAt(START);

    await expect(tryGetCacheUsage()).resolves.toEqual({
      count: 1,
      bytes: null,
    });
  });

  test("returns null instead of throwing when the cache cannot be read", async () => {
    setEstimate(async () => ({ usage: 1 }));
    globalThis.caches = {
      ...fakeCaches,
      has: async () => {
        throw new Error("cache storage unavailable");
      },
    };

    await expect(tryGetCacheUsage()).resolves.toBeNull();
    expect(kissLog).toHaveBeenCalledWith("cache usage", expect.any(Error));
  });

  test("an extension page asks the background instead of counting itself", async () => {
    mockIsBg = false;
    sendBgMsg.mockResolvedValue({ count: 3214, bytes: 5 });

    await expect(tryGetCacheUsage()).resolves.toEqual({
      count: 3214,
      bytes: 5,
    });
    expect(sendBgMsg).toHaveBeenCalledWith(MSG_CACHE_USAGE);
    expect(opened).toBe(0);
  });

  test("an extension page gets null when the background does not answer", async () => {
    mockIsBg = false;
    sendBgMsg.mockRejectedValue(new Error("no receiver"));

    await expect(tryGetCacheUsage()).resolves.toBeNull();
  });
});
