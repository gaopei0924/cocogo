import { act } from "react";
import { createRoot } from "react-dom/client";
import { expectFillLayout } from "./fillViewport.testUtils";
import { Simulate } from "react-dom/test-utils";
import {
  HashRouter,
  Link,
  NavLink,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import Apis from "./Apis";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_AZUREAI,
  OPT_TRANS_CUSTOMIZE,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENAI,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_TENCENT,
} from "../../config";
import { apiTranslate } from "../../apis";
import { fetchModelList } from "../../libs/modelList";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollTo = jest.fn();

// 這個檔案的每個測試都會渲染整份 MUI 設定表單，花的是 CPU（React／MUI 開發模式加上 jsdom 排版），
// 不是在等待；機器忙的時候單一測試可能超過 Jest 預設的 5 秒，所以放寬到 30 秒。
jest.setTimeout(30000);

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key, fallback) => fallback || key,
}));

jest.mock("../../hooks/Api", () => ({
  useApiList: jest.fn(),
  useApiItem: jest.fn(),
}));

// 用真正的預設提示詞清單：表單的提示詞選單才有預設值對應的選項，不會每次渲染都印 MUI out-of-range 警告
jest.mock("../../hooks/Prompt", () => {
  const prompts = jest.requireActual("../../config/prompt").getAllPrompts([]);
  return { usePromptList: () => ({ prompts }) };
});

const mockConfirm = jest.fn();

jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => mockConfirm,
}));

const mockAlert = {
  success: jest.fn(),
  error: jest.fn(),
};

jest.mock("../../hooks/Alert", () => ({
  useAlert: () => mockAlert,
}));

// 個別測試可以換掉設定（同意使用第三方服務、輸入框翻譯選的服務…），用完要換回 DEFAULT_TEST_SETTING
const DEFAULT_TEST_SETTING = { prompts: [], subtitleSetting: {}, uiLang: "zh" };
let mockSetting = DEFAULT_TEST_SETTING;

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting }),
}));

jest.mock("../../apis", () => ({
  apiTranslate: jest.fn(),
}));

// 「API 設定」一打開先選全域規則正在用的服務（從 storage 讀規則）
jest.mock("../../libs/storage", () => ({
  getRulesWithDefault: jest.fn(() => Promise.resolve([])),
  setRules: jest.fn(() => Promise.resolve()),
  debounceSyncMeta: jest.fn(),
}));

jest.mock("../../libs/modelList", () => ({
  ...jest.requireActual("../../libs/modelList"),
  fetchModelList: jest.fn(),
}));

jest.mock("./ReusableAutocomplete", () => {
  return function MockReusableAutocomplete({
    name,
    label,
    value,
    options = [],
    onChange,
    onFocus,
    textFieldProps = {},
  }) {
    return (
      <label>
        {label}
        <input
          name={name}
          value={value || ""}
          onChange={onChange}
          onFocus={onFocus}
          data-options={options.join(",")}
          aria-invalid={textFieldProps.error ? "true" : "false"}
        />
        {textFieldProps.helperText ? (
          <span>{textFieldProps.helperText}</span>
        ) : null}
      </label>
    );
  };
});

const { useApiList, useApiItem } = require("../../hooks/Api");
const {
  debounceSyncMeta,
  getRulesWithDefault,
  setRules,
} = require("../../libs/storage");

