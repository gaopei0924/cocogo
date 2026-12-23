/**
 * 懸浮球的設定有兩個地方會寫：網頁上拖動懸浮球（libs/storage.js 的 putFab）、
 * 設定頁的「隱藏懸浮球」「點擊行為」（useFab）。兩邊各寫各的，不能蓋掉對方存的東西。
 * 用真正的 libs/storage.js，底下換成 chrome.storage 的替身。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useFab } from "./Fab";
import { putFab } from "../libs/storage";
import { STOKEY_FAB } from "../config";
import {
  flushEvents,
  peekStored,
  resetFakeStorage,
  seedStored,
} from "../libs/fakeExtStorage.testUtils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock(
  "webextension-polyfill",
  () => require("../libs/fakeExtStorage.testUtils").fakeBrowser
);
jest.mock("../libs/client", () => ({ isExt: true, isGm: false }));
jest.mock("../libs/syncPolyfill", () => ({ syncDataPolyfill: jest.fn() }));

const POSITION = { x: 978, y: 300, rx: 0.978, ry: 0.375 };

const settle = () =>
  act(async () => {
    await flushEvents();
  });

// 一直開著的設定頁
async function openOptions() {
  const view = {};
  function Host() {
    Object.assign(view, useFab());
    return null;
  }
  const root = createRoot(document.createElement("div"));
  // 用的是 react-dom 的 render，不是 Testing Library，要自己包 act
  // eslint-disable-next-line testing-library/no-unnecessary-act
  act(() => {
    root.render(<Host />);
  });
  await settle();
  view.unmount = () => act(() => root.unmount());
  return view;
}

describe("懸浮球的位置與設定頁的選項互不影響", () => {
  beforeEach(() => {
    resetFakeStorage();
  });

  test("拖動懸浮球：設定頁選的「隱藏懸浮球」「點擊行為」還在", async () => {
    seedStored(STOKEY_FAB, { isHide: false, fabClickAction: 1, x: -22, y: 9 });
    await putFab(POSITION);
    expect(peekStored(STOKEY_FAB)).toEqual({
      isHide: false,
      fabClickAction: 1,
      ...POSITION,
    });
  });

  test("設定頁開著時在網頁上拖過，再改「隱藏懸浮球」：剛拖到的位置與比例還在", async () => {
    seedStored(STOKEY_FAB, { x: -22, y: 9 });
    const options = await openOptions();

    await act(() => putFab(POSITION));
    await settle();
    act(() => {
      options.updateFab({ isHide: true });
    });
    await settle();
    act(() => {
      options.updateFab({ fabClickAction: 1 });
    });
    await settle();

    expect(peekStored(STOKEY_FAB)).toEqual({
      ...POSITION,
      isHide: true,
      fabClickAction: 1,
    });
    options.unmount();
  });
});
