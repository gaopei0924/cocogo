/**
 * 設定頁頁首的「搜尋設定」：鍵盤與滑鼠操作、輸入法選字、「/」快速鍵、收合。
 * 找得到什麼、怎麼排在 searchSettings.test.js；跳過去之後怎麼標在 revealSetting.test.js。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import SettingsSearch from "./SettingsSearch";
import { revealSetting } from "./revealSetting";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true };

jest.mock("../../hooks/I18n", () => {
  const { newI18n } = jest.requireActual("../../config");
  return { useI18n: () => newI18n("zh_TW") };
});

jest.mock("../../hooks/Setting", () => {
  const { DEFAULT_SETTING } = jest.requireActual("../../config");
  const setting = { ...DEFAULT_SETTING, uiLang: "zh_TW" };
  return { useSetting: () => ({ setting }) };
});

jest.mock("./revealSetting", () => ({ revealSetting: jest.fn() }));

let container;
let root;

const input = () => container.querySelector('[role="combobox"]');
const list = () => container.querySelector('[role="listbox"]');
const options = () => [...container.querySelectorAll('[role="option"]')];
const selected = () =>
  options().findIndex((item) => item.getAttribute("aria-selected") === "true");
const isOpen = () => input().getAttribute("aria-expanded") === "true";
const status = () => container.querySelector('[role="status"]').textContent;
const button = (name) =>
  container.querySelector(`button[aria-label="${name}"]`);

const fire = (target, event) => {
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
};

const press = (key, init = {}, target = input()) =>
  fire(
    target,
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...init,
    })
  );

const setValue = (value) =>
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
    input(),
    value
  );

const type = (value, init = {}) => {
  act(() => input().focus());
  setValue(value);
  fire(input(), new InputEvent("input", { bubbles: true, ...init }));
};

const click = (target) =>
  fire(target, new MouseEvent("click", { bubbles: true, cancelable: true }));

beforeEach(() => {
  revealSetting.mockReset();
  window.location.hash = "#/";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <HashRouter future={ROUTER_FUTURE}>
        <SettingsSearch />
        <input name="other" />
        <textarea name="text" />
        <button type="button">別的按鈕</button>
      </HashRouter>
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("結果清單", () => {
  test("還沒打字時沒有清單", () => {
    act(() => input().focus());
    click(input());

    expect(list()).toBe(null);
    expect(isOpen()).toBe(false);
    expect(status()).toBe("");
  });

  test("打字就列出來：每一筆是真的連結，寫出名稱與在哪一頁", () => {
    type("字典");

    const [first] = options();
    expect(isOpen()).toBe(true);
    expect(first.tagName).toBe("A");
    expect(first.getAttribute("href")).toBe("#/tranbox?focus=aiDictApiSlug");
    expect(first.textContent).toBe("AI 字典使用的服務選取文字翻譯");
    expect(first.querySelector("mark").textContent).toBe("字典");
    expect(status()).toBe(`找到 ${options().length} 項設定`);
  });

  test("輸入框、清單、目前選到的那一筆用 aria 連起來", () => {
    type("字典");

    expect(input().getAttribute("aria-controls")).toBe(list().id);
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    press("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[1].id);
  });

  test("找不到時給一句話，不是什麼都沒有", () => {
    type("蘋果派");

    expect(options()).toEqual([]);
    expect(isOpen()).toBe(false);
    expect(status()).toContain("找不到");
    expect(container.textContent).toContain("換個說法");
  });
});

describe("鍵盤", () => {
  test("方向鍵上下選，到頭會接到尾", () => {
    type("字典");
    const last = options().length - 1;
    expect(selected()).toBe(0);

    expect(press("ArrowDown").defaultPrevented).toBe(true);
    expect(selected()).toBe(1);
    press("ArrowUp");
    press("ArrowUp");
    expect(selected()).toBe(last);
    press("ArrowDown");
    expect(selected()).toBe(0);
  });

  test("再打字會從第一筆選起", () => {
    type("字典");
    press("ArrowDown");
    type("字幕");

    expect(selected()).toBe(0);
  });

  test("Enter 打開選到的那一筆，清單收起來、焦點離開搜尋框", () => {
    type("字典");
    press("ArrowDown");
    const href = options()[1].getAttribute("href");
    press("Enter");

    expect(window.location.hash).toBe(href);
    expect(isOpen()).toBe(false);
    expect(document.activeElement).not.toBe(input());
  });

  test("沒有打字、或沒有結果時按 Enter 不會怎樣", () => {
    press("Enter");
    type("蘋果派");
    press("Enter");

    expect(window.location.hash).toBe("#/");
  });

  test("Esc 一次退一步：收清單、清掉字、離開搜尋框", () => {
    type("字典");

    press("Escape");
    expect([isOpen(), input().value]).toEqual([false, "字典"]);
    press("Escape");
    expect([input().value, document.activeElement]).toEqual(["", input()]);
    press("Escape");
    expect(document.activeElement).not.toBe(input());
  });

  test("收起來之後按方向鍵會再打開", () => {
    type("字典");
    press("Escape");
    press("ArrowDown");

    expect(isOpen()).toBe(true);
    expect(selected()).toBe(0);
  });
});

describe("輸入法選字", () => {
  test.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229（Safari 選字的 Enter）", { keyCode: 229 }],
  ])("選字中的 Enter、方向鍵、Esc 不動作：%s", (label, init) => {
    type("字典");
    press("Enter", init);
    press("ArrowDown", init);
    press("Escape", init);

    expect(window.location.hash).toBe("#/");
    expect(isOpen()).toBe(true);
    expect(selected()).toBe(0);
  });

  test("還在拼注音時清單先不動，選好字再找", () => {
    const titles = () => options().map((item) => item.textContent);
    type("字典");
    const before = titles();
    type("字典ㄊ", { isComposing: true });
    expect(titles()).toEqual(before);
    expect(input().value).toBe("字典ㄊ");

    setValue("字典提示詞");
    fire(input(), new CompositionEvent("compositionend", { bubbles: true }));
    // 兩頁各有一格，都列出來，常用的在前面
    expect(titles()).toEqual([
      "AI 字典提示詞選取文字翻譯",
      "AI 字典提示詞API 設定",
    ]);
  });

  test("注音已經自動選好字時，不用先按 Enter 就列出來", () => {
    type("字典", { isComposing: true });

    expect(options().length).toBeGreaterThan(0);
  });
});

describe("滑鼠", () => {
  test("移到哪一筆就選哪一筆，點了就打開", () => {
    type("字典");
    fire(options()[1], new MouseEvent("mousemove", { bubbles: true }));
    expect(selected()).toBe(1);

    const href = options()[1].getAttribute("href");
    click(options()[1]);
    expect(window.location.hash).toBe(href);
    expect(isOpen()).toBe(false);
  });

  test("收起來之後連結還在：「還沒儲存」問完會再點一次同一個連結", () => {
    type("字典");
    const [first] = options();
    click(first);

    expect(first.isConnected).toBe(true);
  });

  test("按清單時焦點留在搜尋框，清單才不會先收起來", () => {
    type("字典");
    const event = fire(
      options()[0],
      new MouseEvent("mousedown", { bubbles: true, cancelable: true })
    );

    expect(event.defaultPrevented).toBe(true);
  });

  test("點旁邊（焦點移走）就收起清單", () => {
    type("字典");
    act(() => container.querySelector('[name="other"]').focus());

    expect(isOpen()).toBe(false);
  });

  test("只是切到別的視窗不收：焦點還在搜尋框", () => {
    type("字典");
    fire(input(), new FocusEvent("focusout", { bubbles: true }));

    expect(isOpen()).toBe(true);
  });

  test("清除鈕清掉字，焦點回到搜尋框", () => {
    expect(button("清除")).toBe(null);
    type("字典");
    click(button("清除"));

    expect(input().value).toBe("");
    expect(list()).toBe(null);
    expect(document.activeElement).toBe(input());
  });

  test("再點進來會全選上次的字，直接打就是重新找", () => {
    type("字典");
    press("Enter");
    act(() => input().focus());
    input().setSelectionRange(1, 1);
    click(input());

    expect(isOpen()).toBe(true);
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 2]);
  });

  test("正在改字時點一下只是移動游標", () => {
    type("字典");
    input().setSelectionRange(1, 1);
    click(input());

    expect([input().selectionStart, input().selectionEnd]).toEqual([1, 1]);
  });
});

describe("留在原地就能標出來的", () => {
  test("深色模式的按鈕在頁首：不換頁，直接標出來", () => {
    window.location.hash = "#/rules";
    type("深色");
    const [first] = options();
    expect(first.tagName).not.toBe("A");
    press("Enter");

    expect(window.location.hash).toBe("#/rules");
    expect(revealSetting).toHaveBeenCalledTimes(1);
    const [item, how] = revealSetting.mock.calls[0];
    expect(item.name).toBe("darkMode");
    expect(how).toEqual({ samePage: true });
  });

  test("換頁的由 SettingFocus 標，這裡不重複標", () => {
    type("字典");
    press("Enter");

    expect(revealSetting).not.toHaveBeenCalled();
  });
});

describe("「/」快速鍵", () => {
  const slash = (target, init = {}) =>
    press("/", { code: "Slash", ...init }, target);

  test("在頁面任何地方按都到搜尋框，不會打出「/」", () => {
    const event = slash(document.body);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input());
  });

  test("注音輸入法開著時同一顆鍵是「ㄥ」，一樣可以用", () => {
    slash(document.body, { key: "ㄥ" });

    expect(document.activeElement).toBe(input());
  });

  test("Shift 打出「?」、或配著 Ctrl／⌘／Alt 時不動作", () => {
    slash(document.body, { key: "?", shiftKey: true });
    slash(document.body, { ctrlKey: true });
    slash(document.body, { metaKey: true });
    slash(document.body, { altKey: true });

    expect(document.activeElement).not.toBe(input());
  });

  test("在別的輸入框打字時就只是一個字", () => {
    for (const name of ["other", "text"]) {
      const field = container.querySelector(`[name="${name}"]`);
      act(() => field.focus());
      expect(slash(field).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(field);
    }
  });

  test("對話框或選單開著時不動作", () => {
    for (const role of ["dialog", "menu", "listbox"]) {
      const box = document.createElement("div");
      box.setAttribute("role", role);
      box.innerHTML = "<button>按鈕</button>";
      container.appendChild(box);
      expect(slash(box.firstChild).defaultPrevented).toBe(false);
      box.remove();
    }
  });

  test("離開設定頁之後不再聽按鍵", () => {
    act(() => root.render(null));

    expect(slash(document.body).defaultPrevented).toBe(false);
  });
});

describe("視窗很窄時的放大鏡", () => {
  const toggle = () => button("搜尋設定");

  test("按了就展開，焦點放進搜尋框", () => {
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    click(toggle());

    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input());
  });

  test("Esc 收回去，焦點回到放大鏡", () => {
    click(toggle());
    type("字典");
    press("Escape");

    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle());
  });

  test("關閉鈕也收得回去", () => {
    click(toggle());
    click(button("關閉"));

    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle());
  });

  test("選了結果就收回去", () => {
    click(toggle());
    type("字典");
    press("Enter");

    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });
});
