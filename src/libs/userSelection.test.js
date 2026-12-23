/**
 * 🔒 分辨網頁上的選取是不是使用者自己選的、看不看得到（見 userSelection.js）。
 * 範圍的記錄與比對用 jsdom 真的 Range；jsdom 沒有版面，位置用假的範圍代替。
 */
import {
  captureSelection,
  isCapturedSelection,
  isSelectionKey,
  isSelectionOnScreen,
} from "./userSelection";
import { INJECTED_WRAPPER_CLASS } from "./selectionText";

describe("isSelectionKey", () => {
  test.each([
    ["Shift + →", { key: "ArrowRight", shiftKey: true }],
    ["Shift + ↑", { key: "ArrowUp", shiftKey: true }],
    ["Shift + Home", { key: "Home", shiftKey: true }],
    ["Shift + PageDown", { key: "PageDown", shiftKey: true }],
    [
      "⌥ + Shift + →（Mac 選一個字）",
      { key: "ArrowRight", shiftKey: true, altKey: true },
    ],
    [
      "⌘ + Shift + →（Mac 選到行尾）",
      { key: "ArrowRight", shiftKey: true, metaKey: true },
    ],
    ["Ctrl + A", { key: "a", ctrlKey: true }],
    ["⌘ + A", { key: "a", metaKey: true }],
    ["Ctrl + A（Caps Lock 開著）", { key: "A", ctrlKey: true }],
  ])("%s 是選字", (_name, init) => {
    expect(isSelectionKey(init)).toBe(true);
  });

  test.each([
    ["→（捲動或翻頁）", { key: "ArrowRight" }],
    ["PageDown", { key: "PageDown" }],
    ["空白鍵", { key: " " }],
    ["Shift + 空白鍵（往上捲）", { key: " ", shiftKey: true }],
    ["單按 Shift", { key: "Shift", shiftKey: true }],
    ["單按 a", { key: "a" }],
    ["Ctrl + Shift + A", { key: "A", ctrlKey: true, shiftKey: true }],
    ["Ctrl + Alt + A", { key: "a", ctrlKey: true, altKey: true }],
    ["輸入法選字中", { key: "ArrowRight", shiftKey: true, isComposing: true }],
    ["沒有事件", undefined],
  ])("%s 不是選字", (_name, init) => {
    expect(isSelectionKey(init)).toBe(false);
  });
});

