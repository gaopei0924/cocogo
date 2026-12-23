/**
 * 頁面內 Popup 面板：只聽內部通道的開關指令，網頁在 document 上派送的同名事件不起作用。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import Action from "./index";
import { publishInnerAction } from "../../libs/innerChannel";
import {
  APP_CONSTS,
  MSG_POPUP_TOGGLE,
  MSG_TRANS_STATE_CHANGED,
} from "../../config";
import { READER_PAGE_PRESS_EVENT } from "../../libs/readerPagePress";
import { rememberPanelPosition } from "./panelPosition";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 面板內容與主題、設定都換成最小替身，只留下顯示與否的狀態。
// jest.mock 的工廠會被提升到 import 之前，裡面不能用 JSX（會參照尚未載入的 JSX runtime）
const mockReads = []; // 讀儲存的先後
jest.mock("../../hooks/Setting", () => {
  const React = require("react");
  return {
    // 和真的一樣，掛上之後在 effect 裡讀設定
    SettingProvider: ({ children }) => {
      React.useEffect(() => {
        mockReads.push("設定");
      }, []);
      return children;
    },
  };
});
jest.mock(
  "../../hooks/Theme",
  () =>
    ({ children }) =>
      children
);
jest.mock("../Popup/Header", () => () => null);
let mockPanelProps;
jest.mock("../Popup/PopupCont", () => (props) => {
  mockPanelProps = props;
  return null;
});
const mockOpenOptions = jest.fn();
jest.mock("../../libs/openOptions", () => ({
  openOptions: (...args) => mockOpenOptions(...args),
}));
// 外面包一層 data-testid 方便找到面板；裡面用真正的 Draggable，才看得到它放上的 role 與 aria-label
jest.mock("./Draggable", () => {
  const React = require("react");
  const ActualDraggable = jest.requireActual("./Draggable").default;
  return (props) =>
    React.createElement(
      "div",
      { "data-testid": "popup-panel" },
      React.createElement(ActualDraggable, props)
    );
});
const mockGetPanelState = jest.fn();
jest.mock("../../libs/storage", () => ({
  putFab: jest.fn(),
  getPanelState: (...args) => mockGetPanelState(...args),
}));
jest.mock("../../libs/msg", () => ({ sendBgMsg: jest.fn() }));
// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為使用者真實操作
jest.mock("../../libs/trustedEvent", () => {
  const actual = jest.requireActual("../../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

let container;
let root;
let translator;

const panel = () => container.querySelector('[data-testid="popup-panel"]');

beforeEach(() => {
  rememberPanelPosition(null); // 拖過的位置留在模組裡，不要帶到下一個測試
  mockReads.length = 0;
  mockGetPanelState.mockImplementation(() => {
    mockReads.push("更多選項");
  });
  translator = { rule: {}, setting: {} };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<Action translator={translator} processActions={jest.fn()} />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("content popup panel", () => {
  test("the inner toggle action hides and shows the panel", () => {
    expect(panel()).not.toBeNull();

    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    expect(panel()).toBeNull();

    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    expect(panel()).not.toBeNull();
  });

  test("a page-dispatched cocogo_inner event does not toggle the panel", () => {
    const detail = { action: MSG_POPUP_TOGGLE };

    act(() => {
      document.dispatchEvent(new CustomEvent("cocogo_inner", { detail }));
      window.dispatchEvent(new CustomEvent("cocogo_inner", { detail }));
    });

    expect(panel()).not.toBeNull();
  });
});

// 以前面板只在打開時讀一次：開著時用快速鍵開始翻譯，面板上的「翻譯」還是關的，
// 再按「隱藏原文」就把翻譯整個關掉
describe("面板開著時，快速鍵、手勢改了翻譯", () => {
  test("「翻譯」「隱藏原文」與樣式跟著變，其他欄位不動", () => {
    act(() =>
      mockPanelProps.setRule({
        transOpen: "false",
        transOnly: "false",
        textStyle: "none",
        toLang: "ja",
        isPlainText: true, // 只有面板知道：翻譯器的規則裡沒有
      })
    );
    translator.rule = {
      transOpen: "true",
      transOnly: "true",
      textStyle: "fuzzy",
      toLang: "zh-TW",
    };

    act(() => publishInnerAction({ action: MSG_TRANS_STATE_CHANGED }));

    expect(mockPanelProps.rule).toEqual({
      transOpen: "true",
      transOnly: "true",
      textStyle: "fuzzy",
      toLang: "ja",
      isPlainText: true,
    });
  });

  test("按開關時讀得到翻譯器現在的狀態", () => {
    translator.rule = { transOpen: "true" };

    expect(mockPanelProps.getTransOpen()).toBe("true");
  });

  test("面板關著時收到也沒關係，再打開是新的樣子", () => {
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    translator.rule = { transOpen: "true" };
    act(() => publishInnerAction({ action: MSG_TRANS_STATE_CHANGED }));
    expect(panel()).toBeNull();

    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    expect(mockPanelProps.rule.transOpen).toBe("true");
  });
});

// 設定一讀到就會畫內容，瀏覽器照問的順序回答：後問的話，電腦忙的時候第一個畫面會先是收起的高度，
// 再往上跳（見 Popup/useMoreOptions.js）
test("「更多選項」上次展開還是收起：面板一掛上就先讀，而且比設定早", () => {
  expect(mockReads).toEqual(["更多選項", "設定"]);
});

// 「設定」、頁尾的直達連結、「填入金鑰」都呼叫同一個（按鈕怎麼交出事件與頁面見 PopupFooter.test.js）
describe("從網頁面板打開設定頁", () => {
  const target = { path: "/tranbox", focus: "aiDictApiSlug" };

  test("使用者真的點了才開，並帶上要開的那一頁", () => {
    mockPanelProps.handleOpenSetting({ isTrusted: true }, target);
    expect(mockOpenOptions).toHaveBeenCalledTimes(1);
    expect(mockOpenOptions).toHaveBeenCalledWith(target);

    mockPanelProps.handleOpenSetting({ isTrusted: true });
    expect(mockOpenOptions).toHaveBeenLastCalledWith(undefined);
  });

  test("🔒 網頁偽造的點擊不會開分頁", () => {
    const forged = new MouseEvent("click");
    mockPanelProps.handleOpenSetting(forged, target);
    mockPanelProps.handleOpenSetting(
      { isTrusted: false, nativeEvent: { isTrusted: true } },
      target
    );
    mockPanelProps.handleOpenSetting(undefined, target);

    expect(mockOpenOptions).not.toHaveBeenCalled();
  });
});

describe("content popup panel Esc", () => {
  const pressEscape = ({ trusted = true, ...init } = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    if (trusted) event.mockTrusted = true;
    act(() => {
      document.body.dispatchEvent(event);
    });
    return event;
  };

  test("a real Esc hides the panel and still reaches the page", () => {
    expect(panel()).not.toBeNull();

    const event = pressEscape();

    expect(panel()).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  test.each([
    ["a page-forged Esc", { trusted: false }],
    ["an Esc that ends an IME composition", { isComposing: true }],
    // Safari 先送 compositionend 再送 keydown，結束選字的 Esc 只看得出 keyCode 229
    [
      "a Safari Esc that ends an IME composition",
      { isComposing: false, keyCode: 229 },
    ],
  ])("%s keeps the panel open", (_, init) => {
    pressEscape(init);

    expect(panel()).not.toBeNull();
  });

  test("the panel opens again after Esc closed it", () => {
    pressEscape();
    expect(panel()).toBeNull();

    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    expect(panel()).not.toBeNull();
  });
});

// Kobo 的書頁在章節 iframe 裡，由章節通知頂層（見 libs/readerPagePress.js）
describe("content popup panel and the reader page", () => {
  const pressReaderPage = () =>
    act(() => {
      window.dispatchEvent(new Event(READER_PAGE_PRESS_EVENT));
    });

  test("pressing the book page hides the panel", () => {
    pressReaderPage();
    expect(panel()).toBeNull();
  });

  test("a press while the panel is closed does not keep it from opening", () => {
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    pressReaderPage();
    expect(panel()).toBeNull();

    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    expect(panel()).not.toBeNull();
  });
});

describe("content popup panel and clicks on the page", () => {
  let host;
  beforeEach(() => {
    host = document.createElement("div");
    host.id = APP_CONSTS.popupID;
    document.body.appendChild(host);
  });
  afterEach(() => host.remove());

  const fire = (el, type, detail = 1) =>
    act(() => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));
    });

  test("a click on the page hides the panel", () => {
    fire(document.body, "pointerdown");
    fire(document.body, "click");
    expect(panel()).toBeNull();
  });

  // 按下開關又不想按了，拖到面板外面才放開：瀏覽器把這次點擊算在網頁上
  test("a press that began in the panel and was released on the page keeps it open", () => {
    fire(host, "pointerdown");
    fire(document.body, "click");
    expect(panel()).not.toBeNull();

    fire(document.body, "pointerdown");
    fire(document.body, "click");
    expect(panel()).toBeNull();
  });

  test("activating a link on the page with the keyboard still hides it", () => {
    fire(host, "pointerdown"); // 先前在面板裡按過開關
    fire(document.body, "click", 0);
    expect(panel()).toBeNull();
  });
});

describe("content popup panel as a dialog", () => {
  const dialog = () => container.querySelector('[role="dialog"]');

  test("the open panel is a named dialog that leaves the page usable", () => {
    expect(dialog()).not.toBeNull();
    expect(panel().contains(dialog())).toBe(true);
    // 沒有設定介面語言時落到繁體中文
    expect(dialog().getAttribute("aria-label")).toBe("Cocogo 面板");
    // 不是強制回應對話框：不加 aria-modal，網頁照樣能操作
    expect(dialog().hasAttribute("aria-modal")).toBe(false);
  });

  test("the panel name follows the UI language", () => {
    translator.setting = { uiLang: "en" };
    // 面板重新打開時才會讀取最新的設定
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));

    expect(dialog().getAttribute("aria-label")).toBe("Cocogo panel");
  });

  test("a closed panel leaves no dialog behind", () => {
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));

    expect(dialog()).toBeNull();
  });
});

// 座標怎麼算見 panelPosition.test.js；這裡看面板真的照著放，而且關掉再開還在使用者拖到的地方
describe("content popup panel position", () => {
  const dialog = () => container.querySelector('[role="dialog"]');
  const at = () => [dialog().style.left, dialog().style.top];
  const toggle = () =>
    act(() => publishInnerAction({ action: MSG_POPUP_TOGGLE }));

  const addFab = (rect) => {
    const host = document.createElement("div");
    host.id = APP_CONSTS.fabID;
    const button = document.createElement("button");
    button.getBoundingClientRect = () => rect;
    host.attachShadow({ mode: "open" }).appendChild(button);
    document.body.appendChild(host);
    return host;
  };

  // jsdom 沒有 setPointerCapture，也沒有 PointerEvent（用 MouseEvent 代替）
  const drag = (from, to) => {
    const header = dialog().querySelector('[style*="cursor: move"]');
    header.setPointerCapture = () => {};
    [
      ["pointerdown", from],
      ["pointermove", to],
      ["pointerup", to],
    ].forEach(([type, [clientX, clientY]]) => {
      const event = new MouseEvent(type, { bubbles: true, clientX, clientY });
      event.mockTrusted = true;
      act(() => {
        header.dispatchEvent(event);
      });
    });
  };

  test("opens beside the floating button instead of the top-left corner", () => {
    const fab = addFab({ left: 0, top: 300, width: 44, height: 44 });
    toggle();
    toggle();

    expect(at()).toEqual(["52px", "300px"]);
    fab.remove();
  });

  test("stays where the user dragged it after closing and opening again", () => {
    const fab = addFab({ left: 0, top: 300, width: 44, height: 44 });
    toggle();
    toggle();
    drag([60, 310], [360, 210]);
    expect(at()).toEqual(["352px", "200px"]);

    toggle();
    expect(dialog()).toBeNull();
    toggle();
    expect(at()).toEqual(["352px", "200px"]);
    fab.remove();
  });
});