function createApi(overrides = {}) {
  return {
    apiSlug: "OpenAI",
    apiName: "OpenAI",
    apiType: OPT_TRANS_OPENAI,
    url: "https://api.openai.com/v1/chat/completions",
    key: "sk-test",
    model: "gpt-4",
    modelListUrl: "https://api.openai.com/v1/models",
    sortOrder: 0,
    httpTimeout: 30,
    ...overrides,
  };
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderApis(
  api = createApi(),
  update = jest.fn(),
  { transApis = [api], addApi = jest.fn() } = {}
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const deleteApi = jest.fn();
  const copyApi = jest.fn();
  const reset = jest.fn();

  useApiList.mockReturnValue({
    transApis,
    addApi,
    deleteApi,
    deleteApis: jest.fn(),
    pinApis: jest.fn(),
    disableApis: jest.fn(),
    enableApis: jest.fn(),
    copyApi,
    alphaSortApis: jest.fn(),
    reorderApis: jest.fn(),
  });
  useApiItem.mockImplementation((apiSlug) => ({
    api: transApis.find((item) => item.apiSlug === apiSlug),
    update,
    reset,
  }));

  await act(async () => {
    root.render(<Apis />);
  });
  await flushEffects();

  return {
    container,
    root,
    update,
    addApi,
    deleteApi,
    copyApi,
    reset,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function getInput(container, name) {
  const input = container.querySelector(`input[name="${name}"]`);
  if (!input) {
    throw new Error(`Unable to find input named ${name}`);
  }
  return input;
}

function getSaveButton(container) {
  return Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "save"
  );
}

describe("Apis model list", () => {
  afterEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  test("loads model list once when model input is focused", async () => {
    fetchModelList.mockResolvedValue(["gpt-4o", "gpt-4.1"]);
    const view = await renderApis();
    const modelInput = getInput(view.container, "model");

    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
    });

    expect(fetchModelList).toHaveBeenCalledTimes(1);
    expect(fetchModelList).toHaveBeenCalledWith({
      apiType: OPT_TRANS_OPENAI,
      modelListUrl: "https://api.openai.com/v1/models",
      key: "sk-test",
      httpTimeout: 30,
    });
    expect(modelInput.getAttribute("data-options")).toContain("gpt-4o");

    view.unmount();
  });

  test("does not load model list without url or key", async () => {
    const view = await renderApis(createApi({ key: "" }));
    const modelInput = getInput(view.container, "model");

    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
    });

    expect(fetchModelList).not.toHaveBeenCalled();

    view.unmount();
  });

  test("loads a public model list without a key", async () => {
    fetchModelList.mockResolvedValue(["qwen3.5"]);
    const view = await renderApis(
      createApi({
        apiSlug: "Ollama",
        apiName: "Ollama",
        apiType: OPT_TRANS_OLLAMA,
        url: "http://localhost:11434/v1/chat/completions",
        modelListUrl: "http://localhost:11434/v1/models",
        key: "",
      })
    );
    const modelInput = getInput(view.container, "model");

    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchModelList).toHaveBeenCalledWith(
      expect.objectContaining({
        apiType: OPT_TRANS_OLLAMA,
        modelListUrl: "http://localhost:11434/v1/models",
        key: "",
      })
    );
    expect(modelInput.getAttribute("data-options")).toContain("qwen3.5");

    view.unmount();
  });

  test("keeps manual model input saveable", async () => {
    const update = jest.fn();
    const view = await renderApis(createApi(), update);
    const modelInput = getInput(view.container, "model");

    await act(async () => {
      Simulate.change(modelInput, {
        target: {
          name: "model",
          value: "manual-model",
        },
      });
    });

    const saveButton = getSaveButton(view.container);
    await act(async () => {
      Simulate.click(saveButton);
    });

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "manual-model",
      })
    );

    view.unmount();
  });

  test("shows fetch failure without clearing model", async () => {
    fetchModelList.mockRejectedValue(new Error("network failed"));
    const view = await renderApis();
    const modelInput = getInput(view.container, "model");

    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(modelInput.value).toBe("gpt-4");
    expect(modelInput.getAttribute("aria-invalid")).toBe("true");
    expect(view.container.textContent).toContain("model_list_fetch_failed");

    view.unmount();
  });

  // 「API 網址」改成別家、「模型清單網址」還留著原本那一家的預設值
  test("never sends another provider's key to the default model list", async () => {
    fetchModelList.mockResolvedValue(["llama-4"]);
    const view = await renderApis(
      createApi({ url: "https://api.groq.com/openai/v1/chat/completions" })
    );

    await act(async () => {
      Simulate.focus(getInput(view.container, "model"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchModelList).toHaveBeenCalledTimes(1);
    expect(fetchModelList.mock.calls[0][0]).toMatchObject({
      modelListUrl: "https://api.groq.com/openai/v1/models",
      key: "sk-test",
    });
    // 欄位裡寫的還是預設值，所以下面說明實際從哪裡讀
    expect(getInput(view.container, "modelListUrl").value).toBe(
      "https://api.openai.com/v1/models"
    );
    expect(view.container.textContent).toContain("model_list_url_other_api");
    expect(view.container.textContent).not.toContain("model_list_url_unknown");

    view.unmount();
  });

  test("asks for the model list URL when it cannot tell where the list is", async () => {
    const view = await renderApis(
      createApi({ url: "https://gateway.example/translate" })
    );

    await act(async () => {
      Simulate.focus(getInput(view.container, "model"));
      await Promise.resolve();
    });

    expect(fetchModelList).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain("model_list_url_unknown");

    // 填了那一家的清單網址就照填的讀，說明也收起來
    await act(async () => {
      Simulate.change(getInput(view.container, "modelListUrl"), {
        target: { name: "modelListUrl", value: "https://gateway.example/list" },
      });
      await Promise.resolve();
    });
    expect(view.container.textContent).not.toContain("model_list_url_unknown");
    fetchModelList.mockResolvedValue(["m"]);
    await act(async () => {
      Simulate.focus(getInput(view.container, "model"));
      await Promise.resolve();
    });
    expect(fetchModelList.mock.calls.map(([params]) => params)).toEqual([
      expect.objectContaining({
        modelListUrl: "https://gateway.example/list",
      }),
    ]);

    view.unmount();
  });

  // 還不知道要連去哪裡，就不說清單會從哪裡讀
  test.each(["", "   ", "api.example.com/v1/chat/completions", "https://"])(
    "says nothing about the model list while the API URL is %p",
    async (url) => {
      const view = await renderApis(createApi({ url }));

      await act(async () => {
        Simulate.focus(getInput(view.container, "model"));
        await Promise.resolve();
      });

      expect(fetchModelList).not.toHaveBeenCalled();
      expect(view.container.textContent).not.toContain("model_list_url_");

      view.unmount();
    }
  );

  test("reads the new provider's list after the API URL is changed in the form", async () => {
    fetchModelList.mockResolvedValue(["a"]);
    const view = await renderApis();
    const focusModel = () =>
      act(async () => {
        Simulate.focus(getInput(view.container, "model"));
        await Promise.resolve();
        await Promise.resolve();
      });

    await focusModel();
    expect(view.container.textContent).not.toContain("model_list_url_");
    await act(async () => {
      Simulate.change(getInput(view.container, "url"), {
        target: {
          name: "url",
          value: "https://api.groq.com/openai/v1/chat/completions",
        },
      });
      await Promise.resolve();
    });
    await focusModel();

    expect(
      fetchModelList.mock.calls.map(([params]) => params.modelListUrl)
    ).toEqual([
      "https://api.openai.com/v1/models",
      "https://api.groq.com/openai/v1/models",
    ]);

    view.unmount();
  });

  // 換了一家（或換了金鑰）以後，選單裡不該還留著上一家的型號：選下去一翻譯就會失敗
  test("drops the previous provider's models when the API URL is changed", async () => {
    fetchModelList.mockResolvedValue(["only-on-the-old-one"]);
    const view = await renderApis();
    const modelInput = getInput(view.container, "model");

    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(modelInput.getAttribute("data-options")).toBe("only-on-the-old-one");

    await act(async () => {
      Simulate.change(getInput(view.container, "url"), {
        target: {
          name: "url",
          value: "https://api.groq.com/openai/v1/chat/completions",
        },
      });
      await Promise.resolve();
    });
    expect(modelInput.getAttribute("data-options")).not.toContain(
      "only-on-the-old-one"
    );

    view.unmount();
  });

  test("ignores a late answer from the previous provider", async () => {
    let answer;
    fetchModelList.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    const view = await renderApis();
    const modelInput = getInput(view.container, "model");

    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
    });
    expect(view.container.textContent).toContain("model_list_loading");

    await act(async () => {
      Simulate.change(getInput(view.container, "url"), {
        target: {
          name: "url",
          value: "https://api.groq.com/openai/v1/chat/completions",
        },
      });
      await Promise.resolve();
    });
    await act(async () => {
      answer(["only-on-the-old-one"]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(modelInput.getAttribute("data-options")).not.toContain(
      "only-on-the-old-one"
    );
    expect(view.container.textContent).not.toContain("model_list_loading");

    // 接著讀新的這一家，照樣讀得到
    fetchModelList.mockResolvedValue(["on-the-new-one"]);
    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(modelInput.getAttribute("data-options")).toBe("on-the-new-one");

    view.unmount();
  });

  // 舊的那一次比新的還晚回來：畫面上要留著新的
  test("ignores the previous provider's answer that arrives after the new one's", async () => {
    const answers = {};
    fetchModelList.mockImplementation(
      ({ modelListUrl }) =>
        new Promise((resolve) => {
          answers[modelListUrl] = resolve;
        })
    );
    const change = (value) =>
      act(async () => {
        Simulate.change(getInput(view.container, "url"), {
          target: { name: "url", value },
        });
        await Promise.resolve();
      });
    const focus = () =>
      act(async () => {
        Simulate.focus(getInput(view.container, "model"));
        await Promise.resolve();
      });
    const answer = (url, names) =>
      act(async () => {
        answers[url](names);
        await Promise.resolve();
        await Promise.resolve();
      });
    const view = await renderApis(
      createApi({ url: "https://a.example/v1/chat/completions" })
    );
    const modelInput = getInput(view.container, "model");
    await focus();
    await change("https://b.example/v1/chat/completions");
    await focus();
    expect(Object.keys(answers)).toEqual([
      "https://a.example/v1/models",
      "https://b.example/v1/models",
    ]);
    await answer("https://b.example/v1/models", ["from-b"]);
    await answer("https://a.example/v1/models", ["from-a"]);
    expect(modelInput.getAttribute("data-options")).toBe("from-b");
    view.unmount();
  });

  test("ignores a late failure from the previous provider", async () => {
    let fail;
    fetchModelList.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      })
    );
    const view = await renderApis();
    const modelInput = getInput(view.container, "model");

    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.change(getInput(view.container, "url"), {
        target: {
          name: "url",
          value: "https://api.groq.com/openai/v1/chat/completions",
        },
      });
      await Promise.resolve();
    });
    await act(async () => {
      fail(new Error("old provider failed"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.container.textContent).not.toContain("old provider failed");
    expect(modelInput.getAttribute("aria-invalid")).toBe("false");

    view.unmount();
  });

  test("resets model list error when url or key changes", async () => {
    fetchModelList.mockRejectedValue(new Error("network failed"));
    const view = await renderApis();
    const modelInput = getInput(view.container, "model");
    const modelListUrlInput = getInput(view.container, "modelListUrl");

    await act(async () => {
      Simulate.focus(modelInput);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(modelInput.getAttribute("aria-invalid")).toBe("true");
    expect(view.container.textContent).toContain("model_list_fetch_failed");

    await act(async () => {
      Simulate.change(modelListUrlInput, {
        target: {
          name: "modelListUrl",
          value: "https://api.openai.com/v1/models?fixed=1",
        },
      });
      await Promise.resolve();
    });

    expect(modelInput.getAttribute("aria-invalid")).toBe("false");
    expect(view.container.textContent).not.toContain("model_list_fetch_failed");

    view.unmount();
  });
});

function getButton(container, text) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent === text
  );
  if (!button) {
    throw new Error(`Unable to find button ${text}`);
  }
  return button;
}

