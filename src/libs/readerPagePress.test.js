/**
 * Kobo 的章節在 iframe 裡：點書頁、按 Esc 時由章節通知頂層收起面板。
 * 用 jsdom 真的 iframe 當章節，它的 top 就是測試的視窗。
 */
import { APP_CONSTS } from "../config/app";
import {
  READER_PAGE_PRESS_EVENT,
  watchReaderPagePress,
} from "./readerPagePress";

// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為使用者真實操作
jest.mock("./trustedEvent", () => ({
  isTrustedEvent: (event) => event?.mockTrusted === true,
}));

let iframe;
let chapter; // 章節的 window
let stop;
let notified; // 頂層收到幾次
const onNotified = () => {
  notified += 1;
};

beforeEach(() => {
  notified = 0;
  window.addEventListener(READER_PAGE_PRESS_EVENT, onNotified);
  iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  chapter = iframe.contentWindow;
  chapter.document.body.innerHTML =
    '<p id="text">A sentence.</p><input id="note"><div class="KT-tranbtn"><i id="icon"></i></div>';
  stop = watchReaderPagePress(chapter);
});

afterEach(() => {
  stop();
  iframe.remove();
  window.removeEventListener(READER_PAGE_PRESS_EVENT, onNotified);
});

// jsdom 沒有 PointerEvent，用 MouseEvent 代替
const press = (
  target,
  { trusted = true, type = "pointerdown", ...init } = {}
) => {
  const EventType =
    type === "keydown" ? chapter.KeyboardEvent : chapter.MouseEvent;
  const event = new EventType(type, {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  if (trusted) event.mockTrusted = true;
  target.dispatchEvent(event);
  return event;
};
const pressEscape = (target, init) =>
  press(target, { type: "keydown", key: "Escape", ...init });
const $ = (selector) => chapter.document.querySelector(selector);

const addTranbox = ({ open }) => {
  const host = chapter.document.createElement("div");
  host.id = APP_CONSTS.boxID;
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = open ? '<div role="dialog"></div>' : "<div></div>";
  chapter.document.body.appendChild(host);
  return host;
};

describe("點書頁", () => {
  test("使用者真的按下去才通知，而且不攔下這一次點擊", () => {
    const pageListener = jest.fn();
    chapter.document.addEventListener("pointerdown", pageListener);

    const event = press($("#text"));

    expect(notified).toBe(1);
    expect(event.defaultPrevented).toBe(false);
    // 閱讀器照樣收得到，該翻頁就翻頁
    expect(pageListener).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["網頁偽造的點擊", "#text", { trusted: false }],
    ["按右鍵（打開選單）", "#text", { button: 2 }],
    ["選字之後的鸚鵡按鈕", ".KT-tranbtn", {}],
    ["鸚鵡按鈕裡的圖示", "#icon", {}],
  ])("不通知：%s", (_name, selector, init) => {
    press($(selector), init);
    expect(notified).toBe(0);
  });

  test("不通知：點在翻譯框上", () => {
    press(addTranbox({ open: true }));
    expect(notified).toBe(0);
  });
});

describe("在書頁上按 Esc", () => {
  test("通知一次，閱讀器照樣收得到這個鍵", () => {
    const pageListener = jest.fn();
    chapter.document.addEventListener("keydown", pageListener);

    const event = pressEscape($("#text"));

    expect(notified).toBe(1);
    expect(event.defaultPrevented).toBe(false);
    expect(pageListener).toHaveBeenCalledTimes(1);
  });

  // 閱讀器會在 <html> 停止 Esc 冒泡
  test("閱讀器在中途攔下 Esc 也收得到", () => {
    chapter.document.documentElement.addEventListener("keydown", (e) =>
      e.stopPropagation()
    );
    pressEscape($("#text"));
    expect(notified).toBe(1);
  });

  test("翻譯框開著：這個 Esc 是關翻譯框的，不通知；關著時照樣通知", () => {
    const host = addTranbox({ open: true });
    pressEscape($("#text"));
    pressEscape(host);
    expect(notified).toBe(0);

    host.remove();
    addTranbox({ open: false });
    pressEscape($("#text"));
    expect(notified).toBe(1);
  });

  test.each([
    ["網頁偽造的 Esc", "#text", { trusted: false }],
    ["輸入法選字中的 Esc", "#text", { isComposing: true }],
    ["Safari 結束選字的 Esc", "#text", { keyCode: 229 }],
    ["輸入欄位裡的 Esc", "#note", {}],
    ["別的按鍵", "#text", { key: "ArrowRight" }],
  ])("不通知：%s", (_name, selector, init) => {
    pressEscape($(selector), init);
    expect(notified).toBe(0);
  });
});

test("停止之後不再通知", () => {
  stop();
  press($("#text"));
  pressEscape($("#text"));
  expect(notified).toBe(0);
});

test("頂層是別的網站（跨源）時安靜略過", () => {
  const listeners = {};
  const crossOrigin = {
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
    removeEventListener: () => {},
    get top() {
      return {
        get Event() {
          throw new DOMException("Blocked a frame", "SecurityError");
        },
      };
    },
  };
  watchReaderPagePress(crossOrigin);
  expect(() =>
    listeners.pointerdown({ button: 0, mockTrusted: true, target: null })
  ).not.toThrow();
  expect(notified).toBe(0);
});