describe("captureSelection / isCapturedSelection", () => {
  let paragraph;

  beforeEach(() => {
    document.body.innerHTML = "";
    paragraph = document.createElement("p");
    paragraph.textContent = "The library is open. The library is big.";
    document.body.appendChild(paragraph);
    window.getSelection().removeAllRanges();
  });

  const select = (start, end, node = paragraph.firstChild) => {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return selection;
  };

  test("沒有選到字時不記", () => {
    expect(captureSelection(window.getSelection())).toBeNull();
    expect(captureSelection(null)).toBeNull();
    expect(captureSelection(select(3, 3))).toBeNull();
  });

  test("還是記下的那一段：算", () => {
    const captured = captureSelection(select(4, 11), { x: 10, y: 20 });

    expect(captured.text).toBe("library");
    expect(captured.pointerPosition).toEqual({ x: 10, y: 20 });
    expect(isCapturedSelection(window.getSelection(), captured)).toBe(true);
  });

  test("沒有記錄、或現在沒有選取：不算", () => {
    select(4, 11);
    expect(isCapturedSelection(window.getSelection(), null)).toBe(false);

    const captured = captureSelection(window.getSelection());
    window.getSelection().removeAllRanges();
    expect(isCapturedSelection(window.getSelection(), captured)).toBe(false);
  });

  test("換成另一段一模一樣的字（位置不同）：不算", () => {
    const captured = captureSelection(select(4, 11));
    select(25, 32);

    expect(String(window.getSelection())).toBe("library");
    expect(isCapturedSelection(window.getSelection(), captured)).toBe(false);
  });

  test("範圍沒動、裡面的字被網頁換掉：不算", () => {
    const captured = captureSelection(select(0, 20));
    paragraph.firstChild.replaceData(4, 7, "archive");

    expect(isCapturedSelection(window.getSelection(), captured)).toBe(false);
  });

  // 雙語對照會在段落裡插入譯文；選取範圍不受影響時照樣算
  test("選取範圍外的 DOM 變動不影響", () => {
    const captured = captureSelection(select(4, 11));
    const translation = document.createElement("cocogo-t");
    translation.textContent = "譯：圖書館開著。";
    paragraph.appendChild(translation);
    document.body.insertBefore(document.createElement("div"), paragraph);

    expect(isCapturedSelection(window.getSelection(), captured)).toBe(true);
  });

  // 選取跨到下一段時，第一段的譯文可能選完才插進來，剛好夾在選取範圍裡
  describe("選完之後範圍裡多了東西", () => {
    const selectAcross = () => {
      const second = document.createElement("p");
      second.textContent = "It closes at nine.";
      document.body.appendChild(second);
      const selection = select(4, 20);
      selection.extend(second.firstChild, 9);
      return selection;
    };

    const insert = (className) => {
      const added = document.createElement("cocogo-t");
      added.className = className;
      added.textContent = "譯：圖書館開著。";
      paragraph.appendChild(added);
    };

    test("是 Cocogo 的譯文：算，送出的字和選的時候一樣", () => {
      const selection = selectAcross();
      const captured = captureSelection(selection);
      insert(INJECTED_WRAPPER_CLASS);

      expect(String(selection)).toContain("譯：圖書館");
      expect(isCapturedSelection(selection, captured)).toBe(true);
    });

    // Chrome 給的選取文字是畫面上的樣子（大寫），濾掉譯文時從網頁裡讀到的是原本的寫法；jsdom 不會轉，這裡補上
    test("是 Cocogo 的譯文，原文用 text-transform 顯示成大寫：一樣算", () => {
      const selection = selectAcross();
      const captured = captureSelection({
        rangeCount: 1,
        getRangeAt: () => selection.getRangeAt(0),
        toString: () => String(selection).toUpperCase(),
      });
      insert(INJECTED_WRAPPER_CLASS);

      expect(captured.ownText).toContain("LIBRARY IS OPEN");
      expect(isCapturedSelection(selection, captured)).toBe(true);
    });

    test("是網頁自己的字：不算", () => {
      const selection = selectAcross();
      const captured = captureSelection(selection);
      insert("page-note");

      expect(isCapturedSelection(selection, captured)).toBe(false);
    });

    // 換掉的是整段都在範圍中間的字：範圍的起訖沒有動，只能從文字看出來
    test("插進譯文的同時原文也被換掉：不算", () => {
      const middle = document.createElement("p");
      middle.textContent = "Members only.";
      document.body.appendChild(middle);
      const selection = selectAcross();
      const captured = captureSelection(selection);
      insert(INJECTED_WRAPPER_CLASS);
      expect(isCapturedSelection(selection, captured)).toBe(true);

      middle.textContent = "Open to all.";
      expect(isCapturedSelection(selection, captured)).toBe(false);
    });
  });
});

