/**
 * 安全回歸測試：AI 詞典顯示在劃詞翻譯框裡（attachShadow({ mode: "open" })，網頁腳本讀得到）。
 * 查詢失敗時只能顯示狀態碼、一句說明與服務商的簡短訊息，完整細節只進 kissLog。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import AiDictCont from "./AiDictCont";
import { apiDict } from "../../apis";
import { kissLog } from "../../libs/log";
import { createHttpError, REDACTED } from "../../libs/httpError";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiDict: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => require("../../config").newI18n("zh_TW"),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

jest.mock(
  "react-markdown",
  () =>
    ({ children }) =>
      children
);
jest.mock("./AudioBtn", () => ({ BrowserTtsBtn: () => null }));
jest.mock("./CopyBtn", () => () => null);

const PATH_TOKEN = "PATHTOKEN-AIDICT-42";
const RELAY_URL = `https://llm-relay.example/${PATH_TOKEN}/v1/chat/completions`;
const AI_KEY = "sk-proj-FAKE-AIDICT-KEY-0123456789";

const aiApi = {
  apiSlug: "relay-ai",
  apiType: "OpenAI",
  url: RELAY_URL,
  key: AI_KEY,
  dictPrompt: "prompt",
};

const fakeResponse = ({ url, status, statusText = "", body }) => ({
  url,
  status,
  statusText,
  text: () =>
    Promise.resolve(typeof body === "string" ? body : JSON.stringify(body)),
});

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
  });
}

function renderAiDictCont(text) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <AiDictCont text={text} fromLang="en" toLang="zh-TW" apiSetting={aiApi} />
    );
  });

  return { container, root };
}

describe("AiDictCont error display", () => {
  let mounted;

  beforeEach(() => {
    apiDict.mockReset();
    kissLog.mockClear();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    act(() => {
      mounted?.root.unmount();
    });
    mounted = null;
  });

  test("shows only the status and provider message, with the key redacted", async () => {
    apiDict.mockRejectedValueOnce(
      await createHttpError(
        fakeResponse({
          url: RELAY_URL,
          status: 503,
          statusText: "Service Unavailable",
          body: { error: { message: `upstream rejected ${AI_KEY}` } },
        })
      )
    );

    mounted = renderAiDictCont("library");
    await flushEffects();

    const alert = mounted.container.querySelector('[role="alert"]');
    expect(alert.textContent).toBe(
      `翻譯失敗（HTTP 503）\n服務商暫時無法處理，請稍候再試。\n服務商訊息：upstream rejected ${REDACTED}`
    );
    expect(mounted.container.textContent).not.toContain(PATH_TOKEN);
    expect(mounted.container.textContent).not.toContain("llm-relay");
    expect(mounted.container.textContent).not.toContain("Service Unavailable");
  });

  test("logs the full detail to kissLog without the key", async () => {
    apiDict.mockRejectedValueOnce(new Error(`connect failed ${AI_KEY}`));

    mounted = renderAiDictCont("bookshelf");
    await flushEffects();

    const [, logText] = kissLog.mock.calls.find(
      ([label]) => label === "ai dict error: "
    );
    expect(logText).toContain("connect failed");
    expect(logText).not.toContain(AI_KEY);
  });

  test("shows the generic line for a userscript GM error event", async () => {
    apiDict.mockRejectedValueOnce({
      error: "x",
      status: 0,
      finalUrl: RELAY_URL,
    });

    mounted = renderAiDictCont("reading room");
    await flushEffects();

    expect(mounted.container.querySelector('[role="alert"]').textContent).toBe(
      "翻譯失敗"
    );
  });
});
