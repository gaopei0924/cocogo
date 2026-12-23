import { act } from "react";
import { createRoot } from "react-dom/client";
import TranCont from "./TranCont";
import { apiTranslate } from "../../apis";
import { TRANBOX_RESULT_ATTR } from "../../libs/tranboxResult";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiTranslate: jest.fn(),
}));

jest.mock("../../config", () => ({
  API_SPE_TYPES: {
    ai: new Set(["OpenAI"]),
    stream: new Set(["OpenAI"]),
  },
  OPT_TRANS_BUILTINAI: "BuiltinAI",
  OPT_TRANS_GOOGLE: "Google",
  OPT_TRANS_GOOGLE_2: "Google2",
  isKeyFallbackEnabled: (setting) => setting?.fallbackOnMissingKey !== false,
  // 真的 isKeyFallbackActive：開關打開而且同意使用第三方服務（見 config/setting.js）
  isKeyFallbackActive: (setting) =>
    setting?.fallbackOnMissingKey !== false &&
    setting?.thirdPartyConsent === "granted",
  // apis/keyFallback.js 用真的判斷：OpenAI 需要金鑰，沒填就會改用 Google 2
  DEFAULT_API_LIST: [],
  DEFAULT_API_SETTING: {
    apiSlug: "Google2",
    apiName: "Google2",
    apiType: "Google2",
  },
}));

// 需要代入服務名稱的文案給可辨識的替身，其餘直接回傳鍵名
const mockMessages = {
  key_fallback_service: "Google 翻譯（{name} 尚未設定金鑰）",
};
jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => mockMessages[key] ?? key,
}));

let mockSetting = {};
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting }),
}));

// 失敗時的「打開 API 設定」在 ServiceError.test.js 測；這裡的 config 替身不含它要用的常數
jest.mock("../../libs/openOptions", () => ({ openOptions: jest.fn() }));

jest.mock("./CopyBtn", () => {
  const React = require("react");

  return ({ text }) =>
    React.createElement(
      "button",
      { type: "button", "data-copy-text": text },
      "copy"
    );
});

/**
 * 创建一个可由测试主动 resolve/reject 的 Promise。
 *
 * @returns {{promise: Promise<unknown>, resolve: Function, reject: Function}} 可控 Promise 句柄。
 */
function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

/**
 * 将 React effect 与 Promise 微任务推进到稳定状态。
 *
 * @returns {Promise<void>} 等待队列清空的 Promise。
 */
async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
  });
}

/**
 * 取得譯文閱讀區塊（帶 lang 屬性的元素）。
 *
 * @param {HTMLElement} container 渲染容器。
 * @returns {HTMLElement|null} 譯文區塊。
 */
const getResultBlock = (container) => container.querySelector("[lang]");

/**
 * 取得畫面上顯示的譯文；還沒有譯文區塊時視為空字串。
 *
 * @param {HTMLElement} container 渲染容器。
 * @returns {string} 目前顯示的譯文。
 */
const getResultText = (container) =>
  getResultBlock(container)?.textContent ?? "";

// 填好金鑰的 OpenAI，翻譯不會改用 Google（沒填金鑰的情況見最後的 key fallback 測試）
const baseApiSetting = {
  apiSlug: "openai",
  apiName: "OpenAI",
  apiType: "OpenAI",
  key: "sk-test",
  useStream: true,
  useBatchFetch: true,
  streamRenderMode: "realtime",
};

const google2ApiSetting = {
  ...baseApiSetting,
  apiSlug: "google2",
  apiName: "Google2",
  apiType: "Google2",
  useStream: false,
};

const googleApiSetting = {
  ...baseApiSetting,
  apiSlug: "google",
  apiName: "Google",
  apiType: "Google",
  useStream: false,
};

const builtinApiSetting = {
  ...baseApiSetting,
  apiSlug: "builtinai",
  apiName: "BuiltinAI",
  apiType: "BuiltinAI",
  useStream: false,
};

const microsoftApiSetting = {
  ...baseApiSetting,
  apiSlug: "microsoft",
  apiName: "Microsoft",
  apiType: "Microsoft",
  useStream: false,
};

