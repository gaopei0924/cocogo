/**
 * 🔒 真實操作判斷與 Shadow DOM 防護罩。
 *
 * jsdom 的 isTrusted 是不可重新定義的自有屬性，dispatchEvent 一律是 false，
 * 所以「真實操作」改用帶 isTrusted 的一般物件直接呼叫監聽器來模擬。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  isTrustedEvent,
  isSelectAutofillEvent,
  ignoreSelectAutofill,
  shieldUntrustedEvents,
  SHIELDED_EVENT_TYPES,
} from "./trustedEvent";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const fakeEvent = (isTrusted, extra = {}) => ({
  isTrusted,
  cancelable: true,
  preventDefault: jest.fn(),
  stopImmediatePropagation: jest.fn(),
  ...extra,
});

describe("isTrustedEvent", () => {
  test("只有 isTrusted === true 的事件算真實操作", () => {
    expect(isTrustedEvent({ isTrusted: true })).toBe(true);
    expect(isTrustedEvent({ isTrusted: false })).toBe(false);
    expect(isTrustedEvent({ isTrusted: "true" })).toBe(false);
    expect(isTrustedEvent({})).toBe(false);
    expect(isTrustedEvent(null)).toBe(false);
    expect(isTrustedEvent(undefined)).toBe(false);
  });

  test("React 合成事件的外層與 nativeEvent 都要是 isTrusted", () => {
    expect(
      isTrustedEvent({ isTrusted: true, nativeEvent: { isTrusted: true } })
    ).toBe(true);
    expect(
      isTrustedEvent({ isTrusted: true, nativeEvent: { isTrusted: false } })
    ).toBe(false);
    // 只有 nativeEvent 說自己是真實操作不算數：外層自己的 isTrusted 才是瀏覽器保證的
    expect(isTrustedEvent({ nativeEvent: { isTrusted: true } })).toBe(false);
    expect(
      isTrustedEvent({ isTrusted: false, nativeEvent: { isTrusted: true } })
    ).toBe(false);
  });

  test("React 合成事件會帶著原生事件的 isTrusted", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    let synthetic = null;
    act(() => {
      root.render(<button onClick={(e) => (synthetic = e)}>x</button>);
    });

    act(() => {
      container
        .querySelector("button")
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(synthetic).not.toBeNull();
    expect(synthetic.nativeEvent).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(synthetic, "isTrusted")).toBe(
      true
    );
    expect(synthetic.isTrusted).toBe(synthetic.nativeEvent.isTrusted);
    act(() => root.unmount());
    container.remove();
  });

  test("🔒 偽造的原生事件掛上 nativeEvent 也不算真實操作", () => {
    // 油猴腳本跑在網頁環境時，網頁跟 Cocogo 共用同一個事件物件，能在上面加屬性
    const forged = new MouseEvent("mouseup", { bubbles: true });
    forged.nativeEvent = { isTrusted: true };

    expect(forged.isTrusted).toBe(false);
    expect(isTrustedEvent(forged)).toBe(false);
  });

  test("網頁 dispatchEvent 造出的事件不是真實操作", () => {
    const seen = [];
    const target = document.createElement("div");
    target.addEventListener("click", (e) => seen.push(isTrustedEvent(e)));

    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    target.click();

    expect(seen).toEqual([false, false]);
  });
});

describe("shieldUntrustedEvents", () => {
  test("在根節點以捕獲階段監聽所有會觸發動作的事件類型", () => {
    const root = { addEventListener: jest.fn(), removeEventListener: jest.fn() };

    shieldUntrustedEvents(root);

    const types = root.addEventListener.mock.calls.map(([type]) => type);
    expect(types).toEqual([...SHIELDED_EVENT_TYPES]);
    root.addEventListener.mock.calls.forEach(([, listener, options]) => {
      expect(typeof listener).toBe("function");
      expect(options).toEqual({ capture: true });
    });
    expect(types).toEqual(
      expect.arrayContaining([
        "click",
        "mouseup",
        "touchend",
        "keydown",
        "change",
        "paste",
        "focusout",
      ])
    );
  });

  test("Cocogo 自己會派送的合成 input 事件不擋（輸入框翻譯的備援寫回）", () => {
    expect(SHIELDED_EVENT_TYPES).not.toContain("input");
  });

  test("偽造事件被攔下：不往下傳，也取消預設動作", () => {
    const root = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
    shieldUntrustedEvents(root);
    const [, listener] = root.addEventListener.mock.calls[0];

    const forged = fakeEvent(false);
    listener(forged);

    expect(forged.stopImmediatePropagation).toHaveBeenCalledTimes(1);
    expect(forged.preventDefault).toHaveBeenCalledTimes(1);
  });

  test("不可取消的偽造事件只停止傳遞", () => {
    const root = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
    shieldUntrustedEvents(root);
    const [, listener] = root.addEventListener.mock.calls[0];

    const forged = fakeEvent(false, { cancelable: false });
    listener(forged);

    expect(forged.stopImmediatePropagation).toHaveBeenCalledTimes(1);
    expect(forged.preventDefault).not.toHaveBeenCalled();
  });

  test("真實操作原封不動放行", () => {
    const root = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
    shieldUntrustedEvents(root);

    root.addEventListener.mock.calls.forEach(([, listener]) => {
      const real = fakeEvent(true);
      listener(real);
      expect(real.stopImmediatePropagation).not.toHaveBeenCalled();
      expect(real.preventDefault).not.toHaveBeenCalled();
    });
  });

  test("Shadow DOM 裡的元件收不到網頁偽造的點擊與按鍵", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    const button = document.createElement("button");
    shadow.appendChild(button);
    const onClick = jest.fn();
    const onKeyDown = jest.fn();
    button.addEventListener("click", onClick);
    button.addEventListener("keydown", onKeyDown);

    shieldUntrustedEvents(shadow);
    button.click();
    button.dispatchEvent(
      new MouseEvent("click", { bubbles: true, composed: true })
    );
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );

    expect(onClick).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();
    host.remove();
  });

  test("🔒 偽造事件掛上 nativeEvent 也過不了防護罩", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    const button = document.createElement("button");
    shadow.appendChild(button);
    const onClick = jest.fn();
    button.addEventListener("click", onClick);

    shieldUntrustedEvents(shadow);
    const forged = new MouseEvent("click", { bubbles: true });
    forged.nativeEvent = { isTrusted: true };
    button.dispatchEvent(forged);

    expect(onClick).not.toHaveBeenCalled();
    host.remove();
  });

  test("回傳的清理函式會移除所有監聽", () => {
    const root = { addEventListener: jest.fn(), removeEventListener: jest.fn() };

    const unshield = shieldUntrustedEvents(root);
    unshield();

    expect(root.removeEventListener.mock.calls).toEqual(
      root.addEventListener.mock.calls
    );
  });

  test("沒有根節點時不丟錯", () => {
    expect(() => shieldUntrustedEvents(null)()).not.toThrow();
  });
});

describe("🔒 MUI 下拉選單的自動填入路徑", () => {
  // 真的從選單挑選：MUI 把 click／keydown 複製成新的原生事件，target 換成 { value, name }
  const menuPick = (type) => {
    const cloned = new MouseEvent(type);
    Object.defineProperty(cloned, "target", {
      value: { value: "en", name: "toLang" },
    });
    return cloned;
  };
  // 隱藏輸入框的 onChange：React 合成事件，nativeEvent 是 input 或 change
  const autofill = (type) => ({
    nativeEvent: new Event(type),
    target: { value: "en", name: "toLang" },
  });

  test("隱藏輸入框送來的 input／change 算自動填入", () => {
    expect(isSelectAutofillEvent(autofill("input"))).toBe(true);
    expect(isSelectAutofillEvent(autofill("change"))).toBe(true);
  });

  test("真的從選單挑選、開關的點擊、空值都不算", () => {
    expect(isSelectAutofillEvent(menuPick("click"))).toBe(false);
    expect(isSelectAutofillEvent(menuPick("keydown"))).toBe(false);
    expect(isSelectAutofillEvent({ nativeEvent: new Event("click") })).toBe(
      false
    );
    expect(isSelectAutofillEvent(null)).toBe(false);
    expect(isSelectAutofillEvent(undefined)).toBe(false);
  });

  test("ignoreSelectAutofill 只放行真的選單挑選，參數原樣轉交", () => {
    const handler = jest.fn(() => "done");
    const guarded = ignoreSelectAutofill(handler);
    const pick = menuPick("click");
    const child = { props: { value: "en" } };

    expect(guarded(autofill("input"), child)).toBeUndefined();
    expect(handler).not.toHaveBeenCalled();

    expect(guarded(pick, child)).toBe("done");
    expect(handler).toHaveBeenCalledWith(pick, child);
  });
});
