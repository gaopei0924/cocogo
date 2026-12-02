import { act } from "react";
import { createRoot } from "react-dom/client";
import { expectFillLayout } from "./fillViewport.testUtils";
import { Simulate } from "react-dom/test-utils";
import { HashRouter, NavLink, Route, Routes } from "react-router-dom";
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
