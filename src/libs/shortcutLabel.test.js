import { formatShortcut, formatShortcutKey } from "./shortcutLabel";

const zh = { left: "左", right: "右", space: "空白鍵", mac: false };

describe("formatShortcutKey", () => {
  test.each([
    ["AltLeft", "左 Alt"],
    ["ControlRight", "右 Ctrl"],
    ["ShiftLeft", "左 Shift"],
    ["MetaLeft", "左 Win"],
    ["KeyI", "I"],
    ["Digit7", "7"],
    ["Numpad1", "Num 1"],
    ["Space", "空白鍵"],
    [" ", "空白鍵"],
    ["ArrowUp", "↑"],
    ["Slash", "/"],
    ["Escape", "Esc"],
    ["F2", "F2"],
    ["Enter", "Enter"],
  ])("%p → %p", (code, text) => {
    expect(formatShortcutKey(code, zh)).toBe(text);
  });

  test("Mac 的 Alt 叫 Option、Meta 是 ⌘", () => {
    expect(formatShortcutKey("AltLeft", { ...zh, mac: true })).toBe(
      "左 Option"
    );
    expect(formatShortcutKey("MetaRight", { ...zh, mac: true })).toBe("右 ⌘");
  });
});

describe("formatShortcut", () => {
  test("用 + 串起整組按鍵", () => {
    expect(formatShortcut(["AltLeft", "KeyI"], zh)).toBe("左 Alt + I");
  });

  test("沒有按鍵或格式不對時回傳空字串", () => {
    expect(formatShortcut([], zh)).toBe("");
    expect(formatShortcut(undefined, zh)).toBe("");
  });
});
