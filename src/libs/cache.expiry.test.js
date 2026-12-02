/**
 * 翻譯快取 7 天後過期。設定頁一直寫著「預設快取 7 天」，但以前只在 Response 帶了 max-age 標頭，
 * Cache Storage 完全不理會，譯文與網頁原文會永遠留在電腦裡（隱私權政策也得照實寫「沒有自動過期」）。
 * 現在寫入時記下時間：讀到過期的當場刪掉，背景頁啟動與更新時再整批清一次。
 *
 * jsdom 沒有 Request／Response／caches，這裡用最小的替身。
 */
import {
  CACHED_AT_HEADER,
  getHttpCache,
  isCacheEntryExpired,
  pruneExpiredHttpCache,
  putHttpCache,
} from "./cache";
import { DEFAULT_CACHE_TIMEOUT } from "../config";

jest.mock("./client", () => ({ isExt: false }));
jest.mock("./browser", () => ({ isBg: () => true }));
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

let store;
let cacheExists;

const fakeCaches = {
  has: async () => cacheExists,
  open: async () => {
    cacheExists = true;
    return {
      match: async (request) => store.get(request.url),
      put: async (request, response) => {
        store.set(request.url, response);
      },
      delete: async (request) => store.delete(request.url),
      keys: async () => [...store.keys()].map((url) => ({ url })),
    };
  },
};

const originals = {};
let now;

beforeEach(() => {
  store = new Map();
  cacheExists = false;
  now = START;
  for (const name of ["Request", "Response", "caches"]) {
    originals[name] = globalThis[name];
  }
  globalThis.Request = FakeRequest;
  globalThis.Response = FakeResponse;
  globalThis.caches = fakeCaches;
  jest.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  for (const [name, value] of Object.entries(originals)) {
    globalThis[name] = value;
  }
  jest.restoreAllMocks();
});

const REQ = {
  input: "https://api.openai.com/v1/chat/completions",
  init: { method: "POST", body: '{"text":"hello"}' },
};

describe("isCacheEntryExpired", () => {
  const at = (cachedAt) =>
    new FakeResponse("{}", { headers: { [CACHED_AT_HEADER]: cachedAt } });

  test("a fresh entry is not expired", () => {
    expect(isCacheEntryExpired(at(START), { now: START + 6 * DAY })).toBe(
      false
    );
  });

  test("an entry older than 7 days is expired", () => {
    expect(
      isCacheEntryExpired(at(START), {
        now: START + DEFAULT_CACHE_TIMEOUT * 1000 + 1,
      })
    ).toBe(true);
  });

  test.each([
    ["no timestamp (written by an older version)", new FakeResponse("{}")],
    ["a garbled timestamp", at("yesterday")],
    ["no response", null],
  ])("%s counts as expired", (_, response) => {
    expect(isCacheEntryExpired(response, { now: START })).toBe(true);
  });
});

describe("getHttpCache / putHttpCache", () => {
  test("returns what was stored within 7 days", async () => {
    await putHttpCache({ ...REQ, data: { trText: "你好" } });

    now = START + 6 * DAY;
    await expect(getHttpCache(REQ)).resolves.toEqual({ trText: "你好" });
  });

  test("drops an entry once it is older than 7 days", async () => {
    await putHttpCache({ ...REQ, data: { trText: "你好" } });

    now = START + 7 * DAY + 1000;
    await expect(getHttpCache(REQ)).resolves.toBeNull();
    expect(store.size).toBe(0);
  });

  test("drops an entry that an older version stored without a timestamp", async () => {
    await putHttpCache({ ...REQ, data: { trText: "你好" } });
    const [url] = store.keys();
    store.set(url, new FakeResponse(JSON.stringify({ trText: "舊的" })));

    await expect(getHttpCache(REQ)).resolves.toBeNull();
    expect(store.size).toBe(0);
  });
});

describe("pruneExpiredHttpCache", () => {
  test("removes expired and timestamp-less entries, keeps fresh ones", async () => {
    await putHttpCache({
      input: "https://a.example/",
      init: { method: "POST", body: "old" },
      data: 1,
    });
    now = START + 3 * DAY;
    await putHttpCache({
      input: "https://a.example/",
      init: { method: "POST", body: "recent" },
      data: 2,
    });
    store.set("https://a.example/legacy", new FakeResponse("3"));

    now = START + 8 * DAY;
    await expect(pruneExpiredHttpCache()).resolves.toBe(2);
    expect([...store.keys()]).toEqual(["https://a.example/recent"]);
  });

  test("does not create the cache when there is none", async () => {
    await expect(pruneExpiredHttpCache()).resolves.toBe(0);
    expect(cacheExists).toBe(false);
  });
});
