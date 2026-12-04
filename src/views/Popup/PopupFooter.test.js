import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupFooter from "./PopupFooter";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

// 預設的贊賞頁網址來自 .env；用 getter 讓每個測試自己決定有沒有設定
let mockBrandSupportUrl = "";
jest.mock("../../config/brand", () => ({
  ...jest.requireActual("../../config/brand"),
  get BRAND_SUPPORT_URL() {
    return mockBrandSupportUrl;
  },
}));

const SUPPORT_URL = "https://example.com/cocogo/support";

function render(ui) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(ui));
  return {
    container,
    buttons: () => [...container.querySelectorAll("button")],
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

const textOf = (buttons) => buttons.map((b) => b.textContent);

describe("PopupFooter", () => {
  let openSpy;

  beforeEach(() => {
    openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
  });

  afterEach(() => {
    openSpy.mockRestore();
    // 就算測試中途失敗，也不讓設定好的贊賞頁網址留給後面的測試
    mockBrandSupportUrl = "";
  });

  test("hides the review button when no store review url is configured", () => {
    const view = render(
      <PopupFooter
        reviewUrl=""
        supportUrl={SUPPORT_URL}
        onOpenSetting={jest.fn()}
      />
    );

    expect(textOf(view.buttons())).toEqual(["appreciate_support", "setting"]);
    view.unmount();
  });

  test("hides the support button when no support url is configured", () => {
    const view = render(
      <PopupFooter reviewUrl="" supportUrl="" onOpenSetting={jest.fn()} />
    );

    expect(textOf(view.buttons())).toEqual(["setting"]);
    view.unmount();
  });

  test("hides the support button by default while BRAND_SUPPORT_URL is empty", () => {
    // 沒設定就不顯示，不再連到不存在的 cocogo-rules#support
    mockBrandSupportUrl = "";
    const view = render(<PopupFooter reviewUrl="" onOpenSetting={jest.fn()} />);

    expect(textOf(view.buttons())).toEqual(["setting"]);
    view.unmount();
  });

  test("opens BRAND_SUPPORT_URL by default once it is configured", () => {
    mockBrandSupportUrl = SUPPORT_URL;
    const view = render(<PopupFooter reviewUrl="" onOpenSetting={jest.fn()} />);

    const [support] = view.buttons();
    expect(support.textContent).toBe("appreciate_support");
    act(() => support.click());
    expect(openSpy).toHaveBeenCalledWith(
      SUPPORT_URL,
      "_blank",
      "noopener,noreferrer"
    );
    view.unmount();
  });

  test("shows one full-width settings button when it is the only button", () => {
    const onOpenSetting = jest.fn();
    const view = render(
      <PopupFooter reviewUrl="" supportUrl="" onOpenSetting={onOpenSetting} />
    );

    const buttons = view.buttons();
    expect(textOf(buttons)).toEqual(["setting"]);
    // 單獨一行的小文字按鈕看起來像漏掉排版：改成整排的外框按鈕，前面有齒輪圖示
    expect(buttons[0].classList.contains("MuiButton-fullWidth")).toBe(true);
    expect(buttons[0].querySelector("svg")).toBeTruthy();
    act(() => buttons[0].click());
    expect(onOpenSetting).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  test("keeps the buttons spread apart when there is more than one", () => {
    const view = render(
      <PopupFooter
        reviewUrl=""
        supportUrl={SUPPORT_URL}
        onOpenSetting={jest.fn()}
      />
    );

    expect(getComputedStyle(view.container.firstChild).justifyContent).toBe(
      "space-between"
    );
    view.unmount();
  });

  test("never links to the upstream KISS Translator store page", () => {
    const view = render(<PopupFooter reviewUrl="" onOpenSetting={jest.fn()} />);

    expect(view.container.innerHTML).not.toMatch(/kiss-translator/i);
    view.unmount();
  });

  test("opens the configured review url in a new tab without an opener", () => {
    const reviewUrl =
      "https://chromewebstore.google.com/detail/cocogo/xyz/reviews";
    const view = render(
      <PopupFooter reviewUrl={reviewUrl} onOpenSetting={jest.fn()} />
    );

    const [review] = view.buttons();
    expect(review.textContent).toBe("comment_support");
    act(() => review.click());

    expect(openSpy).toHaveBeenCalledWith(
      reviewUrl,
      "_blank",
      "noopener,noreferrer"
    );
    view.unmount();
  });

  test("opens the support page and the settings", () => {
    const onOpenSetting = jest.fn();
    const view = render(
      <PopupFooter
        reviewUrl=""
        supportUrl={SUPPORT_URL}
        onOpenSetting={onOpenSetting}
      />
    );

    const [support, setting] = view.buttons();
    act(() => support.click());
    act(() => setting.click());

    expect(openSpy).toHaveBeenCalledWith(
      SUPPORT_URL,
      "_blank",
      "noopener,noreferrer"
    );
    expect(onOpenSetting).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  test("omits the settings button when no handler is given", () => {
    const view = render(<PopupFooter reviewUrl="" supportUrl={SUPPORT_URL} />);

    expect(textOf(view.buttons())).toEqual(["appreciate_support"]);
    view.unmount();
  });
});