/**
 * 渲染划词翻译结果组件。
 *
 * @param {Object} props 覆盖默认组件参数。
 * @returns {{container: HTMLElement, root: Object}} React 根节点与容器。
 */
function renderTranCont(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <TranCont
        text="hello"
        fromLang="auto"
        toLang="zh-CN"
        apiSlug="openai"
        transApis={[baseApiSetting]}
        {...props}
      />
    );
  });

  return { container, root };
}

// 這些測試沿用「使用者已同意使用第三方服務」，Google 備援照開關決定；沒同意的情況另外測
const CONSENTED = { thirdPartyConsent: "granted" };

describe("TranCont", () => {
  beforeEach(() => {
    apiTranslate.mockReset();
    document.body.innerHTML = "";
    mockSetting = { ...CONSENTED };
  });

  test("renders streaming chunks before the final translation", async () => {
    const deferred = createDeferred();
    apiTranslate.mockReturnValueOnce(deferred.promise);

    const { container, root } = renderTranCont();
    await flushEffects();

    expect(getResultText(container)).toBe("");

    await act(async () => {
      // 模拟底层 SSE 增量返回，输出框应立即展示已经到达的部分译文。
      apiTranslate.mock.calls[0][0].onStreamChunk({
        text: "阶段译文",
        isComplete: false,
      });
    });
    expect(getResultText(container)).toBe("阶段译文");

    await act(async () => {
      deferred.resolve({ trText: "最终译文" });
      await deferred.promise;
    });
    expect(getResultText(container)).toBe("最终译文");

    act(() => {
      root.unmount();
    });
  });

  test("preserves line breaks and decodes HTML entities for Google2", async () => {
    apiTranslate.mockResolvedValueOnce({
      trText:
        "First isn&#39;t &quot;plain&quot; &amp; simple<br><br> Second<br/>\tThird<br /> Fourth",
    });

    const { container, root } = renderTranCont({
      text: "First\n\nSecond\r\nThird\rFourth",
      apiSlug: "google2",
      transApis: [google2ApiSetting],
    });
    await flushEffects();

    expect(apiTranslate.mock.calls[0][0].text).toBe(
      "First<br><br>Second<br>Third<br>Fourth"
    );
    const expectedText =
      'First isn\'t "plain" & simple\n\nSecond\nThird\nFourth';
    expect(getResultText(container)).toBe(expectedText);
    expect(container.querySelector("[data-copy-text]").dataset.copyText).toBe(
      expectedText
    );

    act(() => {
      root.unmount();
    });
  });

  test("removes whitespace around Google line breaks", async () => {
    apiTranslate.mockResolvedValueOnce({
      trText: "First sentence. \n\n And you?\r\n\tWhat about her?",
    });

    const { container, root } = renderTranCont({
      text: "第一句。\n\n你呢？\n她呢？",
      apiSlug: "google",
      transApis: [googleApiSetting],
    });
    await flushEffects();

    expect(apiTranslate.mock.calls[0][0].text).toBe(
      "第一句。\n\n你呢？\n她呢？"
    );
    expect(getResultText(container)).toBe(
      "First sentence.\n\nAnd you?\nWhat about her?"
    );

    act(() => {
      root.unmount();
    });
  });

  test("does not normalize HTML entities or line breaks for other APIs", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "A&amp;B<br>C" });

    const { container, root } = renderTranCont({ text: "A\nB" });
    await flushEffects();

    expect(apiTranslate.mock.calls[0][0].text).toBe("A\nB");
    expect(getResultText(container)).toBe("A&amp;B<br>C");

    act(() => {
      root.unmount();
    });
  });

  test("restores escaped line breaks from AI when the source has line breaks", async () => {
    apiTranslate.mockResolvedValueOnce({
      trText: "First\\n\\nSecond\\r\\nThird",
    });

    const { container, root } = renderTranCont({
      text: "First\n\nSecond\nThird",
    });
    await flushEffects();

    expect(getResultText(container)).toBe("First\n\nSecond\nThird");

    act(() => {
      root.unmount();
    });
  });

  test("keeps real AI line breaks and escaped text without multiline source unchanged", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "First\n\nSecond" });

    const first = renderTranCont({ text: "First\n\nSecond" });
    await flushEffects();
    expect(getResultText(first.container)).toBe("First\n\nSecond");
    act(() => {
      first.root.unmount();
    });

    apiTranslate.mockResolvedValueOnce({ trText: "Use \\n in code" });
    const second = renderTranCont({ text: "Use a newline escape in code" });
    await flushEffects();
    expect(getResultText(second.container)).toBe("Use \\n in code");
    act(() => {
      second.root.unmount();
    });
  });

  test("does not restore escaped line breaks for non-AI APIs", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "First\\nSecond" });

    const { container, root } = renderTranCont({
      text: "First\nSecond",
      apiSlug: "microsoft",
      transApis: [microsoftApiSetting],
    });
    await flushEffects();

    expect(getResultText(container)).toBe("First\\nSecond");

    act(() => {
      root.unmount();
    });
  });

  test("translates BuiltinAI text fragments and preserves mixed line breaks", async () => {
    apiTranslate.mockImplementation(async ({ text }) => ({
      trText: `translated:${text}`,
    }));

    const { container, root } = renderTranCont({
      text: "First\n\nSecond\r\nThird\rFourth",
      apiSlug: "builtinai",
      transApis: [builtinApiSetting],
    });
    await flushEffects();

    expect(apiTranslate.mock.calls.map(([args]) => args.text)).toEqual([
      "First",
      "Second",
      "Third",
      "Fourth",
    ]);
    expect(
      new Set(apiTranslate.mock.calls.map(([args]) => args.signal)).size
    ).toBe(1);
    expect(getResultText(container)).toBe(
      "translated:First\n\ntranslated:Second\ntranslated:Third\ntranslated:Fourth"
    );

    act(() => {
      root.unmount();
    });
  });

  test("shows a BuiltinAI fragment error without rendering a partial result", async () => {
    apiTranslate.mockImplementation(async ({ text }) => {
      if (text === "Second") {
        throw new Error("fragment failed");
      }
      return { trText: `translated:${text}` };
    });

    const { container, root } = renderTranCont({
      text: "First\nSecond",
      apiSlug: "builtinai",
      transApis: [builtinApiSetting],
    });
    await flushEffects();

    expect(getResultText(container)).toBe("");
    expect(container.textContent).toContain("fragment failed");

    act(() => {
      root.unmount();
    });
  });

  test("aborts every BuiltinAI fragment request on unmount", async () => {
    const first = createDeferred();
    const second = createDeferred();
    apiTranslate
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { root } = renderTranCont({
      text: "First\nSecond",
      apiSlug: "builtinai",
      transApis: [builtinApiSetting],
    });
    await flushEffects();

    const signals = apiTranslate.mock.calls.map(([args]) => args.signal);
    act(() => {
      root.unmount();
    });
    expect(signals.every((signal) => signal.aborted)).toBe(true);

    await act(async () => {
      first.resolve({ trText: "translated:First" });
      second.resolve({ trText: "translated:Second" });
      await Promise.all([first.promise, second.promise]);
    });
  });

  test("does not pass stream callback when stream rendering is disabled", async () => {
    const disabledByMode = {
      ...baseApiSetting,
      streamRenderMode: "disabled",
    };
    apiTranslate.mockResolvedValueOnce({ trText: "完整译文" });

    const rendered = renderTranCont({ transApis: [disabledByMode] });
    await flushEffects();

    expect(apiTranslate.mock.calls[0][0].onStreamChunk).toBeUndefined();

    act(() => {
      rendered.root.unmount();
    });

    apiTranslate.mockResolvedValueOnce({ trText: "完整译文" });
    const disabledByUseStream = {
      ...baseApiSetting,
      useStream: false,
    };
    const second = renderTranCont({ transApis: [disabledByUseStream] });
    await flushEffects();

    expect(apiTranslate.mock.calls[1][0].onStreamChunk).toBeUndefined();

    act(() => {
      second.root.unmount();
    });
  });

  test("passes stream callback when batch fetch is disabled", async () => {
    const nonBatchStream = {
      ...baseApiSetting,
      useBatchFetch: false,
    };
    apiTranslate.mockResolvedValueOnce({ trText: "完整译文" });

    const rendered = renderTranCont({ transApis: [nonBatchStream] });
    await flushEffects();

    expect(apiTranslate.mock.calls[0][0].onStreamChunk).toEqual(
      expect.any(Function)
    );

    act(() => {
      rendered.root.unmount();
    });
  });

  test("aborts stale request and prevents stale result overwrite", async () => {
    const first = createDeferred();
    const second = createDeferred();
    apiTranslate
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { container, root } = renderTranCont();
    await flushEffects();

    act(() => {
      root.render(
        <TranCont
          text="world"
          fromLang="auto"
          toLang="zh-CN"
          apiSlug="openai"
          transApis={[baseApiSetting]}
        />
      );
    });
    await flushEffects();

    expect(apiTranslate.mock.calls[0][0].signal.aborted).toBe(true);

    await act(async () => {
      // 旧请求即使晚返回，也不能覆盖新请求的最终译文。
      first.resolve({ trText: "旧译文" });
      await first.promise;
      second.resolve({ trText: "新译文" });
      await second.promise;
    });

    expect(getResultText(container)).toBe("新译文");

    act(() => {
      root.unmount();
    });
  });

  // 設定頁改了任何一個服務，翻譯框的 transApis 整份換成新的物件（見 libs/tranbox.js）
  test("a new transApis list where only another service changed does not translate again", async () => {
    apiTranslate.mockResolvedValue({ trText: "你好" });
    const { container, root } = renderTranCont({
      transApis: [baseApiSetting, googleApiSetting],
    });
    await flushEffects();
    expect(apiTranslate).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(
        <TranCont
          text="hello"
          fromLang="auto"
          toLang="zh-CN"
          apiSlug="openai"
          transApis={[
            { ...baseApiSetting },
            { ...googleApiSetting, apiName: "Google (renamed)" },
          ]}
        />
      );
    });
    await flushEffects();

    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].signal.aborted).toBe(false);
    expect(getResultText(container)).toBe("你好");

    act(() => {
      root.unmount();
    });
  });

  test("a change to this column's own service translates again with it", async () => {
    apiTranslate.mockResolvedValue({ trText: "你好" });
    const { root } = renderTranCont({
      transApis: [baseApiSetting, googleApiSetting],
    });
    await flushEffects();
    expect(apiTranslate).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(
        <TranCont
          text="hello"
          fromLang="auto"
          toLang="zh-CN"
          apiSlug="openai"
          transApis={[
            { ...baseApiSetting, model: "another-model" },
            { ...googleApiSetting },
          ]}
        />
      );
    });
    await flushEffects();

    expect(apiTranslate).toHaveBeenCalledTimes(2);
    expect(apiTranslate.mock.calls[1][0].apiSetting.model).toBe(
      "another-model"
    );

    act(() => {
      root.unmount();
    });
  });

  test("aborts active request when component unmounts", async () => {
    const deferred = createDeferred();
    apiTranslate.mockReturnValueOnce(deferred.promise);

    const { root } = renderTranCont();
    await flushEffects();

    const signal = apiTranslate.mock.calls[0][0].signal;
    expect(signal.aborted).toBe(false);

    act(() => {
      root.unmount();
    });

    expect(signal.aborted).toBe(true);

    await act(async () => {
      deferred.resolve({ trText: "卸载后的译文" });
      await deferred.promise;
    });
  });
  test("譯文以閱讀區塊呈現，不再是看起來可編輯的輸入框", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "第一行\n第二行" });

    const { container, root } = renderTranCont({ toLang: "zh-TW" });
    await flushEffects();

    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector("input")).toBeNull();

    const block = getResultBlock(container);
    expect(block.getAttribute("lang")).toBe("zh-TW");
    expect(block.textContent).toBe("第一行\n第二行");
    const blockStyle = window.getComputedStyle(block);
    expect(blockStyle.lineHeight).toBe("1.75");
    expect(blockStyle.whiteSpace).toBe("pre-wrap");

    // 服務名稱仍然看得到，複製鈕拿到的是完整譯文
    expect(container.textContent).toContain("OpenAI");
    expect(container.querySelector("[data-copy-text]").dataset.copyText).toBe(
      "第一行\n第二行"
    );

    act(() => {
      root.unmount();
    });
  });

  test("翻譯失敗時以錯誤提示呈現，不顯示譯文區塊", async () => {
    apiTranslate.mockRejectedValueOnce(new Error("quota exceeded"));

    const { container, root } = renderTranCont({ toLang: "zh-TW" });
    await flushEffects();

    expect(container.querySelector('[role="alert"]').textContent).toContain(
      "quota exceeded"
    );
    expect(getResultBlock(container)).toBeNull();

    act(() => {
      root.unmount();
    });
  });

  test("精簡模式的譯文也標上目標語言", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "精簡譯文" });

    const { container, root } = renderTranCont({
      toLang: "zh-TW",
      simpleStyle: true,
    });
    await flushEffects();

    const block = getResultBlock(container);
    expect(block.getAttribute("lang")).toBe("zh-TW");
    expect(block.textContent).toBe("精簡譯文");

    act(() => {
      root.unmount();
    });
  });

  // 框太矮自動收起選單時，使用者沒有要精簡：同一頁有的句子有複製、有的沒有，會以為壞了
  test("精簡模式：使用者自己選的不顯示複製；框太矮自動收起來的留著，複製到的就是譯文", async () => {
    apiTranslate.mockResolvedValue({ trText: "一句譯文" });

    const chosen = renderTranCont({ simpleStyle: true });
    await flushEffects();
    expect(chosen.container.querySelector("[data-copy-text]")).toBeNull();
    act(() => chosen.root.unmount());

    const auto = renderTranCont({ simpleStyle: true, showCopy: true });
    await flushEffects();
    expect(getResultText(auto.container)).toBe("一句譯文");
    expect(
      auto.container.querySelector("[data-copy-text]").dataset.copyText
    ).toBe("一句譯文");
    act(() => auto.root.unmount());
  });

  test.each([
    ["一般模式", false],
    ["精簡模式", true],
  ])(
    "%s的譯文區塊帶有標記，劃詞流程才能略過在譯文裡的選字",
    async (_, simpleStyle) => {
      apiTranslate.mockResolvedValueOnce({ trText: "譯文" });

      const { container, root } = renderTranCont({ simpleStyle });
      await flushEffects();

      expect(getResultBlock(container).hasAttribute(TRANBOX_RESULT_ATTR)).toBe(
        true
      );

      act(() => {
        root.unmount();
      });
    }
  );

  /**
   * 模擬串流先送出部分譯文、接著連線中斷的情況。
   *
   * @param {Object} props 覆蓋預設組件參數。
   * @returns {Promise<{container: HTMLElement, root: Object}>} 渲染結果。
   */
  async function renderStreamThenFail(props = {}) {
    const deferred = createDeferred();
    apiTranslate.mockReturnValueOnce(deferred.promise);

    const rendered = renderTranCont(props);
    await flushEffects();

    await act(async () => {
      apiTranslate.mock.calls[0][0].onStreamChunk({
        text: "已收到的部分譯文",
        isComplete: false,
      });
    });
    await act(async () => {
      deferred.reject(new Error("network lost"));
      await deferred.promise.catch(() => {});
    });

    return rendered;
  }

  test("串流中途失敗時，已收到的譯文和錯誤提示都留在畫面上，複製到的就是看到的內容", async () => {
    const { container, root } = await renderStreamThenFail();

    expect(getResultText(container)).toBe("已收到的部分譯文");
    expect(container.querySelector('[role="alert"]').textContent).toContain(
      "network lost"
    );
    expect(container.querySelector("[data-copy-text]").dataset.copyText).toBe(
      "已收到的部分譯文"
    );

    act(() => {
      root.unmount();
    });
  });

  test("精簡模式串流中途失敗時，也保留已收到的譯文並顯示錯誤", async () => {
    const { container, root } = await renderStreamThenFail({
      simpleStyle: true,
    });

    expect(getResultText(container)).toBe("已收到的部分譯文");
    expect(container.querySelector('[role="alert"]').textContent).toContain(
      "network lost"
    );

    act(() => {
      root.unmount();
    });
  });
});

