/**
 * 翻譯失敗（逾時、太頻繁、服務商暫時出錯）時，錯誤說明下方有「重試」：按一次就用同一個服務、
 * 同一段文字再送一次，不用重新選字。重送也一樣會失敗的錯誤（金鑰不對、額度用完、沒填金鑰）不給「重試」
 * （改放「打開 API 設定」或什麼都不放，見 ServiceError.test.js）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import TranCont from "./TranCont";
import { apiTranslate } from "../../apis";
import { createHttpError, MISSING_API_KEY_ERROR } from "../../libs/httpError";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiTranslate: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => require("../../config").newI18n("zh_TW"),
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: {} }),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

jest.mock("./CopyBtn", () => () => null);

const api = {
  apiSlug: "openai",
  apiName: "OpenAI",
  apiType: "OpenAI",
  key: "sk-test-retry",
  useStream: false,
};

const httpError = (status, body = { error: { message: "nope" } }) =>
  createHttpError({
    url: "https://api.openai.com/v1/chat/completions",
    status,
    statusText: "",
    text: () => Promise.resolve(JSON.stringify(body)),
  });

const flush = () =>
  act(async () => {
    await Promise.resolve();
  });

function renderTranCont(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <TranCont
        text="hello world"
        fromLang="auto"
        toLang="zh-TW"
        apiSlug={api.apiSlug}
        transApis={[api]}
        {...props}
      />
    );
  });
  return { container, root };
}

const retryButton = (container) =>
  [...container.querySelectorAll("button")].find((button) =>
    button.textContent.includes("重試")
  );

const click = (button) =>
  act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
  });

describe("TranCont retry", () => {
  let mounted;

  beforeEach(() => {
    apiTranslate.mockReset();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    act(() => mounted?.root.unmount());
    mounted = null;
  });

  test.each([
    ["the card style", {}],
    ["the simple style", { simpleStyle: true }],
  ])(
    "in %s: one click sends the same request once more and shows the result",
    async (_, props) => {
      apiTranslate
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce({ trText: "你好，世界" });

      mounted = renderTranCont(props);
      await flush();

      expect(mounted.container.querySelector('[role="alert"]')).not.toBeNull();
      const button = retryButton(mounted.container);
      expect(button).toBeDefined();
      // 按鈕放在錯誤說明外面，螢幕閱讀器念的錯誤文字不變
      expect(
        mounted.container.querySelector('[role="alert"]').textContent
      ).not.toContain("重試");

      await click(button);
      await flush();

      expect(apiTranslate).toHaveBeenCalledTimes(2);
      const [first] = apiTranslate.mock.calls[0];
      const [second] = apiTranslate.mock.calls[1];
      expect(second).toMatchObject({
        text: first.text,
        fromLang: first.fromLang,
        toLang: first.toLang,
        apiSetting: first.apiSetting,
      });
      expect(mounted.container.textContent).toContain("你好，世界");
      expect(mounted.container.querySelector('[role="alert"]')).toBeNull();
      expect(retryButton(mounted.container)).toBeUndefined();
    }
  );

  test("clicking twice quickly still sends only one more request", async () => {
    let finish;
    apiTranslate
      .mockRejectedValueOnce(await httpError(503))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      );

    mounted = renderTranCont();
    await flush();
    const button = retryButton(mounted.container);

    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    expect(apiTranslate).toHaveBeenCalledTimes(2);
    expect(retryButton(mounted.container)).toBeUndefined();
    await act(async () => {
      finish({ trText: "好了" });
      await Promise.resolve();
    });
    expect(mounted.container.textContent).toContain("好了");
  });

  test.each([
    ["the card style", {}],
    ["the simple style", { simpleStyle: true }],
  ])(
    "in %s: a keyboard retry keeps focus inside the result instead of dropping it to the page",
    async (_, props) => {
      apiTranslate
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce({ trText: "你好，世界" });

      mounted = renderTranCont(props);
      await flush();
      const button = retryButton(mounted.container);
      // 好幾個服務同時失敗時，螢幕閱讀器要分得出是哪一個的重試
      expect(button.getAttribute("aria-label")).toBe("重試 · OpenAI");
      const result = button.parentElement;

      button.focus();
      await click(button);
      await flush();

      expect(retryButton(mounted.container)).toBeUndefined();
      expect(document.activeElement).toBe(result);
      expect(result.textContent).toContain("你好，世界");
      // 暫時加上的 tabindex 在焦點離開後拿掉
      result.blur();
      expect(result.hasAttribute("tabindex")).toBe(false);
    }
  );

  test("a mouse click that did not focus the button does not move focus", async () => {
    apiTranslate
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ trText: "你好，世界" });

    mounted = renderTranCont();
    await flush();
    const button = retryButton(mounted.container);
    const result = button.parentElement;

    await click(button);
    await flush();

    expect(document.activeElement).toBe(document.body);
    expect(result.hasAttribute("tabindex")).toBe(false);
  });

  test.each([
    ["a timeout", () => new DOMException("timed out", "TimeoutError")],
    ["a rate limit (429)", () => httpError(429)],
    ["a server error (500)", () => httpError(500)],
  ])("offers a retry after %s", async (_, makeError) => {
    apiTranslate.mockRejectedValueOnce(await makeError());

    mounted = renderTranCont();
    await flush();

    expect(retryButton(mounted.container)).toBeDefined();
  });

  test.each([
    ["a wrong key (401)", () => httpError(401)],
    ["a payment problem (402)", () => httpError(402)],
    ["no permission (403)", () => httpError(403)],
    ["a missing model or URL (404)", () => httpError(404)],
    [
      "an exhausted quota",
      () =>
        httpError(429, {
          error: { message: "quota", code: "insufficient_quota" },
        }),
    ],
    [
      "a missing key",
      () =>
        Object.assign(new Error("no key"), {
          name: MISSING_API_KEY_ERROR,
          apiName: "OpenAI",
        }),
    ],
    ["an updated extension", () => new Error("Extension context invalidated.")],
  ])("does not offer a retry after %s", async (_, makeError) => {
    apiTranslate.mockRejectedValueOnce(await makeError());

    mounted = renderTranCont();
    await flush();

    expect(mounted.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(retryButton(mounted.container)).toBeUndefined();
  });
});
