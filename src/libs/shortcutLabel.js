/**
 * @file shortcutLabel.js
 * @description 快速鍵的顯示文字。設定裡存的是實體按鍵代碼（KeyboardEvent.code，例如 "AltLeft"、"KeyI"），
 * 畫面上換成使用者看得懂的寫法：「左 Alt + I」。只影響顯示，存的值不變。
 */

const SIDE_KEY_RE = /^(Control|Shift|Alt|Meta|OS)(Left|Right)$/;

const PUNCTUATION = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

const ARROWS = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/**
 * 目前是不是 Mac：Mac 的 Alt 鍵叫 Option，Meta 鍵是 ⌘。
 * @returns {boolean}
 */
export const isMacPlatform = () => {
  if (typeof navigator === "undefined") {
    return false;
  }
  const platform =
    navigator.userAgentData?.platform || navigator.platform || "";
  return /mac/i.test(platform);
};

/**
 * 一個按鍵代碼的顯示文字。
 * @param {string} code KeyboardEvent.code；舊設定可能存了空白字元 " "
 * @param {{left?: string, right?: string, space?: string, mac?: boolean}} [labels]
 * @returns {string}
 */
export const formatShortcutKey = (code, labels = {}) => {
  const {
    left = "Left",
    right = "Right",
    space = "Space",
    mac = isMacPlatform(),
  } = labels;
  const text = String(code ?? "");

  const side = text.match(SIDE_KEY_RE);
  if (side) {
    const [, key, position] = side;
    const names = {
      Control: "Ctrl",
      Shift: "Shift",
      Alt: mac ? "Option" : "Alt",
      Meta: mac ? "⌘" : "Win",
      OS: mac ? "⌘" : "Win",
    };
    return `${position === "Left" ? left : right} ${names[key]}`;
  }
  if (text === " " || text === "Space") {
    return space;
  }
  const letter = text.match(/^Key([A-Z])$/);
  if (letter) {
    return letter[1];
  }
  const digit = text.match(/^Digit(\d)$/);
  if (digit) {
    return digit[1];
  }
  const numpad = text.match(/^Numpad(.+)$/);
  if (numpad) {
    return `Num ${numpad[1]}`;
  }
  if (ARROWS[text]) {
    return ARROWS[text];
  }
  if (PUNCTUATION[text]) {
    return PUNCTUATION[text];
  }
  if (text === "Escape") {
    return "Esc";
  }
  return text;
};

/**
 * 整組快速鍵的顯示文字，例如 ["AltLeft", "KeyI"] →「左 Alt + I」。
 * @param {string[]} keys
 * @param {{left?: string, right?: string, space?: string, mac?: boolean}} [labels]
 * @returns {string}
 */
export const formatShortcut = (keys, labels) =>
  (Array.isArray(keys) ? keys : [])
    .map((code) => formatShortcutKey(code, labels))
    .join(" + ");

/**
 * 從介面文字取出快速鍵用的「左／右／空白鍵」。
 * @param {(key: string) => string} i18n
 */
export const shortcutLabels = (i18n) => ({
  left: i18n("key_left"),
  right: i18n("key_right"),
  space: i18n("key_space"),
});
