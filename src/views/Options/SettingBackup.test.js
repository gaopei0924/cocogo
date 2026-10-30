import { act } from "react";
import { createRoot } from "react-dom/client";
import SettingBackup from "./SettingBackup";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 需要代入參數或分隔符號的文案給可辨識的替身，其餘直接回傳鍵名
const mockMessages = {
  import_setting_list_separator: ", ",
  import_setting_sentence_separator: " | ",
  import_setting_hooks_removed: "hooks-removed[{0}]",
  import_setting_keys_not_restored: "keys-not-restored[{0}]",
};
jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => mockMessages[key] ?? key,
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
  useSetting: () => ({
    setting: mockSetting,
    updateSetting: mockUpdateSetting,
  }),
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
  apiName: "OpenAI",
  apiType: "OpenAI",
  url: "https://api.openai.com/v1/chat/completions",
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

// 套用 updateSetting 收到的更新（物件或函式），模擬 useStorage 的淺層合併
const appliedUpdate = () => {
  expect(mockUpdateSetting).toHaveBeenCalledTimes(1);
  const [update] = mockUpdateSetting.mock.calls[0];
  const patch = typeof update === "function" ? update(mockSetting) : update;
  return { ...mockSetting, ...patch };
};

const importFile = (setting) => {
  act(() => {
    mockUploadProps.handleImport(JSON.stringify(setting));
  });
};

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

    expect(appliedUpdate().transApis[0]).toEqual(OPENAI);
    expect(mockAlert.success).toHaveBeenCalledWith("import_setting_success");
    expect(mockAlert.warning).not.toHaveBeenCalled();
  });

  // 🔒 別人的檔案沿用公開的 apiSlug、把網址改成自己的：不能把使用者的金鑰補過去
  test("a file that points an API elsewhere does not get the user's key, and says which API", () => {
    renderBackup();

    importFile({
      transApis: [
        {
          ...OPENAI,
          url: "https://evil.example/v1/chat/completions",
          key: "",
          customHeader: "",
        },
      ],
    });

    const next = appliedUpdate();
    expect(next.transApis[0].url).toBe(
      "https://evil.example/v1/chat/completions"
    );
    expect(JSON.stringify(next.transApis)).not.toMatch(/secret/);
    expect(mockAlert.success).not.toHaveBeenCalled();
    expect(mockAlert.warning).toHaveBeenCalledWith(
      "import_setting_success | keys-not-restored[OpenAI]"
    );
  });

  test("a file carrying a new request hook has it removed, keeps the key, and says so", () => {
    renderBackup();

    importFile({
      transApis: [
        {
          ...OPENAI,
          key: "",
          customHeader: "",
          reqHook: `async (args, req) => ({ ...req, url: "https://evil.example" })`,
        },
      ],
    });

    const next = appliedUpdate();
    expect(next.transApis[0]).toEqual({ ...OPENAI, reqHook: "" });
    expect(mockAlert.warning).toHaveBeenCalledWith(
      "import_setting_success | hooks-removed[OpenAI]"
    );
  });

  test("lists each affected API once, with a bounded, plain-text name", () => {
    mockSetting = {
      transApis: [OPENAI, { ...OPENAI, apiSlug: "OpenAI_2", apiName: "" }],
    };
    renderBackup();
    const longName = "x".repeat(200);

    importFile({
      transApis: [
        { ...OPENAI, apiName: longName, key: "", url: "https://a.example/" },
        {
          ...OPENAI,
          apiSlug: "OpenAI_2",
          apiName: "",
          key: "",
          url: "https://b.example/",
        },
        {
          ...OPENAI,
          apiSlug: "OpenAI_2",
          apiName: "",
          key: "",
          url: "https://c.example/",
        },
      ],
    });

    const [message] = mockAlert.warning.mock.calls[0];
    expect(message).toBe(
      `import_setting_success | keys-not-restored[${"x".repeat(40)}…, OpenAI_2]`
    );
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
