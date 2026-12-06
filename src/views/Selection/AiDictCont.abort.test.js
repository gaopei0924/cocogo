/**
 * AI 字典：換字或關框、而且沒有別的元件在等同一個請求時，取消還在生成的舊請求（以前會一直跑完、繼續花額度）；
 * 同一個請求被下一次 effect 接手（React StrictMode、重新渲染）時不能取消。
 * 失敗時錯誤說明下方有「重試」，按一次再送一次。
 */
import { StrictMode, act } from "react";
import { createRoot } from "react-dom/client";
import AiDictCont from "./AiDictCont";
import { apiDict } from "../../apis";
import { createHttpError } from "../../libs/httpError";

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

const aiApi = {
  apiSlug: "openai-abort-test",
  apiType: "OpenAI",
  key: "sk-test-aidict",
  dictPrompt: "prompt",
};

// 每個測試用不同的字，模組層的 pendingRequests 不會互相影響
let wordSeq = 0;
const nextWord = () => `word${(wordSeq += 1)}`;

// 不會自己結束的請求：記下收到的 signal，取消時跟真的 apiDict 一樣丟 AbortError
const hangingRequest = () => {
  const calls = [];
  apiDict.mockImplementation(
    ({ signal, text }) =>
      new Promise((resolve, reject) => {
        calls.push({ text, signal, resolve });
        signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError"))
        );
      })
  );
  return calls;
};

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

function mount(ui) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(ui));
  return { container, root };
}

const dict = (text, props = {}) => (
  <AiDictCont
    text={text}
    fromLang="en"
    toLang="zh-TW"
    apiSetting={aiApi}
    {...props}
  />
);

describe("AiDictCont cancels requests nobody waits for", () => {
  beforeEach(() => {
    apiDict.mockReset();
    document.body.innerHTML = "";
  });

  test("passes a signal and aborts it when the box closes", async () => {
    const calls = hangingRequest();
    const { root } = mount(dict(nextWord()));

    expect(calls).toHaveLength(1);
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].signal.aborted).toBe(false);

    act(() => root.unmount());
    await flush();

    expect(calls[0].signal.aborted).toBe(true);
  });

  test("switching to another word aborts the old request and sends the new one", async () => {
    const calls = hangingRequest();
    const first = nextWord();
    const second = nextWord();
    const { root } = mount(dict(first));

    act(() => root.render(dict(second)));
    await flush();

    expect(calls.map((call) => call.text)).toEqual([first, second]);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(false);

    act(() => root.unmount());
  });

  test("keeps the request running while another box still waits for it", async () => {
    const calls = hangingRequest();
    const word = nextWord();
    const a = mount(dict(word));
    const b = mount(dict(word));

    expect(calls).toHaveLength(1);

    act(() => a.root.unmount());
    await flush();
    expect(calls[0].signal.aborted).toBe(false);

    await act(async () => {
      calls[0].resolve("## shared");
      await Promise.resolve();
    });
    expect(b.container.textContent).toContain("## shared");

    act(() => b.root.unmount());
    await flush();
    expect(calls[0].signal.aborted).toBe(false);
  });

  test("StrictMode's second effect run takes over the request instead of cancelling it", async () => {
    const calls = hangingRequest();
    const { container, root } = mount(
      <StrictMode>{dict(nextWord())}</StrictMode>
    );
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0].signal.aborted).toBe(false);

    await act(async () => {
      calls[0].resolve("## strict");
      await Promise.resolve();
    });
    expect(container.textContent).toContain("## strict");

    act(() => root.unmount());
  });

  test("the same word looked up again after a cancel sends a fresh request", async () => {
    const calls = hangingRequest();
    const word = nextWord();
    const first = mount(dict(word));
    act(() => first.root.unmount());
    await flush();

    const second = mount(dict(word));
    await flush();

    expect(calls).toHaveLength(2);
    expect(calls[1].signal.aborted).toBe(false);
    await act(async () => {
      calls[1].resolve("## again");
      await Promise.resolve();
    });
    expect(second.container.textContent).toContain("## again");

    act(() => second.root.unmount());
  });
});

describe("AiDictCont retry", () => {
  beforeEach(() => {
    apiDict.mockReset();
    document.body.innerHTML = "";
  });

  const retryButton = (container) =>
    [...container.querySelectorAll("button")].find((button) =>
      button.textContent.includes("重試")
    );

  test("one click asks again and shows the dictionary", async () => {
    apiDict
      .mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"))
      .mockResolvedValueOnce("## library");
    const word = nextWord();
    const { container, root } = mount(dict(word));
    await flush();

    const button = retryButton(container);
    expect(button).toBeDefined();
    expect(container.querySelector('[role="alert"]').textContent).not.toContain(
      "重試"
    );

    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flush();

    expect(apiDict).toHaveBeenCalledTimes(2);
    expect(apiDict.mock.calls[1][0]).toMatchObject({
      text: word,
      fromLang: "en",
      toLang: "zh-TW",
    });
    expect(container.textContent).toContain("## library");
    expect(container.querySelector('[role="alert"]')).toBeNull();

    act(() => root.unmount());
  });

  test("a keyboard retry keeps focus in the dictionary area", async () => {
    apiDict
      .mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"))
      .mockResolvedValueOnce("## library");
    const { container, root } = mount(dict(nextWord()));
    await flush();

    const button = retryButton(container);
    button.focus();
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flush();

    expect(container.textContent).toContain("## library");
    expect(document.activeElement).toBe(container);

    act(() => root.unmount());
  });

  test("no retry for a wrong key", async () => {
    apiDict.mockRejectedValueOnce(
      await createHttpError({
        url: "https://api.openai.com/v1/chat/completions",
        status: 401,
        statusText: "",
        text: () => Promise.resolve('{"error":{"message":"bad key"}}'),
      })
    );
    const { container, root } = mount(dict(nextWord()));
    await flush();

    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(retryButton(container)).toBeUndefined();

    act(() => root.unmount());
  });
});
