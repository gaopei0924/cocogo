// 拖曳排序要用真正的 useApiList／useApiItem：重排會重建每個 api 物件，
// 表單因引用改變而重設，這條路徑在 Apis.test.js（hooks 被 mock）裡測不到。
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import Apis from "./Apis";
import {
  DEFAULT_API_LIST,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_OPENAI,
} from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollTo = jest.fn();

// 這個檔案的每個測試都會渲染整份 MUI 設定表單，花的是 CPU（React／MUI 開發模式加上 jsdom 排版），
// 不是在等待；機器忙的時候單一測試可能超過 Jest 預設的 5 秒，所以放寬到 30 秒。
jest.setTimeout(30000);

// 「API 設定」一打開先選全域規則正在用的服務（從 storage 讀規則）
jest.mock("../../libs/storage", () => ({
  getRulesWithDefault: jest.fn(() => Promise.resolve([])),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key, fallback) => fallback || key,
}));

// 用真正的預設提示詞清單：表單的提示詞選單才有預設值對應的選項，不會每次渲染都印 MUI out-of-range 警告
jest.mock("../../hooks/Prompt", () => {
  const prompts = jest.requireActual("../../config/prompt").getAllPrompts([]);
  return { usePromptList: () => ({ prompts }) };
});

jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => jest.fn(),
}));

jest.mock("../../hooks/Alert", () => ({
  useAlert: () => ({ success: jest.fn(), error: jest.fn() }),
}));

jest.mock("../../apis", () => ({
  apiTranslate: jest.fn(),
}));

// 會保存狀態的設定 context，updateSetting 的行為和正式的 SettingProvider 一樣接受函式
jest.mock("../../hooks/Setting", () => {
  const React = require("react");
  const SettingContext = React.createContext(null);

  function MockSettingProvider({ initialSetting, children }) {
    const [setting, setSetting] = React.useState(initialSetting);
    const updateSetting = React.useCallback((objOrFn) => {
      setSetting((prev) =>
        typeof objOrFn === "function" ? objOrFn(prev) : { ...prev, ...objOrFn }
      );
    }, []);
    const value = React.useMemo(
      () => ({ setting, updateSetting }),
      [setting, updateSetting]
    );
    return React.createElement(SettingContext.Provider, { value }, children);
  }

  return {
    MockSettingProvider,
    useSetting: () => React.useContext(SettingContext),
  };
});

const { MockSettingProvider } = require("../../hooks/Setting");

const defaultOf = (apiType) =>
  DEFAULT_API_LIST.find((api) => api.apiType === apiType);

function createSetting() {
  return {
    prompts: [],
    subtitleSetting: {},
    uiLang: "zh",
    // 不讓自動補齊內建服務的 effect 加入其他項目，清單只留兩個
    deletedTransApiSlugs: DEFAULT_API_LIST.map((api) => api.apiSlug),
    transApis: [
      { ...defaultOf(OPT_TRANS_OPENAI), sortOrder: 0 },
      { ...defaultOf(OPT_TRANS_DEEPSEEK), sortOrder: 1 },
    ],
  };
}

async function renderApis() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(
      <MockSettingProvider initialSetting={createSetting()}>
        <Apis />
      </MockSettingProvider>
    );
  });

  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function getListOrder(container) {
  return Array.from(container.querySelectorAll("li")).map((item) =>
    item.textContent.trim()
  );
}

function getListItem(container, name) {
  const item = Array.from(container.querySelectorAll("li")).find(
    (node) => node.textContent.trim() === name
  );
  if (!item) {
    throw new Error(`Unable to find list item ${name}`);
  }
  return item;
}

function getApiNameInput(container) {
  return container.querySelector('input[name="apiName"]');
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
    Simulate.change(getApiNameInput(container), {
      target: { name: "apiName", value },
    });
  });
}

// 把 fromName 拖到 toName 上放開
async function dragOnto(container, fromName, toName) {
  const fromSlug = fromName;
  const dataTransfer = {
    effectAllowed: "",
    dropEffect: "",
    setData: jest.fn(),
    getData: () => fromSlug,
  };
  const handle = getListItem(container, fromName).querySelector(
    '[draggable="true"]'
  );

  await act(async () => {
    Simulate.dragStart(handle, { dataTransfer });
  });
  await act(async () => {
    Simulate.dragOver(getListItem(container, toName), { dataTransfer });
  });
  await act(async () => {
    Simulate.drop(getListItem(container, toName), { dataTransfer });
  });
}

describe("Apis drag to reorder with unsaved edits", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("reorders right away when nothing was edited", async () => {
    const view = await renderApis();
    expect(getListOrder(view.container)).toEqual([
      OPT_TRANS_OPENAI,
      OPT_TRANS_DEEPSEEK,
    ]);

    await dragOnto(view.container, OPT_TRANS_DEEPSEEK, OPT_TRANS_OPENAI);

    expect(getDialog()).toBeNull();
    expect(getListOrder(view.container)).toEqual([
      OPT_TRANS_DEEPSEEK,
      OPT_TRANS_OPENAI,
    ]);

    view.unmount();
  });

  test("asks before the reorder wipes the form, and keeps everything on cancel", async () => {
    const view = await renderApis();
    await editApiName(view.container, "My OpenAI");

    await dragOnto(view.container, OPT_TRANS_DEEPSEEK, OPT_TRANS_OPENAI);

    expect(getDialog()).not.toBeNull();
    expect(getDialog().textContent).toContain("save_and_continue");
    expect(getListOrder(view.container)).toEqual([
      OPT_TRANS_OPENAI,
      OPT_TRANS_DEEPSEEK,
    ]);
    expect(getApiNameInput(view.container).value).toBe("My OpenAI");

    await act(async () => {
      Simulate.click(getDialogButton("cancel"));
    });

    expect(getListOrder(view.container)).toEqual([
      OPT_TRANS_OPENAI,
      OPT_TRANS_DEEPSEEK,
    ]);
    expect(getApiNameInput(view.container).value).toBe("My OpenAI");

    view.unmount();
  });

  test("discard reorders and drops the edits", async () => {
    const view = await renderApis();
    await editApiName(view.container, "My OpenAI");
    await dragOnto(view.container, OPT_TRANS_DEEPSEEK, OPT_TRANS_OPENAI);

    await act(async () => {
      Simulate.click(getDialogButton("discard_changes"));
    });

    expect(getListOrder(view.container)).toEqual([
      OPT_TRANS_DEEPSEEK,
      OPT_TRANS_OPENAI,
    ]);
    expect(getApiNameInput(view.container).value).toBe(OPT_TRANS_OPENAI);

    view.unmount();
  });

  test("save and continue keeps the edits and reorders", async () => {
    const view = await renderApis();
    await editApiName(view.container, "My OpenAI");
    await dragOnto(view.container, OPT_TRANS_DEEPSEEK, OPT_TRANS_OPENAI);

    await act(async () => {
      Simulate.click(getDialogButton("save_and_continue"));
    });

    expect(getListOrder(view.container)).toEqual([
      OPT_TRANS_DEEPSEEK,
      "My OpenAI",
    ]);
    expect(getApiNameInput(view.container).value).toBe("My OpenAI");

    view.unmount();
  });
});
