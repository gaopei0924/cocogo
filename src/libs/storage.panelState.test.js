/**
 * Cocogo 面板「更多選項」展開還是收起：只存在這台裝置、自己一個鍵，不放進會同步的設定。
 */
import { STOKEY_PANEL, STOKEY_SETTING, STOKEY_SYNC } from "../config";
import { getPanelState, putPanelState } from "./storage";

// webextension-polyfill 在非擴充功能環境載入會丟錯；這裡走 localStorage，不需要真的 browser API
jest.mock("webextension-polyfill", () => ({}));

describe("panel state storage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("nothing saved yet reads as null", async () => {
    await expect(getPanelState()).resolves.toBeNull();
  });

  test("a saved state reads back, under its own key", async () => {
    await putPanelState({ moreOptions: true });

    await expect(getPanelState()).resolves.toEqual({ moreOptions: true });
    expect(Object.keys(window.localStorage)).toEqual([STOKEY_PANEL]);
    // 不寫進設定物件（設定會同步、會匯出），也不更新同步時間
    expect(window.localStorage.getItem(STOKEY_SETTING)).toBeNull();
    expect(window.localStorage.getItem(STOKEY_SYNC)).toBeNull();
  });

  test("broken stored text reads as null instead of throwing", async () => {
    window.localStorage.setItem(STOKEY_PANEL, "{not json");

    await expect(getPanelState()).resolves.toBeNull();
  });
});