describe("Apis unavailable engines", () => {
  afterEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  test("the add menu hides engines that cannot work", async () => {
    const view = await renderApis();

    await act(async () => {
      Simulate.click(getButton(view.container, "add"));
    });

    const items = Array.from(
      document.body.querySelectorAll('[role="menuitem"]')
    ).map((item) => item.textContent);

    expect(items).toContain(OPT_TRANS_OPENAI);
    expect(items).toContain(OPT_TRANS_OLLAMA);
    expect(items).not.toContain(OPT_TRANS_TENCENT);
    expect(items).not.toContain(OPT_TRANS_OPENCODEGO);

    view.unmount();
  });

  test.each([
    [OPT_TRANS_TENCENT, "engine_unavailable_tencent"],
    [OPT_TRANS_OPENCODEGO, "engine_unavailable_opencodego"],
  ])(
    "an existing %s entry stays editable but is labelled unavailable",
    async (apiType, noticeKey) => {
      const api = createApi({
        apiSlug: apiType,
        apiName: apiType,
        apiType,
      });
      const view = await renderApis(api);

      expect(view.container.textContent).toContain("engine_unavailable");
      expect(view.container.textContent).toContain(noticeKey);
      expect(view.container.querySelector('input[name="apiName"]').value).toBe(
        apiType
      );

      view.unmount();
    }
  );

  test("working engines carry no unavailable label", async () => {
    const view = await renderApis();

    expect(view.container.textContent).not.toContain("engine_unavailable");

    view.unmount();
  });
});

