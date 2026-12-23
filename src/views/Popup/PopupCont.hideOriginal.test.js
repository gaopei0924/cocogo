/**
 * 面板上的「隱藏原文」與底下的「滑鼠停留時顯示原文」。
 *
 * - 還沒在翻譯時打開「隱藏原文」，順便開始翻譯：以前按了畫面上什麼都沒變，像是壞掉。
 *   沒在翻譯時這個開關一律畫成關的（就算規則裡記著要隱藏），按一次就有反應。
 * - 面板開著時，快速鍵、手勢也能開關翻譯：送「切換」之前先問頁面現在的狀態，才不會弄反。
 * - 「一律翻譯這個網站」開著時跟著記住：以前重新整理會自動翻譯，但原文又跑回來。
 *   沒開時和以前一樣只改這個分頁。
 *
 * 規則放在會更新的狀態裡（和 Popup/index.js、Action/index.js 一樣），開關才會真的切換。
 * 存進規則之後怎麼合併、關掉「一律翻譯」時收不收回，測試在 libs/rules.test.js。
 */
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import {
  sendBgMsg,
  sendTabMsg,
  sendTopFrameMsg,
  getCurTab,
} from "../../libs/msg";
import { getSiteRuleState, saveRule } from "../../libs/rules";
import { kissLog } from "../../libs/log";
import {
  MSG_SAVE_RULE,
  MSG_TRANS_GETRULE,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_TOGGLE,
} from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(),
  sendTabMsg: jest.fn(),
  sendTopFrameMsg: jest.fn(),
  getCurTab: jest.fn(),
}));

jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: { uiLang: "zh_TW", blacklist: "" },
    updateSetting: jest.fn(),
  }),
}));

jest.mock("../../hooks/CustomStyles", () => ({
  useAllTextStyles: () => ({ allTextStyles: [] }),
}));

jest.mock("../../libs/cache", () => ({
  tryClearCaches: jest.fn(() => Promise.resolve(true)),
}));

jest.mock("../../libs/storage", () => ({
  getPanelState: async () => null,
  putPanelState: async () => {},
}));

