/**
 * 按著快捷鍵的時候點了滑鼠或滾了滾輪，不算按快捷鍵：
 * Ctrl+點擊開連結、macOS 的 Ctrl+點擊（就是右鍵）、Ctrl+滾輪縮放之後放開 Ctrl，
 * 以前會觸發滑鼠懸停翻譯（預設快捷鍵就是 Ctrl），把游標下那一段拿去翻，或把已經翻好的譯文收掉。
 *
 * jsdom 無法把事件設成 isTrusted，這裡替換 isTrustedEvent：帶 mockTrusted 標記的事件視為真實操作。
 */
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const {
  shortcutListener,
  shortcutRegister,
  stepShortcutRegister,
} = require("./shortcut");

const mark = (event, trusted) => {
  if (trusted) event.mockTrusted = true;
  return event;
};

const key = (type, code, trusted = true) =>
  window.dispatchEvent(
    mark(new KeyboardEvent(type, { code, bubbles: true }), trusted)
  );
const down = (code, trusted) => key("keydown", code, trusted);
const up = (code, trusted) => key("keyup", code, trusted);
const tap = (...codes) => {
  codes.forEach((code) => down(code));
  [...codes].reverse().forEach((code) => up(code));
};

// 滑鼠、觸控、滾輪、右鍵選單事件都從頁面裡的元素發出，一路冒泡到 window
const pointer = (type, trusted = true) =>
  document.body.dispatchEvent(
    mark(new MouseEvent(type, { bubbles: true }), trusted)
  );

