/**
 * 字幕的句子快速鍵：上一句、重聽這一句、下一句。
 *
 * 🔒 網頁能 dispatchEvent 造出 keydown，所以只認 isTrusted 的按鍵。
 * jsdom 無法把事件設成 isTrusted，這裡替換 isTrustedEvent：帶 mockTrusted 標記的事件視為真實按鍵。
 */
jest.mock("../libs/trustedEvent.js", () => {
  const actual = jest.requireActual("../libs/trustedEvent.js");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const {
  LINE_SHORTCUT_NEXT,
  LINE_SHORTCUT_PREV,
  LINE_SHORTCUT_REPLAY,
  RESTART_LINE_AFTER_MS,
  findLineSeekTarget,
  isTypingTarget,
  listenLineShortcuts,
  readLineShortcuts,
} = require("./subtitleShortcuts");

// 三句字幕，中間有空檔：1–3 秒、5–8 秒、8–10 秒
const subtitles = [
  { start: 1000, end: 3000, text: "one" },
  { start: 5000, end: 8000, text: "two" },
  { start: 8000, end: 10000, text: "three" },
];

describe("findLineSeekTarget", () => {
  test.each([
    // [情境, 目前時間, 動作, 目標]
    ["重聽：在句子中間回到這一句開頭", 6500, LINE_SHORTCUT_REPLAY, 5000],
    [
      "重聽：兩句之間的空檔重聽剛播完的那一句",
      4000,
      LINE_SHORTCUT_REPLAY,
      1000,
    ],
    ["重聽：最後一句播完之後重聽最後一句", 12000, LINE_SHORTCUT_REPLAY, 8000],
    ["下一句：在句子中間跳到下一句", 6500, LINE_SHORTCUT_NEXT, 8000],
    ["下一句：空檔裡跳到接下來那一句", 4000, LINE_SHORTCUT_NEXT, 5000],
    ["下一句：第一句還沒開始就跳到第一句", 500, LINE_SHORTCUT_NEXT, 1000],
    [
      "上一句：這一句播超過 1.5 秒就回到它的開頭",
      6600,
      LINE_SHORTCUT_PREV,
      5000,
    ],
    [
      "上一句：剛開始就跳到前一句",
      5000 + RESTART_LINE_AFTER_MS,
      LINE_SHORTCUT_PREV,
      1000,
    ],
    ["上一句：相連的下一句剛開始也跳到前一句", 8200, LINE_SHORTCUT_PREV, 5000],
    ["上一句：空檔裡回到剛播完的那一句開頭", 4000, LINE_SHORTCUT_PREV, 1000],
    ["上一句：第一句剛開始時回到第一句開頭", 1500, LINE_SHORTCUT_PREV, 1000],
  ])("%s", (_, time, action, expected) => {
    expect(findLineSeekTarget(subtitles, time, action)).toBe(expected);
  });

  test.each([
    ["最後一句按下一句", 9000, LINE_SHORTCUT_NEXT],
    ["第一句還沒開始按重聽", 500, LINE_SHORTCUT_REPLAY],
    ["第一句還沒開始按上一句", 500, LINE_SHORTCUT_PREV],
  ])("沒有可以跳的句子：%s", (_, time, action) => {
    expect(findLineSeekTarget(subtitles, time, action)).toBeNull();
  });

  // 剛跳到某一句的開頭時，時間換算成毫秒可能差一點點；不能因此一直跳回同一句
  test("剛跳到一句的開頭（時間差一點點）再按下一句，會前進到再下一句", () => {
    const justBefore = 5000 - 0.000001;
    expect(findLineSeekTarget(subtitles, justBefore, LINE_SHORTCUT_NEXT)).toBe(
      8000
    );
    expect(
      findLineSeekTarget(subtitles, justBefore, LINE_SHORTCUT_REPLAY)
    ).toBe(5000);
  });

  test("連按下一句，一句一句往後走", () => {
    let time = 0;
    const visited = [];
    for (let i = 0; i < 5; i += 1) {
      const target = findLineSeekTarget(subtitles, time, LINE_SHORTCUT_NEXT);
      if (target === null) break;
      visited.push(target);
      time = target;
    }
    expect(visited).toEqual([1000, 5000, 8000]);
  });

  test("連按上一句，一句一句往前走", () => {
    // 最後一句已經播了 1.6 秒：先回到它的開頭，之後每按一次往前一句，到第一句就停住
    let time = 9600;
    const visited = [];
    for (let i = 0; i < 4; i += 1) {
      const target = findLineSeekTarget(subtitles, time, LINE_SHORTCUT_PREV);
      visited.push(target);
      time = target;
    }
    expect(visited).toEqual([8000, 5000, 1000, 1000]);
  });

  test.each([
    ["沒有字幕", [], 1000],
    ["字幕不是陣列", null, 1000],
    ["時間不是數字", subtitles, NaN],
  ])("%s時不跳", (_, list, time) => {
    expect(findLineSeekTarget(list, time, LINE_SHORTCUT_NEXT)).toBeNull();
  });

  test("不認得的動作不跳", () => {
    expect(findLineSeekTarget(subtitles, 6000, "other")).toBeNull();
  });
});

describe("readLineShortcuts", () => {
  test("舊的設定沒有這三個欄位：都當成沒設定", () => {
    expect(readLineShortcuts({ enabled: true })).toEqual({
      prev: [],
      replay: [],
      next: [],
    });
    expect(readLineShortcuts(undefined)).toEqual({
      prev: [],
      replay: [],
      next: [],
    });
  });

  test("讀出設定的按鍵", () => {
    expect(
      readLineShortcuts({
        prevLineShortcut: ["KeyA"],
        replayLineShortcut: ["ShiftLeft", "KeyS"],
        nextLineShortcut: [],
      })
    ).toEqual({ prev: ["KeyA"], replay: ["ShiftLeft", "KeyS"], next: [] });
  });

  test.each([
    ["字串", "KeyA"],
    ["物件", { code: "KeyA" }],
    ["含非字串", ["KeyA", 1]],
    ["含空字串", [""]],
  ])("格式不對的設定（%s）當成沒設定", (_, value) => {
    expect(readLineShortcuts({ prevLineShortcut: value }).prev).toEqual([]);
  });
});

describe("isTypingTarget", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  // 在節點上派送 keydown，交給 window 上 capture 階段的監聽判斷（跟真正使用時一樣）
  const judgeKeyOn = (node) => {
    let result;
    const listener = (event) => {
      result = isTypingTarget(event);
    };
    window.addEventListener("keydown", listener, true);
    node.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyA",
        bubbles: true,
        composed: true,
      })
    );
    window.removeEventListener("keydown", listener, true);
    return result;
  };

  test.each([
    ["文字輸入框", "<input type='text'>", "input"],
    ["搜尋框", "<input type='search'>", "input"],
    ["數字欄位", "<input type='number'>", "input"],
    ["多行輸入框", "<textarea></textarea>", "textarea"],
    ["下拉選單", "<select><option>a</option></select>", "select"],
    [
      "可編輯區塊（留言框）",
      "<div contenteditable='true'><p>hi</p></div>",
      "p",
    ],
    [
      "純文字的可編輯區塊",
      "<div contenteditable='plaintext-only'></div>",
      "div",
    ],
  ])("%s 裡是在打字", (_, html, selector) => {
    document.body.innerHTML = html;
    expect(judgeKeyOn(document.body.querySelector(selector))).toBe(true);
  });

  test.each([
    ["網頁本身", "<div id='t'></div>"],
    ["播放器上的按鈕", "<button id='t'>play</button>"],
    [
      "關掉編輯的區塊",
      "<div contenteditable='false'><span id='t'></span></div>",
    ],
  ])("%s 不算在打字", (_, html) => {
    document.body.innerHTML = html;
    expect(judgeKeyOn(document.getElementById("t"))).toBe(false);
  });

  // Cocogo 的劃詞翻譯框在 shadow root 裡：window 收到的 target 只是外框
  test("shadow root 裡的輸入框也算在打字", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const textarea = document.createElement("textarea");
    host.attachShadow({ mode: "open" }).appendChild(textarea);

    expect(judgeKeyOn(textarea)).toBe(true);
  });

  test("焦點在 shadow root 裡的輸入框時也算在打字", () => {
    const host = document.createElement("div");
    host.tabIndex = 0;
    document.body.appendChild(host);
    const input = document.createElement("input");
    host.attachShadow({ mode: "open" }).appendChild(input);
    input.focus();

    expect(isTypingTarget({ composedPath: () => [host], target: host })).toBe(
      true
    );
  });
});

