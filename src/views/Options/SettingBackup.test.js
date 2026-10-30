import { act } from "react";
import { createRoot } from "react-dom/client";
import SettingBackup from "./SettingBackup";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

const mockAlert = { success: jest.fn(), error: jest.fn(), warning: jest.fn() };
jest.mock("../../hooks/Alert", () => ({
  useAlert: () => mockAlert,
}));

const mockConfirm = jest.fn();
jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => mockConfirm,
}));

const mockUpdateSetting = jest.fn();
let mockSetting;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting, updateSetting: mockUpdateSetting }),
}));

// config 會讀取 LogLevel，替身要一併提供
jest.mock("../../libs/log", () => ({
  kissLog: jest.fn(),
  LogLevel: { INFO: { value: 1 } },
}));

// 擷取匯出／匯入按鈕收到的 props，直接呼叫其回呼
let mockDownloadProps;
let mockUploadProps;
jest.mock("./DownloadButton", () => {
  return function DownloadButton(props) {
    mockDownloadProps = props;
    return <button data-testid="download">{props.text}</button>;
  };
});
jest.mock("./UploadButton", () => {
  return function UploadButton(props) {
    mockUploadProps = props;
    return <button data-testid="upload">{props.text}</button>;
  };
});

const OPENAI = {
  apiSlug: "OpenAI",
  key: "sk-openai-secret",
  customHeader: '{"X-Org":"org-secret"}',
  customBody: "",
  model: "gpt",
};

let container;
let root;

function renderBackup() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<SettingBackup />);
  });
}

const checkbox = () => container.querySelector('input[type="checkbox"]');

async function clickIncludeKeys() {
  await act(async () => {
    checkbox().click();
  });
}

describe("SettingBackup", () => {
  beforeEach(() => {
    mockSetting = { uiLang: "zh_TW", transApis: [OPENAI] };
    mockDownloadProps = null;
    mockUploadProps = null;
    mockConfirm.mockReset();
    mockUpdateSetting.mockReset();
    Object.values(mockAlert).forEach((fn) => fn.mockReset());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test("exports without any secret by default and says so", () => {
    renderBackup();

    const exported = mockDownloadProps.handleData();

    expect(exported).not.toMatch(/secret/);
    expect(JSON.parse(exported).transApis[0]).toMatchObject({
      apiSlug: "OpenAI",
      key: "",
      customHeader: "",
      model: "gpt",
    });
    expect(container.textContent).toContain("export_keys_excluded_hint");
    expect(checkbox().checked).toBe(false);
  });

  test("including keys requires an explicit confirmation", async () => {
    mockConfirm.mockResolvedValue(false);
    renderBackup();

    await clickIncludeKeys();

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "export_include_keys_confirm_title",
        message: "export_include_keys_confirm_message",
        confirmText: "export_include_keys_confirm_action",
      })
    );
    expect(checkbox().checked).toBe(false);
    expect(mockDownloadProps.handleData()).not.toMatch(/secret/);
  });

  test("after confirming, exactly one export contains the keys", async () => {
    mockConfirm.mockResolvedValue(true);
    renderBackup();

    await clickIncludeKeys();

    expect(checkbox().checked).toBe(true);
    expect(container.textContent).toContain("export_include_keys_active");
    expect(mockDownloadProps.fileName).toMatch(/with-keys/);

    let exported;
    act(() => {
      exported = mockDownloadProps.handleData();
    });
    expect(JSON.parse(exported).transApis[0].key).toBe("sk-openai-secret");

    // 含金鑰只對那一次匯出有效
    expect(checkbox().checked).toBe(false);
    expect(mockDownloadProps.handleData()).not.toMatch(/secret/);
    expect(mockDownloadProps.fileName).not.toMatch(/with-keys/);
  });

  test("unchecking turns plain-text export off without asking", async () => {
    mockConfirm.mockResolvedValue(true);
    renderBackup();
    await clickIncludeKeys();

    await clickIncludeKeys();

    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(checkbox().checked).toBe(false);
  });

  test("importing a key-less export keeps the user's current keys", () => {
    renderBackup();
    const keyless = mockDownloadProps.handleData();

    act(() => {
      mockUploadProps.handleImport(keyless);
    });

    expect(mockUpdateSetting).toHaveBeenCalledTimes(1);
    const updater = mockUpdateSetting.mock.calls[0][0];
    expect(typeof updater).toBe("function");
    const next = { ...mockSetting, ...updater(mockSetting) };
    expect(next.transApis[0]).toEqual(OPENAI);
    expect(mockAlert.success).toHaveBeenCalledWith("import_setting_success");
  });

  test("rejects files that are not a settings object", () => {
    renderBackup();

    act(() => {
      mockUploadProps.handleImport("[1, 2, 3]");
    });
    act(() => {
      mockUploadProps.handleImport("{ broken");
    });

    expect(mockUpdateSetting).not.toHaveBeenCalled();
    expect(mockAlert.error).toHaveBeenCalledTimes(2);
    expect(mockAlert.error).toHaveBeenCalledWith("import_setting_invalid");
  });
});
