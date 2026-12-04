import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import ShortcutInput from "./ShortcutInput";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

// 鍵盤監聽直接拿回呼來按，不必偽造 isTrusted 的鍵盤事件
let pressKeys = null;
jest.mock("../../libs/shortcut", () => ({
  shortcutListener: jest.fn(),
}));
const { shortcutListener } = require("../../libs/shortcut");

const fakeEvent = () => ({ preventDefault() {}, stopPropagation() {} });

function renderInput(value = ["ControlLeft"]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onChange = jest.fn();
  act(() => {
    root.render(
      <ShortcutInput value={value} onChange={onChange} label="hover" />
    );
  });
  const input = () => container.querySelector("input");
  const button = (label) =>
    container.querySelector(`button[aria-label^="${label}"]`);
  return {
    container,
    onChange,
    input,
    button,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("ShortcutInput", () => {
  beforeEach(() => {
    pressKeys = null;
    shortcutListener.mockImplementation((onKeyDown) => {
      pressKeys = (keys) => onKeyDown(new Set(keys), fakeEvent());
      return () => {};
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("shows readable key names", () => {
    const view = renderInput(["AltLeft", "KeyI"]);
    expect(view.input().value).toBe("key_left Alt + I");
    view.unmount();
  });

  test("leaving without pressing a key keeps the old shortcut", () => {
    const view = renderInput();
    act(() => Simulate.click(view.button("shortcut_edit")));
    act(() => Simulate.blur(view.input()));

    expect(view.onChange).not.toHaveBeenCalled();
    expect(view.input().value).toBe("key_left Ctrl");
    view.unmount();
  });

  test("the check button saves the captured keys", () => {
    const view = renderInput();
    act(() => Simulate.click(view.button("shortcut_edit")));
    act(() => pressKeys(["AltLeft", "KeyH"]));
    act(() => Simulate.click(view.button("shortcut_done")));

    expect(view.onChange).toHaveBeenCalledTimes(1);
    expect(view.onChange).toHaveBeenCalledWith(["AltLeft", "KeyH"]);
    view.unmount();
  });

  test("Esc cancels even after other keys were captured", () => {
    const view = renderInput();
    act(() => Simulate.click(view.button("shortcut_edit")));
    act(() => pressKeys(["AltLeft", "KeyH"]));
    act(() => pressKeys(["Escape"]));
    // 取消後輸入框停用、失焦，不能把剛才的 Alt+H 存進去
    act(() => Simulate.blur(view.input()));

    expect(view.onChange).not.toHaveBeenCalled();
    expect(view.input().value).toBe("key_left Ctrl");
    view.unmount();
  });

  test("clearing on purpose uses the clear button", () => {
    const view = renderInput();
    act(() => Simulate.click(view.button("shortcut_clear")));

    expect(view.onChange).toHaveBeenCalledWith([]);
    view.unmount();
  });

  test("no clear button when nothing is set", () => {
    const view = renderInput([]);
    expect(view.button("shortcut_clear")).toBeNull();
    expect(view.input().placeholder).toBe("shortcut_unset");
    view.unmount();
  });
});
