/**
 * 輸入框翻譯、選取文字翻譯、字幕翻譯三個設定頁的翻譯服務選單：
 * 存的服務已被刪除或停用時，要顯示標示用的選項與說明，不能一片空白。
 * （選單本身的判斷見 staleApiSelect.test.js，這裡確認三個頁面都有接上。）
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import InputSetting from "./InputSetting";
import Tranbox from "./Tranbox";
import SubtitleSetting from "./Subtitle";
import {
  DEFAULT_INPUT_RULE,
  DEFAULT_SUBTITLE_SETTING,
  DEFAULT_TRANBOX_SETTING,
} from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
jest.setTimeout(30000);

const mockApis = [
  { apiSlug: "openai", apiName: "My OpenAI", isAI: true },
  { apiSlug: "paused", apiName: "Paused", isAI: true, isDisabled: true },
];
let mockInputRule;
let mockTranboxSetting;
let mockSubtitleSetting;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) =>
    key === "api_option_disabled" ? "{name} (disabled)" : key,
}));

jest.mock("../../hooks/Api", () => ({
  useApiList: () => {
    const enabledApis = mockApis.filter((api) => !api.isDisabled);
    return {
      transApis: mockApis,
      enabledApis,
      aiEnabledApis: enabledApis,
    };
  },
}));

jest.mock("../../hooks/InputRule", () => ({
  useInputRule: () => ({
    inputRule: mockInputRule,
    updateInputRule: jest.fn(),
  }),
}));

jest.mock("../../hooks/Tranbox", () => ({
  useTranbox: () => ({
    tranboxSetting: mockTranboxSetting,
    updateTranbox: jest.fn(),
  }),
}));

jest.mock("../../hooks/Subtitle", () => ({
  useSubtitle: () => ({
    subtitleSetting: mockSubtitleSetting,
    updateSubtitle: jest.fn(),
  }),
}));

jest.mock("../../hooks/Prompt", () => ({
  usePromptList: () => ({ prompts: [] }),
}));

jest.mock("../../hooks/ValidationInput", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("./CodeField", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("./ShortcutInput", () => ({
  __esModule: true,
  default: () => null,
}));

let container;
let root;

const mount = (node) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(node);
  });
};

// MUI 的選單把值放在隱藏的 input（帶 name），畫面上的文字與說明在同一個欄位容器裡
const field = (name) =>
  container
    .querySelector(`input[name="${name}"]`)
    .closest(".MuiTextField-root");
const shownValue = (name) =>
  field(name).querySelector(".MuiSelect-select").textContent;
const helperText = (name) =>
  field(name).querySelector(".MuiFormHelperText-root")?.textContent || "";

beforeEach(() => {
  mockInputRule = { ...DEFAULT_INPUT_RULE };
  mockTranboxSetting = { ...DEFAULT_TRANBOX_SETTING };
  mockSubtitleSetting = { ...DEFAULT_SUBTITLE_SETTING };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("InputSetting translate service select", () => {
  test("a listed service shows its name and no hint", () => {
    mockInputRule.apiSlug = "openai";
    mount(<InputSetting />);

    expect(shownValue("apiSlug")).toBe("My OpenAI");
    expect(helperText("apiSlug")).toBe("");
  });

  test("a deleted service is marked instead of leaving the field blank", () => {
    mockInputRule.apiSlug = "deleted-service";
    mount(<InputSetting />);

    expect(shownValue("apiSlug")).toBe("api_option_missing");
    expect(helperText("apiSlug")).toBe("api_option_missing_helper");
  });

  test("a disabled service keeps its name with a mark", () => {
    mockInputRule.apiSlug = "paused";
    mount(<InputSetting />);

    expect(shownValue("apiSlug")).toBe("Paused (disabled)");
    expect(helperText("apiSlug")).toBe("api_option_disabled_helper");
  });
});

describe("Tranbox service selects", () => {
  test("every deleted service in the multi select is marked", () => {
    mockTranboxSetting.apiSlugs = ["openai", "deleted-service"];
    mount(<Tranbox />);

    expect(shownValue("apiSlugs")).toContain("My OpenAI");
    expect(shownValue("apiSlugs")).toContain("api_option_missing");
    expect(helperText("apiSlugs")).toBe("api_option_missing_helper");
  });

  test("the AI dictionary service is marked when it was deleted", () => {
    mockTranboxSetting.aiDictApiSlug = "deleted-service";
    mount(<Tranbox />);

    expect(shownValue("aiDictApiSlug")).toBe("api_option_missing");
    expect(helperText("aiDictApiSlug")).toBe("api_option_missing_helper");
  });

  test("the off value of the AI dictionary is not treated as a missing service", () => {
    mockTranboxSetting.aiDictApiSlug = "-";
    mount(<Tranbox />);

    expect(shownValue("aiDictApiSlug")).toBe("disable");
    // 沒有出錯時，下方是這個選單的用途說明（見 apiMenuItems.js）
    expect(helperText("aiDictApiSlug")).toBe(
      "ai_dict_api_off_helperai_service_find_helper"
    );
  });
});

describe("Subtitle service selects", () => {
  test("the translate service is marked when it was deleted", () => {
    mockSubtitleSetting.apiSlug = "deleted-service";
    mount(<SubtitleSetting />);

    expect(shownValue("apiSlug")).toBe("api_option_missing");
    expect(helperText("apiSlug")).toBe("api_option_missing_helper");
  });

  test("the AI segmentation and context services are marked when disabled", () => {
    mockSubtitleSetting.apiSlug = "openai";
    mockSubtitleSetting.segSlug = "paused";
    mockSubtitleSetting.aiContextSlug = "paused";
    mockSubtitleSetting.forceSubtitleRetranslate = false;
    mount(<SubtitleSetting />);

    expect(shownValue("segSlug")).toBe("Paused (disabled)");
    expect(helperText("segSlug")).toBe("api_option_disabled_helper");
    expect(shownValue("aiContextSlug")).toBe("Paused (disabled)");
    expect(helperText("aiContextSlug")).toBe("api_option_disabled_helper");
  });

  // AI 斷句選單下方只有一行說明。以前「斷句和翻譯服務不同」的提醒會把「請重新選擇」蓋掉，
  // 欄位也沒有標成錯誤：服務找不到時要先說這個
  test("a deleted AI segmentation service is an error even when the differ warning applies", () => {
    mockSubtitleSetting.apiSlug = "openai";
    mockSubtitleSetting.segSlug = "deleted-service";
    mockSubtitleSetting.forceSubtitleRetranslate = true;
    mount(<SubtitleSetting />);

    expect(shownValue("segSlug")).toBe("api_option_missing");
    expect(helperText("segSlug")).toBe("api_option_missing_helper");
    expect(
      field("segSlug")
        .querySelector(".MuiInputBase-root")
        .classList.contains("Mui-error")
    ).toBe(true);
  });

  test("a disabled AI segmentation service still shows the differ warning, without the error look", () => {
    mockSubtitleSetting.apiSlug = "openai";
    mockSubtitleSetting.segSlug = "paused";
    mockSubtitleSetting.forceSubtitleRetranslate = true;
    mount(<SubtitleSetting />);

    expect(shownValue("segSlug")).toBe("Paused (disabled)");
    expect(helperText("segSlug")).toBe("seg_trans_diff_warning");
    expect(
      field("segSlug")
        .querySelector(".MuiInputBase-root")
        .classList.contains("Mui-error")
    ).toBe(false);
  });

  test("listed services show no stale hint, only what the AI menus are for", () => {
    mockSubtitleSetting.apiSlug = "openai";
    mockSubtitleSetting.segSlug = "-";
    mockSubtitleSetting.aiContextSlug = "-";
    mount(<SubtitleSetting />);

    expect(shownValue("apiSlug")).toBe("My OpenAI");
    expect(helperText("apiSlug")).toBe("");
    expect(helperText("segSlug")).toBe(
      "ai_segmentation_off_helperai_service_find_helper"
    );
    expect(helperText("aiContextSlug")).toBe(
      "ai_enhanced_context_off_helperai_service_find_helper"
    );
  });
});
