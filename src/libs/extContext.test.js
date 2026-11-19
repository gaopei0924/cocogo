/**
 * 擴充功能重新載入或更新後，舊分頁的內容腳本失效：要認得出這種錯誤，網頁上才能請讀者重新整理分頁。
 */
import {
  CONTEXT_INVALIDATED_MESSAGE,
  isContextInvalidatedError,
  isExtContextLost,
} from "./extContext";

// 油猴腳本與網頁版裡 ./browser 的 browser 是 undefined（載入 webextension-polyfill 會失敗）
jest.mock("./browser", () => ({
  get browser() {
    return mockBrowser;
  },
}));

let mockBrowser;

const httpError = (status) =>
  new Error(JSON.stringify({ url: "", status, statusText: "", response: "" }));

beforeEach(() => {
  mockBrowser = { runtime: { id: "cocogo-test-extension-id" } };
});

// 選字翻譯框等畫面經由 pageErrorText 載入這個模組，它們的測試常把設定檔換成只有幾個鍵的替身；
// 這裡不能因為 ./client 載入時要讀 CLIENT_EXTS 就跟著載入失敗
test("loads even when the config has no client list", () => {
  try {
    jest.isolateModules(() => {
      jest.doMock("../config", () => ({}));
      expect(() => require("./extContext")).not.toThrow();
    });
  } finally {
    jest.dontMock("../config");
  }
});

describe("isContextInvalidatedError", () => {
  test.each([
    ["Chrome's message", new Error("Extension context invalidated.")],
    [
      "the wrapped port message",
      new Error(
        "Failed to connect to background: Extension context invalidated."
      ),
    ],
    ["a plain string", "Extension context invalidated."],
    ["our own disconnect error", new Error(CONTEXT_INVALIDATED_MESSAGE)],
  ])("recognises %s", (_, error) => {
    expect(isContextInvalidatedError(error)).toBe(true);
  });

  test.each([
    ["an HTTP 500", httpError(500)],
    ["a network error", new TypeError("Failed to fetch")],
    ["a cancellation", new DOMException("aborted", "AbortError")],
    ["a background disconnect", new Error("Background disconnected")],
    ["null", null],
  ])("ignores %s while the extension is alive", (_, error) => {
    expect(isContextInvalidatedError(error)).toBe(false);
  });

  // 不靠錯誤訊息：失效後 runtime.id 會變成 undefined
  test("treats any error as context loss once runtime.id is gone", () => {
    mockBrowser = { runtime: {} };

    expect(isContextInvalidatedError(httpError(500))).toBe(true);
    expect(isContextInvalidatedError(new TypeError("Failed to fetch"))).toBe(
      true
    );
  });

  test("treats a runtime that throws on read as lost", () => {
    mockBrowser = {
      get runtime() {
        throw new Error("Extension context invalidated.");
      },
    };

    expect(isContextInvalidatedError(httpError(500))).toBe(true);
  });

  test("never reports context loss outside the extension builds", () => {
    mockBrowser = undefined;

    expect(isContextInvalidatedError(httpError(500))).toBe(false);
    expect(isContextInvalidatedError(new TypeError("Failed to fetch"))).toBe(
      false
    );
    expect(isExtContextLost()).toBe(false);
  });
});

describe("isExtContextLost", () => {
  test("checks the runtime it is given", () => {
    expect(isExtContextLost({ id: "abc" })).toBe(false);
    expect(isExtContextLost({})).toBe(true);
  });

  // Port 串流直接把 webextension-polyfill 的 runtime 傳進來，不經過 ./browser
  test("checks a given runtime even without the browser module", () => {
    mockBrowser = undefined;

    expect(isExtContextLost({ id: "abc" })).toBe(false);
    expect(isExtContextLost({})).toBe(true);
  });

  test("falls back to browser.runtime", () => {
    expect(isExtContextLost()).toBe(false);

    mockBrowser = { runtime: { id: undefined } };
    expect(isExtContextLost()).toBe(true);
  });
});
