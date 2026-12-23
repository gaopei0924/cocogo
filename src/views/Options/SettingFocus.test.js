/**
 * 網址帶 ?focus= 時標出那一格：只認索引裡有的代號，每次點連結都再標一次。
 * 怎麼找、怎麼標在 revealSetting.test.js。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Link } from "react-router-dom";
import SettingFocus from "./SettingFocus";
import { revealSetting, stopRevealing } from "./revealSetting";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true };

jest.mock("../../hooks/I18n", () => ({ useI18n: () => (key) => key }));
jest.mock("./revealSetting", () => ({
  FOCUS_ATTRIBUTE: "data-setting-focus",
  LANDING_ATTRIBUTE: "data-setting-landing",
  revealSetting: jest.fn(),
  stopRevealing: jest.fn(),
}));

let container;
let root;

const open = (hash) => {
  window.location.hash = hash;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <HashRouter future={ROUTER_FUTURE}>
        <SettingFocus />
        <Link to="/tranbox?focus=aiDictApiSlug">AI 字典</Link>
        <Link to="/tranbox?focus=textSize">文字大小</Link>
        <Link to="/subtitle">字幕</Link>
      </HashRouter>
    );
  });
};

const click = (text) => {
  const link = [...container.querySelectorAll("a")].find(
    (item) => item.textContent === text
  );
  act(() => {
    link.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true })
    );
  });
};

const revealed = () =>
  revealSetting.mock.calls.map(([entry, { samePage }]) => [
    entry.id,
    samePage ? "同一頁" : "換頁",
  ]);

beforeEach(() => {
  document.documentElement.scrollTop = 300;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.location.hash = "";
});

test("直接打開帶 ?focus= 的網址就標出那一格", () => {
  open("#/tranbox?focus=aiDictApiSlug");

  expect(revealed()).toEqual([["/tranbox:aiDictApiSlug", "換頁"]]);
});

test("點連結換到別的欄位、再點同一個，每次都標", () => {
  open("#/subtitle");
  click("AI 字典");
  click("文字大小");
  click("文字大小");

  expect(revealed()).toEqual([
    ["/tranbox:aiDictApiSlug", "換頁"],
    ["/tranbox:textSize", "同一頁"],
    ["/tranbox:textSize", "同一頁"],
  ]);
});

test("換頁、離開時停掉上一次的", () => {
  open("#/tranbox?focus=textSize");
  stopRevealing.mockClear();
  click("字幕");

  expect(stopRevealing).toHaveBeenCalledTimes(1);
});

test.each([
  "#/tranbox?focus=nope",
  "#/tranbox?focus=%22%5D%2C*%7B",
  "#/tranbox?focus=",
  "#/tranbox?focus",
  "#/subtitle?focus=aiDictApiSlug",
  "#/gone?focus=textSize",
])("亂打的 %s 不會有任何動作", (hash) => {
  open(hash);

  expect(revealSetting).not.toHaveBeenCalled();
});

test("換到別頁從最上面看起；剛打開、或有指定哪一格時不動捲軸", () => {
  open("#/tranbox?focus=nope");
  expect(document.documentElement.scrollTop).toBe(300);
  click("AI 字典");
  expect(document.documentElement.scrollTop).toBe(300);
  click("字幕");
  expect(document.documentElement.scrollTop).toBe(0);
});
