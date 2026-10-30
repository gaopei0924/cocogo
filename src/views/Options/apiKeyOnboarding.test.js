import {
  APIKEY_NOTICE_STORAGE_KEY,
  hasUserApiKey,
  readNoticeDismissed,
  writeNoticeDismissed,
} from "./apiKeyOnboarding";
import { DEFAULT_API_LIST, OPT_TRANS_GOOGLE_2 } from "../../config";

describe("hasUserApiKey", () => {
  test("is false for a fresh install with only built-in defaults", () => {
    expect(hasUserApiKey(DEFAULT_API_LIST)).toBe(false);
  });

  test("does not count the built-in Google key as a user key", () => {
    const google2 = DEFAULT_API_LIST.find(
      (api) => api.apiType === OPT_TRANS_GOOGLE_2
    );
    expect(google2.key).toBeTruthy();
    expect(hasUserApiKey([google2])).toBe(false);
  });

  test("is true once any enabled service has a key the user typed", () => {
    expect(
      hasUserApiKey([{ apiType: "OpenAI", apiSlug: "OpenAI", key: "sk-test" }])
    ).toBe(true);
    expect(
      hasUserApiKey([{ apiType: "Custom", apiSlug: "my-proxy", key: " abc " }])
    ).toBe(true);
  });

  test("ignores disabled services and blank keys", () => {
    expect(
      hasUserApiKey([
        { apiType: "OpenAI", key: "sk-test", isDisabled: true },
        { apiType: "Claude", key: "   " },
        { apiType: "Gemini" },
        null,
      ])
    ).toBe(false);
  });

  test("tolerates a missing list", () => {
    expect(hasUserApiKey(undefined)).toBe(false);
    expect(hasUserApiKey(null)).toBe(false);
  });
});

describe("notice dismissal storage", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  test("round-trips through localStorage", () => {
    expect(readNoticeDismissed()).toBe(false);
    writeNoticeDismissed();
    expect(window.localStorage.getItem(APIKEY_NOTICE_STORAGE_KEY)).toBe("1");
    expect(readNoticeDismissed()).toBe(true);
  });

  test("uses a Cocogo-prefixed key", () => {
    expect(APIKEY_NOTICE_STORAGE_KEY.startsWith("Cocogo_")).toBe(true);
  });

  test("never throws when storage is unavailable", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readNoticeDismissed(broken)).toBe(false);
    expect(() => writeNoticeDismissed(broken)).not.toThrow();
    expect(readNoticeDismissed(null)).toBe(false);
    expect(() => writeNoticeDismissed(null)).not.toThrow();
  });
});