describe("Apis field labels", () => {
  afterEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  test("AI fields use translated labels instead of hard-coded English", async () => {
    const view = await renderApis();
    const text = view.container.textContent;

    [
      "api_url",
      "api_key",
      "api_model",
      "api_temperature",
      "api_max_tokens",
    ].forEach((key) => expect(text).toContain(key));
    ["Temperature", "Max Tokens"].forEach((label) =>
      expect(text).not.toContain(label)
    );
    expect(
      Array.from(view.container.querySelectorAll("label")).map(
        (label) => label.textContent
      )
    ).not.toEqual(expect.arrayContaining(["URL", "Key", "Model"]));

    view.unmount();
  });

  test("Azure region uses a translated label", async () => {
    const azure = await renderApis(
      createApi({ apiSlug: "AzureAI", apiType: OPT_TRANS_AZUREAI })
    );
    expect(azure.container.textContent).toContain("api_region");
    expect(azure.container.textContent).not.toContain("Region");
    azure.unmount();
  });

  // 2026-12 拿掉 Sval：請求／回應 Hook 不再執行，設定頁也不再顯示這兩個欄位
  test.each([
    ["Custom", OPT_TRANS_CUSTOMIZE],
    ["OpenAI", OPT_TRANS_OPENAI],
  ])(
    "the %s form no longer shows request/response hook fields",
    async (apiSlug, apiType) => {
      const view = await renderApis(
        createApi({ apiSlug, apiType, reqHook: "async () => {}" })
      );
      const text = view.container.textContent;
      expect(text).not.toContain("api_request_hook");
      expect(text).not.toContain("api_response_hook");
      // 表單掛在 document.body 底下；直接查整份文件，不碰 container
      expect(document.querySelector('[name="reqHook"]')).toBeNull();
      expect(document.querySelector('[name="resHook"]')).toBeNull();
      view.unmount();
    }
  );

  test("the drag handle has a translated accessible name", async () => {
    const view = await renderApis();

    expect(
      view.container.querySelector('[aria-label="api_drag_to_reorder"]')
    ).not.toBeNull();
    expect(
      view.container.querySelector('[aria-label="Drag to reorder"]')
    ).toBeNull();

    view.unmount();
  });

  test("an empty test result is reported with a translated message", async () => {
    apiTranslate.mockResolvedValue({ trText: "" });
    const view = await renderApis();

    await act(async () => {
      Simulate.click(getButton(view.container, "click_test"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockAlert.error).toHaveBeenCalledTimes(1);
    const content = document.createElement("div");
    const root = createRoot(content);
    act(() => root.render(mockAlert.error.mock.calls[0][0]));
    expect(content.textContent).toContain("test_empty_result");
    expect(content.textContent).not.toContain("empty result");
    act(() => root.unmount());

    view.unmount();
  });
});

describe("Apis unsaved changes", () => {
  const openAI = createApi();
  const deepSeek = createApi({
    apiSlug: "DeepSeek",
    apiName: "DeepSeek",
    apiType: "DeepSeek",
    url: "https://api.deepseek.com/chat/completions",
    modelListUrl: "https://api.deepseek.com/models",
    model: "deepseek-flash",
  });

  afterEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  async function renderTwoApis() {
    const update = jest.fn();
    const view = await renderApis(openAI, update, {
      transApis: [openAI, deepSeek],
    });
    return view;
  }

  function getListItem(container, name) {
    const item = Array.from(
      container.querySelectorAll('li [role="button"]')
    ).find((node) => node.textContent.includes(name));
    if (!item) {
      throw new Error(`Unable to find list item ${name}`);
    }
    return item;
  }

  function getDialog() {
    return document.body.querySelector('[role="dialog"]');
  }

  function getDialogButton(text) {
    const button = Array.from(getDialog().querySelectorAll("button")).find(
      (item) => item.textContent === text
    );
    if (!button) {
      throw new Error(`Unable to find dialog button ${text}`);
    }
    return button;
  }

  async function editApiName(container, value) {
    await act(async () => {
      Simulate.change(getInput(container, "apiName"), {
        target: { name: "apiName", value },
      });
    });
  }

  async function clickListItem(container, name) {
    await act(async () => {
      Simulate.click(getListItem(container, name));
    });
  }

  test("switches right away when nothing was edited", async () => {
    const view = await renderTwoApis();

    await clickListItem(view.container, "DeepSeek");

    expect(getDialog()).toBeNull();
    expect(getInput(view.container, "apiName").value).toBe("DeepSeek");

    view.unmount();
  });

  test("asks before dropping edits and stays put on cancel", async () => {
    const view = await renderTwoApis();
    await editApiName(view.container, "My OpenAI");

    await clickListItem(view.container, "DeepSeek");

    expect(getDialog()).not.toBeNull();
    expect(getDialog().textContent).toContain("unsaved_changes_title");
    expect(getDialog().textContent).toContain("save_and_switch");
    expect(getDialog().textContent).toContain("discard_changes");

    await act(async () => {
      Simulate.click(getDialogButton("cancel"));
    });

    expect(getInput(view.container, "apiName").value).toBe("My OpenAI");
    expect(view.update).not.toHaveBeenCalled();

    view.unmount();
  });

  test("discard switches without saving", async () => {
    const view = await renderTwoApis();
    await editApiName(view.container, "My OpenAI");
    await clickListItem(view.container, "DeepSeek");

    await act(async () => {
      Simulate.click(getDialogButton("discard_changes"));
    });

    expect(view.update).not.toHaveBeenCalled();
    expect(getInput(view.container, "apiName").value).toBe("DeepSeek");

    view.unmount();
  });

  test("save and switch keeps the edits, then switches", async () => {
    const view = await renderTwoApis();
    await editApiName(view.container, "My OpenAI");
    await clickListItem(view.container, "DeepSeek");

    await act(async () => {
      Simulate.click(getDialogButton("save_and_switch"));
    });

    expect(view.update).toHaveBeenCalledTimes(1);
    expect(view.update).toHaveBeenCalledWith(
      expect.objectContaining({ apiSlug: "OpenAI", apiName: "My OpenAI" })
    );
    expect(getInput(view.container, "apiName").value).toBe("DeepSeek");

    view.unmount();
  });

  test("re-sorting the list also asks first while there are edits", async () => {
    const view = await renderTwoApis();
    const { alphaSortApis } = useApiList.mock.results[0].value;
    await editApiName(view.container, "My OpenAI");

    await act(async () => {
      Simulate.click(getButton(view.container, "sort_alphabetically"));
    });

    expect(alphaSortApis).not.toHaveBeenCalled();
    expect(getDialog().textContent).toContain("save_and_continue");

    await act(async () => {
      Simulate.click(getDialogButton("save_and_continue"));
    });

    expect(view.update).toHaveBeenCalledTimes(1);
    expect(alphaSortApis).toHaveBeenCalledTimes(1);

    view.unmount();
  });

  test("the closing dialog keeps its wording during the fade-out", async () => {
    const view = await renderTwoApis();
    await editApiName(view.container, "My OpenAI");

    await act(async () => {
      Simulate.click(getButton(view.container, "sort_alphabetically"));
    });
    await act(async () => {
      Simulate.click(getDialogButton("cancel"));
    });

    // MUI 對話框關閉時有淡出動畫，這段期間內容不應跳成「儲存並切換」
    const closingDialog = getDialog();
    expect(closingDialog).not.toBeNull();
    expect(closingDialog.textContent).toContain("save_and_continue");
    expect(closingDialog.textContent).not.toContain("save_and_switch");

    view.unmount();
  });

  describe("leaving through an in-app link", () => {
    beforeEach(() => {
      followedLinks = [];
      window.history.replaceState(null, "", "#/apis");
    });

    afterEach(() => {
      window.history.replaceState(null, "", "/");
    });

    // 模擬 react-router 的 NavLink：點擊到達連結本身時才切換頁面
    let followedLinks = [];

    function addSidebarLink(href = "#/rules") {
      const link = document.createElement("a");
      link.setAttribute("href", href);
      link.textContent = "rules";
      link.addEventListener("click", (event) => {
        event.preventDefault();
        followedLinks = [...followedLinks, href];
      });
      document.body.appendChild(link);
      return link;
    }

    async function clickLink(link, init = {}) {
      let event;
      await act(async () => {
        event = new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          ...init,
        });
        link.dispatchEvent(event);
      });
      return event;
    }

    test("navigates right away when nothing was edited", async () => {
      const view = await renderTwoApis();
      const link = addSidebarLink();

      await clickLink(link);

      expect(getDialog()).toBeNull();
      expect(followedLinks).toEqual(["#/rules"]);

      view.unmount();
    });

    test("asks first and stays on cancel", async () => {
      const view = await renderTwoApis();
      const link = addSidebarLink();
      await editApiName(view.container, "My OpenAI");

      const event = await clickLink(link);

      expect(event.defaultPrevented).toBe(true);
      expect(getDialog().textContent).toContain("save_and_continue");
      expect(followedLinks).toEqual([]);

      await act(async () => {
        Simulate.click(getDialogButton("cancel"));
      });

      expect(followedLinks).toEqual([]);
      expect(getInput(view.container, "apiName").value).toBe("My OpenAI");

      view.unmount();
    });

    test("discard follows the link without saving", async () => {
      const view = await renderTwoApis();
      const link = addSidebarLink();
      await editApiName(view.container, "My OpenAI");
      await clickLink(link);

      await act(async () => {
        Simulate.click(getDialogButton("discard_changes"));
      });

      expect(view.update).not.toHaveBeenCalled();
      expect(followedLinks).toEqual(["#/rules"]);

      view.unmount();
    });

    test("save and continue saves, then follows the link", async () => {
      const view = await renderTwoApis();
      const link = addSidebarLink();
      await editApiName(view.container, "My OpenAI");
      await clickLink(link);

      await act(async () => {
        Simulate.click(getDialogButton("save_and_continue"));
      });

      expect(view.update).toHaveBeenCalledWith(
        expect.objectContaining({ apiSlug: "OpenAI", apiName: "My OpenAI" })
      );
      expect(followedLinks).toEqual(["#/rules"]);

      view.unmount();
    });

    test("leaves new-tab clicks, external links and the current page alone", async () => {
      const view = await renderTwoApis();
      await editApiName(view.container, "My OpenAI");

      await clickLink(addSidebarLink(), { metaKey: true });
      await clickLink(addSidebarLink("https://example.com/help"));
      await clickLink(addSidebarLink("#/apis"));

      expect(followedLinks).toEqual([
        "#/rules",
        "https://example.com/help",
        "#/apis",
      ]);
      expect(getDialog()).toBeNull();

      view.unmount();
    });

    // 側欄實際用的是 react-router 的 NavLink：確認重新點擊後真的會切換頁面
    async function renderInHashRouter() {
      const view = await renderApis();
      await act(async () => {
        view.root.render(
          <HashRouter>
            <NavLink to="/rules">rules link</NavLink>
            <Routes>
              <Route path="/apis" element={<Apis />} />
              <Route path="/rules" element={<p>rules page</p>} />
            </Routes>
          </HashRouter>
        );
      });
      return view;
    }

    test("works with the real NavLink inside a HashRouter", async () => {
      const view = await renderInHashRouter();
      await editApiName(view.container, "My OpenAI");
      const link = Array.from(view.container.querySelectorAll("a")).find(
        (node) => node.textContent === "rules link"
      );

      await clickLink(link);
      expect(view.container.textContent).not.toContain("rules page");
      expect(getDialog()).not.toBeNull();

      await act(async () => {
        Simulate.click(getDialogButton("discard_changes"));
      });

      expect(window.location.hash).toBe("#/rules");
      expect(view.container.textContent).toContain("rules page");

      view.unmount();
    });

    test("stops guarding once the page is gone", async () => {
      const view = await renderTwoApis();
      await editApiName(view.container, "My OpenAI");
      view.unmount();

      await clickLink(addSidebarLink());

      expect(followedLinks).toEqual(["#/rules"]);
    });
  });

  // 頁首搜尋到的翻譯服務（SettingsSearch.js）：人已經在這一頁，又點了 ?api= 的連結
  describe("following a ?api= link while already on this page", () => {
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const originalGetRect = HTMLElement.prototype.getBoundingClientRect;
    const scrollIntoView = jest.fn();

    beforeEach(() => {
      window.location.hash = "#/apis?api=OpenAI";
      HTMLElement.prototype.scrollIntoView = function (options) {
        scrollIntoView(this, options);
      };
    });

    afterEach(() => {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
      HTMLElement.prototype.getBoundingClientRect = originalGetRect;
      window.location.hash = "";
    });

    function ApisRoute() {
      return <Apis location={useLocation()} />;
    }

    async function renderWithLinks() {
      const view = await renderTwoApis();
      await act(async () => {
        view.root.render(
          <HashRouter>
            {["OpenAI", "DeepSeek", "Gone"].map((apiSlug) => (
              <Link key={apiSlug} to={`/apis?api=${apiSlug}`}>
                {`link ${apiSlug}`}
              </Link>
            ))}
            <Routes>
              <Route path="/apis" element={<ApisRoute />} />
            </Routes>
          </HashRouter>
        );
      });
      await flushEffects();
      scrollIntoView.mockClear();
      return view;
    }

    async function follow(view, apiSlug) {
      const link = Array.from(view.container.querySelectorAll("a")).find(
        (node) => node.textContent === `link ${apiSlug}`
      );
      await act(async () => {
        link.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true })
        );
      });
      await flushEffects();
    }

    const apiName = (view) => getInput(view.container, "apiName").value;

    test("switches to that service", async () => {
      const view = await renderWithLinks();
      expect(apiName(view)).toBe("OpenAI");

      await follow(view, "DeepSeek");

      expect(getDialog()).toBeNull();
      expect(apiName(view)).toBe("DeepSeek");
      view.unmount();
    });

    test("a service that is not in the list changes nothing", async () => {
      const view = await renderWithLinks();
      await follow(view, "Gone");

      expect(apiName(view)).toBe("OpenAI");
      view.unmount();
    });

    test("asks once about unsaved edits, then switches", async () => {
      const view = await renderWithLinks();
      await editApiName(view.container, "My OpenAI");
      await follow(view, "DeepSeek");
      expect(getDialog()).not.toBeNull();
      expect(apiName(view)).toBe("My OpenAI");

      await act(async () => {
        Simulate.click(getDialogButton("discard_changes"));
      });
      await flushEffects();

      expect(window.location.hash).toBe("#/apis?api=DeepSeek");
      expect(apiName(view)).toBe("DeepSeek");
      // 對話框正在淡出，沒有又跳出「換一個服務」那一版
      expect(getDialog()?.textContent || "").not.toContain("save_and_switch");
      expect(view.update).not.toHaveBeenCalled();
      view.unmount();
    });

    test("cancel keeps the service and the edits", async () => {
      const view = await renderWithLinks();
      await editApiName(view.container, "My OpenAI");
      await follow(view, "DeepSeek");
      await act(async () => {
        Simulate.click(getDialogButton("cancel"));
      });

      expect(window.location.hash).toBe("#/apis?api=OpenAI");
      expect(apiName(view)).toBe("My OpenAI");
      view.unmount();
    });

    test("discarding edits of the service being edited really drops them", async () => {
      const view = await renderWithLinks();
      await follow(view, "DeepSeek");
      await clickListItem(view.container, "OpenAI");
      await editApiName(view.container, "My OpenAI");
      await follow(view, "OpenAI");
      await act(async () => {
        Simulate.click(getDialogButton("discard_changes"));
      });
      await flushEffects();

      expect(apiName(view)).toBe("OpenAI");
      view.unmount();
    });

    test("scrolls to the form only when it sits below the list", async () => {
      let listBottom = 400;
      HTMLElement.prototype.getBoundingClientRect = function () {
        return this.matches('[data-setting="apiList"]')
          ? { top: 300, bottom: listBottom }
          : { top: 500, bottom: 900 };
      };
      const scrolledTo = () =>
        scrollIntoView.mock.calls.map(([element, { block }]) =>
          element.hasAttribute("data-api-slug")
            ? `${element.getAttribute("data-api-slug")}:${block}`
            : `form:${block}`
        );
      const view = await renderWithLinks();

      // 視窗窄：表單在清單下面
      await follow(view, "DeepSeek");
      expect(scrolledTo()).toEqual(["DeepSeek:nearest", "form:start"]);
      // 本來就選著它，一樣帶人過去
      scrollIntoView.mockClear();
      await follow(view, "DeepSeek");
      expect(scrolledTo()).toEqual(["DeepSeek:nearest", "form:start"]);

      // 視窗寬：清單和表單並排，捲清單就好
      listBottom = 1200;
      scrollIntoView.mockClear();
      await follow(view, "OpenAI");
      expect(scrolledTo()).toEqual(["OpenAI:nearest"]);
      view.unmount();
    });
  });

  test("warns before the page is closed with unsaved edits", async () => {
    const view = await renderTwoApis();
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    await editApiName(view.container, "My OpenAI");
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);

    view.unmount();
  });
});

