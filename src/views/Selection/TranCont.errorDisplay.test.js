/**
 * 安全回歸測試：劃詞翻譯框用 attachShadow({ mode: "open" }) 掛在 document.body 下，
 * 網頁腳本讀得到框裡的文字。翻譯失敗時框裡只能有狀態碼、一句說明與服務商的簡短訊息，
 * 不能有請求網址（金鑰可能在路徑裡）、statusText 或原始回應；完整細節只進 kissLog。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import TranCont from "./TranCont";
import { apiTranslate } from "../../apis";
import { kissLog } from "../../libs/log";
import { createHttpError, REDACTED } from "../../libs/httpError";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiTranslate: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => require("../../config").newI18n("en"),
}));

// 劃詞翻譯框之後可能會讀設定；沒有 Provider 時給空設定
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: {} }),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

jest.mock("./CopyBtn", () => () => null);

const PATH_TOKEN = "PATHTOKEN123456";
const RELAY_URL = `https://relay.example/${PATH_TOKEN}/translate`;
const OPENAI_KEY = "sk-proj-FAKE-TRANBOX-KEY-0123456789";

// 金鑰放在網址路徑裡、金鑰欄位留空的 DeepLX 中繼站
const relayApi = {
  apiSlug: "deeplx-relay",
  apiName: "DeepLX",
  apiType: "DeepLX",
  url: RELAY_URL,
  key: "",
  useStream: false,
};

const openaiApi = {
  apiSlug: "openai",
  apiName: "OpenAI",
  apiType: "OpenAI",
  key: OPENAI_KEY,
  useStream: false,
};

// 模擬帶網址的 Fetch Response（new Response() 的 url 一律是空字串）
const fakeResponse = ({ url, status, statusText = "", body }) => ({
  url,
  status,
  statusText,
  text: () =>
    Promise.resolve(typeof body === "string" ? body : JSON.stringify(body)),
});

const relayRateLimit = () =>
  createHttpError(
    fakeResponse({
      url: RELAY_URL,
      status: 429,
      statusText: "Too Many Requests",
      body: { message: "rate limited" },
    })
  );

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
  });
}

function renderTranCont(api, props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <TranCont
        text="hello"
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

const alertText = (container) =>
  container.querySelector('[role="alert"]')?.textContent ?? "";

const expectNoRequestDetail = (text) => {
  expect(text).not.toContain(PATH_TOKEN);
  expect(text).not.toContain("relay.example");
  expect(text).not.toContain("Too Many Requests");
  expect(text).not.toContain('"url"');
};

describe("TranCont error display", () => {
  let mounted;

  beforeEach(() => {
    apiTranslate.mockReset();
    kissLog.mockClear();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    act(() => {
      mounted?.root.unmount();
    });
    mounted = null;
  });

  test.each([
    ["the card style", {}],
    ["the simple style", { simpleStyle: true }],
  ])("shows only the status and provider message in %s", async (_, props) => {
    apiTranslate.mockRejectedValueOnce(await relayRateLimit());

    mounted = renderTranCont(relayApi, props);
    await flushEffects();

    const text = alertText(mounted.container);
    expect(text).toBe(
      "Translation failed (HTTP 429)\nToo many requests in a short time. Please try again in a moment. If this keeps happening, your quota may be used up.\nProvider message: rate limited"
    );
    expectNoRequestDetail(mounted.container.textContent);
  });

  test("logs the full detail to kissLog instead", async () => {
    apiTranslate.mockRejectedValueOnce(await relayRateLimit());

    mounted = renderTranCont(relayApi);
    await flushEffects();

    expect(kissLog).toHaveBeenCalledWith(
      "selection translate error: ",
      expect.stringContaining("relay.example")
    );
  });

  test("redacts the configured key that a 401 body echoes back", async () => {
    apiTranslate.mockRejectedValueOnce(
      await createHttpError(
        fakeResponse({
          url: "https://api.openai.com/v1/chat/completions",
          status: 401,
          body: {
            error: { message: `Incorrect API key provided: ${OPENAI_KEY}.` },
          },
        })
      )
    );

    mounted = renderTranCont(openaiApi);
    await flushEffects();

    expect(alertText(mounted.container)).toBe(
      `Translation failed (HTTP 401)\nThe API key is wrong or no longer valid. Check it under “API Settings” on the options page.\nProvider message: Incorrect API key provided: ${REDACTED}.`
    );
    const [, logText] = kissLog.mock.calls.find(
      ([label]) => label === "selection translate error: "
    );
    expect(logText).not.toContain(OPENAI_KEY);
  });

  // 油猴腳本的 GM.xmlHttpRequest 失敗時丟出原始事件物件（沒有 message），
  // 以前這種錯誤在框裡什麼都不顯示
  test("shows the generic line for a userscript GM error event", async () => {
    apiTranslate.mockRejectedValueOnce({
      error: "x",
      status: 0,
      finalUrl: `${RELAY_URL}?key=${OPENAI_KEY}`,
      responseText: `bad key ${OPENAI_KEY}`,
    });

    mounted = renderTranCont(openaiApi);
    await flushEffects();

    expect(alertText(mounted.container)).toBe("Translation failed");
    expect(mounted.container.textContent).not.toContain(OPENAI_KEY);
  });

  test("hides the URL of a non-HTTP error", async () => {
    apiTranslate.mockRejectedValueOnce(
      new TypeError(`Failed to parse URL from ${RELAY_URL}`)
    );

    mounted = renderTranCont(relayApi);
    await flushEffects();

    expect(alertText(mounted.container)).toBe(
      "Translation failed\nFailed to parse URL from [URL]"
    );
  });

  test("still shows a message for a rejection without a value", async () => {
    apiTranslate.mockRejectedValueOnce(undefined);

    mounted = renderTranCont(openaiApi);
    await flushEffects();

    expect(alertText(mounted.container)).toBe("Translation failed");
  });
});
