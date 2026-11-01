/**
 * 🔒 懸浮球與頁面內 Popup 掛在 mode: "open" 的 shadow root，網頁拿得到 host.shadowRoot，
 * 能 click() 裡面的按鈕、開關與選單（切換翻譯、改 apiSlug、存規則讓網站每次都自動翻譯）。
 * ShadowDomManager 掛載時在 shadow root 加上防護罩，網頁偽造的事件到不了 React。
 */
import { act } from "react";
import ShadowDomManager from "./shadowDomManager";
import { shieldUntrustedEvents } from "./trustedEvent";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    shieldUntrustedEvents: jest.fn(),
  };
});

const { shieldUntrustedEvents: realShield } =
  jest.requireActual("./trustedEvent");

const mockOnClick = jest.fn();
const mockOnKeyDown = jest.fn();
function Panel() {
  return (
    <button type="button" onClick={mockOnClick} onKeyDown={mockOnKeyDown}>
      toggle translation
    </button>
  );
}

const mount = () => {
  const manager = new ShadowDomManager({
    id: "cocogo-test-panel",
    reactComponent: Panel,
  });
  act(() => {
    manager.show();
  });
  const host = document.getElementById("cocogo-test-panel");
  return { manager, host, button: host.shadowRoot.querySelector("button") };
};

describe("ShadowDomManager untrusted-event shield", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    shieldUntrustedEvents.mockImplementation(realShield);
  });

  test("shields the shadow root before React mounts into it", () => {
    shieldUntrustedEvents.mockImplementation((root) => {
      // 這時 React 還沒渲染：防護罩一定比 React 的根容器監聽更早掛上
      expect(root.querySelector("button")).toBeNull();
      return realShield(root);
    });

    const { manager, host } = mount();

    expect(shieldUntrustedEvents).toHaveBeenCalledTimes(1);
    expect(shieldUntrustedEvents).toHaveBeenCalledWith(host.shadowRoot);
    act(() => manager.destroy());
  });

  test("page-forged clicks and key presses never reach the React UI", () => {
    const { manager, button } = mount();

    act(() => {
      button.click();
      button.dispatchEvent(
        new MouseEvent("click", { bubbles: true, composed: true })
      );
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });

    expect(mockOnClick).not.toHaveBeenCalled();
    expect(mockOnKeyDown).not.toHaveBeenCalled();
    act(() => manager.destroy());
  });

  test("without the shield the same forged click would reach React (control)", () => {
    shieldUntrustedEvents.mockImplementation(() => () => {});
    const { manager, button } = mount();

    act(() => {
      button.click();
    });

    expect(mockOnClick).toHaveBeenCalledTimes(1);
    act(() => manager.destroy());
  });
});
