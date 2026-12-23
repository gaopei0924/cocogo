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

// jsdom 無法把事件設成 isTrusted：帶 mockTrusted 標記的事件視為使用者真的按下、點下。
// React 的合成事件不會帶這個標記，所以也看 nativeEvent。
// ignoreSelectAutofill 在模組裡用的是真的 isTrustedEvent，不受影響
jest.mock("../../libs/trustedEvent", () => {
  const actual = jest.requireActual("../../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true ||
      event?.nativeEvent?.mockTrusted === true ||
      actual.isTrustedEvent(event),
  };
});

jest.mock("react-markdown", () => {
  const React = require("react");

  return ({ children }) => React.createElement("div", null, children);
});

jest.mock("./TranCont", () => {
  const React = require("react");

  return ({ apiSlug, fromLang, toLang, text }) =>
    React.createElement("div", {
      "data-testid": "tran-cont",
      "data-text": text,
      "data-api-slug": apiSlug,
      "data-from-lang": fromLang,
      "data-to-lang": toLang,
    });
});

jest.mock("./DictCont", () => {
  const React = require("react");

  return () => React.createElement("div", { "data-testid": "default-dict" });
});

// 收藏按鈕會讀寫儲存，收的是哪個字在 TranForm.favorite.test.js 測
jest.mock("./FavBtn", () => () => null);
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

function renderTranFormInto(root, props = {}) {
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
}

function renderTranForm(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  renderTranFormInto(root, props);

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

  // 分頁在渲染時就決定：2.3.0 要等 effect 才切回預設字典，整句話自動打開 AI 字典之後，
  // 緊接著查的單字會先以 AI 字典分頁渲染一次，AiDictCont 一掛上就送出，畫面才切回預設字典
  describe("a word right after a lookup that opened the AI dictionary by itself", () => {
    const SENTENCE = "If you create a baseline at this point.";

    test("shows the default dictionary and sends nothing to the AI dictionary", async () => {
      const { root } = renderTranForm({
        text: SENTENCE,
        selectionContext: SENTENCE,
      });
      await flushEffects();

      // 整句話沒有預設字典：AI 字典自己打開、送出
      expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
      expect(apiDict).toHaveBeenCalledTimes(1);
      expect(apiDict).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: SENTENCE })
      );

      renderTranFormInto(root, {
        text: "baseline",
        selectionContext: SENTENCE,
      });
      await flushEffects();

      const tabs = document.querySelectorAll('[role="tab"]');
      expect(tabs).toHaveLength(2);
      expect(tabs[0].getAttribute("aria-selected")).toBe("true");
      expect(tabs[1].getAttribute("aria-selected")).toBe("false");
      expect(
        document.querySelector('[data-testid="default-dict"]')
      ).not.toBeNull();
      expect(apiDict).toHaveBeenCalledTimes(1);

      act(() => {
        root.unmount();
      });
    });

    test("still sends once the user switches to the AI dictionary tab", async () => {
      const { root } = renderTranForm({
        text: SENTENCE,
        selectionContext: SENTENCE,
      });
      await flushEffects();
      renderTranFormInto(root, {
        text: "baseline",
        selectionContext: SENTENCE,
      });
      await flushEffects();
      expect(apiDict).toHaveBeenCalledTimes(1);

      await act(async () => {
        document
          .querySelectorAll('[role="tab"]')[1]
          .dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(apiDict).toHaveBeenCalledTimes(2);
      expect(apiDict).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: "baseline", context: SENTENCE })
      );

      act(() => {
        root.unmount();
      });
    });
  });
});

