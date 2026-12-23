/**
 * Cocogo 面板（工具列與網頁上共用）平常只留常用的，其他收在「更多選項」裡。
 *
 * - 收起時裡面的東西不在畫面上：Tab 走不到，螢幕閱讀器也念不到。
 * - 展開還是收起只記在這台電腦（libs/storage.js 的 getPanelState／putPanelState），下次打開照上次的樣子。
 * - 沒有金鑰、服務已刪除的說明一定留在外面，收起時也看得到。
 * - 裡面的開關一列一個，說明直接寫在下面。
 *
 * 文字用真的 zh_TW 字典，順便守住使用者看到的名稱。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendBgMsg, getCurTab } from "../../libs/msg";
import { getSiteRuleState } from "../../libs/rules";
import { kissLog } from "../../libs/log";
import { reportContextLost } from "../../libs/extContext";
import { OPT_TRANS_OPENAI } from "../../config";
import { loadMoreOptions } from "./useMoreOptions";
import PanelMoveContext from "../Action/panelMove";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(),
  sendTabMsg: jest.fn(),
  getCurTab: jest.fn(),
}));

let mockIsExt = true;
jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  get isExt() {
    return mockIsExt;
  },
}));

let mockContextSetting;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockContextSetting,
    updateSetting: jest.fn(),
  }),
}));

jest.mock("../../hooks/CustomStyles", () => ({
  useAllTextStyles: () => ({ allTextStyles: [] }),
}));

jest.mock("../../libs/cache", () => ({
  tryClearCaches: jest.fn(() => Promise.resolve(true)),
}));

jest.mock("../../libs/rules", () => ({
  SITE_RULE_KEYS: [],
  SAVE_RULE_DISABLED_ERROR:
    "save rule: a disabled rule with this pattern exists",
  saveRule: jest.fn(),
  getSiteRuleState: jest.fn(),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

// 儲存裡的那一份；用函式換掉讀寫，才能模擬讀得慢、讀不到、寫不進去
let mockStored;
const mockGetPanelState = jest.fn();
const mockPutPanelState = jest.fn();
jest.mock("../../libs/storage", () => ({
  getPanelState: (...args) => mockGetPanelState(...args),
  putPanelState: (...args) => mockPutPanelState(...args),
}));

jest.mock("../../libs/extContext", () => {
  const actual = jest.requireActual("../../libs/extContext");
  const reportContextLost = jest.fn();
  return {
    ...actual,
    reportContextLost,
    // 照抄 runDetached，但用上面這個 reportContextLost
    runDetached: (fn, detail) => {
      const settle = (err) => {
        if (!reportContextLost(detail)) throw err;
      };
      try {
        Promise.resolve(fn()).catch(settle);
      } catch (err) {
        settle(err);
      }
    },
  };
});

const RULE = Object.freeze({
  transOpen: "false",
  transOnly: "false",
  textStyle: "",
  apiSlug: "openai",
  fromLang: "auto",
  toLang: "zh-TW",
});
const OPENAI = Object.freeze({
  apiSlug: "openai",
  apiName: "OpenAI",
  apiType: OPT_TRANS_OPENAI,
  key: "sk-test",
  url: "",
});

// 平常就看得到的、收在「更多選項」裡的（照畫面由上到下）
const COMMON = ["siteAuto", "transOnly", "toLang", "apiSlug"];
const MORE = [
  "autoScan",
  "scanAll",
  "hasRichText",
  "isPlainText",
  "tranboxEnabled",
  "mouseHoverEnabled",
  "inputTransEnabled",
  "fromLang",
  "textStyle",
];
const MORE_BUTTONS = ["記住本站設定", "加入黑名單", "清除全部快取"];

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

const mounted = [];

/** 掛上面板。wait 為 false 時停在第一個畫面，還沒等任何讀取 */
async function openPanel({ wait = true, wrap = (el) => el, ...props } = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  // eslint-disable-next-line testing-library/no-unnecessary-act
  act(() =>
    root.render(
      wrap(
        <PopupCont
          rule={RULE}
          setting={{ transApis: [OPENAI] }}
          setRule={jest.fn()}
          setSetting={jest.fn()}
          handleOpenSetting={jest.fn()}
          {...props}
        />
      )
    )
  );
  if (wait) await flush();
  const query = (selector) => container.querySelector(selector);
  const button = (text) =>
    [...container.querySelectorAll("button")].find(
      (el) => el.textContent === text
    );
  const view = {
    container,
    query,
    button,
    names: () =>
      [...container.querySelectorAll("input[name]")].map((el) => el.name),
    toggle: () => button("更多選項"),
    isOpen: () =>
      button("更多選項").getAttribute("aria-expanded") === "true" &&
      Boolean(query('input[name="autoScan"]')),
    press: async (text) => {
      await act(async () => button(text).click());
      await flush();
    },
    // 開關下面的說明（aria-describedby 指到的那一段）
    hintOf: (name) => {
      const id = query(`input[name="${name}"]`).getAttribute(
        "aria-describedby"
      );
      return document.getElementById(id);
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
  mounted.push(view);
  return view;
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockIsExt = true;
  mockContextSetting = { uiLang: "zh_TW", blacklist: "" };
  sendBgMsg.mockResolvedValue([]);
  getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
  getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
  mockStored = null;
  mockGetPanelState.mockImplementation(async () => mockStored);
  mockPutPanelState.mockImplementation(async (state) => {
    mockStored = state;
  });
  // 上一個測試留在記憶體裡的狀態歸零（儲存是空的，等於第一次打開）
  await loadMoreOptions();
  mockGetPanelState.mockClear();
});

afterEach(() => {
  mounted.splice(0).forEach((view) => view.unmount());
});

describe("收起（第一次打開）", () => {
  test("只有常用的在畫面上，順序由上到下", async () => {
    const view = await openPanel();

    expect(view.names()).toEqual(COMMON);
    const buttons = [...view.container.querySelectorAll("button")].map(
      (el) => el.textContent
    );
    expect(buttons.slice(0, 2)).toEqual(["重新翻譯畫面上的段落", "更多選項"]);
    MORE_BUTTONS.forEach((name) => expect(buttons).not.toContain(name));
  });

  test("按鈕說得出現在是收起的，也指得到它管的那一塊", async () => {
    const view = await openPanel();

    const toggle = view.toggle();
    expect(toggle.type).toBe("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls"));
    expect(panel).not.toBeNull();
    expect(panel.hidden).toBe(true);
    // 收起時裡面什麼都沒有：Tab 走不到，螢幕閱讀器也念不到
    expect(panel.childElementCount).toBe(0);
  });

  test("還沒讀到上次的狀態之前先收著，不寫任何東西", async () => {
    let finishRead;
    mockGetPanelState.mockReturnValue(
      new Promise((resolve) => {
        finishRead = resolve;
      })
    );
    const view = await openPanel();
    expect(view.isOpen()).toBe(false);

    finishRead({ moreOptions: true });
    await flush();

    expect(view.isOpen()).toBe(true);
    expect(mockPutPanelState).not.toHaveBeenCalled();
  });

  // 這些提示不能跟著收起來：看不到的話，會以為翻譯壞了
  test("服務沒有金鑰的說明與「填入金鑰」留在外面", async () => {
    const view = await openPanel({
      setting: {
        transApis: [{ ...OPENAI, key: "" }],
        thirdPartyConsent: "denied",
      },
    });

    expect(view.isOpen()).toBe(false);
    expect(view.container.textContent).toContain("OpenAI");
    expect(view.button("填入金鑰")).toBeDefined();
  });

  test("選的服務已經刪除的說明也留在外面", async () => {
    const view = await openPanel({
      rule: { ...RULE, apiSlug: "deleted-service" },
    });

    expect(view.isOpen()).toBe(false);
    expect(view.container.textContent).toContain("找不到原本選的服務");
    expect(view.button("API 設定")).toBeDefined();
  });
});

