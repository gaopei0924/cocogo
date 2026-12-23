import { act, useEffect } from "react";
import Selection from "../views/Selection";
import { APP_CONSTS } from "../config";
import { TransboxManager } from "./tranbox";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../views/Selection", () => jest.fn(() => null));
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return { ...actual, shieldUntrustedEvents: jest.fn() };
});

const { shieldUntrustedEvents } = require("./trustedEvent");
const { shieldUntrustedEvents: realShield } =
  jest.requireActual("./trustedEvent");

function lastSelectionProps() {
  const calls = Selection.mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe("TransboxManager", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    Selection.mockClear();
    shieldUntrustedEvents.mockImplementation(realShield);
  });

  test("🔒 shields the open shadow root before React mounts the selection box", () => {
    let manager;
    shieldUntrustedEvents.mockImplementation((root) => {
      expect(Selection).not.toHaveBeenCalled();
      return realShield(root);
    });

    act(() => {
      manager = new TransboxManager({
        tranboxSetting: { transOpen: true, triggerMode: "click" },
      });
    });

    const host = document.getElementById(APP_CONSTS.boxID);
    expect(shieldUntrustedEvents).toHaveBeenCalledTimes(1);
    expect(shieldUntrustedEvents).toHaveBeenCalledWith(host.shadowRoot);

    // 網頁對框內元素派送的偽造點擊停在 shadow root，到不了 React
    const inner = host.shadowRoot.firstElementChild;
    const reached = jest.fn();
    inner.addEventListener("click", reached);
    inner.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(reached).not.toHaveBeenCalled();

    act(() => {
      manager.disable();
    });
  });

  test("the host element stays out of the page's layout", () => {
    // 高度 0 的區塊仍會參與多欄／flex／grid 排版（Kobo 閱讀器的章節最後會多一頁空白）
    let manager;

    act(() => {
      manager = new TransboxManager({
        tranboxSetting: { transOpen: true, triggerMode: "click" },
      });
    });

    const host = document.getElementById(APP_CONSTS.boxID);
    expect(host.parentElement).toBe(document.body);
    expect(host.style.position).toBe("absolute");
    expect(host.style.top).toBe("0px");
    expect(host.style.left).toBe("0px");

    act(() => {
      manager.disable();
    });
  });

  test("rerenders the active selection box when settings update", () => {
    let manager;

    act(() => {
      manager = new TransboxManager({
        tranboxSetting: { transOpen: true, triggerMode: "select" },
      });
    });

    expect(document.getElementById(APP_CONSTS.boxID)).not.toBeNull();
    const initialRenderCount = Selection.mock.calls.length;
    expect(lastSelectionProps().tranboxSetting.triggerMode).toBe("select");

    act(() => {
      manager.update({
        tranboxSetting: { transOpen: true, triggerMode: "click" },
      });
    });

    expect(Selection.mock.calls.length).toBeGreaterThan(initialRenderCount);
    expect(lastSelectionProps().tranboxSetting.triggerMode).toBe("click");

    act(() => {
      manager.disable();
    });
  });

  test("unmounts when transOpen is disabled", () => {
    let manager;

    act(() => {
      manager = new TransboxManager({
        tranboxSetting: { transOpen: true, triggerMode: "click" },
      });
    });

    act(() => {
      manager.update({ tranboxSetting: { transOpen: false } });
    });

    expect(document.getElementById(APP_CONSTS.boxID)).toBeNull();
  });

  // Turbo 這類做法換頁時整個換掉 <body>，容器跟著離開網頁。沒卸載的話，它掛在 document 上的監聽一直在：
  // 選字會出現兩個翻譯按鈕，關掉選字翻譯也關不掉舊的那個
  describe("after the page replaced the whole <body>", () => {
    const mounted = new Set();
    let manager;

    beforeEach(() => {
      mounted.clear();
      Selection.mockImplementation(function Box() {
        useEffect(() => {
          const id = {};
          mounted.add(id);
          return () => mounted.delete(id);
        }, []);
        return null;
      });
      act(() => {
        manager = new TransboxManager({
          tranboxSetting: { transOpen: true, triggerMode: "click" },
        });
      });
      expect(mounted.size).toBe(1);
      document.body.replaceWith(document.createElement("body"));
    });

    test("disable() still unmounts the old box", () => {
      act(() => manager.disable());

      expect(mounted.size).toBe(0);
    });

    test("turning it on again leaves only the new box", () => {
      act(() => manager.toggle());

      expect(mounted.size).toBe(1);
      expect(document.getElementById(APP_CONSTS.boxID)).not.toBeNull();

      act(() => manager.disable());
      expect(mounted.size).toBe(0);
    });
  });

  test("mounts when a disabled manager is enabled by update", () => {
    let manager;

    act(() => {
      manager = new TransboxManager({
        tranboxSetting: { transOpen: false, triggerMode: "click" },
      });
    });

    expect(document.getElementById(APP_CONSTS.boxID)).toBeNull();

    act(() => {
      manager.update({
        tranboxSetting: { transOpen: true, triggerMode: "click" },
      });
    });

    expect(document.getElementById(APP_CONSTS.boxID)).not.toBeNull();
    expect(lastSelectionProps().tranboxSetting.triggerMode).toBe("click");

    act(() => {
      manager.disable();
    });
  });

  test("keeps API prompt resolution on update renders", () => {
    let manager;

    act(() => {
      manager = new TransboxManager({
        tranboxSetting: { transOpen: true, triggerMode: "select" },
        transApis: [
          {
            apiSlug: "openai",
            apiType: "OpenAI",
            dictPromptSlug: "dictionary-en-zh",
          },
        ],
      });
    });

    expect(lastSelectionProps().transApis[0].dictPrompt).toBeTruthy();

    act(() => {
      manager.update({
        tranboxSetting: { transOpen: true, triggerMode: "click" },
        transApis: [
          {
            apiSlug: "openai",
            apiType: "OpenAI",
            dictPromptSlug: "dictionary-en-zh",
          },
        ],
      });
    });

    expect(lastSelectionProps().transApis[0].dictPrompt).toBeTruthy();
    expect(lastSelectionProps().tranboxSetting.triggerMode).toBe("click");

    act(() => {
      manager.disable();
    });
  });
});
