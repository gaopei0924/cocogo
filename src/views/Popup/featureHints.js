/**
 * @file featureHints.js
 * @description 面板上「選取文字翻譯」「滑鼠懸停翻譯」「輸入框翻譯」三個開關的說明：打開之後要怎麼用。
 * 觸發方式在設定頁改得到，所以照使用者現在的設定寫，並帶出他設的按鍵；
 * 不知道是哪個鍵時改用不帶按鍵的說法，不留空的引號。
 */

import {
  DEFAULT_INPUT_SHORTCUT,
  OPT_TRANBOX_TRIGGER_SELECT,
} from "../../config";
import { formatShortcut, shortcutLabels } from "../../libs/shortcutLabel";

// 按鍵名稱可能有 $ 這類字元：用函式當替換值，不會被 String.replace 當成替換樣式
const fill = (template, values) =>
  values.reduce(
    (text, value, index) => text.replace(`{${index}}`, () => value),
    template
  );

const toKeys = (keys) => (Array.isArray(keys) ? keys : []);

/**
 * 「選取文字翻譯」：選取之後會怎樣（判斷與 hooks/useSelectionController.js 相同）。
 * @param {(key: string) => string} i18n
 * @param {{triggerMode?: string, hideTranBtn?: boolean}} [tranboxSetting]
 * @param {string} [shortcut] 翻譯選取文字的快速鍵，已經是顯示用的文字
 * @returns {string}
 */
export const getSelectionHint = (i18n, tranboxSetting, shortcut) => {
  if (tranboxSetting?.triggerMode === OPT_TRANBOX_TRIGGER_SELECT) {
    return i18n("popup_selection_hint_direct");
  }
  if (!tranboxSetting?.hideTranBtn) {
    return i18n("popup_selection_hint");
  }
  return shortcut
    ? fill(i18n("popup_selection_hint_key"), [shortcut])
    : i18n("popup_selection_hint_no_button");
};

/**
 * 「滑鼠懸停翻譯」：兩組快速鍵都清空時，滑鼠一停就會翻（libs/translator.js 的 #createDebounceMouseMover）。
 * @param {(key: string) => string} i18n
 * @param {{mouseHoverKey?: string[], mouseHoverKey2?: string[]}} [mouseHoverSetting]
 * @returns {string}
 */
export const getMouseHoverHint = (i18n, mouseHoverSetting) => {
  if (!mouseHoverSetting) {
    return i18n("popup_hover_hint_no_key");
  }
  const { mouseHoverKey, mouseHoverKey2 } = mouseHoverSetting;
  const keys = [mouseHoverKey, mouseHoverKey2]
    .map(toKeys)
    .find((item) => item.length > 0);
  return keys
    ? fill(i18n("popup_hover_hint"), [
        formatShortcut(keys, shortcutLabels(i18n)),
      ])
    : i18n("popup_hover_hint_direct");
};

/**
 * 「輸入框翻譯」：沒設快速鍵時用的是預設那一組，也可能設成要連按幾次（libs/inputTranslate.js）。
 * @param {(key: string) => string} i18n
 * @param {{triggerShortcut?: string[], triggerCount?: number}} [inputRule]
 * @returns {string}
 */
export const getInputHint = (i18n, inputRule) => {
  if (!inputRule) {
    return i18n("popup_input_hint_no_key");
  }
  const custom = toKeys(inputRule.triggerShortcut);
  const shortcut = formatShortcut(
    custom.length > 0 ? custom : DEFAULT_INPUT_SHORTCUT,
    shortcutLabels(i18n)
  );
  return inputRule.triggerCount > 1
    ? fill(i18n("popup_input_hint_repeat"), [
        shortcut,
        String(inputRule.triggerCount),
      ])
    : fill(i18n("popup_input_hint"), [shortcut]);
};