describe("展開", () => {
  test("其他選項接在按鈕後面，一個不少", async () => {
    const view = await openPanel();

    await view.press("更多選項");

    expect(view.toggle().getAttribute("aria-expanded")).toBe("true");
    expect(view.names()).toEqual([...COMMON, ...MORE]);
    MORE_BUTTONS.forEach((name) => expect(view.button(name)).toBeDefined());
    const panel = document.getElementById(
      view.toggle().getAttribute("aria-controls")
    );
    expect(panel.hidden).toBe(false);
    MORE.forEach((name) =>
      expect(panel.contains(view.query(`input[name="${name}"]`))).toBe(true)
    );
    // DOCUMENT_POSITION_FOLLOWING：鍵盤從按鈕往下走就會走進去
    expect(
      view.toggle().compareDocumentPosition(panel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  test("分成「這個網站」與「功能開關」兩段，念得出開關屬於哪一段", async () => {
    const view = await openPanel();
    await view.press("更多選項");

    const groupTitle = (name) => {
      const group = view
        .query(`input[name="${name}"]`)
        .closest('[role="group"]');
      return document.getElementById(group.getAttribute("aria-labelledby"))
        .textContent;
    };
    ["autoScan", "scanAll", "hasRichText", "isPlainText"].forEach((name) =>
      expect(groupTitle(name)).toBe("這個網站")
    );
    ["tranboxEnabled", "mouseHoverEnabled", "inputTransEnabled"].forEach(
      (name) => expect(groupTitle(name)).toBe("功能開關（所有網站）")
    );
  });

  test("說明直接寫在開關下面，用新的名稱與白話", async () => {
    mockContextSetting = {
      uiLang: "zh_TW",
      blacklist: "",
    };
    const view = await openPanel({
      setting: {
        transApis: [OPENAI],
      },
    });
    await view.press("更多選項");

    const labelOf = (name) =>
      view.query(`input[name="${name}"]`).closest("label");
    expect(labelOf("autoScan").textContent).toBe("自動找段落");
    expect(labelOf("scanAll").textContent).toBe("掃描全部節點");
    expect(labelOf("hasRichText").textContent).toBe("保留粗體與連結");
    expect(labelOf("isPlainText").textContent).toBe("純文字檔模式");
    MORE.slice(0, 7).forEach((name) => {
      const hint = view.hintOf(name);
      expect(labelOf(name).nextElementSibling).toBe(hint);
      expect(hint.hidden).toBe(false);
      expect(hint.textContent).not.toBe("");
    });
    expect(view.hintOf("scanAll").textContent).toContain("網頁元件裡面的文字");
    expect(view.container.textContent).not.toContain("Shadow DOM");
    expect(view.container.textContent).toContain("套用到哪個網站");
  });

  test("再按一次收起來；沒回答的「清除全部快取」確認不留到下次", async () => {
    const view = await openPanel();
    await view.press("更多選項");
    await view.press("清除全部快取");
    expect(view.query('[role="alertdialog"]')).not.toBeNull();

    await view.press("更多選項");
    expect(view.names()).toEqual(COMMON);
    expect(view.query('[role="alertdialog"]')).toBeNull();

    await view.press("更多選項");
    expect(view.isOpen()).toBe(true);
    expect(view.query('[role="alertdialog"]')).toBeNull();
  });
});

// 網頁上的面板展開後放不下就整個往上移，滑鼠底下換成別的開關（實際的版面由 e2e 第 24 組量）
describe("在同一個地方連按「更多選項」", () => {
  const AT = { clientX: 200, clientY: 400 };
  let now;

  beforeEach(() => {
    now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
  });
  afterEach(() => {
    Date.now.mockRestore();
  });

  /** 滑鼠在某個地方按一下某個東西：按下、放開、點擊。回傳按下去有沒有被擋住 */
  const click = async (el, at = AT) => {
    const { pointerType, ...point } = at;
    const init = { bubbles: true, cancelable: true, button: 0, ...point };
    let pressed;
    await act(async () => {
      pressed = el.dispatchEvent(
        new MouseEvent("mousedown", { ...init, detail: 1 })
      );
      el.dispatchEvent(new MouseEvent("mouseup", { ...init, detail: 1 }));
      // Chrome 的 click 是 PointerEvent，看得出是滑鼠還是手指；jsdom 沒有這個類別
      const clicked = new MouseEvent("click", { ...init, detail: 1 });
      el.dispatchEvent(Object.assign(clicked, { pointerType }));
    });
    await flush();
    return !pressed;
  };

  const panelMove = {
    getPosition: jest.fn(),
    moveTo: jest.fn(),
  };
  const openInPage = (props) =>
    openPanel({
      wrap: (el) => (
        <PanelMoveContext.Provider value={panelMove}>
          {el}
        </PanelMoveContext.Provider>
      ),
      ...props,
    });

  test("第二下不會按到移過來的開關：收起來，面板也放回原來的地方", async () => {
    panelMove.getPosition.mockReturnValue({ x: 60, y: 320 });
    const setSetting = jest.fn();
    const view = await openInPage({ setSetting });

    await click(view.toggle());
    expect(view.isOpen()).toBe(true);
    now += 300;
    // 面板往上移之後，滑鼠底下是「選取文字翻譯」
    await click(view.query('input[name="tranboxEnabled"]'));

    expect(setSetting).not.toHaveBeenCalled();
    expect(view.isOpen()).toBe(false);
    expect(panelMove.moveTo.mock.calls).toEqual([[{ x: 60, y: 320 }]]);

    // 按鈕又回到滑鼠底下：再按一次就是按到它
    now += 300;
    await click(view.toggle());
    expect(view.isOpen()).toBe(true);
    expect(panelMove.moveTo).toHaveBeenCalledTimes(1);
  });

  test("移過來的是下拉選單：不會打開（選單在按下去的那一刻就開）", async () => {
    const view = await openInPage();
    await click(view.toggle());

    const select = view.query('input[name="fromLang"]').previousElementSibling;
    expect(select.getAttribute("role")).toBe("combobox");
    expect(await click(select)).toBe(true);

    expect(view.query('[role="listbox"]')).toBeNull();
    expect(view.isOpen()).toBe(false);
  });

  test("移過來的是頁尾的按鈕：也不會打開設定頁", async () => {
    const handleOpenSetting = jest.fn();
    const view = await openInPage({ handleOpenSetting });
    await click(view.toggle());

    await click(view.button("設定"));

    expect(handleOpenSetting).not.toHaveBeenCalled();
    expect(view.isOpen()).toBe(false);
  });

  test("看了一陣子才在原地再按：一樣是要收起來", async () => {
    const setSetting = jest.fn();
    const view = await openInPage({ setSetting });
    await click(view.toggle());
    now += 60_000;

    await click(view.query('input[name="tranboxEnabled"]'));

    expect(setSetting).not.toHaveBeenCalled();
    expect(view.isOpen()).toBe(false);
  });

  // 手指點的位置，瀏覽器會挪到最近的按鈕上：同一個地方點兩下，座標可以差好幾 px
  test.each([
    ["連點兩下：收起來", 300, false],
    ["隔了一會兒才點，手指早就離開過：照常按得到", 1200, true],
  ])("觸控螢幕%s", async (_, later, works) => {
    const setSetting = jest.fn();
    const view = await openInPage({ setSetting });
    await click(view.toggle(), { ...AT, pointerType: "touch" });
    now += later;

    await click(view.query('input[name="tranboxEnabled"]'), {
      clientX: AT.clientX - 4,
      clientY: AT.clientY + 9,
      pointerType: "touch",
    });

    expect(setSetting).toHaveBeenCalledTimes(works ? 1 : 0);
    expect(view.isOpen()).toBe(works);
  });

  test("工具列面板不會移動，沒有位置可以放回：一樣不會誤按", async () => {
    const view = await openPanel();
    await click(view.toggle());

    await click(view.query('input[name="tranboxEnabled"]'));

    expect(view.isOpen()).toBe(false);
  });

  const fire = (el, event) => act(async () => el.dispatchEvent(event));
  const bubbles = { bubbles: true, cancelable: true };

  test.each([
    [
      "滑鼠移到別的開關上",
      { ...AT, clientY: AT.clientY - 40 },
      () => null, // 直接在別的地方按
    ],
    [
      "滑鼠移開又回到原地",
      AT,
      () => new MouseEvent("pointermove", { ...bubbles, ...AT, clientX: 230 }),
    ],
    [
      "捲動內容，想按的開關停在滑鼠底下",
      AT,
      () => new WheelEvent("wheel", { ...bubbles, ...AT, deltaY: 100 }),
    ],
    [
      "用鍵盤捲動之後",
      AT,
      () => new KeyboardEvent("keydown", { ...bubbles, key: "PageDown" }),
    ],
  ])("%s：馬上按也按得到", async (_, at, meanwhile) => {
    const setSetting = jest.fn();
    const view = await openInPage({ setSetting });
    await click(view.toggle());
    const event = meanwhile();
    if (event) await fire(view.query('input[name="autoScan"]'), event);

    await click(view.query('input[name="tranboxEnabled"]'), at);

    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(view.isOpen()).toBe(true);
    expect(panelMove.moveTo).not.toHaveBeenCalled();
  });

  test("用鍵盤按的不算：接著用滑鼠按別的開關照常", async () => {
    const setSetting = jest.fn();
    const view = await openInPage({ setSetting });
    await view.press("更多選項"); // el.click() 的 detail 是 0，和鍵盤一樣

    await click(view.query('input[name="tranboxEnabled"]'), {
      clientX: 0,
      clientY: 0,
    });

    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(view.isOpen()).toBe(true);
  });
});

describe("記得上次的樣子", () => {
  test("展開與收起都存進這台電腦的儲存", async () => {
    const view = await openPanel();

    await view.press("更多選項");
    expect(mockPutPanelState).toHaveBeenLastCalledWith({ moreOptions: true });

    await view.press("更多選項");
    expect(mockPutPanelState).toHaveBeenLastCalledWith({ moreOptions: false });
    expect(mockPutPanelState).toHaveBeenCalledTimes(2);
  });

  test("網頁上的面板關掉再開：第一個畫面就是展開的，不會先矮再長高", async () => {
    const first = await openPanel({ isContent: true });
    await first.press("更多選項");
    first.unmount();
    mounted.pop();

    const again = await openPanel({ isContent: true, wait: false });
    expect(again.isOpen()).toBe(true);
    await flush();
    expect(again.isOpen()).toBe(true);
  });

  test("在別的分頁改過：打開時照最新的", async () => {
    const first = await openPanel();
    await first.press("更多選項");
    first.unmount();
    mounted.pop();
    mockStored = { moreOptions: false };

    const again = await openPanel();
    expect(again.isOpen()).toBe(false);
  });

  test.each([
    ["沒有存過", null],
    ["存成文字", { moreOptions: "true" }],
    ["不是物件", "open"],
    ["別的欄位", { other: true }],
  ])("認不得的內容（%s）當成收起", async (_name, stored) => {
    mockStored = stored;
    const view = await openPanel();

    expect(view.isOpen()).toBe(false);
  });

  test("讀得比較慢，使用者已經先按了：以他按的為準", async () => {
    let finishRead;
    mockGetPanelState.mockReturnValue(
      new Promise((resolve) => {
        finishRead = resolve;
      })
    );
    const view = await openPanel();
    await view.press("更多選項");
    expect(view.isOpen()).toBe(true);

    finishRead({ moreOptions: false });
    await flush();

    expect(view.isOpen()).toBe(true);
    // 記在記憶體裡的也沒被蓋掉：關掉再開還是展開的
    view.unmount();
    mounted.pop();
    mockGetPanelState.mockReturnValue(new Promise(() => {}));
    const again = await openPanel({ wait: false });
    expect(again.isOpen()).toBe(true);
  });

  test("讀不到就先收著，只留下記錄", async () => {
    const error = new Error("storage broken");
    mockGetPanelState.mockRejectedValue(error);
    const view = await openPanel();

    expect(view.isOpen()).toBe(false);
    expect(kissLog).toHaveBeenCalledWith("read panel state", error);
  });

  test("擴充功能更新後的舊分頁寫不進去：照樣能展開，不跳錯誤", async () => {
    reportContextLost.mockReturnValue(true);
    mockPutPanelState.mockRejectedValue(
      new Error("Extension context invalidated.")
    );
    const view = await openPanel();

    await view.press("更多選項");

    expect(view.isOpen()).toBe(true);
    expect(view.query(".MuiSnackbar-root")).toBeNull();
    // 只是展開，沒有要送什麼：不跳「請重新整理」的提示
    expect(reportContextLost).toHaveBeenCalledWith(undefined);
  });
});

// 說明要和使用者的設定一致（挑哪一句見 featureHints.test.js）
describe("三個功能開關的說明帶出使用者設的按鍵", () => {
  const SETTING = {
    transApis: [OPENAI],
    tranboxSetting: { transOpen: true, hideTranBtn: true },
    mouseHoverSetting: { useMouseHover: true, mouseHoverKey: ["ShiftLeft"] },
    inputRule: { transOpen: true, triggerShortcut: ["F2"], triggerCount: 2 },
  };

  test("擴充功能：選取文字的快速鍵是瀏覽器裡設的那一組", async () => {
    sendBgMsg.mockResolvedValue([{ name: "openTranbox", shortcut: "Alt+S" }]);
    const view = await openPanel({ setting: SETTING, isContent: true });
    await view.press("更多選項");

    expect(view.hintOf("tranboxEnabled").textContent).toBe(
      "選取文字後，按「Alt+S」翻譯。"
    );
    expect(view.hintOf("mouseHoverEnabled").textContent).toMatch(
      /^滑鼠停在段落上，按「.*Shift」翻譯那一段。$/
    );
    expect(view.hintOf("inputTransEnabled").textContent).toBe(
      "在輸入框打完字，連按 2 次「F2」翻譯。"
    );
  });

  test("油猴腳本：用設定頁裡的那一組", async () => {
    mockIsExt = false;
    const view = await openPanel({
      setting: {
        ...SETTING,
        shortcuts: {},
        tranboxSetting: {
          ...SETTING.tranboxSetting,
          tranboxShortcut: ["AltLeft", "KeyS"],
        },
      },
      isContent: true,
    });
    await view.press("更多選項");

    expect(view.hintOf("tranboxEnabled").textContent).toMatch(
      /^選取文字後，按「.*\+ S」翻譯。$/
    );
  });

  // 以前直接把存起來的按鍵代碼印出來：「翻譯（AltLeft+KeyQ）」
  test("油猴腳本：「翻譯」「譯文樣式」旁邊的快速鍵也寫看得懂的名稱", async () => {
    mockIsExt = false;
    const view = await openPanel({
      setting: {
        ...SETTING,
        shortcuts: {
          toggleTranslate: ["AltLeft", "KeyQ"],
          toggleStyle: ["AltLeft", "KeyC"],
        },
      },
      isContent: true,
    });
    await view.press("更多選項");

    const text = view.container.textContent;
    expect(text).toMatch(/翻譯（左 (Alt|Option) \+ Q）/);
    expect(text).toMatch(/譯文樣式（左 (Alt|Option) \+ C）/);
    expect(text).not.toMatch(/AltLeft|Key[A-Z]/);
  });

  test("讀不到快速鍵：用不帶按鍵的說法，沒有空的引號", async () => {
    const view = await openPanel({ setting: SETTING });
    await view.press("更多選項");

    expect(view.hintOf("tranboxEnabled").textContent).toBe(
      "選取文字後，用快速鍵或右鍵選單翻譯。"
    );
    expect(view.container.textContent).not.toContain("「」");
  });
});