describe("shortcutRegister：按著快捷鍵時動了滑鼠", () => {
  let clear;
  let fn;

  beforeEach(() => {
    fn = jest.fn();
  });

  afterEach(() => {
    clear?.();
    clear = undefined;
  });

  test.each(["mousedown", "pointerdown", "wheel"])(
    "按著 Ctrl 時發生 %s：放開不觸發，下一次單獨按才觸發",
    (type) => {
      clear = shortcutRegister(["ControlLeft"], fn);

      down("ControlLeft");
      pointer(type);
      up("ControlLeft");
      expect(fn).not.toHaveBeenCalled();

      tap("ControlLeft");
      expect(fn).toHaveBeenCalledTimes(1);
    }
  );

  test("沒有按著任何鍵時的點擊與滾輪不影響之後的快捷鍵", () => {
    clear = shortcutRegister(["ControlLeft"], fn);

    pointer("pointerdown");
    pointer("mousedown");
    pointer("wheel");
    tap("ControlLeft");

    expect(fn).toHaveBeenCalledTimes(1);
  });

  // 觸控板捲完頁面放手之後，慣性捲動的滾輪事件還會連著來一陣子
  describe("按鍵之前就在捲動", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    // 每 16ms 一個滾輪事件，連續 count 個
    const glide = (count) => {
      for (let i = 0; i < count; i += 1) {
        jest.advanceTimersByTime(16);
        pointer("wheel");
      }
    };

    test("畫面還在滑的時候按一下 Ctrl：照樣觸發", () => {
      clear = shortcutRegister(["ControlLeft"], fn);

      glide(5);
      jest.advanceTimersByTime(16);
      down("ControlLeft");
      glide(5);
      up("ControlLeft");

      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("那一陣捲動停了之後，按著 Ctrl 再滾（縮放）：不觸發", () => {
      clear = shortcutRegister(["ControlLeft"], fn);

      glide(5);
      down("ControlLeft");
      glide(3);
      jest.advanceTimersByTime(300);
      glide(3);
      up("ControlLeft");
      expect(fn).not.toHaveBeenCalled();

      tap("ControlLeft");
      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("捲動早就停了才按 Ctrl、再滾滾輪：不觸發", () => {
      clear = shortcutRegister(["ControlLeft"], fn);

      glide(5);
      jest.advanceTimersByTime(300);
      down("ControlLeft");
      glide(1);
      up("ControlLeft");

      expect(fn).not.toHaveBeenCalled();
    });

    test("畫面還在滑的時候按著 Ctrl 點滑鼠：不觸發", () => {
      clear = shortcutRegister(["ControlLeft"], fn);

      glide(5);
      down("ControlLeft");
      glide(2);
      pointer("mousedown");
      up("ControlLeft");

      expect(fn).not.toHaveBeenCalled();
    });

    test("網頁偽造的滾輪事件不能假裝成還在捲動", () => {
      clear = shortcutRegister(["ControlLeft"], fn);

      jest.advanceTimersByTime(16);
      pointer("wheel", false);
      jest.advanceTimersByTime(16);
      down("ControlLeft");
      jest.advanceTimersByTime(16);
      pointer("wheel");
      up("ControlLeft");

      expect(fn).not.toHaveBeenCalled();
    });
  });

  test("網頁偽造的滑鼠事件不能讓快捷鍵失靈", () => {
    clear = shortcutRegister(["ControlLeft"], fn);

    down("ControlLeft");
    pointer("mousedown", false);
    pointer("pointerdown", false);
    pointer("wheel", false);
    up("ControlLeft");

    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("組合鍵（Alt+I）按到一半點了滑鼠：這一輪不觸發，下一輪照常", () => {
    clear = shortcutRegister(["AltLeft", "KeyI"], fn);

    down("AltLeft");
    pointer("mousedown");
    down("KeyI");
    up("KeyI");
    up("AltLeft");
    expect(fn).not.toHaveBeenCalled();

    tap("AltLeft", "KeyI");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  // macOS：Ctrl+點擊會打開系統的右鍵選單，放開 Ctrl 的 keyup 被選單收走，網頁收不到
  test("Ctrl+點擊開了右鍵選單、沒有收到 keyup：下一次單獨按 Ctrl 仍然觸發", () => {
    clear = shortcutRegister(["ControlLeft"], fn);

    down("ControlLeft");
    pointer("pointerdown");
    pointer("mousedown");
    pointer("contextmenu");
    expect(fn).not.toHaveBeenCalled();

    tap("ControlLeft");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("開了右鍵選單之後才收到的 keyup 不觸發", () => {
    clear = shortcutRegister(["ControlLeft"], fn);

    down("ControlLeft");
    pointer("mousedown");
    pointer("contextmenu");
    up("ControlLeft");

    expect(fn).not.toHaveBeenCalled();
  });

  test("網頁偽造的 contextmenu 不能清掉真實按住的鍵", () => {
    clear = shortcutRegister(["AltLeft", "KeyI"], fn);

    down("AltLeft");
    pointer("contextmenu", false);
    down("KeyI");
    up("KeyI");
    up("AltLeft");

    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("混進別的按鍵之後視窗失焦：回來後單獨按快捷鍵不會被吃掉一次", () => {
    clear = shortcutRegister(["ControlLeft"], fn);

    down("ControlLeft");
    down("KeyK");
    window.dispatchEvent(new Event("blur"));

    tap("ControlLeft");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("stepShortcutRegister：連按兩下", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("按著時點了滑鼠的那一下不算，要再乾淨地按一下才湊滿兩下", () => {
    const fn = jest.fn();
    const clear = stepShortcutRegister(["AltLeft"], fn, 2, 500);

    tap("AltLeft");
    down("AltLeft");
    pointer("mousedown");
    up("AltLeft");
    expect(fn).not.toHaveBeenCalled();

    tap("AltLeft");
    expect(fn).toHaveBeenCalledTimes(1);
    clear();
  });

  test("兩下之間放開按鍵後才點滑鼠：照樣算兩下", () => {
    const fn = jest.fn();
    const clear = stepShortcutRegister(["AltLeft"], fn, 2, 500);

    tap("AltLeft");
    pointer("mousedown");
    tap("AltLeft");

    expect(fn).toHaveBeenCalledTimes(1);
    clear();
  });
});

describe("shortcutListener", () => {
  test("onPointer 只在按著鍵的時候收到，帶著當時按住的鍵", () => {
    const onPointer = jest.fn();
    const clear = shortcutListener(undefined, undefined, window, { onPointer });

    pointer("mousedown");
    expect(onPointer).not.toHaveBeenCalled();

    down("ShiftLeft");
    pointer("wheel");
    expect(onPointer).toHaveBeenCalledTimes(1);
    expect([...onPointer.mock.calls[0][0]]).toEqual(["ShiftLeft"]);
    up("ShiftLeft");
    clear();
  });

  test("不給 hooks 也能用（設定頁錄製快捷鍵）", () => {
    const onKeyDown = jest.fn();
    const clear = shortcutListener(onKeyDown);

    down("KeyQ");
    expect(() => {
      pointer("mousedown");
      pointer("contextmenu");
      window.dispatchEvent(new Event("blur"));
    }).not.toThrow();
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    clear();
  });

  test("清理函式把加上去的監聽器全部拿掉，滾輪監聽是 passive", () => {
    const target = document.createElement("div");
    const add = jest.spyOn(target, "addEventListener");
    const remove = jest.spyOn(target, "removeEventListener");
    const captureOf = (options) =>
      typeof options === "object" ? options.capture : options;

    const clear = shortcutListener(undefined, undefined, target);
    const added = add.mock.calls.map(([type, listener, options]) => ({
      type,
      listener,
      capture: captureOf(options),
    }));
    expect(added.map((entry) => entry.type).sort()).toEqual(
      [
        "contextmenu",
        "keydown",
        "keyup",
        "mousedown",
        "pointerdown",
        "wheel",
      ].sort()
    );
    expect(added.every((entry) => entry.capture === true)).toBe(true);
    const wheel = add.mock.calls.find(([type]) => type === "wheel");
    expect(wheel[2]).toEqual({ capture: true, passive: true });

    clear();
    const removed = remove.mock.calls.map(([type, listener, options]) => ({
      type,
      listener,
      capture: captureOf(options),
    }));
    expect(removed).toEqual(expect.arrayContaining(added));
    expect(removed).toHaveLength(added.length);
  });
});
