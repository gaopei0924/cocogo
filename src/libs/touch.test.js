/**
 * 觸控手勢（預設雙指輕點切換全文翻譯）。
 *
 * 🔒 網頁能用 dispatchEvent 造出 touchstart／touchend，所以只算 isTrusted 的觸控。
 * jsdom 無法把事件設成 isTrusted，這裡替換 isTrustedEvent：帶 mockTrusted 標記的事件視為真實觸控。
 */
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { touchTapListener } = require("./touch");

const touchEvent = (type, fingers, { trusted = false, x = 10 } = {}) => {
  const event = new Event(type, { bubbles: true });
  const touches = Array.from({ length: fingers }, (_, i) => ({
    clientX: x + i * 30,
    clientY: 10,
  }));
  Object.defineProperty(event, "touches", { value: touches });
  if (trusted) event.mockTrusted = true;
  return event;
};

const tap = (fingers, options) => {
  document.dispatchEvent(touchEvent("touchstart", fingers, options));
  document.dispatchEvent(touchEvent("touchend", 0, options));
};

describe("touchTapListener", () => {
  let clear;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    clear?.();
    clear = undefined;
    jest.useRealTimers();
  });

  test("真實的雙指輕點會觸發", () => {
    const fn = jest.fn();
    clear = touchTapListener(fn, { taps: 1, fingers: 2 });

    tap(2, { trusted: true });

    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("網頁偽造的雙指輕點不觸發", () => {
    const fn = jest.fn();
    clear = touchTapListener(fn, { taps: 1, fingers: 2 });

    tap(2);
    tap(2);

    expect(fn).not.toHaveBeenCalled();
  });

  test("偽造的 touchstart 不能把真實的單指輕點湊成雙指", () => {
    const fn = jest.fn();
    clear = touchTapListener(fn, { taps: 1, fingers: 2 });

    document.dispatchEvent(touchEvent("touchstart", 1, { trusted: true }));
    document.dispatchEvent(touchEvent("touchstart", 2));
    document.dispatchEvent(touchEvent("touchend", 0, { trusted: true }));

    expect(fn).not.toHaveBeenCalled();
  });

  test("偽造的 touchend 不能替真實手勢計數", () => {
    const fn = jest.fn();
    clear = touchTapListener(fn, { taps: 2, fingers: 1 });

    tap(1, { trusted: true });
    document.dispatchEvent(touchEvent("touchstart", 1, { trusted: true }));
    document.dispatchEvent(touchEvent("touchend", 0));

    expect(fn).not.toHaveBeenCalled();
  });

  test("偽造的 touchmove 不能取消真實的輕點", () => {
    const fn = jest.fn();
    clear = touchTapListener(fn, { taps: 1, fingers: 1 });

    document.dispatchEvent(touchEvent("touchstart", 1, { trusted: true }));
    document.dispatchEvent(touchEvent("touchmove", 1, { x: 200 }));
    document.dispatchEvent(touchEvent("touchend", 0, { trusted: true }));

    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("真實的滑動不算輕點", () => {
    const fn = jest.fn();
    clear = touchTapListener(fn, { taps: 1, fingers: 1 });

    document.dispatchEvent(touchEvent("touchstart", 1, { trusted: true }));
    document.dispatchEvent(
      touchEvent("touchmove", 1, { trusted: true, x: 200 })
    );
    document.dispatchEvent(touchEvent("touchend", 0, { trusted: true }));

    expect(fn).not.toHaveBeenCalled();
  });

  test("清理後不再觸發", () => {
    const fn = jest.fn();
    clear = touchTapListener(fn, { taps: 1, fingers: 2 });
    clear();

    tap(2, { trusted: true });

    expect(fn).not.toHaveBeenCalled();
  });
});
