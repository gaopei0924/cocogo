import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import useFieldsAboveBar from "./useFieldsAboveBar";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { scrollIntoView, matches } = Element.prototype;

function Form({ fixed }) {
  const fieldEvents = useFieldsAboveBar();
  return (
    <form {...fieldEvents}>
      {["first", "second"].map((name) => (
        <div key={name} id={name} tabIndex={-1} className="MuiFormControl-root">
          <input name={name} />
        </div>
      ))}
      <button type="button" id="advanced">
        advanced
      </button>
      <div data-fixed-bar={fixed ? "" : undefined}>
        <button type="button" id="save">
          save
        </button>
      </div>
      {createPortal(<button type="button" id="option" />, document.body)}
    </form>
  );
}

let container;
let root;
// 每次捲的是誰、怎麼捲、上下各留多少
let scrolled;
// 滑鼠正按著哪一個。jsdom 把有焦點的都算成 :active，在這裡自己決定
let pressed;
const open = async ({ fixed = true } = {}) => {
  await act(async () => root.render(<Form fixed={fixed} />));
  // 視窗窄、文字長的語言，那一列會變成兩三行高：留的空間要跟著它
  Object.defineProperty(
    container.querySelector("#save").parentElement,
    "offsetHeight",
    { value: 101 }
  );
};

const $ = (selector) => container.querySelector(selector);
const input = (name) => $(`[name="${name}"]`);
const whole = (name) => [name, { block: "nearest" }, "72px 0 109px"];
const send = (element, event) => act(() => element.dispatchEvent(event));
const walkTo = (element) => act(() => element.focus());
const nextFrame = () =>
  act(() => new Promise((resolve) => requestAnimationFrame(resolve)));

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  scrolled = [];
  Element.prototype.scrollIntoView = function (options) {
    scrolled.push([this.id, options, this.style.scrollMargin]);
  };
  pressed = null;
  Element.prototype.matches = function (selector) {
    return (
      (this === pressed && selector.includes(":active")) ||
      matches.call(this, selector.replace(":active", ":not(*)"))
    );
  };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Element.prototype.scrollIntoView = scrollIntoView;
  Element.prototype.matches = matches;
});

test("按 Tab 走到：整格捲到那一列上方", async () => {
  await open();
  walkTo(input("first"));
  expect(scrolled).toEqual([whole("first")]);
  walkTo(input("second"));
  expect(scrolled).toEqual([whole("first"), whole("second")]);
});

test("按 Tab 走到不是欄位的東西（「進階」的標題）：一樣捲", async () => {
  await open();
  walkTo($("#advanced"));
  expect(scrolled).toEqual([whole("advanced")]);
});

test("打字換行之後欄位變高：等畫面更新完再捲", async () => {
  await open();
  walkTo(input("first"));
  scrolled = [];
  send(input("first"), new Event("input", { bubbles: true }));
  expect(scrolled).toEqual([]);
  await nextFrame();
  expect(scrolled).toEqual([whole("first")]);
});

// 畫面一動，雙擊的第二下、連按小箭頭的第二下就會點到別的地方
describe("用滑鼠", () => {
  beforeEach(async () => {
    await open();
    pressed = input("first");
  });

  test("按下、放開都不捲", () => {
    walkTo(input("first"));
    pressed = null;
    send(input("first"), new MouseEvent("click", { bubbles: true }));
    expect(scrolled).toEqual([]);
  });

  test("按數字欄位的小箭頭，數字變了也不捲；之後打字才捲", async () => {
    walkTo(input("first"));
    send(input("first"), new Event("input", { bubbles: true }));
    await nextFrame();
    expect(scrolled).toEqual([]);

    pressed = null;
    send(input("first"), new Event("input", { bubbles: true }));
    await nextFrame();
    expect(scrolled).toEqual([whole("first")]);
  });
});

test("切到別的分頁再回來：游標還在那一格，畫面不跳回去", async () => {
  await open();
  const comeBack = () => {
    // 瀏覽器在離開、回來時各送一次，document.activeElement 一直都是它
    send(input("first"), new FocusEvent("focusout", { bubbles: true }));
    expect(document.activeElement).toBe(input("first"));
    send(input("first"), new FocusEvent("focusin", { bubbles: true }));
  };
  walkTo(input("first"));
  scrolled = [];
  comeBack();
  comeBack();
  expect(scrolled).toEqual([]);

  // 之後自己走開、再走回來，照樣捲
  walkTo(input("second"));
  walkTo(input("first"));
  expect(scrolled).toEqual([whole("second"), whole("first")]);
});

test("走到那一列的按鈕、走到選單的選項（畫在外面）、搜尋設定把焦點放在整格上（正在捲過去）時不捲", async () => {
  await open();
  walkTo($("#save"));
  walkTo(document.querySelector("#option"));
  walkTo($("#first"));
  expect(scrolled).toEqual([]);
});

test("那一列沒有固定時（規則還沒按「編輯」）不捲", async () => {
  await open({ fixed: false });
  walkTo(input("first"));
  send(input("first"), new Event("input", { bubbles: true }));
  await nextFrame();
  expect(scrolled).toEqual([]);
});