describe("Apis form layout", () => {
  afterEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  function getToolbar(container) {
    const toolbar = container.querySelector(
      '[role="group"][aria-label="api_actions"]'
    );
    if (!toolbar) {
      throw new Error("Unable to find the action toolbar");
    }
    return toolbar;
  }

  function getMenuItem(text) {
    const item = Array.from(
      document.body.querySelectorAll('[role="menuitem"]')
    ).find((node) => node.textContent === text);
    if (!item) {
      throw new Error(`Unable to find menu item ${text}`);
    }
    return item;
  }

  async function openMoreActions(container) {
    await act(async () => {
      Simulate.click(
        getToolbar(container).querySelector('[aria-label="more_actions"]')
      );
    });
  }

  async function clickMenuItem(text) {
    await act(async () => {
      Simulate.click(getMenuItem(text));
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  test("groups the AI form into labelled sections", async () => {
    const view = await renderApis();
    const text = view.container.textContent;

    [
      "api_section_connection",
      "api_section_translation",
      "api_section_performance",
      "api_section_advanced",
    ].forEach((key) => expect(text).toContain(key));

    view.unmount();
  });

  test("machine engines have no AI translation section", async () => {
    const view = await renderApis(
      createApi({ apiSlug: "Google2", apiName: "Google2", apiType: "Google2" })
    );

    expect(view.container.textContent).not.toContain("api_section_translation");
    expect(view.container.textContent).toContain("api_section_performance");

    view.unmount();
  });

  test("the action bar is a labelled group, not an arrow-key toolbar", async () => {
    // 每個控制項都是獨立的 Tab 停駐點，宣告 toolbar 會讓讀屏以為可以用方向鍵切換
    const view = await renderApis();

    expect(getToolbar(view.container)).toBeTruthy();
    expect(view.container.querySelector('[role="toolbar"]')).toBeNull();

    view.unmount();
  });

  test("save and test sit in the action toolbar, destructive actions do not", async () => {
    const view = await renderApis();
    const labels = Array.from(
      getToolbar(view.container).querySelectorAll("button")
    ).map((button) => button.textContent);

    expect(labels).toEqual(expect.arrayContaining(["save", "click_test"]));
    expect(labels).not.toContain("delete");
    expect(labels).not.toContain("restore_default");
    expect(labels).not.toContain("copy_api");

    view.unmount();
  });

  test("delete from the overflow menu still asks first", async () => {
    mockConfirm.mockResolvedValue(true);
    const view = await renderApis();

    await openMoreActions(view.container);
    await clickMenuItem("delete");

    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(view.deleteApi).toHaveBeenCalledWith("OpenAI");

    view.unmount();
  });

  test("restore default asks first and does nothing when cancelled", async () => {
    mockConfirm.mockResolvedValue(false);
    const view = await renderApis();

    await openMoreActions(view.container);
    await clickMenuItem("restore_default");

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: "restore_default_confirm" })
    );
    expect(view.reset).not.toHaveBeenCalled();

    mockConfirm.mockResolvedValue(true);
    await openMoreActions(view.container);
    await clickMenuItem("restore_default");

    expect(view.reset).toHaveBeenCalledTimes(1);

    view.unmount();
  });

  test("copy from the overflow menu copies the current form", async () => {
    const view = await renderApis();
    await act(async () => {
      Simulate.change(getInput(view.container, "apiName"), {
        target: { name: "apiName", value: "Edited" },
      });
    });

    await openMoreActions(view.container);
    await clickMenuItem("copy_api");

    expect(view.copyApi).toHaveBeenCalledWith(
      expect.objectContaining({ apiSlug: "OpenAI", apiName: "Edited" })
    );

    view.unmount();
  });

  test.each([OPT_TRANS_TENCENT, OPT_TRANS_OPENCODEGO])(
    "an unavailable %s entry cannot be copied into a new entry",
    async (apiType) => {
      const view = await renderApis(
        createApi({ apiSlug: apiType, apiName: apiType, apiType })
      );

      await openMoreActions(view.container);
      const copyItem = getMenuItem("copy_api");
      expect(copyItem.getAttribute("aria-disabled")).toBe("true");
      // 其他操作照常可用。要在點擊之前看：點了任何一項選單就開始關閉，
      // 關閉動畫一結束項目就不在頁面上了（機器忙的時候這個測試因此偶爾失敗）
      expect(getMenuItem("delete").getAttribute("aria-disabled")).not.toBe(
        "true"
      );

      await clickMenuItem("copy_api");
      expect(view.copyApi).not.toHaveBeenCalled();

      view.unmount();
    }
  );

  test("performance fields stay in the page while their section is collapsed", async () => {
    const view = await renderApis();

    expect(getInput(view.container, "fetchLimit")).toBeTruthy();
    expect(getInput(view.container, "httpTimeout")).toBeTruthy();

    view.unmount();
  });

  test("advanced fields show up after expanding their section", async () => {
    const view = await renderApis();
    expect(view.container.querySelector('[name="aiTerms"]')).toBeNull();

    const summary = Array.from(
      view.container.querySelectorAll('[role="button"]')
    ).find((node) => node.textContent === "api_section_advanced");
    await act(async () => {
      Simulate.click(summary);
    });

    expect(view.container.querySelector('[name="aiTerms"]')).not.toBeNull();
    expect(
      view.container.querySelector('[name="customHeader"]')
    ).not.toBeNull();

    view.unmount();
  });

  // 上下文會多送前幾批的原文與譯文、多花輸入費用：選項底下要有說明
  test("the context option explains what it sends and costs", async () => {
    const view = await renderApis();

    expect(getInput(view.container, "useContext")).toBeTruthy();
    const helpers = Array.from(
      view.container.querySelectorAll(".MuiFormHelperText-root")
    ).map((node) => node.textContent);
    expect(helpers).toContain("use_context_helper");

    view.unmount();
  });

  // 術語輸入框下方即時顯示認得幾條（AiTermsHelper）；全形標點寫的術語也算
  test("the glossary field shows how many terms were recognised", async () => {
    const view = await renderApis();
    const summary = Array.from(
      view.container.querySelectorAll('[role="button"]')
    ).find((node) => node.textContent === "api_section_advanced");
    await act(async () => {
      Simulate.click(summary);
    });

    const field = view.container.querySelector('textarea[name="aiTerms"]');
    const helperText = () =>
      document.getElementById(field.getAttribute("aria-describedby"))
        .textContent;
    expect(helperText()).toBe("ai_terms_helper");

    await act(async () => {
      Simulate.change(field, {
        target: { name: "aiTerms", value: "Hermione，妙麗；Hogwarts" },
      });
    });

    expect(helperText()).toBe(
      "ai_terms_helperai_terms_countai_terms_untranslated"
    );

    view.unmount();
  });
});

