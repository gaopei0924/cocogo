/**
 * 設定頁「選取文字翻譯」的「翻譯框文字大小」：四種大小可選，選了就存進 tranboxSetting.textSize；
 * 舊設定沒有這個欄位、或匯入了之後版本才有的值，選單顯示成標準（翻譯框也當成標準大小）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import Tranbox from "./Tranbox";
import { useTranbox } from "../../hooks/Tranbox";
import { DEFAULT_TRANBOX_SETTING } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

jest.mock("../../hooks/Tranbox", () => ({
  useTranbox: jest.fn(),
}));

jest.mock("../../hooks/Api", () => ({
  useApiList: () => ({ enabledApis: [], aiEnabledApis: [] }),
}));

jest.mock("../../hooks/Prompt", () => ({
  usePromptList: () => ({ prompts: [] }),
}));

jest.mock("../../hooks/ValidationInput", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("../../libs/client", () => ({
  isExt: true,
}));

describe("設定頁的翻譯框文字大小", () => {
  let container;
  let root;
  let updateTranbox;

  const mount = (tranboxSetting) => {
    updateTranbox = jest.fn();
    useTranbox.mockReturnValue({ tranboxSetting, updateTranbox });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Tranbox />));
  };

  const textSizeInput = () => container.querySelector('input[name="textSize"]');

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  test("選一個大小就存進設定", async () => {
    mount({ ...DEFAULT_TRANBOX_SETTING, textSize: "standard" });

    const field = textSizeInput().closest(".MuiFormControl-root");
    expect(field.textContent).toContain("tranbox_text_size");
    expect(field.textContent).toContain("tranbox_text_size_helper");

    await act(async () => {
      field
        .querySelector('[role="combobox"], [role="button"]')
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      await Promise.resolve();
    });
    const options = [...document.body.querySelectorAll('[role="option"]')];
    expect(options.map((option) => option.getAttribute("data-value"))).toEqual([
      "small",
      "standard",
      "large",
      "xlarge",
    ]);
    expect(options.map((option) => option.textContent)).toEqual([
      "tranbox_text_size_small",
      "tranbox_text_size_standard",
      "tranbox_text_size_large",
      "tranbox_text_size_xlarge",
    ]);

    await act(async () => {
      options[3].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    expect(updateTranbox).toHaveBeenCalledWith({ textSize: "xlarge" });
  });

  test.each([
    ["舊設定沒有這個欄位", undefined],
    ["匯入了之後版本才有的值", "huge"],
  ])("%s：選單顯示標準", (_, textSize) => {
    mount({ ...DEFAULT_TRANBOX_SETTING, textSize });

    expect(textSizeInput().value).toBe("standard");
    expect(
      textSizeInput().closest(".MuiFormControl-root").textContent
    ).toContain("tranbox_text_size_standard");
  });

  test("已經選過的大小照樣顯示", () => {
    mount({ ...DEFAULT_TRANBOX_SETTING, textSize: "large" });

    expect(textSizeInput().value).toBe("large");
  });
});
