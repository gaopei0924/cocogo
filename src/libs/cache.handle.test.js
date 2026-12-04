/**
 * 背景頁記住同一個 Cache 物件，查快取不必每次 caches.open。
 * 清除快取（caches.delete）之後，舊的 Cache 物件仍指向已刪除的那一份：
 * 讀得到舊譯文、寫進去的也會消失，所以清除後要重開。
 * 過期清理分批同時處理，不再一筆等一筆。
 *
 * jsdom 沒有 Request／Response／caches，這裡用最小的替身；
 * 記住的 Cache 物件是模組內的狀態，每個測試重新載入 cache.js。
 */
import { CACHE_NAME, DEFAULT_CACHE_TIMEOUT } from "../config";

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

// 同時進行中的 match 數量，用來確認過期清理是分批同時查
let inFlight;
let maxInFlight;

class FakeCache {
  constructor() {
    this.store = new Map();
  }

  async match(request) {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await Promise.resolve();
    inFlight -= 1;
    return this.store.get(request.url);
  }

  async put(request, response) {
    this.store.set(request.url, response);
  }

  async delete(request) {
    return this.store.delete(request.url);
  }

  async keys() {
    return [...this.store.keys()].map((url) => ({ url }));
  }
}

// 刪除只是把名字拿掉；已經拿到的 Cache 物件裡的資料還在（瀏覽器的行為也是這樣）
let named;
let openCount;
let failNextOpen;
const fakeCaches = {
  open: async (name) => {
    openCount += 1;
    if (failNextOpen) {
      failNextOpen = false;
      throw new Error("open failed");
    }
    if (!named.has(name)) named.set(name, new FakeCache());
    return named.get(name);
  },
  has: async (name) => named.has(name),
  delete: async (name) => named.delete(name),
};

const REQ = {
  input: "https://api.openai.com/v1/chat/completions",
  init: { method: "POST", body: '{"text":"hello"}' },
};

const originals = {};
let cache;
let kissLog;

beforeEach(() => {
  mockIsExt = true;
  mockIsBg = true;
  named = new Map();
  openCount = 0;
  failNextOpen = false;
  inFlight = 0;
  maxInFlight = 0;
  for (const name of ["Request", "Response", "caches"]) {
    originals[name] = globalThis[name];
  }
  globalThis.Request = FakeRequest;
  globalThis.Response = FakeResponse;
  globalThis.caches = fakeCaches;
  jest.spyOn(Date, "now").mockImplementation(() => START);
  jest.isolateModules(() => {
    cache = require("./cache");
    kissLog = require("./log").kissLog;
  });
});

afterEach(() => {
  for (const [name, value] of Object.entries(originals)) {
    globalThis[name] = value;
  }
  jest.restoreAllMocks();
});

describe("the background keeps one Cache handle", () => {
  test("repeated lookups open the cache once", async () => {
    await cache.getHttpCache(REQ);
    await cache.getHttpCache(REQ);
    await Promise.all([cache.getHttpCache(REQ), cache.getHttpCache(REQ)]);

    expect(openCount).toBe(1);
  });

  test("a write and the lookups after it share the handle", async () => {
    await cache.putHttpCache({ ...REQ, data: { trText: "你好" } });

    await expect(cache.getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });
    expect(openCount).toBe(1);
  });

  test("a failed open is not remembered", async () => {
    failNextOpen = true;

    await expect(cache.getHttpCache(REQ)).resolves.toBeNull();
    expect(kissLog).toHaveBeenCalledWith("get cache", expect.any(Error));

    await cache.putHttpCache({ ...REQ, data: { trText: "你好" } });
    await expect(cache.getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });
    expect(openCount).toBe(2);
  });

  test("after clearing the cache, lookups reopen and no longer see old entries", async () => {
    await cache.putHttpCache({ ...REQ, data: { trText: "舊的" } });
    await expect(cache.getHttpCache(REQ)).resolves.toEqual({ trText: "舊的" });

    await expect(cache.tryClearCaches()).resolves.toBe(true);

    await expect(cache.getHttpCache(REQ)).resolves.toBeNull();
    await cache.putHttpCache({ ...REQ, data: { trText: "新的" } });
    expect(named.get(CACHE_NAME).store.size).toBe(1);
    await expect(cache.getHttpCache(REQ)).resolves.toEqual({ trText: "新的" });
    expect(openCount).toBe(2);
  });

  test("userscript and web pages still open the cache every time", async () => {
    mockIsExt = false;

    await cache.getHttpCache(REQ);
    await cache.getHttpCache(REQ);

    expect(openCount).toBe(2);
  });
});

describe("pruneExpiredHttpCache in chunks", () => {
  const entry = (cachedAt) =>
    new FakeResponse("{}", {
      headers: { [cache.CACHED_AT_HEADER]: String(cachedAt) },
    });

  test("checks up to 50 entries at a time, removes expired ones and keeps fresh ones", async () => {
    const store = new FakeCache();
    named.set(CACHE_NAME, store);
    const fresh = [];
    for (let i = 0; i < 120; i += 1) {
      const url = `https://a.example/${i}`;
      const isFresh = i % 2 === 0;
      store.store.set(url, entry(isFresh ? START + 3 * DAY : START));
      if (isFresh) fresh.push(url);
    }
    store.store.set("https://a.example/legacy", new FakeResponse("{}"));

    const now = START + DEFAULT_CACHE_TIMEOUT * 1000 + 3 * DAY - 1;
    await expect(cache.pruneExpiredHttpCache({ now })).resolves.toBe(61);

    expect([...store.store.keys()]).toEqual(fresh);
    expect(maxInFlight).toBe(50);
  });

  test("a failure while pruning is logged and counts as nothing removed", async () => {
    const store = new FakeCache();
    named.set(CACHE_NAME, store);
    store.store.set("https://a.example/old", entry(START));
    const err = new Error("match failed");
    store.match = async () => {
      throw err;
    };

    await expect(
      cache.pruneExpiredHttpCache({ now: START + 30 * DAY })
    ).resolves.toBe(0);
    expect(kissLog).toHaveBeenCalledWith("prune cache", err);
  });
});