describe("Apis fill layout", () => {
  afterEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  // ContentShell 已替 /apis 準備固定高度的外框；頁面自己再寫 calc(100vh - Npx) 會造成外層與面板雙捲軸
  test("fills the shell frame with flex instead of a hard-coded viewport height", async () => {
    const view = await renderApis();
    const root = view.container.firstElementChild;
    const stack = root.firstElementChild;
    const masterDetail =
      view.container.querySelector("ul.MuiList-root").parentElement
        .parentElement;

    expectFillLayout(root, stack, masterDetail);

    view.unmount();
  });
});

// 「填入金鑰」帶來的 ?api= 與全域規則正在用的服務：一打開就選好，不用在清單裡找
describe("Apis initial selection", () => {
  const apis = () => [
    createApi({ apiSlug: "BuiltinAI", apiName: "BuiltinAI" }),
    createApi({ apiSlug: "OpenAI", apiName: "OpenAI" }),
    createApi({ apiSlug: "Claude", apiName: "Claude" }),
  ];
  const selectedName = (container) =>
    container.querySelector(".Mui-selected")?.textContent || "";

  afterEach(() => {
    window.location.hash = "";
    getRulesWithDefault.mockImplementation(() => Promise.resolve([]));
  });

  test("selects the service the global rule uses and marks it in use", async () => {
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "OpenAI" }])
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    expect(selectedName(view.container)).toContain("OpenAI");
    expect(selectedName(view.container)).toContain("api_in_use");
    view.unmount();
  });

  test("the service named in the link wins over the one in use", async () => {
    window.location.hash = "#/apis?api=Claude";
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "OpenAI" }])
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    expect(selectedName(view.container)).toContain("Claude");
    view.unmount();
  });

  test("falls back to the first service when nothing matches", async () => {
    window.location.hash = "#/apis?api=Gone";
    getRulesWithDefault.mockImplementation(() =>
      Promise.reject(new Error("storage down"))
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    expect(selectedName(view.container)).toContain("BuiltinAI");
    view.unmount();
  });
});

describe("Apis use for web pages", () => {
  const apis = () => [
    createApi({ apiSlug: "OpenAI", apiName: "OpenAI" }),
    createApi({ apiSlug: "Claude", apiName: "Claude" }),
  ];
  const findUseButton = (container) =>
    Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "api_use_for_pages"
    );

  afterEach(() => {
    window.location.hash = "";
    getRulesWithDefault.mockImplementation(() => Promise.resolve([]));
    setRules.mockImplementation(() => Promise.resolve());
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  test("is hidden for the service web pages already use", async () => {
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "OpenAI" }])
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    expect(findUseButton(view.container)).toBeUndefined();
    view.unmount();
  });

  test("switches only the global rule to the selected service", async () => {
    window.location.hash = "#/apis?api=Claude";
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([
        { pattern: "example.com", apiSlug: "OpenAI" },
        { pattern: "*", apiSlug: "OpenAI", toLang: "zh-TW" },
      ])
    );
    setRules.mockImplementation(() => Promise.resolve());
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    const button = findUseButton(view.container);
    expect(button).toBeDefined();
    expect(button.disabled).toBe(false);
    await act(async () => {
      Simulate.click(button);
    });
    await flushEffects();

    expect(setRules).toHaveBeenCalledWith([
      { pattern: "example.com", apiSlug: "OpenAI" },
      { pattern: "*", apiSlug: "Claude", toLang: "zh-TW" },
    ]);
    expect(debounceSyncMeta).toHaveBeenCalledTimes(1);
    expect(mockAlert.success).toHaveBeenCalledTimes(1);
    expect(mockAlert.error).not.toHaveBeenCalled();
    // 切換後變成「使用中」，按鈕收起來
    expect(findUseButton(view.container)).toBeUndefined();
    expect(
      view.container.querySelector(".Mui-selected")?.textContent
    ).toContain("api_in_use");
    view.unmount();
  });

  test("waits for unsaved changes to be saved first", async () => {
    window.location.hash = "#/apis?api=Claude";
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "OpenAI" }])
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    await act(async () => {
      Simulate.change(getInput(view.container, "apiName"), {
        target: { name: "apiName", value: "Claude (work)" },
      });
    });

    expect(findUseButton(view.container).disabled).toBe(true);
    view.unmount();
  });

  test("reports a failed switch instead of pretending it worked", async () => {
    window.location.hash = "#/apis?api=Claude";
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "OpenAI" }])
    );
    setRules.mockImplementation(() => Promise.reject(new Error("quota")));
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    await act(async () => {
      Simulate.click(findUseButton(view.container));
    });
    await flushEffects();

    expect(mockAlert.error).toHaveBeenCalledWith("api_use_for_pages_failed");
    expect(mockAlert.success).not.toHaveBeenCalled();
    expect(findUseButton(view.container)).toBeDefined();
    view.unmount();
  });
});

