import { tryClearCaches } from "./cache";
import { sendBgMsg } from "./msg";
import { isBg } from "./browser";
import { kissLog } from "./log";
import { CACHE_NAME, MSG_CLEAR_CACHES } from "../config";

let mockIsExt = true;

jest.mock("./client", () => ({
  get isExt() {
    return mockIsExt;
  },
}));

jest.mock("./browser", () => ({
  isBg: jest.fn(() => false),
}));

jest.mock("./msg", () => ({
  sendBgMsg: jest.fn(),
}));

jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

describe("tryClearCaches", () => {
  const originalCaches = globalThis.caches;

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsExt = true;
    isBg.mockReturnValue(false);
    globalThis.caches = { delete: jest.fn(() => Promise.resolve(true)) };
  });

  afterEach(() => {
    globalThis.caches = originalCaches;
  });

  describe("from the popup or a content script", () => {
    test("reports success when the background cleared the cache", async () => {
      sendBgMsg.mockResolvedValue(true);

      await expect(tryClearCaches()).resolves.toBe(true);
      expect(sendBgMsg).toHaveBeenCalledWith(MSG_CLEAR_CACHES);
    });

    test("reports failure when the background could not clear it", async () => {
      sendBgMsg.mockResolvedValue(false);

      await expect(tryClearCaches()).resolves.toBe(false);
    });

    test("reports failure when the background cannot be reached", async () => {
      const err = new Error("Could not establish connection");
      sendBgMsg.mockRejectedValue(err);

      await expect(tryClearCaches()).resolves.toBe(false);
      expect(kissLog).toHaveBeenCalledWith("clean caches", err);
    });
  });

  describe("inside the background (or outside the extension)", () => {
    test("deletes the cache and reports success", async () => {
      isBg.mockReturnValue(true);

      await expect(tryClearCaches()).resolves.toBe(true);
      expect(globalThis.caches.delete).toHaveBeenCalledWith(CACHE_NAME);
      expect(sendBgMsg).not.toHaveBeenCalled();
    });

    test("an already-empty cache still counts as cleared", async () => {
      mockIsExt = false;
      globalThis.caches.delete.mockResolvedValue(false);

      await expect(tryClearCaches()).resolves.toBe(true);
    });

    test("reports failure when CacheStorage throws", async () => {
      isBg.mockReturnValue(true);
      const err = new Error("SecurityError");
      globalThis.caches.delete.mockRejectedValue(err);

      await expect(tryClearCaches()).resolves.toBe(false);
      expect(kissLog).toHaveBeenCalledWith("clean caches", err);
    });
  });
});