describe("isSelectionOnScreen", () => {
  const rectOf = (left, top, width = 40, height = 16) => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  });

  // jsdom 沒有版面：用假的選取與範圍給位置
  const selectionWith = (
    rects,
    { collapsed = false, node, text = "library" } = {}
  ) => {
    const range = {
      collapsed,
      commonAncestorContainer: node || document.body,
      getClientRects: () => rects,
    };
    return { rangeCount: 1, getRangeAt: () => range, toString: () => text };
  };

  const win = { innerWidth: 1000, innerHeight: 800, scrollX: 0, scrollY: 500 };

  test("在畫面裡：算", () => {
    expect(
      isSelectionOnScreen(selectionWith([rectOf(10, 10)]), null, win)
    ).toBe(true);
  });

  test("只有一部分在畫面裡（跨到畫面外的長選取）：算", () => {
    const rects = [rectOf(10, -200), rectOf(10, 790)];
    expect(isSelectionOnScreen(selectionWith(rects), null, win)).toBe(true);
  });

  test.each([
    ["在畫面下方", rectOf(10, 820)],
    ["在畫面上方", rectOf(10, -40)],
    ["在畫面右邊", rectOf(1200, 10)],
    ["沒有大小", rectOf(10, 10, 0, 0)],
  ])("%s：不算", (_name, rect) => {
    expect(isSelectionOnScreen(selectionWith([rect]), null, win)).toBe(false);
  });

  test("沒有選取：不算", () => {
    expect(isSelectionOnScreen(null, null, win)).toBe(false);
    expect(isSelectionOnScreen({ rangeCount: 0 }, null, win)).toBe(false);
  });

  test("透明或 visibility: hidden 的元素：不算", () => {
    const element = document.createElement("span");
    element.checkVisibility = jest.fn(() => false);

    expect(
      isSelectionOnScreen(
        selectionWith([rectOf(10, 10)], { node: element }),
        null,
        win
      )
    ).toBe(false);
    expect(element.checkVisibility).toHaveBeenCalledWith({
      opacityProperty: true,
      visibilityProperty: true,
    });
  });

  test("文字節點看它所在的元素", () => {
    const element = document.createElement("span");
    element.textContent = "library";
    element.checkVisibility = jest.fn(() => true);

    expect(
      isSelectionOnScreen(
        selectionWith([rectOf(10, 10)], { node: element.firstChild }),
        null,
        win
      )
    ).toBe(true);
    expect(element.checkVisibility).toHaveBeenCalled();
  });

  // display: contents 的元素自己沒有方框，checkVisibility 一律回 false（例如網頁框架的包裝、表格改成的格線）
  describe("選取跨過 display: contents 容器裡的好幾段", () => {
    const wrapIn = (parentShown, style = "") => {
      const parent = document.createElement("div");
      parent.checkVisibility = () => parentShown;
      const wrapper = document.createElement("div");
      wrapper.style.cssText = `display: contents; ${style}`;
      wrapper.checkVisibility = () => false;
      parent.appendChild(wrapper);
      document.body.appendChild(parent);
      return wrapper;
    };

    test.each([
      ["外層看得到：算", wrapIn(true), true],
      ["外層是透明的：不算", wrapIn(false), false],
      [
        "容器自己設成 visibility: hidden：不算",
        wrapIn(true, "visibility: hidden"),
        false,
      ],
    ])("%s", (_name, node, expected) => {
      const selection = selectionWith([rectOf(10, 10)], { node });
      expect(isSelectionOnScreen(selection, null, win)).toBe(expected);
    });
  });

  // 輸入欄位裡的選取也量不到位置；用鍵盤選的沒有放開滑鼠的地方，看有焦點的那個欄位
  describe("用鍵盤在網頁的輸入欄位裡選的", () => {
    const fieldAt = (rect, { tag = "textarea", shown = true } = {}) => {
      const element = document.createElement(tag);
      element.value = "The library is open.";
      element.getBoundingClientRect = () => rect;
      element.checkVisibility = () => shown;
      return element;
    };
    const component = (activeElement) => ({
      nodeName: "SEARCH-BOX",
      shadowRoot: { activeElement },
    });

    test.each([
      ["欄位在畫面上：算", fieldAt(rectOf(10, 10)), true],
      ["單行的輸入框也一樣", fieldAt(rectOf(10, 10), { tag: "input" }), true],
      [
        "欄位在網頁元件（shadow DOM）裡：算",
        component(fieldAt(rectOf(10, 10))),
        true,
      ],
      ["欄位捲出畫面：不算", fieldAt(rectOf(10, -40)), false],
      ["欄位是透明的：不算", fieldAt(rectOf(10, 10), { shown: false }), false],
      ["欄位沒有大小：不算", fieldAt(rectOf(10, 10, 0, 0)), false],
      [
        "焦點不在輸入欄位：不算",
        fieldAt(rectOf(10, 10), { tag: "div" }),
        false,
      ],
    ])("%s", (_name, activeElement, expected) => {
      expect(
        isSelectionOnScreen(selectionWith([], { collapsed: true }), null, {
          ...win,
          document: { activeElement },
        })
      ).toBe(expected);
    });

    // 🔒 網頁可以攔下使用者按的全選，改選 shadow DOM 裡藏起來的字：焦點還在看得到的欄位，範圍一樣量不到位置
    test.each([
      ["選的字不在那個欄位裡：不算", "hidden words", false],
      ["整個欄位都選起來：算", "The library is open.", true],
      ["欄位用 text-transform 顯示成大寫：算", "LIBRARY IS", true],
    ])("%s", (_name, text, expected) => {
      const activeElement = fieldAt(rectOf(10, 10));
      expect(
        isSelectionOnScreen(
          selectionWith([], { collapsed: true, text }),
          null,
          { ...win, document: { activeElement } }
        )
      ).toBe(expected);
    });
  });

  // Chrome 在網頁的 shadow DOM 裡選字時範圍收合在宿主外面、量不到位置（pointer 是頁面座標）
  describe("範圍收合、量不到位置（網頁元件裡的選取）", () => {
    test("放開滑鼠的地方還在畫面上：算", () => {
      expect(
        isSelectionOnScreen(
          selectionWith([], { collapsed: true }),
          { x: 100, y: 900 },
          win
        )
      ).toBe(true);
    });

    test("放開滑鼠的地方已經捲出畫面：不算", () => {
      expect(
        isSelectionOnScreen(
          selectionWith([], { collapsed: true }),
          { x: 100, y: 100 },
          win
        )
      ).toBe(false);
    });

    test("沒有滑鼠位置（用鍵盤選的）：不算", () => {
      expect(
        isSelectionOnScreen(selectionWith([], { collapsed: true }), null, win)
      ).toBe(false);
    });

    test("範圍沒有收合卻量不到位置（例如字級 0）：不算", () => {
      expect(
        isSelectionOnScreen(selectionWith([]), { x: 100, y: 900 }, win)
      ).toBe(false);
    });
  });
});
