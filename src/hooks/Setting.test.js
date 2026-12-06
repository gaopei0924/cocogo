import { useEffect } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SettingProvider, useSetting } from "./Setting";
import { useStorage } from "./Storage";
import {
  DEFAULT_SETTING,
  KV_SETTING_KEY,
  OPT_TRANS_OPENAI,
  SETTINGS_VERSION_V2,
} from "../config";
import { debounceSyncMeta } from "../libs/storage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("./Storage", () => ({ useStorage: jest.fn() }));
jest.mock("../libs/storage", () => ({ debounceSyncMeta: jest.fn() }));
jest.mock("../libs/msg", () => ({ sendBgMsg: jest.fn() }));
jest.mock("../libs/client", () => ({ isExt: false }));

function Probe({ onSetting }) {
  const { setting } = useSetting();
  useEffect(() => {
    onSetting(setting);
  });
  return null;
}

describe("SettingProvider", () => {
  test("pages reading settings directly get retired models already replaced", () => {
    const update = jest.fn();
    useStorage.mockReturnValue({
      data: {
        ...DEFAULT_SETTING,
        version: SETTINGS_VERSION_V2,
        transApis: [
          {
            apiSlug: "OpenAI",
            apiType: OPT_TRANS_OPENAI,
            model: "gpt-5.5-mini",
            modelListUrl: "https://api.openai.com/v1/models",
          },
        ],
      },
      isLoading: false,
      update,
      reload: jest.fn(),
    });

    let seen;
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => {
      root.render(
        <SettingProvider context="popup">
          <Probe onSetting={(setting) => (seen = setting)} />
        </SettingProvider>
      );
    });

    expect(seen.transApis[0].model).toBe("gpt-5.4-mini");
    // 只有設定頁會把遷移結果寫回儲存
    expect(update).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  test("the options page writes migrated models back to storage", () => {
    const update = jest.fn();
    useStorage.mockReturnValue({
      data: {
        ...DEFAULT_SETTING,
        version: SETTINGS_VERSION_V2,
        transApis: [
          {
            apiSlug: "OpenAI",
            apiType: OPT_TRANS_OPENAI,
            model: "gpt-5.5-mini",
            modelListUrl: "https://api.openai.com/v1/models",
          },
        ],
      },
      isLoading: false,
      update,
      reload: jest.fn(),
    });

    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => {
      root.render(
        <SettingProvider context="options">
          <Probe onSetting={() => {}} />
        </SettingProvider>
      );
    });

    expect(update).toHaveBeenCalledTimes(1);
    const writer = update.mock.calls[0][0];
    const written = writer({
      transApis: [{ apiType: OPT_TRANS_OPENAI, model: "gpt-5.5-mini" }],
    });
    expect(written.transApis[0].model).toBe("gpt-5.4-mini");
    act(() => root.unmount());
  });

  test("unrelated setting changes keep the migrated API objects stable", () => {
    const transApis = [
      {
        apiSlug: "OpenAI",
        apiType: OPT_TRANS_OPENAI,
        model: "gpt-5.5-mini",
        modelListUrl: "https://api.openai.com/v1/models",
      },
    ];
    const base = {
      ...DEFAULT_SETTING,
      version: SETTINGS_VERSION_V2,
      transApis,
    };
    const state = {
      data: base,
      isLoading: false,
      update: jest.fn(),
      reload: jest.fn(),
    };
    useStorage.mockImplementation(() => state);

    const seen = [];
    const container = document.createElement("div");
    const root = createRoot(container);
    const view = () => (
      <SettingProvider context="popup">
        <Probe onSetting={(setting) => seen.push(setting)} />
      </SettingProvider>
    );
    act(() => root.render(view()));
    state.data = { ...base, darkMode: "dark" };
    act(() => root.render(view()));

    expect(seen.at(-1).darkMode).toBe("dark");
    expect(seen.at(-1).transApis[0]).toBe(seen[0].transApis[0]);
    act(() => root.unmount());
  });
});

