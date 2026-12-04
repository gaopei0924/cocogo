import { act } from "react";
import { createRoot } from "react-dom/client";
import TranForm from "./TranForm";
import { apiDict } from "../../apis";
import { subscribeAddWord } from "../../libs/addWordChannel";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiDict: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key, fallback) => fallback || key,
}));

jest.mock("../../libs/detect", () => ({
  tryDetectLang: jest.fn(async () => "en"),
}));

jest.mock("react-markdown", () => {
  const React = require("react");

  return ({ children }) => React.createElement("div", null, children);
});

jest.mock("./TranCont", () => {
  const React = require("react");

  return ({ apiSlug, fromLang, toLang }) =>
    React.createElement("div", {
      "data-testid": "tran-cont",
      "data-api-slug": apiSlug,
      "data-from-lang": fromLang,
      "data-to-lang": toLang,
    });
});

jest.mock("./DictCont", () => {
  const React = require("react");

  return () => React.createElement("div", { "data-testid": "default-dict" });
});

jest.mock("./Zdic", () => () => null);
jest.mock("./SugCont", () => {
  const React = require("react");
  return () => React.createElement("div", { "data-testid": "suggestions" });
});
// 字典、漢典與輸入建議要使用者同意使用第三方服務才會查（見 config/setting.js）；
// 這裡的測試預設已同意，沒同意的情況在最下面另外測
let mockSetting = { thirdPartyConsent: "granted" };
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting }),
}));

jest.mock("./AudioBtn", () => {
  const React = require("react");

  return {
    BrowserTtsBtn: () =>
      React.createElement("button", { type: "button" }, "speak"),
  };
});

jest.mock("./CopyBtn", () => {
  const React = require("react");

  return () => React.createElement("button", { type: "button" }, "copy");
});

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function renderTranForm(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <TranForm
        text="library"
        setText={jest.fn()}
        apiSlugs={[]}
        fromLang="en"
        toLang="zh-CN"
        toLang2="-"
        transApis={[
          {
            apiSlug: "openai",
            apiName: "OpenAI",
            apiType: "OpenAI",
            dictPrompt: "Dictionary prompt",
          },
        ]}
        simpleStyle
        langDetector="-"
        enDict="Bing"
        enSug="-"
        aiDictApiSlug="openai"
        selectionContext="The library is open."
        {...props}
      />
    );
  });

  return { container, root };
}

