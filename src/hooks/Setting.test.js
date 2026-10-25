import { useEffect } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SettingProvider, useSetting } from "./Setting";
import { useStorage } from "./Storage";
import { DEFAULT_SETTING, OPT_TRANS_OPENAI, SETTINGS_VERSION_V2 } from "../config";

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
    const base = { ...DEFAULT_SETTING, version: SETTINGS_VERSION_V2, transApis };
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