// 設定頁以外的畫面可能開了很久：寫入要走 updateFresh（先讀儲存裡最新的設定），
// 不能把手上整份舊設定寫回去。和真正的儲存一起跑的情境在 Setting.stale.test.js
describe("SettingProvider 的寫入路徑", () => {
  const V2_SETTING = { ...DEFAULT_SETTING, version: SETTINGS_VERSION_V2 };

  function Grab({ onContext }) {
    const context = useSetting();
    useEffect(() => {
      onContext(context);
    });
    return null;
  }

  const mount = (context, data = V2_SETTING) => {
    const hook = {
      data,
      isLoading: false,
      update: jest.fn(),
      updateFresh: jest.fn(() => Promise.resolve(true)),
      reload: jest.fn(),
    };
    useStorage.mockReturnValue(hook);
    let seen;
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => {
      root.render(
        <SettingProvider context={context}>
          <Grab onContext={(value) => (seen = value)} />
        </SettingProvider>
      );
    });
    return { hook, get: () => seen, unmount: () => act(() => root.unmount()) };
  };

  test.each(["tranbox", "contentPopup", "fab", "popup"])(
    "%s：updateSetting 先讀最新設定再改，寫入後才更新同步時間",
    async (context) => {
      const view = mount(context);
      const patch = { darkMode: "dark" };

      let changed;
      await act(async () => {
        changed = await view.get().updateSetting(patch);
      });

      expect(view.hook.updateFresh).toHaveBeenCalledWith(patch);
      expect(view.hook.update).not.toHaveBeenCalled();
      expect(changed).toBe(true);
      expect(debounceSyncMeta).toHaveBeenCalledTimes(1);
      expect(debounceSyncMeta).toHaveBeenCalledWith(KV_SETTING_KEY);
      view.unmount();
    }
  );

  test("設定頁以外：沒有真的寫入（內容沒變或讀寫失敗）就不更新同步時間", async () => {
    const view = mount("tranbox");
    view.hook.updateFresh.mockResolvedValue(false);

    let changed;
    await act(async () => {
      changed = await view.get().updateSetting({ darkMode: "light" });
    });

    expect(changed).toBe(false);
    expect(debounceSyncMeta).not.toHaveBeenCalled();
    view.unmount();
  });

  // 只存在這台電腦的小開關（彈出視窗的功能開關）：照樣寫入，但不讓整份設定變成比雲端新
  test.each(["popup", "contentPopup", "options"])(
    "%s：syncMeta: false 照樣寫入，但不更新同步時間",
    async (context) => {
      const view = mount(context);
      const patch = { darkMode: "dark" };

      let changed;
      await act(async () => {
        changed = await view.get().updateSetting(patch, { syncMeta: false });
      });

      expect(changed).toBe(true);
      const write =
        context === "options" ? view.hook.update : view.hook.updateFresh;
      expect(write).toHaveBeenCalledWith(patch);
      expect(debounceSyncMeta).not.toHaveBeenCalled();
      view.unmount();
    }
  );

  test("設定頁：維持直接改記憶體裡那一份，畫面立刻反映", () => {
    const view = mount("options");
    const patch = { darkMode: "dark" };

    act(() => {
      view.get().updateSetting(patch);
    });

    expect(view.hook.update).toHaveBeenCalledWith(patch);
    expect(view.hook.updateFresh).not.toHaveBeenCalled();
    expect(debounceSyncMeta).toHaveBeenCalledWith(KV_SETTING_KEY);
    view.unmount();
  });

  test("設定頁以外：舊版 boolean 的 darkMode 也先讀最新設定再升級，讀到已升級的值就不動", () => {
    const view = mount("tranbox", { ...V2_SETTING, darkMode: true });

    expect(view.hook.update).not.toHaveBeenCalled();
    expect(view.hook.updateFresh).toHaveBeenCalledTimes(1);
    const migrate = view.hook.updateFresh.mock.calls[0][0];
    expect(migrate({ darkMode: true, key: "k" })).toEqual({
      darkMode: "dark",
      key: "k",
    });
    expect(migrate({ darkMode: false })).toEqual({ darkMode: "light" });
    // 別處已經升級成字串（例如使用者選了 auto）：原樣交回，不能被當成 true 改成 dark
    const upgraded = { darkMode: "auto", key: "k" };
    expect(migrate(upgraded)).toBe(upgraded);
    view.unmount();
  });

  test("設定頁以外：舊版設定（V1）的升級也走 updateFresh", () => {
    const view = mount("contentPopup", { ...DEFAULT_SETTING, version: 1 });

    expect(view.hook.update).not.toHaveBeenCalled();
    expect(view.hook.updateFresh).toHaveBeenCalledTimes(1);
    const migrate = view.hook.updateFresh.mock.calls[0][0];
    // 讀到的已經是 V2：原樣交回
    expect(migrate(V2_SETTING)).toBe(V2_SETTING);
    expect(migrate({ ...DEFAULT_SETTING, version: 1 }).version).toBe(
      SETTINGS_VERSION_V2
    );
    view.unmount();
  });

  test("設定頁：升級維持原本的 update", () => {
    const view = mount("options", { ...V2_SETTING, darkMode: false });

    expect(view.hook.updateFresh).not.toHaveBeenCalled();
    expect(view.hook.update).toHaveBeenCalledTimes(1);
    expect(view.hook.update.mock.calls[0][0]({ darkMode: false })).toEqual({
      darkMode: "light",
    });
    view.unmount();
  });
});