describe("TranForm AI dictionary tab", () => {
  beforeEach(() => {
    apiDict.mockReset();
    apiDict.mockResolvedValue("## library");
    document.body.innerHTML = "";
  });

  test.each([true, false])(
    "opens the AI dictionary tab once with selection context when simpleStyle is %s",
    async (simpleStyle) => {
      const { container, root } = renderTranForm({ simpleStyle });
      await flushEffects();

      const tabs = container.querySelectorAll('[role="tab"]');
      expect(tabs).toHaveLength(2);
      expect(apiDict).not.toHaveBeenCalled();

      await act(async () => {
        tabs[1].dispatchEvent(
          new MouseEvent("click", { bubbles: true, button: 0 })
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(apiDict).toHaveBeenCalledTimes(1);
      expect(apiDict).toHaveBeenCalledWith(
        expect.objectContaining({
          text: "library",
          context: "The library is open.",
        })
      );

      act(() => {
        root.unmount();
      });
    }
  );

  test("keeps the AI dictionary tab selected when text changes", async () => {
    const { container, root } = renderTranForm();
    await flushEffects();

    let tabs = container.querySelectorAll('[role="tab"]');
    await act(async () => {
      tabs[1].dispatchEvent(
        new MouseEvent("click", { bubbles: true, button: 0 })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(apiDict).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(
        <TranForm
          text="baseline"
          setText={jest.fn()}
          apiSlugs={[]}
          fromLang="en"
          toLang="zh-CN"
          toLang2="-"
          transApis={[
            {
              apiSlug: "openai",
              apiName: "OpenAI",
              apiType: "OpenAI",
              dictPrompt: "Dictionary prompt",
            },
          ]}
          simpleStyle
          langDetector="-"
          enDict="Bing"
          enSug="-"
          aiDictApiSlug="openai"
          selectionContext="If you create a baseline at this point."
        />
      );
    });
    await flushEffects();

    tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(apiDict).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: "baseline",
        context: "If you create a baseline at this point.",
      })
    );

    act(() => {
      root.unmount();
    });
  });
});

describe("TranForm translation service selection", () => {
  beforeEach(() => {
    apiDict.mockReset();
    document.body.innerHTML = "";
  });

  test("keeps user-selected services when text changes", async () => {
    const setText = jest.fn();
    const transApis = [
      {
        apiSlug: "google",
        apiName: "Google",
        apiType: "Google",
      },
      {
        apiSlug: "openai",
        apiName: "OpenAI",
        apiType: "OpenAI",
      },
    ];
    const { container, root } = renderTranForm({
      text: "hello",
      setText,
      apiSlugs: ["google"],
      transApis,
      simpleStyle: false,
    });
    await flushEffects();

    expect(
      [...container.querySelectorAll('[data-testid="tran-cont"]')].map((el) =>
        el.getAttribute("data-api-slug")
      )
    ).toEqual(["google"]);

    const apiSlugsInput = container.querySelector('input[name="apiSlugs"]');
    const apiSlugsButton = apiSlugsInput
      .closest(".MuiInputBase-root")
      .querySelector(
        '[role="combobox"], [role="button"], [aria-haspopup="listbox"]'
      );
    await act(async () => {
      apiSlugsButton.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true })
      );
      await Promise.resolve();
    });

    await act(async () => {
      [...document.body.querySelectorAll('[role="option"]')]
        .find((option) => option.getAttribute("data-value") === "openai")
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    expect(
      [...container.querySelectorAll('[data-testid="tran-cont"]')].map((el) =>
        el.getAttribute("data-api-slug")
      )
    ).toEqual(["google", "openai"]);

    act(() => {
      root.render(
        <TranForm
          text="hello world"
          setText={setText}
          apiSlugs={["google"]}
          fromLang="en"
          toLang="zh-CN"
          toLang2="-"
          transApis={transApis}
          simpleStyle={false}
          langDetector="-"
          enDict="Bing"
          enSug="-"
          aiDictApiSlug="-"
        />
      );
    });
    await flushEffects();

    expect(
      [...container.querySelectorAll('[data-testid="tran-cont"]')].map((el) =>
        el.getAttribute("data-api-slug")
      )
    ).toEqual(["google", "openai"]);

    act(() => {
      root.unmount();
    });
  });
});

describe("🔒 TranForm 下拉選單的隱藏自動填入輸入框", () => {
  // 劃詞翻譯框掛在 open shadow root，防護罩不擋 input 事件；網頁改 MUI 隱藏輸入框的值再派送
  // input 事件，就能換掉翻譯服務或語言、讓框裡的文字用使用者的金鑰重新翻譯
  const nativeValueSetter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  ).set;

  const transApis = [
    { apiSlug: "google", apiName: "Google", apiType: "Google" },
    { apiSlug: "openai", apiName: "OpenAI", apiType: "OpenAI" },
  ];

  const tranConts = (container) =>
    [...container.querySelectorAll('[data-testid="tran-cont"]')].map((el) => ({
      apiSlug: el.getAttribute("data-api-slug"),
      fromLang: el.getAttribute("data-from-lang"),
      toLang: el.getAttribute("data-to-lang"),
    }));

  beforeEach(() => {
    apiDict.mockReset();
    document.body.innerHTML = "";
  });

  test.each([
    ["apiSlugs", "openai"],
    ["fromLang", "ja"],
    ["toLang", "en"],
  ])(
    "網頁偽造 %s 的 input 事件不會改設定、不會重新翻譯",
    async (name, value) => {
      const { container, root } = renderTranForm({
        text: "hello",
        apiSlugs: ["google"],
        transApis,
        simpleStyle: false,
      });
      await flushEffects();
      const before = tranConts(container);
      expect(before).toEqual([
        { apiSlug: "google", fromLang: "en", toLang: "zh-CN" },
      ]);

      const input = container.querySelector(`input[name="${name}"]`);
      nativeValueSetter.call(input, value);
      const forged = new Event("input", { bubbles: true });
      await act(async () => {
        input.dispatchEvent(forged);
        await Promise.resolve();
      });

      expect(forged.isTrusted).toBe(false);
      expect(tranConts(container)).toEqual(before);

      act(() => {
        root.unmount();
      });
    }
  );
});

