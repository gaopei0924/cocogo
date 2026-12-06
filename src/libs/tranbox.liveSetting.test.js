/**
 * TransboxManager.updateApiSetting：設定頁存了新的金鑰、模型或提示詞時，開著的分頁裡的翻譯框直接換上新的服務清單。
 * 只換清單與提示詞、框開著就重新渲染；不碰開關：讀者在這個分頁關掉的框、黑名單網站上關著的框都維持關著
 * （update() 會照 props 裡的 transOpen 開關框，所以另外做這個方法）。
 */
import { act } from "react";
import Selection from "../views/Selection";
import { APP_CONSTS } from "../config";
import { TransboxManager } from "./tranbox";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../views/Selection", () => jest.fn(() => null));

const OPENAI = {
  apiSlug: "openai",
  apiType: "OpenAI",
  key: "",
  dictPromptSlug: "my-dict",
};
const dictPrompt = (systemPrompt) => ({
  slug: "my-dict",
  name: "Dict",
  systemPrompt,
  userPrompt: "{{text}}",
});

const lastSelectionProps = () => {
  const calls = Selection.mock.calls;
  return calls[calls.length - 1]?.[0];
};
const boxHost = () => document.getElementById(APP_CONSTS.boxID);

const createManager = (transOpen) => {
  let manager;
  act(() => {
    manager = new TransboxManager({
      tranboxSetting: { transOpen, triggerMode: "click" },
      transApis: [OPENAI],
      prompts: [dictPrompt("Old")],
    });
  });
  return manager;
};

describe("TransboxManager.updateApiSetting", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    Selection.mockClear();
  });

  test("an open box rerenders with the new key and prompt", () => {
    const manager = createManager(true);
    expect(lastSelectionProps().transApis[0].dictPrompt).toBe("Old");

    act(() => {
      manager.updateApiSetting({
        transApis: [{ ...OPENAI, key: "sk-new" }],
        prompts: [dictPrompt("New")],
      });
    });

    const props = lastSelectionProps();
    expect(props.transApis[0].key).toBe("sk-new");
    // 提示詞照樣依新的清單解析
    expect(props.transApis[0].dictPrompt).toBe("New");
    expect(props.tranboxSetting).toEqual({
      transOpen: true,
      triggerMode: "click",
    });
    expect(boxHost()).not.toBeNull();

    act(() => {
      manager.disable();
    });
  });

  test("a box the reader closed in this tab stays closed, and is up to date when reopened", () => {
    const manager = createManager(true);
    act(() => {
      manager.toggle();
    });
    expect(boxHost()).toBeNull();
    Selection.mockClear();

    act(() => {
      manager.updateApiSetting({ transApis: [{ ...OPENAI, key: "sk-new" }] });
    });

    expect(boxHost()).toBeNull();
    expect(Selection).not.toHaveBeenCalled();

    act(() => {
      manager.toggle();
    });
    expect(lastSelectionProps().transApis[0].key).toBe("sk-new");

    act(() => {
      manager.disable();
    });
  });

  test("a box that starts closed (blacklisted site) is not opened", () => {
    const manager = createManager(false);

    act(() => {
      manager.updateApiSetting({ transApis: [{ ...OPENAI, key: "sk-new" }] });
    });

    expect(boxHost()).toBeNull();
    expect(Selection).not.toHaveBeenCalled();
  });

  test("leaves the other props alone", () => {
    const manager = createManager(true);

    act(() => {
      manager.updateApiSetting({
        transApis: [{ ...OPENAI, key: "sk-new" }],
        tranboxSetting: { transOpen: false },
        uiLang: "ja",
      });
    });

    expect(boxHost()).not.toBeNull();
    expect(lastSelectionProps().tranboxSetting.transOpen).toBe(true);
    expect(lastSelectionProps().uiLang).toBeUndefined();

    act(() => {
      manager.disable();
    });
  });
});
