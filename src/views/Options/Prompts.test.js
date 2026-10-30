import { act } from "react";
import { createRoot } from "react-dom/client";
import { expectFillLayout } from "./fillViewport.testUtils";
import {
  PROMPT_CATEGORY_BATCH_SYSTEM,
  PROMPT_CATEGORY_DICTIONARY,
  PROMPT_CATEGORY_SUBTITLE,
  PROMPT_CATEGORY_USER,
} from "../../config";
import Prompts from "./Prompts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollTo = jest.fn();

const mockUsePromptList = jest.fn();

jest.mock("../../hooks/Prompt", () => ({
  usePromptList: () => mockUsePromptList(),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key, fallback) => fallback || key,
}));

jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => jest.fn(),
}));

function createPrompt(category) {
  return {
    slug: `prompt_${category.replaceAll(" ", "_")}`,
    category,
    name: category,
    systemPrompt: "system prompt",
    userPrompt: "user prompt",
  };
}

function renderPrompts(category) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const prompt = createPrompt(category);

  mockUsePromptList.mockReturnValue({
    prompts: [prompt],
    addPrompt: jest.fn(),
    updatePrompt: jest.fn(),
    deletePrompt: jest.fn(),
    copyPrompt: jest.fn(),
    isPresetPromptSlug: () => false,
  });

  act(() => {
    root.render(<Prompts />);
  });

  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("Prompts", () => {
  afterEach(() => {
    mockUsePromptList.mockReset();
    document.body.innerHTML = "";
  });

  test("shows system and user prompt fields for dictionary prompts", () => {
    const { container, unmount } = renderPrompts(PROMPT_CATEGORY_DICTIONARY);

    expect(container.textContent).toContain("系统提示词");
    expect(container.textContent).toContain("用户提示词");

    unmount();
  });

  test("keeps user prompt field visibility scoped to prompt categories that use it", () => {
    const visibleCategories = [
      PROMPT_CATEGORY_USER,
      PROMPT_CATEGORY_DICTIONARY,
    ];
    const hiddenCategories = [
      PROMPT_CATEGORY_BATCH_SYSTEM,
      PROMPT_CATEGORY_SUBTITLE,
    ];

    for (const category of visibleCategories) {
      const { container, unmount } = renderPrompts(category);
      expect(container.textContent).toContain("用户提示词");
      unmount();
    }

    for (const category of hiddenCategories) {
      const { container, unmount } = renderPrompts(category);
      expect(container.textContent).not.toContain("用户提示词");
      unmount();
    }
  });
});

describe("Prompts fill layout", () => {
  afterEach(() => {
    mockUsePromptList.mockReset();
    document.body.innerHTML = "";
  });

  // 與 API 頁面相同：由 ContentShell 的外框決定高度，左右兩欄各自捲動
  test("fills the shell frame with flex instead of a hard-coded viewport height", () => {
    const view = renderPrompts("Translate");
    const root = view.container.firstElementChild;
    const stack = root.firstElementChild;
    const masterDetail =
      view.container.querySelector("ul.MuiList-root").parentElement
        .parentElement;

    expectFillLayout(root, stack, masterDetail);

    view.unmount();
  });
});
