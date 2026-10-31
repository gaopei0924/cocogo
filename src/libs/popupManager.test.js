/**
 * 頁面內 Popup 面板管理器：已顯示時再切換，透過內部通道通知面板收起，不在 document 上派送事件。
 */
import { PopupManager } from "./popupManager";
import { subscribeInnerAction } from "./innerChannel";
import { MSG_POPUP_TOGGLE } from "../config";

// 不實際掛載 React 面板，只模擬顯示狀態
jest.mock("./shadowDomManager", () => {
  return class MockShadowDomManager {
    constructor({ props }) {
      this._props = props;
      this.visible = false;
      this.shownWith = [];
    }

    get isVisible() {
      return this.visible;
    }

    show(props) {
      this.visible = true;
      this.shownWith = [...this.shownWith, props];
    }
  };
});
jest.mock("../views/Action", () => () => null);

describe("PopupManager.toggle", () => {
  test("shows the panel when it is hidden", () => {
    const props = { translator: {}, processActions: jest.fn() };
    const manager = new PopupManager(props);

    manager.toggle();

    expect(manager.isVisible).toBe(true);
    expect(manager.shownWith).toEqual([props]);
  });

  test("asks a visible panel to toggle through the inner channel only", () => {
    const manager = new PopupManager({
      translator: {},
      processActions: jest.fn(),
    });
    manager.toggle();
    const listener = jest.fn();
    const unsubscribe = subscribeInnerAction(listener);
    const documentDispatch = jest.spyOn(document, "dispatchEvent");

    manager.toggle();

    expect(listener).toHaveBeenCalledWith({ action: MSG_POPUP_TOGGLE });
    expect(documentDispatch).not.toHaveBeenCalled();
    unsubscribe();
    documentDispatch.mockRestore();
  });
});
