/**
 * 設定頁最上面的「要重新整理才會套用」：只放在開著的網頁不會自己換上新設定的那幾頁。
 * API 設定與提示詞存檔後開著的網頁就會用新的（libs/liveSetting.js），放了反而是錯的。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { DEFAULT_SETTING, GLOBAL_KEY } from "../../config";
import { I18N } from "../../config/i18n";
import { LIVE_SETTING_KEYS } from "../../libs/liveSetting";
import Apis from "./Apis";
import InputSetting from "./InputSetting";
import MouseHoverSetting from "./MouseHover";
import Prompts from "./Prompts";
import Rules from "./Rules";
import StylesSetting from "./StylesSetting";
import SubtitleSetting from "./Subtitle";
import Tranbox from "./Tranbox";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollTo = () => {};

// 每一頁都是整份 MUI 表單，機器忙的時候會超過預設的 5 秒
jest.setTimeout(30000);

jest.mock("../../hooks/I18n", () => {
  const { I18N: dictionary } = jest.requireActual("../../config/i18n");
  const mockI18n = (key, fallback) => dictionary[key]?.zh_TW || fallback || key;
  return { useI18n: () => mockI18n, useI18nMd: () => mockI18n };
});

let mockSetting;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockSetting,
    updateSetting: () => {},
    updateChild: () => () => {},
    reloadSetting: () => {},
  }),
}));

jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
}));
jest.mock("../../libs/browser", () => ({
  browser: undefined,
  isBg: () => false,
}));
jest.mock("../../libs/msg", () => ({ sendBgMsg: async () => null }));
jest.mock("../../libs/subRules", () => ({ syncSubRules: async () => [] }));
jest.mock("../../libs/storage", () => ({
  getRulesWithDefault: async () => [],
  getSyncWithDefault: async () => ({}),
  getDisabledSubRules: async () => [],
}));
jest.mock("../../libs/sync", () => ({}));
jest.mock("../../apis", () => ({}));
jest.mock("../../hooks/Alert", () => ({ useAlert: () => ({}) }));
jest.mock("../../hooks/Confirm", () => ({ useConfirm: () => () => {} }));
jest.mock("../../hooks/Rules", () => {
  const { GLOBLA_RULE } = jest.requireActual("../../config");
  return {
    useRules: () => ({ list: [{ ...GLOBLA_RULE, pattern: "*" }] }),
  };
});
jest.mock("../../hooks/SubRules", () => ({
  useSubRules: () => ({ subList: [], selectedRules: [] }),
}));

const AUTO = "改了就自動儲存。已經開著的網頁要重新整理才會套用。";
const YOUTUBE = "改了就自動儲存。已經開著的 YouTube 頁面要重新整理才會套用。";
const SAVE = "儲存後，已經開著的網頁要重新整理才會套用。";

let container;
let root;

const mount = async (Page) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<Page location={{ hash: "#/" }} />);
  });
};

beforeEach(() => {
  mockSetting = {
    ...DEFAULT_SETTING,
    // 服務留一個就好，整份清單渲染很慢
    transApis: DEFAULT_SETTING.transApis.filter(
      ({ apiSlug }) => apiSlug === "OpenAI"
    ),
  };
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
});

const hints = () =>
  [AUTO, YOUTUBE, SAVE].filter((text) => container.textContent.includes(text));

test.each([
  ["選取文字翻譯", Tranbox, AUTO],
  ["滑鼠懸停翻譯", MouseHoverSetting, AUTO],
  ["輸入框翻譯", InputSetting, AUTO],
  ["字幕翻譯", SubtitleSetting, YOUTUBE],
  ["規則設定", Rules, SAVE],
  ["樣式設定", StylesSetting, SAVE],
])("「%s」最上面提醒要重新整理", async (_page, Page, text) => {
  await mount(Page);
  expect(hints()).toEqual([text]);
  // 在頁面最上面，不用捲就看得到
  expect(container.textContent.trimStart().startsWith(text)).toBe(true);
  // 只說這一次：只有某一格的說明也寫，會以為別的欄位不用重新整理
  expect(container.textContent.match(/重新整理/g)).toHaveLength(1);
});

test("最上面有提醒的頁面，欄位的說明不再重複，五種語言都一樣", () => {
  const RELOAD = /重新整理|重新加载|刷新|reload|再読み込み|새로고침/i;
  const texts = (key) => Object.values(I18N[key]);
  for (const key of ["settings_reload_hint", "settings_reload_hint_youtube"]) {
    expect(texts(key).filter((text) => !RELOAD.test(text))).toEqual([]);
  }
  for (const key of [
    "tranbox_text_size_helper",
    "subtitle_line_shortcut_help",
  ]) {
    expect(texts(key).filter((text) => RELOAD.test(text))).toEqual([]);
  }
});

test.each([
  ["API 設定", Apis],
  ["提示詞管理", Prompts],
])("「%s」會直接套用，不放提醒", async (_page, Page) => {
  await mount(Page);
  expect(container.textContent).not.toBe("");
  expect(hints()).toEqual([]);
});

// 以後有人把這些設定改成即時套用，這裡會失敗，提醒他把那一頁的字拿掉
test("放提醒的那幾頁，設定真的不會即時套用", () => {
  expect(LIVE_SETTING_KEYS).toEqual([
    "transApis",
    "prompts",
    // 只有字幕提示詞的兩項，而且只影響網頁翻譯；YouTube 字幕有自己的一份設定，仍要重新整理
    "subtitleSetting",
    "fallbackOnMissingKey",
    "thirdPartyConsent",
  ]);
  ["tranboxSetting", "mouseHoverSetting", "inputRule", "customStyles"].forEach(
    (key) => expect(DEFAULT_SETTING).toHaveProperty(key)
  );
  expect(GLOBAL_KEY).toBe("*");
  expect(I18N.settings_reload_hint.zh_TW).toBe(AUTO);
});