describe("Apis test and save feedback", () => {
  afterEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  const renderToast = (node) => {
    const content = document.createElement("div");
    const root = createRoot(content);
    act(() => root.render(node));
    const text = content.textContent;
    act(() => root.unmount());
    return text;
  };

  test("a failed test shows a readable message, not the raw response", async () => {
    apiTranslate.mockRejectedValue(
      new Error(
        JSON.stringify({
          url: "https://api.openai.com/v1/chat/completions",
          status: 401,
          statusText: "Unauthorized",
          response: { error: { message: "Incorrect API key provided" } },
        })
      )
    );
    const view = await renderApis();

    await act(async () => {
      Simulate.click(getButton(view.container, "click_test"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockAlert.error).toHaveBeenCalledTimes(1);
    const text = renderToast(mockAlert.error.mock.calls[0][0]);
    expect(text).toContain("test_failed");
    expect(text).toContain("page_error_hint_auth");
    expect(text).not.toContain("{");
    expect(text).not.toContain("api.openai.com");
    view.unmount();
  });

  test("a test of unsaved settings says they still need saving", async () => {
    apiTranslate.mockResolvedValue({ trText: "敏捷的棕色狐狸" });
    const view = await renderApis();

    await act(async () => {
      Simulate.change(getInput(view.container, "apiName"), {
        target: { name: "apiName", value: "OpenAI (work)" },
      });
    });
    await act(async () => {
      Simulate.click(getButton(view.container, "click_test"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockAlert.success).toHaveBeenCalledTimes(1);
    expect(renderToast(mockAlert.success.mock.calls[0][0])).toContain(
      "test_success_unsaved"
    );
    view.unmount();
  });

  test("saving confirms which service was saved", async () => {
    const update = jest.fn();
    const view = await renderApis(createApi(), update);

    await act(async () => {
      Simulate.change(getInput(view.container, "apiName"), {
        target: { name: "apiName", value: "OpenAI (work)" },
      });
    });
    await act(async () => {
      Simulate.click(getSaveButton(view.container));
    });

    expect(update).toHaveBeenCalledTimes(1);
    expect(mockAlert.success).toHaveBeenCalledWith("api_saved");
    view.unmount();
  });
});

// 刪除正在使用的服務前，確認框要列出哪些地方在用、刪除後會怎樣；沒人用的維持原本那一句
describe("Apis delete confirmation", () => {
  const apis = () => [
    createApi({ apiSlug: "OpenAI", apiName: "OpenAI" }),
    createApi({ apiSlug: "Claude", apiName: "Claude" }),
  ];

  const renderMessage = (node) => {
    if (typeof node === "string") {
      return node;
    }
    const content = document.createElement("div");
    const root = createRoot(content);
    act(() => root.render(node));
    const text = content.textContent;
    act(() => root.unmount());
    return text;
  };

  const clickDeleteInMenu = async (container) => {
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="more_actions"]'));
    });
    const item = Array.from(
      document.body.querySelectorAll('[role="menuitem"]')
    ).find((node) => node.textContent === "delete");
    await act(async () => {
      Simulate.click(item);
    });
    await flushEffects();
  };

  const confirmMessage = () =>
    renderMessage(mockConfirm.mock.calls[0][0].message);

  afterEach(() => {
    mockSetting = DEFAULT_TEST_SETTING;
    window.location.hash = "";
    getRulesWithDefault.mockImplementation(() => Promise.resolve([]));
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  test("an unused service keeps today's exact question", async () => {
    mockConfirm.mockResolvedValue(true);
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "Claude" }])
    );
    window.location.hash = "#/apis?api=OpenAI";
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    await clickDeleteInMenu(view.container);

    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockConfirm.mock.calls[0][0].message).toBe("delete_api_confirm");
    expect(view.deleteApi).toHaveBeenCalledWith("OpenAI");
    view.unmount();
  });

  test("a service in use lists where it is used, and nothing is deleted on cancel", async () => {
    mockConfirm.mockResolvedValue(false);
    mockSetting = {
      ...DEFAULT_TEST_SETTING,
      inputRule: { transOpen: true, apiSlug: "OpenAI" },
    };
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([
        { pattern: "news.example", apiSlug: "OpenAI" },
        { pattern: "*", apiSlug: "OpenAI" },
      ])
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    await clickDeleteInMenu(view.container);

    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockConfirm.mock.calls[0][0]).toEqual(
      expect.objectContaining({ danger: true })
    );
    const message = confirmMessage();
    expect(message).toContain("delete_api_confirm");
    expect(message).toContain("api_usage_intro");
    expect(message).toContain("api_usage_global_rule");
    expect(message).toContain("api_usage_rules");
    expect(message).toContain("input_translate");
    // 還沒同意使用第三方服務：不能說會改用 Google 翻譯
    expect(message).toContain("api_usage_after_stop");
    expect(message).not.toContain("api_usage_after_google");
    expect(message).toContain("api_usage_after_repick");
    expect(view.deleteApi).not.toHaveBeenCalled();
    view.unmount();
  });

  test("says pages switch to Google only when the user allows that fallback", async () => {
    mockConfirm.mockResolvedValue(true);
    mockSetting = { ...DEFAULT_TEST_SETTING, thirdPartyConsent: "granted" };
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "OpenAI" }])
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    await clickDeleteInMenu(view.container);

    const message = confirmMessage();
    expect(message).toContain("api_usage_after_google");
    expect(message).not.toContain("api_usage_after_stop");
    expect(view.deleteApi).toHaveBeenCalledWith("OpenAI");
    view.unmount();
  });

  test("reads the rules again at click time, not the ones from page load", async () => {
    mockConfirm.mockResolvedValue(false);
    const view = await renderApis(undefined, undefined, { transApis: apis() });
    // 頁面打開後，別的分頁把全域規則改成用這個服務
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "OpenAI" }])
    );

    await clickDeleteInMenu(view.container);

    expect(confirmMessage()).toContain("api_usage_global_rule");
    view.unmount();
  });

  test("still asks with the plain question when the rules cannot be read", async () => {
    mockConfirm.mockResolvedValue(true);
    const view = await renderApis(undefined, undefined, { transApis: apis() });
    getRulesWithDefault.mockImplementation(() =>
      Promise.reject(new Error("storage down"))
    );

    await clickDeleteInMenu(view.container);

    expect(mockConfirm.mock.calls[0][0].message).toBe("delete_api_confirm");
    expect(view.deleteApi).toHaveBeenCalledWith("OpenAI");
    view.unmount();
  });

  test("a bulk delete names the selected services that are in use", async () => {
    mockConfirm.mockResolvedValue(true);
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "Claude" }])
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });
    const { deleteApis } = useApiList.mock.results[0].value;

    await act(async () => {
      Simulate.click(getButton(view.container, "bulk_actions"));
    });
    await act(async () => {
      Simulate.click(getButton(view.container, "select_all"));
    });
    await act(async () => {
      Simulate.click(getButton(view.container, "delete"));
    });
    await flushEffects();

    expect(mockConfirm).toHaveBeenCalledTimes(1);
    const message = confirmMessage();
    expect(message).toContain("Delete 2 selected interfaces?");
    expect(message).toContain("api_usage_intro_named");
    expect(message).toContain("api_usage_global_rule");
    expect(deleteApis).toHaveBeenCalledWith(["OpenAI", "Claude"]);
    view.unmount();
  });

  test("a bulk delete of unused services keeps the plain question", async () => {
    mockConfirm.mockResolvedValue(false);
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    await act(async () => {
      Simulate.click(getButton(view.container, "bulk_actions"));
    });
    await act(async () => {
      Simulate.click(getButton(view.container, "select_all"));
    });
    await act(async () => {
      Simulate.click(getButton(view.container, "delete"));
    });
    await flushEffects();

    expect(mockConfirm.mock.calls[0][0].message).toBe(
      "Delete 2 selected interfaces?"
    );
    view.unmount();
  });
});