describe("TranForm AI dictionary tab switching while generating", () => {
  const clickTab = async (container, index) => {
    const tabs = container.querySelectorAll('[role="tab"]');
    await act(async () => {
      tabs[index].dispatchEvent(
        new MouseEvent("click", { bubbles: true, button: 0 })
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    apiDict.mockReset();
    // 一直在生成、還沒回來的 AI 字典
    apiDict.mockImplementation(() => new Promise(() => {}));
    document.body.innerHTML = "";
  });

  test("going to the default dictionary and back keeps the running request: one request, not cancelled", async () => {
    const { container, root } = renderTranForm();
    await flushEffects();

    await clickTab(container, 1);
    expect(apiDict).toHaveBeenCalledTimes(1);
    const { signal } = apiDict.mock.calls[0][0];

    await clickTab(container, 0);
    await flushEffects();
    expect(signal.aborted).toBe(false);
    expect(
      document.querySelector('[data-testid="default-dict"]')
    ).not.toBeNull();

    await clickTab(container, 1);
    await flushEffects();
    expect(apiDict).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);

    act(() => {
      root.unmount();
    });
    await flushEffects();
    // 關框時沒有別人在等，照樣取消
    expect(signal.aborted).toBe(true);
  });

  test("a new word while the AI tab is hidden cancels the old request and sends nothing for the hidden tab", async () => {
    const { container, root } = renderTranForm();
    await flushEffects();

    await clickTab(container, 1);
    const { signal } = apiDict.mock.calls[0][0];
    await clickTab(container, 0);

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

    expect(signal.aborted).toBe(true);
    expect(apiDict).toHaveBeenCalledTimes(1);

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

  // trusted：使用者真的按下的（見上面 trustedEvent 的 mock）；網頁派送的假事件傳 false
  const pressEnter = (textarea, init = {}, trusted = true) => {
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    event.mockTrusted = trusted;
    act(() => {
      textarea.dispatchEvent(event);
    });
  };

  // field：原文欄位的外框（MUI FormControl），✓ 與下方提示都在裡面
  const submitButton = (field) =>
    field.querySelector('button[aria-label^="tranbox_submit"]');

  const clickSubmit = (field, trusted = true) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    event.mockTrusted = trusted;
    act(() => {
      submitButton(field).dispatchEvent(event);
    });
  };

  const helperText = (field) =>
    field.querySelector(".MuiFormHelperText-root")?.textContent || null;

  const mountField = async (props = {}) => {
    const setText = jest.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    renderTranFormInto(root, {
      text: "",
      setText,
      simpleStyle: false,
      ...props,
    });
    await flushEffects();
    const textarea = host.querySelector("textarea:not([aria-hidden])");
    const field = textarea.closest(".MuiFormControl-root");
    return { setText, host, field, root, textarea };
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

  // 🔒 網頁拿得到翻譯框的 open shadow root：能對欄位 focus()、塞字再 blur()，
  //    這些都是瀏覽器發的可信事件。失焦就送出的話，網頁能自己叫框翻譯任何文字
  describe("🔒 only the user's own Ctrl/⌘ + Enter or ✓ sends the text", () => {
    test("leaving the field (blur) does not translate; the typed text and ✓ stay", async () => {
      const { setText, field, root, textarea } = await mountField({
        text: "library",
      });

      typeInto(textarea, "library card");
      act(() => textarea.blur());

      expect(setText).not.toHaveBeenCalled();
      expect(textarea.value).toBe("library card");
      expect(document.activeElement).not.toBe(textarea);
      // 回來按 ✓ 就好；下方提示還沒翻譯
      expect(submitButton(field)).not.toBeNull();
      expect(helperText(field)).toBe("tranbox_unsent_hint");

      clickSubmit(field);
      expect(setText).toHaveBeenLastCalledWith("library card");

      act(() => root.unmount());
    });

    test("a page script that focuses the field, swaps the text and calls blur() sends nothing", async () => {
      const { setText, root, textarea } = await mountField({ text: "" });

      // 網頁的做法：focus() → 用原生 setter 改值、派送 input → blur()
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      ).set;
      act(() => {
        textarea.focus();
        setter.call(textarea, "text the page wants translated");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => textarea.blur());
      await flushEffects();

      expect(setText).not.toHaveBeenCalled();

      act(() => root.unmount());
    });

    test("forged Ctrl/⌘ + Enter and forged ✓ clicks send nothing; the user's own do", async () => {
      const { setText, field, root, textarea } = await mountField({
        text: "",
      });

      typeInto(textarea, "hello world");
      pressEnter(textarea, { ctrlKey: true }, false);
      pressEnter(textarea, { metaKey: true }, false);
      clickSubmit(field, false);
      expect(setText).not.toHaveBeenCalled();

      clickSubmit(field);
      expect(setText).toHaveBeenLastCalledWith("hello world");

      act(() => root.unmount());
    });

    // 不然按下去時欄位先失焦，✓ 可能在 click 之前就收起來
    test("pressing ✓ keeps the focus in the field", async () => {
      const { field, root, textarea } = await mountField({ text: "" });

      typeInto(textarea, "hello");
      const mousedown = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        submitButton(field).dispatchEvent(mousedown);
      });

      expect(mousedown.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(textarea);

      act(() => root.unmount());
    });

    test("no ✓ and no hint once the text is sent and the field is left", async () => {
      const { field, root, textarea } = await mountField({
        text: "hello",
      });

      typeInto(textarea, "  hello  ");
      act(() => textarea.blur());

      // 欄位裡的字（不算頭尾空白）就是正在翻的字：沒有要送的
      expect(submitButton(field)).toBeNull();
      expect(helperText(field)).toBeNull();

      act(() => root.unmount());
    });

    test("a new text from outside (another selection) replaces an unsent edit", async () => {
      const { field, root, textarea } = await mountField({
        text: "library",
      });

      typeInto(textarea, "library card");
      act(() => textarea.blur());
      renderTranFormInto(root, { text: "open", simpleStyle: false });
      await flushEffects();

      expect(textarea.value).toBe("open");
      expect(submitButton(field)).toBeNull();

      act(() => root.unmount());
    });

    test("sending keeps the spaces the user just typed in the field", async () => {
      const { root, textarea } = await mountField({ text: "" });

      typeInto(textarea, "hello ");
      // 外層收到送出的字（頭尾空白已去掉）
      renderTranFormInto(root, { text: "hello", simpleStyle: false });
      await flushEffects();

      expect(textarea.value).toBe("hello ");

      act(() => root.unmount());
    });
  });

  // 快速鍵開框、但選取不是使用者自己選的（見 hooks/useSelectionController.js 的 openDraft）
  describe("a draft from the shortcut", () => {
    test("shows the draft in the field, translates nothing until the user sends it", async () => {
      const { setText, host, field, root, textarea } = await mountField({
        text: "",
        draft: "text the page selected",
        autoFocus: true,
        apiSlugs: ["openai"],
      });

      expect(textarea.value).toBe("text the page selected");
      expect(document.activeElement).toBe(textarea);
      expect(setText).not.toHaveBeenCalled();
      // 翻譯服務拿到的是空字串：沒有要翻的字
      expect(
        host
          .querySelector('[data-testid="tran-cont"]')
          .getAttribute("data-text")
      ).toBe("");
      expect(submitButton(field)).not.toBeNull();
      expect(helperText(field)).toBe("tranbox_unsent_hint");

      pressEnter(textarea, { ctrlKey: true });
      expect(setText).toHaveBeenLastCalledWith("text the page selected");

      act(() => root.unmount());
    });

    test("a draft arriving while the box is open replaces the field", async () => {
      const { root, textarea } = await mountField({ text: "library" });

      renderTranFormInto(root, {
        text: "",
        draft: "another draft",
        simpleStyle: false,
      });
      await flushEffects();

      expect(textarea.value).toBe("another draft");
      // 草稿是按快速鍵來的：游標也移進欄位，看過就能按 ⌘/Ctrl + Enter
      expect(document.activeElement).toBe(textarea);

      act(() => root.unmount());
    });

    // 精簡模式平常只有譯文。草稿還沒有譯文，沒有欄位的話框打開是空的，也沒有地方按送出
    test("compact mode shows the field until the draft is sent", async () => {
      const setText = jest.fn();
      const { container, root } = renderTranForm({
        text: "",
        draft: "text the page selected",
        apiSlugs: ["openai"],
        setText,
      });
      await flushEffects();
      const findField = () =>
        container.querySelector("textarea:not([aria-hidden])");

      expect(findField().value).toBe("text the page selected");
      expect(document.activeElement).toBe(findField());
      expect(container.textContent).toContain("tranbox_unsent_hint");
      // 服務與語言的選單照舊不顯示
      expect(container.querySelector('[role="combobox"]')).toBeNull();

      pressEnter(findField(), { ctrlKey: true });
      expect(setText).toHaveBeenLastCalledWith("text the page selected");

      // 外層收到送出的字，草稿就沒有了
      renderTranFormInto(root, {
        text: "text the page selected",
        draft: "",
        apiSlugs: ["openai"],
        setText,
      });
      await flushEffects();
      expect(findField()).toBeNull();
      expect(
        container
          .querySelector('[data-testid="tran-cont"]')
          .getAttribute("data-text")
      ).toBe("text the page selected");

      // 之後切回一般模式看原文：沒有要送的字，右邊是複製，不是沒有作用的 ✓
      renderTranFormInto(root, {
        text: "text the page selected",
        draft: "",
        apiSlugs: ["openai"],
        setText,
        simpleStyle: false,
      });
      await flushEffects();
      const field = findField().closest(".MuiFormControl-root");
      expect(findField().value).toBe("text the page selected");
      expect(submitButton(field)).toBeNull();
      expect(field.querySelector("button").textContent).toBe("copy");

      act(() => root.unmount());
    });

    test("compact mode: a draft arriving while the box is open brings the field, with the cursor in it", async () => {
      const { container, root } = renderTranForm({ text: "library" });
      await flushEffects();
      expect(container.querySelector("textarea:not([aria-hidden])")).toBeNull();

      renderTranFormInto(root, { text: "", draft: "another draft" });
      await flushEffects();

      const textarea = container.querySelector("textarea:not([aria-hidden])");
      expect(textarea.value).toBe("another draft");
      expect(document.activeElement).toBe(textarea);

      act(() => root.unmount());
    });
  });
});

// 焦點在翻譯框裡時按鍵不會傳到網頁（見 TranBox.js）：用滑鼠選字開的框如果把焦點搶走，
// 讀者查完字得先點一下書頁，方向鍵、空白鍵才能再翻頁或捲動
describe("TranForm keyboard focus when it opens", () => {
  const baseProps = {
    setText: jest.fn(),
    apiSlugs: [],
    fromLang: "en",
    toLang: "zh-CN",
    toLang2: "-",
    transApis: [],
    langDetector: "-",
    enDict: "-",
    enSug: "-",
  };

  const mount = async (props) => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = (nextProps) =>
      act(() => {
        root.render(<TranForm {...baseProps} {...nextProps} />);
      });

    render(props);
    await flushEffects();
    return {
      root,
      render,
      container,
      textarea: container.querySelector("textarea:not([aria-hidden])"),
    };
  };

  const submitButton = (container) =>
    container.querySelector('button[aria-label^="tranbox_submit"]');

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  test("the Popup and the options playground (no autoFocus prop) can be typed into right away", async () => {
    const { root, textarea } = await mount({ text: "library" });

    expect(document.activeElement).toBe(textarea);
    // 游標放在文字最後面
    expect(textarea.selectionStart).toBe("library".length);

    act(() => root.unmount());
  });

  test("a box opened by a mouse selection (autoFocus off, text present) leaves the focus on the page", async () => {
    const { root, container, textarea } = await mount({
      text: "library",
      autoFocus: false,
    });

    expect(textarea).not.toBeNull();
    expect(document.activeElement).not.toBe(textarea);
    expect(container.contains(document.activeElement)).toBe(false);
    // 沒有進入編輯狀態：右上角是複製鈕，不是送出的勾勾
    expect(submitButton(container)).toBeNull();

    act(() => root.unmount());
  });

  test("a box opened from the keyboard (autoFocus on) focuses the text field", async () => {
    const { root, container, textarea } = await mount({
      text: "library",
      autoFocus: true,
    });

    expect(document.activeElement).toBe(textarea);
    expect(submitButton(container)).not.toBeNull();

    act(() => root.unmount());
  });

  // 框太矮時自動用精簡模式（見 TranBox.js），平常會收起原文欄位；從鍵盤開的要留著，焦點才有地方去
  test("a short box in automatic compact mode keeps the field only when it was opened from the keyboard", async () => {
    const compact = { text: "library", simpleStyle: true, autoCompact: true };
    const byMouse = await mount({ ...compact, autoFocus: false });
    expect(byMouse.textarea).toBeNull();
    act(() => byMouse.root.unmount());

    const byKeyboard = await mount({ ...compact, autoFocus: true });
    expect(byKeyboard.textarea.value).toBe("library");
    expect(document.activeElement).toBe(byKeyboard.textarea);
    act(() => byKeyboard.root.unmount());

    // 使用者自己選的精簡模式照舊沒有原文欄位
    const chosen = await mount({
      text: "library",
      simpleStyle: true,
      autoFocus: true,
    });
    expect(chosen.textarea).toBeNull();
    act(() => chosen.root.unmount());
  });

  test("an empty box is focused even with autoFocus off, so the user can type", async () => {
    const { root, textarea } = await mount({ text: "", autoFocus: false });

    expect(document.activeElement).toBe(textarea);

    act(() => root.unmount());
  });

  test("selecting another word while the box is open does not grab the focus midway", async () => {
    const { root, render, textarea } = await mount({
      text: "library",
      autoFocus: false,
    });

    // 框開著時換了字，或之後又從鍵盤觸發：都只在打開的那一刻決定一次
    render({ text: "open", autoFocus: false });
    render({ text: "open", autoFocus: true });
    await flushEffects();

    expect(textarea.value).toBe("open");
    expect(document.activeElement).not.toBe(textarea);

    act(() => root.unmount());
  });
});

describe("TranForm text size", () => {
  // 表單最外層（Stack）的 emotion 樣式。emotion 可能用 insertRule 寫入，
  // <style> 的 textContent 會是空的，兩種來源都讀；只取這個元素自己的 class，前一個測試留下的樣式不算
  const formCss = (container) => {
    const classes = Array.from(container.firstElementChild.classList).filter(
      (name) => name.startsWith("css-")
    );
    return Array.from(document.querySelectorAll("style"))
      .flatMap((style) => [
        ...style.textContent.split("}"),
        ...Array.from(style.sheet?.cssRules || []).map((rule) => rule.cssText),
      ])
      .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
      .join("}\n")
      .replace(/\s+/g, "");
  };

  beforeEach(() => {
    apiDict.mockReset();
    document.body.innerHTML = "";
  });

  test("a larger size zooms the translation and dictionary, not the menus or the original text", async () => {
    const { container, root } = renderTranForm({
      simpleStyle: false,
      textSize: "large",
    });
    await flushEffects();

    const form = container.firstElementChild;
    expect(form.getAttribute("data-text-size")).toBe("large");
    // 上方的選單與原文欄位帶標記，縮放規則用 :not() 跳過它們
    const heads = Array.from(form.children).filter((child) =>
      child.hasAttribute("data-tranform-head")
    );
    expect(heads).toHaveLength(2);
    expect(heads[1].querySelector("textarea")).not.toBeNull();
    const dictBlock = Array.from(form.children).find((child) =>
      child.querySelector('[role="tab"]')
    );
    expect(dictBlock.hasAttribute("data-tranform-head")).toBe(false);

    const css = formCss(container);
    expect(css).toMatch(/>:not\(\[data-tranform-head\]\)\{zoom:1\.15;?\}/);
    // 字典分頁列縮回原大小，MUI 量到的底線位置才不會被放大兩次
    expect(css).toMatch(/\[data-dict-tabs\]\{zoom:0\.869/);
    expect(
      dictBlock.querySelector('[data-dict-tabs] [role="tablist"]')
    ).not.toBeNull();

    act(() => root.unmount());
  });

  test.each([
    ["the extra-large size", "xlarge", /zoom:1\.3/],
    ["the small size", "small", /zoom:0\.9/],
  ])("%s works in the simple style too", async (_, textSize, zoom) => {
    const { container, root } = renderTranForm({ simpleStyle: true, textSize });
    await flushEffects();

    expect(container.firstElementChild.getAttribute("data-text-size")).toBe(
      textSize
    );
    expect(formCss(container)).toMatch(zoom);

    act(() => root.unmount());
  });

  test.each([
    ["the standard size", "standard"],
    ["an old setting without the field (and the Popup)", undefined],
    ["a value from a newer version", "huge"],
  ])("%s leaves the layout exactly as before", async (_, textSize) => {
    const { container, root } = renderTranForm({
      simpleStyle: false,
      textSize,
    });
    await flushEffects();

    expect(container.querySelector("[data-text-size]")).toBeNull();
    expect(formCss(container)).not.toContain("zoom");

    act(() => root.unmount());
  });
});
