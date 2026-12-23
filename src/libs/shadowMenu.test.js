import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import { SHADOW_SELECT_PROPS } from "./shadowMenu";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 和真的面板一樣：網頁裡一個 host，整個介面畫在它的 shadow root 裡
let host;
let shadow;
let root;

function Services() {
  const [value, setValue] = useState("OpenAI");
  return (
    <TextField
      select
      name="apiSlug"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      SelectProps={SHADOW_SELECT_PROPS}
    >
      <MenuItem value="Google">Google</MenuItem>
      <MenuItem value="OpenAI">OpenAI</MenuItem>
      <MenuItem value="DeepL" disabled>
        DeepL
      </MenuItem>
      <MenuItem value="Gemini">Gemini</MenuItem>
    </TextField>
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  shadow = host.attachShadow({ mode: "open" });
  const container = document.createElement("div");
  shadow.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Services />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

const field = () => shadow.querySelector('[role="combobox"]');
const menu = () => shadow.querySelector('[role="listbox"]');
const value = () => shadow.querySelector('input[name="apiSlug"]').value;
const focused = () => shadow.activeElement?.textContent;

const fire = (el, type, init = {}) => {
  const Type = type.startsWith("key") ? KeyboardEvent : MouseEvent;
  const event = new Type(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    ...init,
  });
  act(() => {
    el.dispatchEvent(event);
  });
  return event;
};
const press = (key) => fire(shadow.activeElement, "keydown", { key });

/** 用滑鼠點欄位：按下時選單就打開、蓋在滑鼠底下，放開是在選單上，click 落在兩者共同的外層 */
const openWithMouse = () => {
  fire(field(), "mousedown", { button: 0 });
  fire(menu(), "mouseup", { button: 0 });
  fire(field().closest(".MuiInputBase-root"), "click", { button: 0 });
};

// 網頁的 <body> 有 transform、filter 時，fixed 的外層跟著整張網頁跑，清單會開到畫面外
test("網頁有 transform、又捲動過：清單的外層先擺回視窗上", () => {
  const measured = jest
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function rectOf() {
      const top = this.classList.contains("MuiPopover-root")
        ? (parseFloat(this.style.top) || 0) - 500
        : 0;
      return { left: 0, top, width: 1024, height: 5000 };
    });
  const offset = jest
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockReturnValue(1024);

  openWithMouse();

  expect(menu().closest(".MuiPopover-root").style.top).toBe("500px");
  measured.mockRestore();
  offset.mockRestore();
});

test("項目拿到焦點時網頁被捲走了：捲回打開清單之前的地方", () => {
  const scrollTo = jest.spyOn(window, "scrollTo").mockImplementation(() => {});
  const { focus } = HTMLElement.prototype;
  const focused = jest
    .spyOn(HTMLElement.prototype, "focus")
    .mockImplementation(function focusAndScroll(...args) {
      if (this.getAttribute("role") === "option") window.scrollY = 13;
      focus.apply(this, args);
    });
  window.scrollY = 600;

  openWithMouse();

  expect(scrollTo.mock.calls).toEqual([
    [{ left: 0, top: 600, behavior: "instant" }],
  ]);
  scrollTo.mockRestore();
  focused.mockRestore();
  window.scrollY = 0;
});

test("用滑鼠打開：焦點進到選單裡、停在目前選的那一個", () => {
  openWithMouse();

  expect(menu()).not.toBeNull();
  expect(shadow.activeElement.getAttribute("role")).toBe("option");
  expect(focused()).toBe("OpenAI");
});

test("上下鍵一次移動一個，跳過停用的，到底就停住", () => {
  openWithMouse();

  press("ArrowDown");
  expect(focused()).toBe("Gemini");
  press("ArrowDown");
  expect(focused()).toBe("Gemini");
  press("ArrowUp");
  press("ArrowUp");
  expect(focused()).toBe("Google");
  press("ArrowUp");
  expect(focused()).toBe("Google");
});

test("只用鍵盤也選得到，選完焦點回到欄位", () => {
  act(() => field().focus());
  press("Enter");
  expect(focused()).toBe("OpenAI");

  press("ArrowUp");
  press("Enter");
  // 瀏覽器在 <li> 上按 Enter 不會自己點擊，是 MUI 的 ButtonBase 代點的
  expect(value()).toBe("Google");
  expect(shadow.activeElement).toBe(field());
});

test("按 Esc 只關選單，按鍵不會傳出去把整個面板關掉", () => {
  const onEscape = jest.fn();
  shadow.addEventListener("keydown", (e) => {
    if (e.key === "Escape") onEscape();
  });
  openWithMouse();

  press("Escape");

  expect(field().getAttribute("aria-expanded")).toBe("false");
  expect(onEscape).not.toHaveBeenCalled();
  expect(shadow.activeElement).toBe(field());

  // 選單關了之後，下一次 Esc 就是要關面板
  press("Escape");
  expect(onEscape).toHaveBeenCalledTimes(1);
});
