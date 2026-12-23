import { act } from "react";
import { createRoot } from "react-dom/client";
import HintTooltip from "./HintTooltip";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;

beforeEach(() => {
  jest.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <HintTooltip title="之後每次打開都會自動翻譯" describeChild>
        <button type="button">一律翻譯這個網站</button>
      </HintTooltip>
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  jest.useRealTimers();
});

const button = () => container.querySelector("button");
const hint = () => container.querySelector('[role="tooltip"]');
const wait = (ms) => act(() => jest.advanceTimersByTime(ms));

const fire = (type, init = {}) =>
  act(() => {
    const event = new MouseEvent(type, { bubbles: true, ...init });
    // jsdom 沒有 PointerEvent
    if (init.pointerType) {
      Object.defineProperty(event, "pointerType", { value: init.pointerType });
    }
    button().dispatchEvent(event);
  });
const enter = () => fire("mouseover");
// React 的 onMouseLeave 看的是 mouseout 加上 relatedTarget
const leave = () => fire("mouseout", { relatedTarget: document.body });
const press = (pointerType = "mouse") => fire("pointerdown", { pointerType });

test("滑鼠停 0.6 秒才出現，離開就收起來", () => {
  enter();
  wait(550);
  expect(hint()).toBe(null);
  wait(100);
  expect(hint().textContent).toBe("之後每次打開都會自動翻譯");

  leave();
  wait(50);
  wait(500); // 收起來的動畫
  expect(hint()).toBe(null);
});

test("還沒出現就按下去：滑鼠一直停在原地也不會跳出來蓋住下面的開關", () => {
  enter();
  wait(300);
  press();
  wait(3000);

  expect(hint()).toBe(null);
});

test("已經出現了才按下去：馬上收起來；滑鼠離開再回來才會再出現", () => {
  enter();
  wait(700);
  expect(hint()).not.toBe(null);

  press();
  wait(500);
  expect(hint()).toBe(null);
  // 還在同一個開關上移來移去
  enter();
  wait(700);
  expect(hint()).toBe(null);

  leave();
  wait(100);
  enter();
  wait(700);
  expect(hint()).not.toBe(null);
});

// 開關已經有焦點時，在它旁邊的文字上按下滑鼠，瀏覽器會先讓它失去焦點、再還給它。滑鼠一直都在
test("在文字上再點一次：滑鼠還沒離開就不再跳出來", () => {
  enter();
  press();
  act(() => button().focus());

  press();
  act(() => button().blur());
  act(() => button().focus());
  enter();
  wait(3000);
  expect(hint()).toBe(null);

  leave();
  wait(100);
  enter();
  wait(700);
  expect(hint()).not.toBe(null);
});

// 鍵盤操作時沒有滑鼠可以移開：按了還不收，就一直蓋著下面的開關
describe.each([" ", "Enter"])("用鍵盤按下去（%j）", (key) => {
  const pressKey = () =>
    act(() => {
      button().dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true })
      );
    });

  test("已經出現的收起來", () => {
    enter();
    wait(700);
    expect(hint()).not.toBe(null);

    pressKey();
    wait(500);
    expect(hint()).toBe(null);
  });

  // 按 Tab 走過來、很快就按：0.6 秒的計時還在跑
  test("還沒出現的不再跳出來；走開再回來才會再出現", () => {
    // jsdom 分不出焦點是不是用鍵盤移過來的（:focus-visible）
    const matches = button().matches.bind(button());
    button().matches = (selector) =>
      selector === ":focus-visible" || matches(selector);

    act(() => button().focus());
    wait(300);
    pressKey();
    wait(3000);
    expect(hint()).toBe(null);

    act(() => button().blur());
    act(() => button().focus());
    wait(700);
    expect(hint()).not.toBe(null);
  });
});

test("觸控長按是要看說明，不算按下去", () => {
  press("touch");
  enter();
  wait(700);

  expect(hint()).not.toBe(null);
});