describe("TranForm added words", () => {
  beforeEach(() => {
    apiDict.mockReset();
    apiDict.mockResolvedValue("## library");
    document.body.innerHTML = "";
  });

  test("a valid word goes out on the add-word channel, not as a document event", async () => {
    const listener = jest.fn();
    const unsubscribe = subscribeAddWord(listener);
    const documentDispatch = jest.spyOn(document, "dispatchEvent");

    const { root } = renderTranForm({ text: "library" });
    await flushEffects();

    expect(listener).toHaveBeenCalledWith({ word: "library" });
    expect(
      documentDispatch.mock.calls.filter(
        ([event]) => event.type === "kiss-add-word"
      )
    ).toEqual([]);

    documentDispatch.mockRestore();
    unsubscribe();
    act(() => {
      root.unmount();
    });
  });

  test("text that is not a word is not published", async () => {
    const listener = jest.fn();
    const unsubscribe = subscribeAddWord(listener);

    const { root } = renderTranForm({ text: "The library is open." });
    await flushEffects();

    expect(listener).not.toHaveBeenCalled();

    unsubscribe();
    act(() => {
      root.unmount();
    });
  });
});

describe("TranForm third-party lookups", () => {
  afterEach(() => {
    mockSetting = { thirdPartyConsent: "granted" };
    document.body.innerHTML = "";
  });

  test("looks up the word and shows suggestions after consent", async () => {
    const { root } = renderTranForm({
      aiDictApiSlug: "-",
      enSug: "Youdao",
    });
    await flushEffects();

    expect(
      document.querySelector('[data-testid="default-dict"]')
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="suggestions"]')
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain(
      "third_party_lookup_paused"
    );
    act(() => root.unmount());
  });

  test("does not look anything up before the user has decided, and says why", async () => {
    mockSetting = { thirdPartyConsent: "unset" };
    const { root } = renderTranForm({
      aiDictApiSlug: "-",
      enSug: "Youdao",
    });
    await flushEffects();

    expect(document.querySelector('[data-testid="default-dict"]')).toBeNull();
    expect(document.querySelector('[data-testid="suggestions"]')).toBeNull();
    expect(document.body.textContent).toContain("third_party_lookup_paused");
    act(() => root.unmount());
  });

  test("stays quiet after the user declined", async () => {
    mockSetting = { thirdPartyConsent: "denied" };
    const { root } = renderTranForm({
      aiDictApiSlug: "-",
      enSug: "Youdao",
    });
    await flushEffects();

    expect(document.querySelector('[data-testid="default-dict"]')).toBeNull();
    expect(document.querySelector('[data-testid="suggestions"]')).toBeNull();
    expect(document.body.textContent).not.toContain(
      "third_party_lookup_paused"
    );
    act(() => root.unmount());
  });

  test("still offers the AI dictionary (the user's own service) without consent", async () => {
    mockSetting = { thirdPartyConsent: "denied" };
    const { root } = renderTranForm();
    await flushEffects();

    const tabs = document.querySelectorAll('[role="tab"]');
    expect(tabs).toHaveLength(1);
    expect(document.querySelector('[data-testid="default-dict"]')).toBeNull();
    act(() => root.unmount());
  });
});

describe("TranForm original text field", () => {
  const typeInto = (textarea, value) => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    ).set;
    act(() => {
      textarea.focus();
      setter.call(textarea, value);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  const pressEnter = (textarea, init = {}) => {
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          ...init,
        })
      );
    });
  };

  test("Ctrl/⌘ + Enter translates right away; Enter alone does not", async () => {
    const setText = jest.fn();
    const { container, root } = renderTranForm({
      text: "",
      setText,
      simpleStyle: false,
    });
    await flushEffects();
    const textarea = container.querySelector("textarea:not([aria-hidden])");

    expect(textarea.getAttribute("placeholder")).toBe(
      "tranbox_input_placeholder"
    );

    typeInto(textarea, "  hello world  ");
    pressEnter(textarea);
    expect(setText).not.toHaveBeenCalled();

    pressEnter(textarea, { ctrlKey: true });
    expect(setText).toHaveBeenLastCalledWith("hello world");

    setText.mockClear();
    pressEnter(textarea, { metaKey: true });
    expect(setText).toHaveBeenLastCalledWith("hello world");

    act(() => root.unmount());
  });

  test("does not submit while an IME is still composing", async () => {
    const setText = jest.fn();
    const { container, root } = renderTranForm({
      text: "",
      setText,
      simpleStyle: false,
    });
    await flushEffects();
    const textarea = container.querySelector("textarea:not([aria-hidden])");

    typeInto(textarea, "ㄋㄧˇ");
    pressEnter(textarea, { ctrlKey: true, isComposing: true });
    expect(setText).not.toHaveBeenCalled();

    act(() => root.unmount());
  });
});