describe("listenLineShortcuts", () => {
  let stop;
  let pageListener;

  const keyEvent = (type, code, { trusted = true, ...init } = {}) => {
    const event = new KeyboardEvent(type, {
      code,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...init,
    });
    if (trusted) event.mockTrusted = true;
    return event;
  };

  // 按下再放開；回傳 keydown 事件，看它有沒有被攔下
  const press = (code, { on = document.body, ...init } = {}) => {
    const down = keyEvent("keydown", code, init);
    on.dispatchEvent(down);
    on.dispatchEvent(keyEvent("keyup", code, init));
    return down;
  };

  beforeEach(() => {
    // 代表 YouTube 自己的按鍵處理（掛在 document 上）
    pageListener = jest.fn();
    document.addEventListener("keydown", pageListener);
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    document.removeEventListener("keydown", pageListener);
    document.body.innerHTML = "";
    jest.restoreAllMocks();
  });

  test("三個都沒設定時不加任何按鍵監聽", () => {
    const addSpy = jest.spyOn(window, "addEventListener");
    const onAction = jest.fn();

    stop = listenLineShortcuts({ prev: [], replay: [], next: [] }, onAction);
    press("KeyA");

    expect(addSpy).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
    expect(pageListener).toHaveBeenCalledTimes(1);
  });

  test("按下設定的鍵：執行對應的動作，並攔下按鍵不給 YouTube", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts(
      { prev: ["KeyA"], replay: ["KeyS"], next: ["KeyD"] },
      onAction
    );

    const events = ["KeyA", "KeyS", "KeyD"].map((code) => press(code));

    expect(onAction.mock.calls).toEqual([["prev"], ["replay"], ["next"]]);
    expect(events.map((event) => event.defaultPrevented)).toEqual([
      true,
      true,
      true,
    ]);
    expect(pageListener).not.toHaveBeenCalled();
  });

  test("其他按鍵照常交給 YouTube", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["KeyD"] }, onAction);

    const event = press("KeyK");

    expect(onAction).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(pageListener).toHaveBeenCalledTimes(1);
  });

  test("網頁偽造的按鍵不算", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["KeyD"] }, onAction);

    const event = press("KeyD", { trusted: false });

    expect(onAction).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(pageListener).toHaveBeenCalledTimes(1);
  });

  test("在輸入框裡打字不算，字照常打得進去", () => {
    document.body.innerHTML = "<input id='search'>";
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["KeyD"] }, onAction);

    const event = press("KeyD", { on: document.getElementById("search") });

    expect(onAction).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(pageListener).toHaveBeenCalledTimes(1);
  });

  test("在 shadow root 裡的輸入框（劃詞翻譯框）打字也不算", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const textarea = document.createElement("textarea");
    host.attachShadow({ mode: "open" }).appendChild(textarea);
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["KeyD"] }, onAction);

    const event = press("KeyD", { on: textarea });

    expect(onAction).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  test("輸入法組字中不算", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["KeyD"] }, onAction);

    press("KeyD", { isComposing: true });

    expect(onAction).not.toHaveBeenCalled();
  });

  test.each([
    ["Ctrl", { ctrlKey: true }],
    ["Shift", { shiftKey: true }],
    ["Alt", { altKey: true }],
    ["Cmd", { metaKey: true }],
  ])(
    "設成單一字母時，按著 %s 不算（Ctrl+A 是全選、Shift+A 是打大寫）",
    (_, flags) => {
      const onAction = jest.fn(() => true);
      stop = listenLineShortcuts({ prev: ["KeyA"] }, onAction);

      const event = press("KeyA", flags);

      expect(onAction).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    }
  );

  test("按著別的鍵再按設定的鍵不算", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ prev: ["KeyA"] }, onAction);

    document.body.dispatchEvent(keyEvent("keydown", "KeyQ"));
    const event = keyEvent("keydown", "KeyA");
    document.body.dispatchEvent(event);

    expect(onAction).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  test("設成組合鍵時，按下完整的組合才算", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["ShiftLeft", "KeyN"] }, onAction);

    press("KeyN");
    expect(onAction).not.toHaveBeenCalled();

    document.body.dispatchEvent(
      keyEvent("keydown", "ShiftLeft", { shiftKey: true })
    );
    const event = keyEvent("keydown", "KeyN", { shiftKey: true });
    document.body.dispatchEvent(event);

    expect(onAction).toHaveBeenCalledWith("next");
    expect(event.defaultPrevented).toBe(true);
  });

  test("設成組合鍵時，左右兩邊的修飾鍵都可以", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["ShiftLeft", "KeyN"] }, onAction);

    document.body.dispatchEvent(
      keyEvent("keydown", "ShiftRight", { shiftKey: true })
    );
    document.body.dispatchEvent(
      keyEvent("keydown", "KeyN", { shiftKey: true })
    );

    expect(onAction).toHaveBeenCalledWith("next");
  });

  test("設成組合鍵時，多按了別的修飾鍵不算", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["ShiftLeft", "KeyN"] }, onAction);

    const event = keyEvent("keydown", "KeyN", {
      shiftKey: true,
      ctrlKey: true,
    });
    document.body.dispatchEvent(event);

    expect(onAction).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  // Mac 上按著 Command 時放開的字母鍵收不到 keyup：Cmd+C 之後 C 不能一直算成按著
  test("Mac 上按過 Cmd+C（C 收不到放開）之後，快速鍵照樣能用", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["KeyD"], replay: ["KeyC"] }, onAction);

    document.body.dispatchEvent(
      keyEvent("keydown", "MetaLeft", { metaKey: true })
    );
    document.body.dispatchEvent(keyEvent("keydown", "KeyC", { metaKey: true }));
    // 沒有 KeyC 的 keyup，只有 Command 的
    document.body.dispatchEvent(keyEvent("keyup", "MetaLeft"));

    const next = press("KeyD");
    const replay = press("KeyC");

    expect(onAction.mock.calls).toEqual([["next"], ["replay"]]);
    expect(next.defaultPrevented).toBe(true);
    expect(replay.defaultPrevented).toBe(true);
  });

  test("按著 Command 時按設定的鍵不算", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["KeyD"] }, onAction);

    document.body.dispatchEvent(
      keyEvent("keydown", "MetaLeft", { metaKey: true })
    );
    const event = keyEvent("keydown", "KeyD", { metaKey: true });
    document.body.dispatchEvent(event);

    expect(onAction).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  test("字幕不處理（例如廣告播放中）時，按鍵照常交給 YouTube", () => {
    const onAction = jest.fn(() => false);
    stop = listenLineShortcuts({ next: ["KeyD"] }, onAction);

    const event = press("KeyD");

    expect(onAction).toHaveBeenCalledWith("next");
    expect(event.defaultPrevented).toBe(false);
    expect(pageListener).toHaveBeenCalledTimes(1);
  });

  // 例如把 ← 設成上一句：按住不放時瀏覽器一直送重複的 keydown，不能讓 YouTube 接著每次倒退 5 秒
  test("按住不放時重複送來的按鍵也攔下，而且只跳一次", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ prev: ["ArrowLeft"] }, onAction);

    document.body.dispatchEvent(keyEvent("keydown", "ArrowLeft"));
    const repeats = [1, 2, 3].map(() => {
      const event = keyEvent("keydown", "ArrowLeft", { repeat: true });
      document.body.dispatchEvent(event);
      return event;
    });
    document.body.dispatchEvent(keyEvent("keyup", "ArrowLeft"));

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(repeats.every((event) => event.defaultPrevented)).toBe(true);
    expect(pageListener).not.toHaveBeenCalled();
  });

  test("沒處理的鍵按住不放，重複的按鍵照常交給 YouTube", () => {
    const onAction = jest.fn(() => false);
    stop = listenLineShortcuts({ prev: ["ArrowLeft"] }, onAction);

    document.body.dispatchEvent(keyEvent("keydown", "ArrowLeft"));
    const repeat = keyEvent("keydown", "ArrowLeft", { repeat: true });
    document.body.dispatchEvent(repeat);

    expect(repeat.defaultPrevented).toBe(false);
    expect(pageListener).toHaveBeenCalledTimes(2);
  });

  test("放開之後，之後在輸入框按住同一個鍵不會被攔下", () => {
    document.body.innerHTML = "<textarea id='comment'></textarea>";
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ prev: ["KeyA"] }, onAction);
    press("KeyA");

    const comment = document.getElementById("comment");
    comment.dispatchEvent(keyEvent("keydown", "KeyA"));
    const repeat = keyEvent("keydown", "KeyA", { repeat: true });
    comment.dispatchEvent(repeat);

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(repeat.defaultPrevented).toBe(false);
  });

  test("切到別的視窗（收不到放開）之後，重複的按鍵不再被攔下", () => {
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ prev: ["KeyA"] }, onAction);
    document.body.dispatchEvent(keyEvent("keydown", "KeyA"));

    window.dispatchEvent(new Event("blur"));
    const repeat = keyEvent("keydown", "KeyA", { repeat: true });
    document.body.dispatchEvent(repeat);

    expect(repeat.defaultPrevented).toBe(false);
  });

  test("停止監聽後按鍵不再處理", () => {
    const removeSpy = jest.spyOn(window, "removeEventListener");
    const onAction = jest.fn(() => true);
    stop = listenLineShortcuts({ next: ["KeyD"] }, onAction);

    stop();
    stop = undefined;
    const event = press("KeyD");

    expect(onAction).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(removeSpy.mock.calls.map(([type]) => type).sort()).toEqual([
      "blur",
      "keydown",
      "keyup",
    ]);
  });
});
