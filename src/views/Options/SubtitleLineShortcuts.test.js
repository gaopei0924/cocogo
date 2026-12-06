import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import SubtitleLineShortcuts from "./SubtitleLineShortcuts";
import { DEFAULT_SUBTITLE_SETTING } from "../../config";
import { I18N } from "../../config/i18n";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

jest.mock("../../hooks/Subtitle", () => ({
  useSubtitle: jest.fn(),
}));
const { useSubtitle } = require("../../hooks/Subtitle");

// 錄快速鍵時的鍵盤監聽直接拿回呼來按，不必偽造 isTrusted 的鍵盤事件
let pressKeys = null;
jest.mock("../../libs/shortcut", () => ({
  shortcutListener: jest.fn(),
}));
const { shortcutListener } = require("../../libs/shortcut");

const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
const NEW_KEYS = [
  "subtitle_prev_line_shortcut",
  "subtitle_replay_line_shortcut",
  "subtitle_next_line_shortcut",
  "subtitle_line_shortcut_help",
];

function renderShortcuts(subtitleSetting) {
  const updateSubtitle = jest.fn();
  useSubtitle.mockReturnValue({ subtitleSetting, updateSubtitle });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<SubtitleLineShortcuts />);
  });
  const field = (labelKey) =>
    container.querySelector(`input[name="${labelKey}"]`);
  const button = (label) =>
    container.querySelector(`button[aria-label="${label}"]`);
  return {
    container,
    updateSubtitle,
    field,
    button,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("字幕設定頁的句子快速鍵", () => {
  beforeEach(() => {
    pressKeys = null;
    shortcutListener.mockImplementation((onKeyDown) => {
      pressKeys = (keys) =>
        onKeyDown(new Set(keys), {
          preventDefault() {},
          stopPropagation() {},
        });
      return () => {};
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("預設三個都是「未設定」，並說明建議的按鍵", () => {
    const view = renderShortcuts(DEFAULT_SUBTITLE_SETTING);

    NEW_KEYS.slice(0, 3).forEach((labelKey) => {
      expect(view.field(labelKey).value).toBe("");
      expect(view.field(labelKey).placeholder).toBe("shortcut_unset");
    });
    expect(view.container.textContent).toContain("subtitle_line_shortcut_help");
    view.unmount();
  });

  test("舊的設定（沒有這三個欄位）也顯示「未設定」", () => {
    const view = renderShortcuts({ enabled: true });

    expect(view.field("subtitle_next_line_shortcut").placeholder).toBe(
      "shortcut_unset"
    );
    view.unmount();
  });

  test("顯示已設定的按鍵", () => {
    const view = renderShortcuts({
      prevLineShortcut: ["KeyA"],
      replayLineShortcut: ["KeyS"],
      nextLineShortcut: ["KeyD"],
    });

    expect(view.field("subtitle_prev_line_shortcut").value).toBe("A");
    expect(view.field("subtitle_replay_line_shortcut").value).toBe("S");
    expect(view.field("subtitle_next_line_shortcut").value).toBe("D");
    view.unmount();
  });

  test("錄下的按鍵存進字幕設定對應的欄位", () => {
    const view = renderShortcuts(DEFAULT_SUBTITLE_SETTING);

    act(() =>
      Simulate.click(
        view.button("shortcut_edit：subtitle_replay_line_shortcut")
      )
    );
    act(() => pressKeys(["KeyS"]));
    act(() => Simulate.click(view.button("shortcut_done")));

    expect(view.updateSubtitle).toHaveBeenCalledTimes(1);
    expect(view.updateSubtitle).toHaveBeenCalledWith({
      replayLineShortcut: ["KeyS"],
    });
    view.unmount();
  });

  test("清除按鈕把那一個快速鍵改回未設定", () => {
    const view = renderShortcuts({
      ...DEFAULT_SUBTITLE_SETTING,
      nextLineShortcut: ["KeyD"],
    });

    act(() =>
      Simulate.click(view.button("shortcut_clear：subtitle_next_line_shortcut"))
    );

    expect(view.updateSubtitle).toHaveBeenCalledWith({ nextLineShortcut: [] });
    view.unmount();
  });

  test("預設值裡三個快速鍵都沒設定", () => {
    expect(DEFAULT_SUBTITLE_SETTING.prevLineShortcut).toEqual([]);
    expect(DEFAULT_SUBTITLE_SETTING.replayLineShortcut).toEqual([]);
    expect(DEFAULT_SUBTITLE_SETTING.nextLineShortcut).toEqual([]);
  });

  describe("文案", () => {
    test.each(NEW_KEYS)("%s 五種介面語言都有文字", (key) => {
      UI_LANG_CODES.forEach((lang) => {
        expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
        expect(I18N[key][lang].trim()).not.toBe("");
      });
    });

    test.each(NEW_KEYS)("%s 的繁中用全形標點", (key) => {
      expect(I18N[key].zh_TW).not.toMatch(/[:;,!?()]/);
    });

    test("繁中用台灣說法", () => {
      expect(I18N.subtitle_prev_line_shortcut.zh_TW).toBe("上一句");
      expect(I18N.subtitle_replay_line_shortcut.zh_TW).toBe("重聽這一句");
      expect(I18N.subtitle_next_line_shortcut.zh_TW).toBe("下一句");
      expect(I18N.subtitle_line_shortcut_help.zh_TW).not.toMatch(
        /默認|設置|視頻/
      );
    });

    // 設定只在 YouTube 頁面載入時讀一次：沒寫的話設好後在已經開著的分頁按鍵沒反應，像是壞掉
    test("說明提醒設定後要重新整理 YouTube 頁面", () => {
      expect(I18N.subtitle_line_shortcut_help.zh_TW).toContain(
        "設定後請重新整理 YouTube 頁面。"
      );
      expect(I18N.subtitle_line_shortcut_help.en).toContain(
        "Reload the YouTube tab"
      );
    });
  });
});
