/**
 * 頁面內快捷鍵（滑鼠懸停翻譯的 Ctrl、輸入框翻譯的 Alt+I、油猴模式的各項快捷鍵、設定頁錄製快捷鍵）。
 *
 * 🔒 網頁能 dispatchEvent 造出 keydown／keyup，所以只認 isTrusted 的按鍵。
 * jsdom 無法把事件設成 isTrusted，這裡替換 isTrustedEvent：帶 mockTrusted 標記的事件視為真實按鍵。
 */
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const {
  shortcutListener,
  shortcutRegister,
  stepShortcutRegister,
} = require("./shortcut");

const keyEvent = (type, code, trusted) => {
  const event = new KeyboardEvent(type, { code, bubbles: true });
  if (trusted) event.mockTrusted = true;
  return event;
};

const press = (codes, { trusted = false } = {}) => {
  codes.forEach((code) => window.dispatchEvent(keyEvent("keydown", code, trusted)));
  [...codes]
    .reverse()
    .forEach((code) => window.dispatchEvent(keyEvent("keyup", code, trusted)));
};

describe("shortcutRegister", () => {
  let clear;

  afterEach(() => {
    clear?.();
    clear = undefined;
  });

  test("真實按下組合鍵會觸發", () => {
    const fn = jest.fn();
    clear = shortcutRegister(["AltLeft", "KeyI"], fn);

    press(["AltLeft", "KeyI"], { trusted: true });

    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("網頁偽造的組合鍵不觸發", () => {
    const fn = jest.fn();
    clear = shortcutRegister(["ControlLeft"], fn);

    press(["ControlLeft"]);
    press(["ControlLeft"]);

    expect(fn).not.toHaveBeenCalled();
  });

  test("偽造的按鍵混不進真實的組合", () => {
    const fn = jest.fn();
    clear = shortcutRegister(["AltLeft", "KeyI"], fn);

    window.dispatchEvent(keyEvent("keydown", "AltLeft", true));
    window.dispatchEvent(keyEvent("keydown", "KeyI", false));
    window.dispatchEvent(keyEvent("keyup", "AltLeft", true));

    expect(fn).not.toHaveBeenCalled();
  });

  test("偽造的 keyup 不能替真實按住的鍵觸發", () => {
    const fn = jest.fn();
    clear = shortcutRegister(["ControlLeft"], fn);

    window.dispatchEvent(keyEvent("keydown", "ControlLeft", true));
    window.dispatchEvent(keyEvent("keyup", "ControlLeft", false));

    expect(fn).not.toHaveBeenCalled();
  });
});

describe("stepShortcutRegister", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("偽造的連擊不觸發，真實的連擊才觸發", () => {
    const fn = jest.fn();
    const clear = stepShortcutRegister(["AltLeft"], fn, 2, 500);

    press(["AltLeft"]);
    press(["AltLeft"]);
    expect(fn).not.toHaveBeenCalled();

    press(["AltLeft"], { trusted: true });
    press(["AltLeft"], { trusted: true });
    expect(fn).toHaveBeenCalledTimes(1);
    clear();
  });
});

describe("shortcutListener", () => {
  test("錄製快捷鍵時只收真實按鍵", () => {
    const onKeyDown = jest.fn();
    const onKeyUp = jest.fn();
    const clear = shortcutListener(onKeyDown, onKeyUp);

    press(["KeyQ"]);
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onKeyUp).not.toHaveBeenCalled();

    press(["KeyQ"], { trusted: true });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyUp).toHaveBeenCalledTimes(1);
    expect([...onKeyDown.mock.calls[0][0]]).toEqual(["KeyQ"]);
    clear();
  });
});
