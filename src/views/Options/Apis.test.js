import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import Apis from "./Apis";
import {
  OPT_TRANS_AZUREAI,
  OPT_TRANS_CUSTOMIZE,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENAI,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_TENCENT,
} from "../../config";
import { apiTranslate } from "../../apis";
import { fetchModelList } from "../../libs/modelList";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollTo = jest.fn();

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key, fallback) => fallback || key,
}));

jest.mock("../../hooks/Api", () => ({
  useApiList: jest.fn(),
  useApiItem: jest.fn(),
}));

jest.mock("../../hooks/Prompt", () => ({
  usePromptList: () => ({ prompts: [] }),
}));

jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => jest.fn(),
}));

const mockAlert = {
  success: jest.fn(),
  error: jest.fn(),
};

jest.mock("../../hooks/Alert", () => ({
  useAlert: () => mockAlert,
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: { prompts: [], subtitleSetting: {}, uiLang: "zh" },
  }),
}));

jest.mock("../../apis", () => ({
  apiTranslate: jest.fn(),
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

  useApiList.mockReturnValue({
    transApis,
    addApi,
    deleteApi: jest.fn(),
    deleteApis: jest.fn(),
    pinApis: jest.fn(),
    disableApis: jest.fn(),
    enableApis: jest.fn(),
    copyApi: jest.fn(),
    alphaSortApis: jest.fn(),
    reorderApis: jest.fn(),
  });
  useApiItem.mockImplementation((apiSlug) => ({
    api: transApis.find((item) => item.apiSlug === apiSlug),
    update,
    reset: jest.fn(),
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

    ["api_url", "api_key", "api_model", "api_temperature", "api_max_tokens"].forEach(
      (key) => expect(text).toContain(key)
    );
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

  test("Azure region and custom hooks use translated labels", async () => {
    const azure = await renderApis(
      createApi({ apiSlug: "AzureAI", apiType: OPT_TRANS_AZUREAI })
    );
    expect(azure.container.textContent).toContain("api_region");
    expect(azure.container.textContent).not.toContain("Region");
    azure.unmount();

    const custom = await renderApis(
      createApi({ apiSlug: "Custom", apiType: OPT_TRANS_CUSTOMIZE })
    );
    expect(custom.container.textContent).toContain("api_request_hook");
    expect(custom.container.textContent).toContain("api_response_hook");
    expect(custom.container.textContent).not.toMatch(/Request Hook|Response Hook/);
    custom.unmount();
  });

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
