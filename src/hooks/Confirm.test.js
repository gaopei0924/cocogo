/**
 * 確認框的預設焦點：一般確認聚焦在確認鍵；安全確認（autoFocus: "cancel"）聚焦在取消鍵，
 * 使用者多按一下 Enter 才不會變成同意。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider, useConfirm } from "./Confirm";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("./I18n", () => ({
  useI18n: () => (key, defaultText) => defaultText || key,
}));

let confirmRef;
function Capture() {
  confirmRef = useConfirm();
  return null;
}

let container;
let root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <ConfirmProvider>
        <Capture />
      </ConfirmProvider>
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const open = (config) => {
  let pending;
  act(() => {
    pending = confirmRef({
      confirmText: "Apply",
      cancelText: "Keep",
      ...config,
    });
  });
  return pending;
};

describe("Confirm default focus", () => {
  test("the confirm button has the focus by default", () => {
    open({});

    expect(document.activeElement.textContent).toBe("Apply");
  });

  test('autoFocus: "cancel" puts the focus on the cancel button', async () => {
    const pending = open({ autoFocus: "cancel" });

    expect(document.activeElement.textContent).toBe("Keep");
    act(() => document.activeElement.click());
    await expect(pending).resolves.toBe(false);
  });
});

describe("Confirm danger", () => {
  const buttonByText = (text) =>
    Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === text
    );

  test("danger puts the focus on cancel and colors the confirm button red", async () => {
    const pending = open({ danger: true });

    expect(document.activeElement.textContent).toBe("Keep");
    expect(buttonByText("Apply").className).toContain(
      "MuiButton-containedError"
    );
    act(() => buttonByText("Apply").click());
    await expect(pending).resolves.toBe(true);
  });

  test("an explicit autoFocus still wins over danger", () => {
    open({ danger: true, autoFocus: "confirm" });

    expect(document.activeElement.textContent).toBe("Apply");
  });

  test("a normal confirm button is the primary contained button", () => {
    open({});

    expect(buttonByText("Apply").className).toContain(
      "MuiButton-containedPrimary"
    );
  });
});
