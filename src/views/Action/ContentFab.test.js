import { act } from "react";
import { createRoot } from "react-dom/client";
import ContentFab from "./ContentFab";
import { MSG_POPUP_TOGGLE, MSG_TRANS_TOGGLE } from "../../config";
import { putFab } from "../../libs/storage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 設定改由測試直接提供，不經過 webextension-polyfill 的儲存
jest.mock("../../hooks/Setting", () => ({
  SettingProvider: ({ children }) => children,
  useSetting: () => ({
    setting: { uiLang: "zh_TW", darkMode: "light" },
    updateSetting: jest.fn(),
  }),
}));

jest.mock("../../libs/storage", () => ({
  putFab: jest.fn(),
}));

function renderFab(fabConfig) {
  const processActions = jest.fn();
  const onMoved = jest.fn();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  // eslint-disable-next-line testing-library/no-unnecessary-act
  act(() => {
    root.render(
      <ContentFab
        fabConfig={fabConfig}
        processActions={processActions}
        onMoved={onMoved}
      />
    );
  });
  const button = container.querySelector("button");
  return {
    button,
    processActions,
    onMoved,
    root,
    container,
    wrapper: container.firstChild,
  };
}

describe("ContentFab 的可讀名稱跟點擊行為一致", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("預設（點擊開面板）時，aria-label 是「開啟 Cocogo 面板」", () => {
    const { button, processActions, root } = renderFab({});
    expect(button.getAttribute("aria-label")).toBe("開啟 Cocogo 面板");

    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(processActions).toHaveBeenCalledWith({ action: MSG_POPUP_TOGGLE });
    act(() => root.unmount());
  });

  test("設成點擊直接翻譯時，aria-label 是「切換整頁翻譯」", () => {
    const { button, processActions, root } = renderFab({ fabClickAction: 1 });
    expect(button.getAttribute("aria-label")).toBe("切換整頁翻譯");

    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(processActions).toHaveBeenCalledWith({ action: MSG_TRANS_TOGGLE });
    act(() => root.unmount());
  });

  test("不再出現寫死的英文 aria-label", () => {
    const { button, root } = renderFab({});
    expect(button.getAttribute("aria-label")).not.toBe("Toggle translation");
    act(() => root.unmount());
  });
});

describe("按懸浮球時手抖一下照樣算點擊，真的拖動才不算", () => {
  const pointer = (el, type, init = {}) =>
    act(() => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
    });

  // 真的滑鼠從按下到放開：按下、（可能）移動、放開，放開後瀏覽器再送一次 click
  const press = (button, moves) => {
    pointer(button, "pointerdown", { clientX: 10, clientY: 10 });
    moves.forEach(([x, y]) =>
      pointer(button, "pointermove", { clientX: 10 + x, clientY: 10 + y })
    );
    pointer(button, "pointerup");
    pointer(button, "click", { detail: 1 });
  };

  beforeAll(() => {
    // jsdom 沒有實作 pointer capture
    HTMLElement.prototype.setPointerCapture = jest.fn();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test.each([
    ["移動 1px", [[1, 0]]],
    [
      "移動 3px 又移回來",
      [
        [3, 0],
        [0, 0],
      ],
    ],
    ["斜著移動 3px、4px（剛好 5px）", [[3, 4]]],
  ])("%s：照樣打開面板", (_, moves) => {
    const { button, processActions, root } = renderFab({});
    press(button, moves);

    expect(processActions).toHaveBeenCalledTimes(1);
    expect(processActions).toHaveBeenCalledWith({ action: MSG_POPUP_TOGGLE });
    act(() => root.unmount());
  });

  test("拖動 20px 是搬位置，不打開面板；拖回起點附近也一樣", () => {
    const { button, processActions, root } = renderFab({});
    press(button, [[20, 0]]);
    press(button, [
      [20, 0],
      [1, 0],
    ]);

    expect(processActions).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("拖動過之後，用鍵盤按（Enter、空白鍵）照樣打開面板", () => {
    const { button, processActions, root } = renderFab({});
    press(button, [[20, 0]]);
    expect(processActions).not.toHaveBeenCalled();

    // 鍵盤造成的 click 前面沒有按下與放開，detail 是 0
    pointer(button, "click", { detail: 0 });
    expect(processActions).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });
});

describe("懸浮球的位置只有使用者拖動之後才會存", () => {
  const setViewport = (width, height) => {
    Object.defineProperty(document.documentElement, "clientWidth", {
      configurable: true,
      value: width,
    });
    Object.defineProperty(document.documentElement, "clientHeight", {
      configurable: true,
      value: height,
    });
  };

  const resizeTo = (width, height) => {
    setViewport(width, height);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
  };

  const pointer = (el, type, init = {}) =>
    act(() => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
    });

  beforeAll(() => {
    HTMLElement.prototype.setPointerCapture = jest.fn();
  });

  beforeEach(() => {
    putFab.mockClear();
    setViewport(1000, 800);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    delete document.documentElement.clientWidth;
    delete document.documentElement.clientHeight;
  });

  test("沒有拖過時貼在左邊、上下置中，載入、點一下、視窗變小都不寫儲存", () => {
    const { button, wrapper, root } = renderFab({});
    expect(wrapper.style.transform).toBe("translate(-22px, 400px)");

    pointer(button, "pointerdown", { clientX: 0, clientY: 0 });
    pointer(button, "pointerup", { clientX: 0, clientY: 0 });
    pointer(button, "click", { detail: 1 });
    resizeTo(500, 300);
    expect(wrapper.style.transform).toBe("translate(-22px, 150px)");

    expect(putFab).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("拖到右邊放開：寫一次，只帶位置（隱藏、點擊行為由合併寫入保留）", () => {
    const { button, onMoved, root } = renderFab({ fabClickAction: 1 });
    // 抓著貼在左邊的球（左上角在 -22, 400）的左上角
    pointer(button, "pointerdown", { clientX: -22, clientY: 400 });
    pointer(button, "pointermove", { clientX: 990, clientY: 300 });
    pointer(button, "pointerup", { clientX: 990, clientY: 300 });

    const position = { x: 978, y: 300, rx: 0.978, ry: 0.375 };
    expect(putFab).toHaveBeenCalledTimes(1);
    expect(putFab).toHaveBeenCalledWith(position);
    // 同一頁重建懸浮球時要用新的位置（見 TranslatorManager 的 onMoved）
    expect(onMoved).toHaveBeenCalledWith(position);
    act(() => root.unmount());
  });

  test("上次在大視窗拖到右邊，用小視窗開網頁：一樣貼在右邊，存下來的位置不變", () => {
    const saved = { x: 978, y: 300, rx: 0.978, ry: 0.375 };
    setViewport(520, 600);
    const { wrapper, root } = renderFab(saved);
    // 520 - 22；0.375 * 600
    expect(wrapper.style.transform).toBe("translate(498px, 225px)");
    resizeTo(1000, 800);
    expect(wrapper.style.transform).toBe("translate(978px, 300px)");

    expect(putFab).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("舊版只存了 px 也照樣用", () => {
    const { wrapper, root } = renderFab({ x: 978, y: 300 });
    expect(wrapper.style.transform).toBe("translate(978px, 300px)");
    expect(putFab).not.toHaveBeenCalled();
    act(() => root.unmount());
  });
});