// 清單上標出哪些服務填了自己的金鑰；只說有沒有，不顯示金鑰內容
describe("Apis key chip", () => {
  const SECRET = "sk-secret-0123456789";
  const itemText = (container, slug) =>
    container.querySelector(`[data-api-slug="${slug}"]`).textContent;

  afterEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  test("marks services with a key the user typed, and only those", async () => {
    const google = DEFAULT_API_LIST.find(
      (api) => api.apiSlug === OPT_TRANS_GOOGLE_2
    );
    const view = await renderApis(undefined, undefined, {
      transApis: [
        createApi({ apiSlug: "OpenAI", apiName: "OpenAI", key: SECRET }),
        createApi({ apiSlug: "Claude", apiName: "Claude", key: "" }),
        createApi({ apiSlug: "Blank", apiName: "Blank", key: " ,\n" }),
        // 內建的公開金鑰不是使用者填的
        { ...google },
      ],
    });

    expect(google.key).toBeTruthy();
    expect(itemText(view.container, "OpenAI")).toContain("api_has_key");
    expect(itemText(view.container, "Claude")).not.toContain("api_has_key");
    expect(itemText(view.container, "Blank")).not.toContain("api_has_key");
    expect(itemText(view.container, google.apiSlug)).not.toContain(
      "api_has_key"
    );
    // 清單裡不會出現金鑰內容
    expect(view.container.querySelector("ul").textContent).not.toContain(
      SECRET
    );
    view.unmount();
  });
});

// 網頁翻譯（全域規則）選的服務沒有金鑰或已經不在清單裡時，在其他可用服務的表單上方提醒並給按鈕
describe("Apis pages notice", () => {
  const apis = () => [
    createApi({ apiSlug: "OpenAI", apiName: "OpenAI", key: "" }),
    createApi({ apiSlug: "Claude", apiName: "Claude", key: "sk-claude" }),
  ];
  const useButtons = (container) =>
    Array.from(container.querySelectorAll("button")).filter(
      (button) => button.textContent === "api_use_for_pages"
    );
  const noticeText = (container) =>
    Array.from(container.querySelectorAll('[role="alert"]'))
      .map((node) => node.textContent)
      .find((text) => text.includes("api_pages_notice")) || "";

  const openClaudeWithGlobal = async (apiSlug, transApis = apis()) => {
    window.location.hash = "#/apis?api=Claude";
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug, toLang: "zh-TW" }])
    );
    return renderApis(undefined, undefined, { transApis });
  };

  afterEach(() => {
    mockSetting = DEFAULT_TEST_SETTING;
    window.location.hash = "";
    getRulesWithDefault.mockImplementation(() => Promise.resolve([]));
    setRules.mockImplementation(() => Promise.resolve());
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  test("without consent it says pages are not translated, and offers one clear button", async () => {
    const view = await openClaudeWithGlobal("OpenAI");

    const text = noticeText(view.container);
    expect(text).toContain("api_pages_notice_missing");
    expect(text).not.toContain("api_pages_notice_fallback");
    expect(text).toContain("api_pages_notice_switch");
    // 只有提醒裡那一個按鈕，下方操作列不再重複
    const buttons = useButtons(view.container);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].className).toContain("MuiButton-contained");
    view.unmount();
  });

  test("with the Google fallback allowed it says Google is doing the translating", async () => {
    mockSetting = { ...DEFAULT_TEST_SETTING, thirdPartyConsent: "granted" };
    const view = await openClaudeWithGlobal("OpenAI");

    const text = noticeText(view.container);
    expect(text).toContain("api_pages_notice_fallback");
    expect(text).not.toContain("api_pages_notice_missing");
    view.unmount();
  });

  test("the button switches the global rule and the notice goes away", async () => {
    const view = await openClaudeWithGlobal("OpenAI");

    await act(async () => {
      Simulate.click(useButtons(view.container)[0]);
    });
    await flushEffects();

    expect(setRules).toHaveBeenCalledWith([
      { pattern: "*", apiSlug: "Claude", toLang: "zh-TW" },
    ]);
    expect(noticeText(view.container)).toBe("");
    expect(useButtons(view.container)).toHaveLength(0);
    view.unmount();
  });

  test("the button waits for unsaved changes", async () => {
    const view = await openClaudeWithGlobal("OpenAI");

    await act(async () => {
      Simulate.change(getInput(view.container, "apiName"), {
        target: { name: "apiName", value: "Claude (work)" },
      });
    });

    const buttons = useButtons(view.container);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].disabled).toBe(true);
    view.unmount();
  });

  test("no notice when the service in use has its key", async () => {
    const view = await openClaudeWithGlobal("OpenAI", [
      createApi({ apiSlug: "OpenAI", apiName: "OpenAI", key: "sk-openai" }),
      createApi({ apiSlug: "Claude", apiName: "Claude", key: "sk-claude" }),
    ]);

    expect(noticeText(view.container)).toBe("");
    // 原本操作列的按鈕照舊
    const buttons = useButtons(view.container);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].className).not.toContain("MuiButton-contained");
    view.unmount();
  });

  test("no notice when the user picked a free engine on purpose", async () => {
    const google = DEFAULT_API_LIST.find(
      (api) => api.apiSlug === OPT_TRANS_GOOGLE_2
    );
    const view = await openClaudeWithGlobal(google.apiSlug, [
      { ...google },
      createApi({ apiSlug: "Claude", apiName: "Claude", key: "sk-claude" }),
    ]);

    expect(noticeText(view.container)).toBe("");
    view.unmount();
  });

  test("no notice on a service that is not set up itself", async () => {
    const view = await openClaudeWithGlobal("OpenAI", [
      createApi({ apiSlug: "OpenAI", apiName: "OpenAI", key: "" }),
      createApi({ apiSlug: "Claude", apiName: "Claude", key: "" }),
    ]);

    expect(noticeText(view.container)).toBe("");
    view.unmount();
  });

  test("a global rule pointing at a deleted service is called out, with the same button", async () => {
    const view = await openClaudeWithGlobal("Deleted service");

    const text = noticeText(view.container);
    expect(text).toContain("api_pages_notice_gone_missing");
    expect(text).toContain("api_pages_notice_switch");
    const buttons = useButtons(view.container);
    expect(buttons).toHaveLength(1);

    await act(async () => {
      Simulate.click(buttons[0]);
    });
    await flushEffects();

    expect(setRules).toHaveBeenCalledWith([
      { pattern: "*", apiSlug: "Claude", toLang: "zh-TW" },
    ]);
    expect(noticeText(view.container)).toBe("");
    view.unmount();
  });

  test("with the fallback allowed, a deleted service means Google is translating", async () => {
    mockSetting = { ...DEFAULT_TEST_SETTING, thirdPartyConsent: "granted" };
    const view = await openClaudeWithGlobal("Deleted service");

    expect(noticeText(view.container)).toContain(
      "api_pages_notice_gone_fallback"
    );
    view.unmount();
  });

  test("on a service without its key, a deleted in-use service asks to pick a usable one", async () => {
    window.location.hash = "#/apis?api=OpenAI";
    getRulesWithDefault.mockImplementation(() =>
      Promise.resolve([{ pattern: "*", apiSlug: "Deleted service" }])
    );
    const view = await renderApis(undefined, undefined, { transApis: apis() });

    const text = noticeText(view.container);
    expect(text).toContain("api_pages_notice_gone_missing");
    expect(text).toContain("api_pages_notice_pick");
    expect(text).not.toContain("api_pages_notice_switch");
    view.unmount();
  });
});