jest.mock("../../libs/rules", () => ({
  SITE_RULE_KEYS: ["transOpen", "transOnly", "transOnlyRevert"],
  SAVE_RULE_DISABLED_ERROR:
    "save rule: a disabled rule with this pattern exists",
  saveRule: jest.fn(),
  getSiteRuleState: jest.fn(),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

const PAGE_URL = "https://example.com/a";
const RULE = Object.freeze({
  transOpen: "false",
  transOnly: "false",
  transOnlyRevert: "false",
  textStyle: "",
  apiSlug: "",
  fromLang: "auto",
  toLang: "zh-TW",
});

/** 面板外面那一層：手上的規則會跟著開關變 */
function Host({ initialRule, ...props }) {
  const [rule, setRule] = useState(initialRule);
  return (
    <PopupCont
      rule={rule}
      setRule={setRule}
      setting={{ transApis: [] }}
      setSetting={jest.fn()}
      handleOpenSetting={jest.fn()}
      {...props}
    />
  );
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

const mounted = [];

async function openPanel(rule = {}, props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  // eslint-disable-next-line testing-library/no-unnecessary-act
  act(() =>
    root.render(<Host initialRule={{ ...RULE, ...rule }} {...props} />)
  );
  await flush();
  const input = (name) => container.querySelector(`input[name="${name}"]`);
  const view = {
    input,
    // 「翻譯」開關沒有 name，是面板上的第一個
    translating: () =>
      container.querySelector('input[type="checkbox"]').checked,
    pressTranslate: async () => {
      await act(async () =>
        container.querySelector('input[type="checkbox"]').click()
      );
      await flush();
    },
    message: () => container.querySelector(".MuiSnackbar-root")?.textContent,
    // 只按下去，不等後面的讀寫：連續按得很快時就是這樣
    tap: (name) => act(() => input(name).click()),
    press: async (name) => {
      await act(async () => input(name).click());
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

const actions = (processActions) =>
  processActions.mock.calls.map(([request]) => request);
const savesByBackground = () =>
  sendBgMsg.mock.calls.filter(([action]) => action === MSG_SAVE_RULE);
const savedValues = () => saveRule.mock.calls.map(([args]) => args.values);

beforeEach(() => {
  jest.clearAllMocks();
  sendBgMsg.mockResolvedValue([]);
  sendTabMsg.mockResolvedValue(undefined);
  sendTopFrameMsg.mockResolvedValue(undefined);
  getCurTab.mockResolvedValue({ id: 1, url: PAGE_URL });
  saveRule.mockResolvedValue({ pattern: "example.com", removed: false });
  getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
});

afterEach(() => {
  mounted.splice(0).forEach((view) => view.unmount());
});

describe("還沒在翻譯時打開「隱藏原文」", () => {
  // 順序不能反：先開始翻譯的話，原文會先跟譯文一起閃一下
  test("工具列面板：先送「隱藏原文」再開始翻譯，「翻譯」開關跟著打開", async () => {
    const view = await openPanel();

    await view.press("transOnly");

    expect(sendTabMsg.mock.calls).toEqual([
      [MSG_TRANS_PUTRULE, { transOnly: "true" }],
      [MSG_TRANS_TOGGLE],
    ]);
    expect(view.input("transOnly").checked).toBe(true);
    expect(view.translating()).toBe(true);
    expect(saveRule).not.toHaveBeenCalled();
  });

  test("網頁上的面板：兩件事都交給管理器，順序一樣", async () => {
    const processActions = jest.fn();
    const view = await openPanel({}, { isContent: true, processActions });

    await view.press("transOnly");

    expect(actions(processActions)).toEqual([
      { action: MSG_TRANS_PUTRULE, args: { transOnly: "true" } },
      { action: MSG_TRANS_TOGGLE },
    ]);
    expect(view.translating()).toBe(true);
    expect(sendTabMsg).not.toHaveBeenCalled();
  });

  // 開始翻譯的訊息是「切換」：多送一次就把翻譯關掉了
  test("分頁還沒回應就又按了兩下，也只開始一次", async () => {
    const answers = [];
    sendTabMsg.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve))
    );
    const view = await openPanel();

    view.tap("transOnly");
    view.tap("transOnly");
    view.tap("transOnly");
    // 三個回應一起到：畫面還來不及更新，不能各自以為還沒開始
    answers.splice(0).forEach((answer) => answer());
    await flush();

    const sent = sendTabMsg.mock.calls;
    expect(sent.filter(([action]) => action === MSG_TRANS_TOGGLE)).toHaveLength(
      1
    );
    expect(
      sent
        .filter(([action]) => action === MSG_TRANS_PUTRULE)
        .map(([, args]) => args.transOnly)
    ).toEqual(["true", "false", "true"]);
    expect(view.input("transOnly").checked).toBe(true);
    expect(view.translating()).toBe(true);
  });

  // 按過「記住本站設定」、或按了「隱藏原文」又關掉「翻譯」的網站：規則裡記著要隱藏，畫面上卻是原文。
  // 開關照記著的亮著（按「翻譯」就是這個結果），按下去要有反應：以前只是把它關掉，網頁完全沒變
  test("規則裡記著要隱藏：開關亮著，按一次就開始翻譯、只留譯文，不是把它關掉", async () => {
    const view = await openPanel({
      transOnly: "true",
      transOnlyRevert: "true",
    });
    expect(view.input("transOnly").checked).toBe(true);
    expect(view.input("transOnlyRevert").checked).toBe(true);

    await view.press("transOnly");

    expect(sendTabMsg.mock.calls).toEqual([
      [MSG_TRANS_PUTRULE, { transOnly: "true" }],
      [MSG_TRANS_TOGGLE],
    ]);
    expect(view.input("transOnly").checked).toBe(true);
    expect(view.input("transOnlyRevert").checked).toBe(true);
    expect(view.translating()).toBe(true);
  });

  test("規則裡記著要隱藏：只按「翻譯」，「隱藏原文」一直亮著（畫面上真的只剩譯文）", async () => {
    const view = await openPanel({ transOnly: "true" });

    await view.pressTranslate();

    expect(sendTabMsg.mock.calls).toEqual([[MSG_TRANS_TOGGLE]]);
    expect(view.input("transOnly").checked).toBe(true);
  });
});

// 面板上的樣子可能是舊的：面板開著時用快速鍵、手勢也能開關翻譯。
// 「開始翻譯」的訊息是切換，照面板上的樣子送，會把剛翻好的頁面關掉
describe("先問頁面現在有沒有在翻譯", () => {
  /** 假的分頁：收到「切換」就反過來，問它就回答現在的狀態；每則訊息都晚一點才到，但順序不變 */
  const fakeTab = (translating) => {
    const tab = { translating };
    const inOrder = (work) =>
      Promise.resolve().then(() => Promise.resolve().then(work));
    sendTopFrameMsg.mockImplementation((action, args) =>
      inOrder(() => {
        expect([action, args]).toEqual([
          MSG_TRANS_GETRULE,
          { stateOnly: true },
        ]);
        return { rule: { transOpen: tab.translating ? "true" : "false" } };
      })
    );
    sendTabMsg.mockImplementation((action) =>
      inOrder(() => {
        if (action === MSG_TRANS_TOGGLE) tab.translating = !tab.translating;
      })
    );
    return tab;
  };
  const toggles = () =>
    sendTabMsg.mock.calls.filter(([action]) => action === MSG_TRANS_TOGGLE);

  test("工具列面板：用快速鍵開始翻譯之後按「隱藏原文」，翻譯沒有被關掉", async () => {
    const tab = fakeTab(false);
    const view = await openPanel();
    tab.translating = true; // 快速鍵

    await view.press("transOnly");

    expect(toggles()).toHaveLength(0);
    expect(tab.translating).toBe(true);
    expect(view.translating()).toBe(true);
    expect(view.input("transOnly").checked).toBe(true);
  });

  test("工具列面板：用快速鍵關掉翻譯之後，按「翻譯」就是面板上的樣子，不會又打開", async () => {
    const tab = fakeTab(true);
    const view = await openPanel({ transOpen: "true" });
    tab.translating = false; // 快速鍵

    await view.pressTranslate(); // 面板上還是開的：按一下是要關掉

    expect(toggles()).toHaveLength(0);
    expect(tab.translating).toBe(false);
    expect(view.translating()).toBe(false);
  });

  test("很快地連按「翻譯」：頁面最後和面板上一樣", async () => {
    const tab = fakeTab(false);
    const view = await openPanel();
    const main = document.querySelector('input[type="checkbox"]');

    act(() => main.click());
    act(() => main.click());
    act(() => main.click());
    await flush();
    await flush();
    await flush();

    expect(view.translating()).toBe(true);
    expect(tab.translating).toBe(true);
  });

  test("問不到（頁面沒回答）時照面板上的樣子送", async () => {
    sendTopFrameMsg.mockRejectedValue(new Error("no receiver"));
    const view = await openPanel();

    await view.pressTranslate();
    await view.pressTranslate();

    expect(toggles()).toHaveLength(2);
    expect(view.translating()).toBe(false);
  });

  test("網頁上的面板：直接讀翻譯器現在的狀態", async () => {
    const processActions = jest.fn();
    let transOpen = "false";
    const view = await openPanel(
      {},
      { isContent: true, processActions, getTransOpen: () => transOpen }
    );
    transOpen = "true"; // 快速鍵

    await view.press("transOnly");

    expect(actions(processActions)).toEqual([
      { action: MSG_TRANS_PUTRULE, args: { transOnly: "true" } },
    ]);
    expect(sendTopFrameMsg).not.toHaveBeenCalled();
  });
});

describe("只換顯示方式，不動翻譯", () => {
  test("已經在翻譯時打開「隱藏原文」：翻譯沒有被關掉", async () => {
    const view = await openPanel({ transOpen: "true" });

    await view.press("transOnly");

    expect(sendTabMsg.mock.calls).toEqual([
      [MSG_TRANS_PUTRULE, { transOnly: "true" }],
    ]);
    expect(view.translating()).toBe(true);
  });

  test.each([
    ["transOnly", "false"],
    ["transOnlyRevert", "true"],
  ])("翻譯中切換 %s：翻譯還是開著", async (name, value) => {
    const view = await openPanel({ transOpen: "true", transOnly: "true" });

    await view.press(name);

    expect(sendTabMsg.mock.calls).toEqual([
      [MSG_TRANS_PUTRULE, { [name]: value }],
    ]);
    expect(view.translating()).toBe(true);
  });
});

describe("跟著「一律翻譯這個網站」一起記住", () => {
  const siteAutoIsOn = () =>
    getSiteRuleState.mockResolvedValue({
      transOpen: true,
      pattern: "example.com",
    });

  test("打開時，連同這兩個開關現在的樣子一起存", async () => {
    const view = await openPanel({
      transOpen: "true",
      transOnly: "true",
      transOnlyRevert: "true",
    });

    await view.press("siteAuto");

    expect(saveRule).toHaveBeenCalledTimes(1);
    expect(saveRule).toHaveBeenCalledWith({
      href: PAGE_URL,
      pattern: "example.com",
      values: {
        transOpen: "true",
        transOnly: "true",
        transOnlyRevert: "true",
      },
      inPlace: true,
    });
  });

  // 要不要連「隱藏原文」一起收回，看那條規則裡有沒有別的設定：由 saveRule 判斷
  test("關掉時只送自動翻譯，也不動這個分頁", async () => {
    siteAutoIsOn();
    const view = await openPanel({ transOpen: "true", transOnly: "true" });

    await view.press("siteAuto");

    expect(savedValues()).toEqual([{ transOpen: "false" }]);
    expect(sendTabMsg).not.toHaveBeenCalled();
    expect(view.input("transOnly").checked).toBe(true);
  });

  test.each([
    ["transOnly", "false"],
    ["transOnlyRevert", "true"],
  ])("開著時切換 %s：只多存這一個，不跳提示", async (name, value) => {
    siteAutoIsOn();
    const view = await openPanel({ transOpen: "true", transOnly: "true" });

    await view.press(name);

    expect(saveRule).toHaveBeenCalledTimes(1);
    expect(saveRule).toHaveBeenCalledWith({
      href: PAGE_URL,
      pattern: "example.com",
      values: { [name]: value },
      inPlace: true,
    });
    expect(sendTabMsg).toHaveBeenCalledWith(MSG_TRANS_PUTRULE, {
      [name]: value,
    });
    expect(view.message()).toBeUndefined();
  });

  // 之前替 *.example.com 打開的、或使用者自己寫了好幾個網站的規則：別的網站也跟著變，要說出來
  test.each([["*.example.com"], ["example.com, other.example"]])(
    "規則不只管這個網站（%s）：說清楚記到哪裡去了",
    async (pattern) => {
      siteAutoIsOn();
      saveRule.mockResolvedValue({ pattern, removed: false });
      const view = await openPanel({ transOpen: "true" });

      await view.press("transOnly");

      expect(view.message()).toBe(`已記住這個網站的設定：${pattern}`);
    }
  );

  test("網頁上的面板請背景頁存，不帶網址", async () => {
    siteAutoIsOn();
    const view = await openPanel(
      { transOpen: "true" },
      { isContent: true, processActions: jest.fn() }
    );

    await view.press("transOnly");

    expect(savesByBackground()).toEqual([
      [
        MSG_SAVE_RULE,
        {
          pattern: "localhost",
          values: { transOnly: "true" },
          inPlace: true,
        },
      ],
    ]);
    expect(saveRule).not.toHaveBeenCalled();
  });

  test("沒開時只改這個分頁，什麼都不存", async () => {
    const view = await openPanel({ transOpen: "true" });

    await view.press("transOnly");
    await view.press("transOnlyRevert");

    expect(saveRule).not.toHaveBeenCalled();
    expect(savesByBackground()).toEqual([]);
  });

  test("存不進去只寫記錄：開關照樣有反應，不跳提示", async () => {
    siteAutoIsOn();
    saveRule.mockRejectedValue(new Error("storage quota"));
    const view = await openPanel({ transOpen: "false" });

    await view.press("transOnly");

    expect(view.input("transOnly").checked).toBe(true);
    expect(sendTabMsg.mock.calls).toEqual([
      [MSG_TRANS_PUTRULE, { transOnly: "true" }],
      [MSG_TRANS_TOGGLE],
    ]);
    expect(view.message()).toBeUndefined();
    expect(kissLog).toHaveBeenCalledWith(
      "remember hide original",
      expect.any(Error)
    );
  });

  test("連續切換：照按的順序存，最後一次就是畫面上的樣子", async () => {
    siteAutoIsOn();
    const view = await openPanel({ transOpen: "true" });

    view.tap("transOnly");
    view.tap("transOnly");
    view.tap("transOnly");
    await flush();

    expect(savedValues()).toEqual([
      { transOnly: "true" },
      { transOnly: "false" },
      { transOnly: "true" },
    ]);
    expect(view.input("transOnly").checked).toBe(true);
  });

  // 開關的狀態存好才會更新：這中間按「隱藏原文」，要看它正要變成什麼
  describe("「一律翻譯」還在存的時候按「隱藏原文」", () => {
    const pressWhileSaving = async (rule) => {
      let finishSave;
      saveRule.mockReturnValueOnce(
        new Promise((resolve) => {
          finishSave = () => resolve({ pattern: "example.com" });
        })
      );
      const view = await openPanel(rule);
      view.tap("siteAuto");
      view.tap("transOnly");
      await flush();
      const values = savedValues();
      finishSave();
      await flush();
      return values;
    };

    test("正要打開：一樣記得住，排在後面存", async () => {
      expect(await pressWhileSaving({ transOpen: "true" })).toEqual([
        { transOpen: "true", transOnly: "false", transOnlyRevert: "false" },
        { transOnly: "true" },
      ]);
    });

    test("正要關掉：不再存，免得又留下一條規則", async () => {
      siteAutoIsOn();

      expect(await pressWhileSaving({ transOpen: "true" })).toEqual([
        { transOpen: "false" },
      ]);
    });
  });
});
