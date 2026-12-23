/**
 * Popup（與網頁上的面板）的兩組開關：
 * 1. 「隱藏原文」打開時，底下多一個「滑鼠停留時顯示原文」（規則的 transOnlyRevert）：
 *    和其他規則開關一樣送 MSG_TRANS_PUTRULE，「記住本站設定」會一起存。
 * 2. 「選取文字翻譯」「滑鼠懸停翻譯」「輸入框翻譯」切換後存進設定（所有網站），
 *    以前只切換這個分頁，重新整理就又打開了。存的是開關顯示的值，送給分頁的訊息照舊是「切換」；
 *    存的時候以儲存裡最新的設定為底（updateSetting 的更新函式拿到的那一份），不用分頁手上的舊設定；
 *    網站在這項功能的黑名單裡時不存，只切換這個分頁。
 * 文字用真的 zh_TW 字典，順便確認提示的寫法。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendBgMsg, sendTabMsg, getCurTab } from "../../libs/msg";
import { getSiteRuleState, saveRule } from "../../libs/rules";
import { reportContextLost } from "../../libs/extContext";
import {
  MSG_MOUSEHOVER_TOGGLE,
  MSG_SAVE_RULE,
  MSG_TRANSBOX_TOGGLE,
  MSG_TRANSINPUT_TOGGLE,
  MSG_TRANS_PUTRULE,
} from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(),
  sendTabMsg: jest.fn(),
  getCurTab: jest.fn(),
}));

jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
}));

const mockUpdateSetting = jest.fn();
let mockContextSetting;

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockContextSetting,
    updateSetting: mockUpdateSetting,
  }),
}));

jest.mock("../../hooks/CustomStyles", () => ({
  useAllTextStyles: () => ({ allTextStyles: [] }),
}));

jest.mock("../../libs/cache", () => ({
  tryClearCaches: jest.fn(() => Promise.resolve(true)),
}));

// 「更多選項」展開還是收起存在儲存裡（libs/storage.js 會連帶載入擴充功能 API）。
// 這裡要看的東西多半在裡面，當成使用者上次留著展開；收起時的樣子見 PopupCont.moreOptions.test.js
jest.mock("../../libs/storage", () => ({
  getPanelState: async () => ({ moreOptions: true }),
  putPanelState: async () => {},
}));

// rules.js 連帶載入儲存與擴充功能 API；SITE_RULE_KEYS 照抄 rules.js
jest.mock("../../libs/rules", () => ({
  SITE_RULE_KEYS: [
    "apiSlug",
    "fromLang",
    "toLang",
    "textStyle",
    "transOpen",
    "transOnly",
    "transOnlyRevert",
    "autoScan",
    "scanAll",
    "hasRichText",
  ],
  SAVE_RULE_DISABLED_ERROR:
    "save rule: a disabled rule with this pattern exists",
  saveRule: jest.fn(),
  getSiteRuleState: jest.fn(),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

jest.mock("../../libs/extContext", () => ({
  ...jest.requireActual("../../libs/extContext"),
  reportContextLost: jest.fn(),
}));

const PAGE_URL = "https://example.com/a";

const RULE = Object.freeze({
  transOpen: "true",
  textStyle: "",
  apiSlug: "",
  fromLang: "auto",
  toLang: "zh-TW",
  transOnly: "false",
  transOnlyRevert: "false",
});

// 分頁手上的設定：開關都開著
const TAB_SETTING = Object.freeze({
  transApis: [],
  tranboxSetting: { transOpen: true },
  mouseHoverSetting: { useMouseHover: true },
  inputRule: { transOpen: true },
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const mounted = [];

async function render(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const setRule = jest.fn();
  const setSetting = jest.fn();
  act(() =>
    root.render(
      <PopupCont
        rule={RULE}
        setting={TAB_SETTING}
        setRule={setRule}
        setSetting={setSetting}
        handleOpenSetting={jest.fn()}
        {...props}
      />
    )
  );
  await flush();
  const view = {
    container,
    setRule,
    setSetting,
    input: (name) => container.querySelector(`input[name="${name}"]`),
    inputNames: () =>
      [...container.querySelectorAll("input[name]")].map((el) => el.name),
    text: () => container.textContent,
    click: async (name) => {
      await act(async () => {
        container.querySelector(`input[name="${name}"]`).click();
      });
      await flush();
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
  mounted.push(view);
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockContextSetting = { uiLang: "zh_TW", blacklist: "" };
  mockUpdateSetting.mockReset();
  mockUpdateSetting.mockResolvedValue(true);
  sendBgMsg.mockResolvedValue([]);
  sendTabMsg.mockResolvedValue(undefined);
  getCurTab.mockResolvedValue({ id: 1, url: PAGE_URL });
  saveRule.mockResolvedValue({ pattern: "example.com", removed: false });
  getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
});

afterEach(() => {
  mounted.splice(0).forEach((view) => view.unmount());
});

describe("「隱藏原文」底下的「滑鼠停留時顯示原文」", () => {
  test("只有隱藏原文打開時才出現", async () => {
    const off = await render();
    expect(off.input("transOnlyRevert")).toBeNull();

    const on = await render({ rule: { ...RULE, transOnly: "true" } });
    const input = on.input("transOnlyRevert");
    expect(input).not.toBeNull();
    expect(input.checked).toBe(false);
    expect(on.text()).toContain("滑鼠停留時顯示原文");
  });

  test("說明接在開關上，螢幕閱讀器念得到", async () => {
    const view = await render({ rule: { ...RULE, transOnly: "true" } });

    const input = view.input("transOnlyRevert");
    const hint = view.container.querySelector(
      `[id="${input.getAttribute("aria-describedby")}"]`
    );
    expect(hint.textContent).toBe(
      "把滑鼠移到譯文上停一下，就暫時顯示那一段的原文；移開就恢復。"
    );
  });

  test("緊接在隱藏原文後面，鍵盤順序也一樣", async () => {
    const view = await render({ rule: { ...RULE, transOnly: "true" } });

    const names = view.inputNames();
    const at = (name) => names.indexOf(name);
    expect(at("transOnly")).toBe(at("siteAuto") + 1);
    expect(at("transOnlyRevert")).toBe(at("transOnly") + 1);
    expect(at("toLang")).toBe(at("transOnlyRevert") + 1);
  });

  test("念得出是「隱藏原文」底下的選項", async () => {
    const view = await render({ rule: { ...RULE, transOnly: "true" } });

    const group = view.input("transOnlyRevert").closest('[role="group"]');
    expect(group).not.toBeNull();
    expect(group.contains(view.input("transOnly"))).toBe(false);
    expect(group.contains(view.input("toLang"))).toBe(false);
    const label = view.container.querySelector(
      `[id="${group.getAttribute("aria-labelledby")}"]`
    );
    expect(label.textContent).toBe("隱藏原文");
    // 中間沒有隔著別的東西
    expect(view.input("transOnly").closest("label").nextElementSibling).toBe(
      group
    );
  });

  test("Popup：打開時送規則更新給分頁，畫面上的規則跟著改", async () => {
    const view = await render({ rule: { ...RULE, transOnly: "true" } });

    await view.click("transOnlyRevert");

    expect(sendTabMsg).toHaveBeenCalledWith(MSG_TRANS_PUTRULE, {
      transOnlyRevert: "true",
    });
    const updater = view.setRule.mock.calls[0][0];
    expect(updater(RULE)).toEqual({ ...RULE, transOnlyRevert: "true" });
    // 規則開關不寫進設定：要留下來請按「記住本站設定」
    expect(mockUpdateSetting).not.toHaveBeenCalled();
  });

  test("網頁上的面板：關掉時經由管理器送出", async () => {
    const processActions = jest.fn();
    const view = await render({
      rule: { ...RULE, transOnly: "true", transOnlyRevert: "true" },
      processActions,
      isContent: true,
    });
    expect(view.input("transOnlyRevert").checked).toBe(true);

    await view.click("transOnlyRevert");

    expect(processActions).toHaveBeenCalledWith({
      action: MSG_TRANS_PUTRULE,
      args: { transOnlyRevert: "false" },
    });
    expect(sendTabMsg).not.toHaveBeenCalledWith(
      MSG_TRANS_PUTRULE,
      expect.anything()
    );
  });

  test("「記住本站設定」連同這個開關一起存", async () => {
    const view = await render({
      rule: { ...RULE, transOnly: "true", transOnlyRevert: "true" },
    });

    await act(async () => {
      [...view.container.querySelectorAll("button")]
        .find((button) => button.textContent === "記住本站設定")
        .click();
    });
    await flush();

    expect(saveRule).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.objectContaining({
          transOnly: "true",
          transOnlyRevert: "true",
        }),
      })
    );
  });

  test("網頁上的面板按「記住本站設定」：請背景頁存，也帶著這個開關", async () => {
    const view = await render({
      rule: { ...RULE, transOnly: "true", transOnlyRevert: "true" },
      processActions: jest.fn(),
      isContent: true,
    });

    await act(async () => {
      [...view.container.querySelectorAll("button")]
        .find((button) => button.textContent === "記住本站設定")
        .click();
    });
    await flush();

    const call = sendBgMsg.mock.calls.find(
      ([action]) => action === MSG_SAVE_RULE
    );
    expect(call[1].values.transOnlyRevert).toBe("true");
  });
});

// 三個功能開關：輸入框名稱、送給分頁的訊息、存進設定的欄位、提示用的名稱
const FEATURES = [
  [
    "tranboxEnabled",
    MSG_TRANSBOX_TOGGLE,
    "tranboxSetting",
    "transOpen",
    "選取文字翻譯",
  ],
  [
    "mouseHoverEnabled",
    MSG_MOUSEHOVER_TOGGLE,
    "mouseHoverSetting",
    "useMouseHover",
    "滑鼠懸停翻譯",
  ],
  [
    "inputTransEnabled",
    MSG_TRANSINPUT_TOGGLE,
    "inputRule",
    "transOpen",
    "輸入框翻譯",
  ],
];

// 儲存裡最新的設定：別處（設定頁）後來才存了金鑰、改了這一項的其他欄位
const storedSetting = (section, extra = {}) => ({
  uiLang: "zh_TW",
  transApis: [{ apiSlug: "OpenAI", key: "sk-test-stored-later" }],
  [section]: { blacklist: "", otherField: "kept", ...extra },
  untouched: { deep: true },
});

describe.each(FEATURES)(
  "%s 存進設定（所有網站）",
  (name, action, section, field, label) => {
    test("Popup：照舊送切換訊息，再以儲存裡最新的設定為底只改這一個欄位", async () => {
      const view = await render();

      await view.click(name);

      expect(sendTabMsg).toHaveBeenCalledWith(action);
      expect(mockUpdateSetting).toHaveBeenCalledTimes(1);
      const updater = mockUpdateSetting.mock.calls[0][0];
      const stored = storedSetting(section, { [field]: true });
      expect(updater(stored)).toEqual({
        ...stored,
        [section]: { ...stored[section], [field]: false },
      });
      expect(view.text()).toContain(
        `已關閉${label}（所有網站；其他開著的分頁重新整理後套用）`
      );
    });

    test("網頁上的面板：經由管理器切換，一樣存進設定", async () => {
      const processActions = jest.fn();
      const view = await render({
        setting: {
          ...TAB_SETTING,
          [section]: { [field]: false },
        },
        processActions,
        isContent: true,
      });

      await view.click(name);

      expect(processActions).toHaveBeenCalledWith({ action });
      expect(sendTabMsg).not.toHaveBeenCalled();
      const updater = mockUpdateSetting.mock.calls[0][0];
      const stored = storedSetting(section, { [field]: false });
      expect(updater(stored)[section]).toEqual({
        ...stored[section],
        [field]: true,
      });
      expect(view.text()).toContain(
        `已開啟${label}（所有網站；其他開著的分頁重新整理後套用）`
      );
    });

    // 訊息是「切換」，存的是開關顯示的值：分頁與儲存對不上時，不能把儲存裡的值也反過來
    test("存的是開關現在顯示的值，不是把儲存裡的值反過來", async () => {
      mockUpdateSetting.mockImplementation(async (updater) => {
        const stored = storedSetting(section, { [field]: false });
        expect(updater(stored)[section][field]).toBe(false);
        return false; // 內容沒變，沒有寫入
      });
      const view = await render();

      await view.click(name);

      // 儲存裡本來就是關的：和使用者要的一樣，照樣算成功
      expect(view.text()).toContain(
        `已關閉${label}（所有網站；其他開著的分頁重新整理後套用）`
      );
      expect(reportContextLost).not.toHaveBeenCalled();
    });

    test("寫不進去：說沒有存起來，並請管理器提示重新整理", async () => {
      mockUpdateSetting.mockResolvedValue(false);
      const view = await render();

      await view.click(name);

      expect(view.text()).toContain(`${label}的開關沒有存起來。`);
      expect(view.text()).not.toContain("（所有網站；");
      expect(reportContextLost).toHaveBeenCalledWith({ inUse: true });
      expect(view.container.querySelector(".MuiAlert-filledError")).not.toBe(
        null
      );
    });

    // 這種網站一啟動就會被關掉（common.js）：存了也不會生效，開了又關還會把所有網站都關掉
    test("網站在這項功能的黑名單裡：只切換這個分頁，不寫進設定", async () => {
      mockContextSetting = {
        ...mockContextSetting,
        [section]: { blacklist: "news.example.org\nexample.com" },
      };
      const view = await render();

      await view.click(name);

      expect(sendTabMsg).toHaveBeenCalledWith(action);
      expect(mockUpdateSetting).not.toHaveBeenCalled();
      expect(view.text()).toContain(
        `這個網站在「${label}」的黑名單裡，只切換這個分頁，其他網站不變。`
      );
    });

    test("面板手上的黑名單是舊的、儲存裡已經有這個網站：照樣不寫", async () => {
      let result;
      mockUpdateSetting.mockImplementation(async (updater) => {
        const stored = storedSetting(section, {
          [field]: true,
          blacklist: "example.com",
        });
        result = updater(stored);
        expect(result).toBe(stored);
        return false;
      });
      const view = await render();

      await view.click(name);

      expect(result).toBeDefined();
      expect(view.text()).toContain(`這個網站在「${label}」的黑名單裡`);
      expect(reportContextLost).not.toHaveBeenCalled();
    });

    test("別的網站的黑名單不影響", async () => {
      mockContextSetting = {
        ...mockContextSetting,
        [section]: { blacklist: "news.example.org" },
      };
      const view = await render();

      await view.click(name);

      expect(mockUpdateSetting).toHaveBeenCalledTimes(1);
    });
  }
);

test("其他功能的黑名單不擋這一項", async () => {
  mockContextSetting = {
    ...mockContextSetting,
    inputRule: { blacklist: "example.com" },
  };
  const view = await render();

  await view.click("tranboxEnabled");

  expect(mockUpdateSetting).toHaveBeenCalledTimes(1);
});
