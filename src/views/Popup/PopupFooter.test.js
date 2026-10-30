import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupFooter, { SUPPORT_URL } from "./PopupFooter";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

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
  });

  test("hides the review button when no store review url is configured", () => {
    const view = render(<PopupFooter reviewUrl="" onOpenSetting={jest.fn()} />);

    expect(textOf(view.buttons())).toEqual(["appreciate_support", "setting"]);
    view.unmount();
  });

  test("never links to the upstream KISS Translator store page", () => {
    const view = render(<PopupFooter reviewUrl="" onOpenSetting={jest.fn()} />);

    expect(view.container.innerHTML).not.toMatch(/kiss-translator/i);
    view.unmount();
  });

  test("opens the configured review url in a new tab without an opener", () => {
    const reviewUrl = "https://chromewebstore.google.com/detail/cocogo/xyz/reviews";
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
    const view = render(<PopupFooter reviewUrl="" onOpenSetting={onOpenSetting} />);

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
    const view = render(<PopupFooter reviewUrl="" />);

    expect(textOf(view.buttons())).toEqual(["appreciate_support"]);
    view.unmount();
  });
});