// 選用的服務沒填金鑰時，apiTranslate 會改用 Google 翻譯；畫面要標出文字實際送往的服務
describe("TranCont key fallback", () => {
  // 需要金鑰卻沒填的服務：apiTranslate 會改用 Google 翻譯
  const keylessApiSetting = { ...baseApiSetting, key: "" };

  const renderKeyless = (props = {}) =>
    renderTranCont({ transApis: [keylessApiSetting], ...props });

  const rerender = (root, apiSetting) => {
    act(() => {
      root.render(
        <TranCont
          text="hello"
          fromLang="auto"
          toLang="zh-CN"
          apiSlug="openai"
          transApis={[apiSetting]}
        />
      );
    });
  };

  const GOOGLE_LABEL = "translated_text · Google 翻譯（OpenAI 尚未設定金鑰）";

  beforeEach(() => {
    apiTranslate.mockReset();
    document.body.innerHTML = "";
    mockSetting = { ...CONSENTED };
  });

  test("names Google while the text is on its way there", async () => {
    const deferred = createDeferred();
    apiTranslate.mockReturnValueOnce(deferred.promise);

    const { container, root } = renderKeyless();
    await flushEffects();
    // 送出當下文字就已經往 Google 去了，載入中也不能標成使用者選的服務
    expect(container.textContent).toContain(GOOGLE_LABEL);
    expect(container.textContent).not.toContain("translated_text · OpenAI");

    await act(async () => {
      deferred.resolve({ trText: "你好" });
      await deferred.promise;
    });

    expect(getResultText(container)).toBe("你好");
    expect(container.textContent).toContain(GOOGLE_LABEL);

    act(() => {
      root.unmount();
    });
  });

  test("still names Google when the Google request fails", async () => {
    apiTranslate.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const { container, root } = renderKeyless();
    await flushEffects();

    expect(container.textContent).toContain("Failed to fetch");
    expect(container.textContent).toContain(GOOGLE_LABEL);
    expect(container.textContent).not.toContain("translated_text · OpenAI");

    act(() => {
      root.unmount();
    });
  });

  test("keeps the chosen service name when it has a key", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "你好" });

    const { container, root } = renderTranCont();
    await flushEffects();

    expect(container.textContent).toContain("translated_text · OpenAI");
    expect(container.textContent).not.toContain("Google 翻譯");

    act(() => {
      root.unmount();
    });
  });

  test("inserts the service name literally", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "你好" });

    const { container, root } = renderKeyless({
      transApis: [{ ...keylessApiSetting, apiName: "A$&B" }],
    });
    await flushEffects();

    expect(container.textContent).toContain("Google 翻譯（A$&B 尚未設定金鑰）");

    act(() => {
      root.unmount();
    });
  });

  test("still says the text went to Google in the simple style", async () => {
    apiTranslate.mockRejectedValueOnce(new Error("Failed to fetch"));

    const { container, root } = renderKeyless({ simpleStyle: true });
    await flushEffects();

    expect(container.textContent).toContain("Failed to fetch");
    expect(container.textContent).toContain(
      "Google 翻譯（OpenAI 尚未設定金鑰）"
    );

    act(() => {
      root.unmount();
    });
  });

  test("shows no service line in the simple style otherwise", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "你好" });

    const { container, root } = renderTranCont({ simpleStyle: true });
    await flushEffects();

    expect(container.textContent).not.toContain("Google 翻譯");

    act(() => {
      root.unmount();
    });
  });

  test("drops the Google label once the switch is turned off", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "你好" });
    const { container, root } = renderKeyless();
    await flushEffects();
    expect(container.textContent).toContain(GOOGLE_LABEL);

    mockSetting = { ...CONSENTED, fallbackOnMissingKey: false };
    apiTranslate.mockRejectedValueOnce(new Error("401 missing key"));
    rerender(root, keylessApiSetting);
    await flushEffects();

    expect(apiTranslate.mock.calls[1][0].fallbackOnMissingKey).toBe(false);
    expect(container.textContent).toContain("401 missing key");
    expect(container.textContent).toContain("translated_text · OpenAI");
    expect(container.textContent).not.toContain("Google 翻譯");

    act(() => {
      root.unmount();
    });
  });

  test("drops the Google label once a key is added", async () => {
    apiTranslate.mockResolvedValueOnce({ trText: "你好" });
    const { container, root } = renderKeyless();
    await flushEffects();
    expect(container.textContent).toContain(GOOGLE_LABEL);

    apiTranslate.mockResolvedValueOnce({ trText: "哈囉" });
    rerender(root, baseApiSetting);
    await flushEffects();

    expect(getResultText(container)).toBe("哈囉");
    expect(container.textContent).toContain("translated_text · OpenAI");
    expect(container.textContent).not.toContain("Google 翻譯");

    act(() => {
      root.unmount();
    });
  });

  // 設定頁切換「使用第三方服務」時，翻譯框的設定會即時換成新的（見 hooks/Storage.js）
  test("a column with a key keeps its request when third-party consent changes", async () => {
    const deferred = createDeferred();
    apiTranslate.mockReturnValueOnce(deferred.promise);
    mockSetting = { thirdPartyConsent: "denied" };

    const { container, root } = renderTranCont();
    await flushEffects();
    expect(apiTranslate).toHaveBeenCalledTimes(1);

    mockSetting = { ...CONSENTED };
    rerender(root, { ...baseApiSetting });
    await flushEffects();

    // 有金鑰的服務不受備援開關影響：串流不能被中斷、也不能再送一次
    expect(apiTranslate).toHaveBeenCalledTimes(1);
    expect(apiTranslate.mock.calls[0][0].signal.aborted).toBe(false);

    await act(async () => {
      deferred.resolve({ trText: "你好" });
      await deferred.promise;
    });
    expect(getResultText(container)).toBe("你好");

    act(() => {
      root.unmount();
    });
  });

  test("a column without a key translates again once consent is granted", async () => {
    mockSetting = { thirdPartyConsent: "denied" };
    apiTranslate.mockRejectedValueOnce(new Error("401 missing key"));

    const { container, root } = renderKeyless();
    await flushEffects();
    expect(apiTranslate.mock.calls[0][0].fallbackOnMissingKey).toBe(false);
    expect(container.textContent).toContain("401 missing key");

    mockSetting = { ...CONSENTED };
    apiTranslate.mockResolvedValueOnce({ trText: "你好" });
    rerender(root, { ...keylessApiSetting });
    await flushEffects();

    expect(apiTranslate).toHaveBeenCalledTimes(2);
    expect(apiTranslate.mock.calls[1][0].fallbackOnMissingKey).toBe(true);
    expect(getResultText(container)).toBe("你好");
    expect(container.textContent).toContain(GOOGLE_LABEL);

    act(() => {
      root.unmount();
    });
  });

  test.each([
    ["an old setting without the switch", { ...CONSENTED }, true],
    ["the switch on", { ...CONSENTED, fallbackOnMissingKey: true }, true],
    ["the switch off", { ...CONSENTED, fallbackOnMissingKey: false }, false],
    // 還沒同意（或拒絕）使用第三方服務：開關開著也不改用 Google
    ["the switch on but no consent yet", { fallbackOnMissingKey: true }, false],
    [
      "the switch on but consent declined",
      { fallbackOnMissingKey: true, thirdPartyConsent: "denied" },
      false,
    ],
  ])(
    "passes the user's choice to apiTranslate with %s",
    async (_, setting, expected) => {
      mockSetting = setting;
      apiTranslate.mockResolvedValueOnce({ trText: "你好" });

      const { root } = renderTranCont();
      await flushEffects();

      expect(apiTranslate.mock.calls[0][0].fallbackOnMissingKey).toBe(expected);

      act(() => {
        root.unmount();
      });
    }
  );
});
