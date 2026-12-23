/**
 * 翻譯框與 AI 字典失敗時，說明下方放哪一顆按鈕：
 * 過一下就好的放「重試」；要去改金鑰、網址或模型的放「打開 API 設定」，按了直接跳到出錯的那個服務；
 * 額度用完、要付款、擴充功能已更新的都不放（重送一樣失敗，也不是 Cocogo 的設定能解決的）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import TranCont from "./TranCont";
import AiDictCont from "./AiDictCont";
import { apiDict, apiTranslate } from "../../apis";
import {
  MISSING_API_KEY_ERROR,
  MODEL_UNAVAILABLE_ERROR,
  createHttpError,
} from "../../libs/httpError";
import { openOptions } from "../../libs/openOptions";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiDict: jest.fn(),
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

jest.mock("../../libs/openOptions", () => ({ openOptions: jest.fn() }));

// 🔒 按鈕只認真實點擊；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實操作
jest.mock("../../libs/trustedEvent", () => {
  const actual = jest.requireActual("../../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      (event?.nativeEvent ?? event)?.mockTrusted === true ||
      actual.isTrustedEvent(event),
  };
});

jest.mock(
  "react-markdown",
  () =>
    ({ children }) =>
      children
);
jest.mock("./AudioBtn", () => ({ BrowserTtsBtn: () => null }));
jest.mock("./CopyBtn", () => () => null);

const api = {
  apiSlug: "OpenAI_service-error",
  apiName: "我的 OpenAI",
  apiType: "OpenAI",
  key: "sk-test-service-error",
  dictPrompt: "prompt",
  useStream: false,
};
const otherApi = { ...api, apiSlug: "DeepL", apiName: "DeepL" };

// 每個測試用不同的字，AI 字典模組層的 pendingRequests 不會互相影響
let wordSeq = 0;
const nextWord = () => `word${(wordSeq += 1)}`;

const tranCont = (props) => (
  <TranCont
    text={nextWord()}
    fromLang="en"
    toLang="zh-TW"
    apiSlug={api.apiSlug}
    transApis={[otherApi, api]}
    {...props}
  />
);

const PLACES = [
  ["翻譯框", () => tranCont(), apiTranslate],
  ["翻譯框的精簡樣式", () => tranCont({ simpleStyle: true }), apiTranslate],
  [
    "AI 字典",
    () => (
      <AiDictCont
        text={nextWord()}
        fromLang="en"
        toLang="zh-TW"
        apiSetting={api}
      />
    ),
    apiDict,
  ],
];

const httpError = (status, error = { message: "nope" }) =>
  createHttpError({
    url: "https://api.example.test/v1/chat/completions",
    status,
    statusText: "",
    text: () => Promise.resolve(JSON.stringify({ error })),
  });

const named = (name) => Object.assign(new Error("模型已停用"), { name });

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

describe.each(PLACES)("%s失敗時的按鈕", (_place, element, request) => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const failWith = async (error) => {
    request.mockRejectedValueOnce(await error);
    act(() => root.render(element()));
    await flush();
  };

  const alertText = () => container.querySelector('[role="alert"]').textContent;
  const buttons = () =>
    [...container.querySelectorAll("button")].map(
      (button) => button.textContent
    );

  const click = (button, { trusted = true, detail = 1 } = {}) => {
    const event = new MouseEvent("click", { bubbles: true, detail });
    event.mockTrusted = trusted;
    act(() => {
      button.dispatchEvent(event);
    });
  };

  test("金鑰不對：放「打開 API 設定」，按了打開出錯的那個服務，不多送請求", async () => {
    await failWith(httpError(401));

    expect(buttons()).toEqual(["打開 API 設定"]);
    // 按鈕放在說明外面，螢幕閱讀器念的錯誤文字不夾按鈕
    expect(alertText()).not.toContain("打開 API 設定");

    click(container.querySelector("button"));
    await flush();

    expect(openOptions.mock.calls).toEqual([
      [{ path: "/apis", apiSlug: api.apiSlug }],
    ]);
    expect(request).toHaveBeenCalledTimes(1);
    // 說明與按鈕都留著：改好設定回來之前還看得到是什麼問題
    expect(buttons()).toEqual(["打開 API 設定"]);
  });

  test("網頁偽造的點擊打不開設定頁", async () => {
    await failWith(httpError(401));

    click(container.querySelector("button"), { trusted: false });

    expect(openOptions).not.toHaveBeenCalled();
  });

  test("習慣連點兩下的人也只會打開一個分頁", async () => {
    await failWith(httpError(401));
    const button = container.querySelector("button");

    click(button, { detail: 1 });
    click(button, { detail: 2 });

    expect(openOptions).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["沒有權限（403）", () => httpError(403)],
    ["找不到網址或模型（404）", () => httpError(404)],
    [
      "金鑰錯誤但回 400（Gemini）",
      () => httpError(400, { message: "API key not valid." }),
    ],
    ["還沒填金鑰", () => named(MISSING_API_KEY_ERROR)],
    ["模型已停用", () => named(MODEL_UNAVAILABLE_ERROR)],
  ])("%s：放「打開 API 設定」", async (_label, error) => {
    await failWith(error());
    expect(buttons()).toEqual(["打開 API 設定"]);
  });

  test.each([
    ["服務商出錯（500）", () => httpError(500)],
    ["太頻繁（429）", () => httpError(429)],
    ["連不上", () => new TypeError("Failed to fetch")],
  ])("%s：只有「重試」", async (_label, error) => {
    await failWith(error());
    expect(buttons()).toEqual(["重試"]);
  });

  test.each([
    ["額度用完", 429, "insufficient_quota"],
    ["帳號還沒付款", 429, "billing_not_active"],
    ["用到自己設的上限", 400, "billing_hard_limit_reached"],
  ])("%s：說明要去儲值，兩種按鈕都不放", async (_label, status, code) => {
    await failWith(httpError(status, { message: "quota", code }));

    expect(alertText()).toContain("帳號額度用完，或還沒付款。");
    expect(buttons()).toEqual([]);
  });

  test.each([
    ["要付款（402）", () => httpError(402)],
    ["請求格式錯（400）", () => httpError(400)],
    ["擴充功能已更新", () => new Error("Extension context invalidated.")],
  ])("%s：兩種按鈕都不放", async (_label, error) => {
    await failWith(error());
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(buttons()).toEqual([]);
  });

  // 和網頁上的說明同一套：地區或權限的問題，不說成金鑰不對
  test("被服務商拒絕（地區不支援）：不說金鑰不對，附上服務商的原因", async () => {
    await failWith(
      httpError(403, {
        message: "Country, region, or territory not supported",
        code: "unsupported_country_region_territory",
      })
    );

    expect(alertText().split("\n")).toEqual([
      "翻譯失敗（HTTP 403）",
      "服務商拒絕了這次請求。可能是金鑰、帳號或地區沒有權限，請到設定頁的「API 設定」檢查。",
      "服務商訊息：Country, region, or territory not supported",
    ]);
    expect(buttons()).toEqual(["打開 API 設定"]);
  });

  test("說明有好幾句時各占一行，太長的字會換行，不會被切掉", async () => {
    await failWith(httpError(401));

    expect(alertText().split("\n")).toEqual([
      "翻譯失敗（HTTP 401）",
      "API 金鑰不正確或已失效，請到設定頁的「API 設定」檢查。",
      "服務商訊息：nope",
    ]);
    const style = getComputedStyle(container.querySelector('[role="alert"]'));
    expect(style.whiteSpace).toBe("pre-line");
    expect(style.overflowWrap).toBe("anywhere");
  });
});

describe("好幾個服務同時失敗時", () => {
  test("螢幕閱讀器分得出是哪一個服務的按鈕", async () => {
    apiTranslate.mockRejectedValueOnce(await httpError(401));
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(tranCont()));
    await flush();

    expect(container.querySelector("button").getAttribute("aria-label")).toBe(
      "打開 API 設定 · 我的 OpenAI"
    );

    act(() => root.unmount());
    container.remove();
  });
});
