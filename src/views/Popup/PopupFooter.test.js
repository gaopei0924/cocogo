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
  const all = () => [...container.querySelectorAll("button")];
  const isLink = (button) => button.classList.contains("MuiLink-root");
  return {
    container,
    // 「設定」這一列的按鈕，不含上面的直達連結
    buttons: () => all().filter((button) => !isLink(button)),
    links: () => all().filter(isLink),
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

    const row = view.buttons()[0].parentElement;
    expect(getComputedStyle(row).justifyContent).toBe("space-between");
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
    expect(view.links()).toEqual([]);
    view.unmount();
  });
});

// 使用者要改翻譯服務、AI 字典、YouTube 字幕時，不必先開設定頁再從選單裡找
describe("PopupFooter 的直達連結", () => {
  const API_LINK = 0;
  const DICT_LINK = 1;
  const SUBTITLE_LINK = 2;

  test("排在「設定」上面，念得出是同一組", () => {
    const view = render(
      <PopupFooter reviewUrl="" supportUrl="" onOpenSetting={jest.fn()} />
    );

    expect(textOf(view.links())).toEqual([
      "translate_service",
      "ai_dict",
      "popup_link_subtitle",
    ]);
    view.links().forEach((link) => {
      expect(link.type).toBe("button"); // 不是送出表單的按鈕
      expect(
        link.compareDocumentPosition(view.buttons()[0]) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });
    const group = view.links()[0].closest('[role="group"]');
    expect(group.contains(view.links()[2])).toBe(true);
    expect(group.contains(view.buttons()[0])).toBe(false);
    const title = document.getElementById(
      group.getAttribute("aria-labelledby")
    );
    expect(title.textContent).toBe("popup_quick_settings");
    view.unmount();
  });

  test.each([
    ["翻譯服務", API_LINK, { path: "/apis", apiSlug: "OpenAI" }],
    ["AI 字典", DICT_LINK, { path: "/tranbox", focus: "aiDictApiSlug" }],
    ["YouTube 字幕", SUBTITLE_LINK, { path: "/subtitle" }],
  ])("「%s」打開那一頁，點擊事件一起交出去", (_, index, target) => {
    const onOpenSetting = jest.fn();
    const view = render(
      <PopupFooter
        reviewUrl=""
        supportUrl=""
        onOpenSetting={onOpenSetting}
        apiSlug="OpenAI"
      />
    );

    act(() => view.links()[index].click());

    // 網頁面板要看事件是不是使用者真的點的（見 Action/index.js），所以事件不能漏掉
    expect(onOpenSetting).toHaveBeenCalledTimes(1);
    expect(onOpenSetting).toHaveBeenCalledWith(
      expect.objectContaining({ type: "click", isTrusted: false }),
      expect.objectContaining(target)
    );
    view.unmount();
  });

  test("「設定」不帶頁面，打開一般的設定頁", () => {
    const onOpenSetting = jest.fn();
    const view = render(
      <PopupFooter
        reviewUrl=""
        supportUrl=""
        onOpenSetting={onOpenSetting}
        apiSlug="OpenAI"
      />
    );

    act(() => view.buttons()[0].click());

    const [event, target] = onOpenSetting.mock.calls[0];
    expect(event.type).toBe("click");
    expect(target).toBeUndefined();
    view.unmount();
  });
});
