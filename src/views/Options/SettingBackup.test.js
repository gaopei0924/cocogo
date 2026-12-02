import { act } from "react";
import { createRoot } from "react-dom/client";
import SettingBackup from "./SettingBackup";
import { MSG_UPDATE_CSP } from "../../config";
import { sendBgMsg } from "../../libs/msg";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 需要代入參數或分隔符號的文案給可辨識的替身，其餘直接回傳鍵名
const mockMessages = {
  import_setting_list_separator: ", ",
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

// 擴充功能環境：名單變更後要請背景頁重建 DNR 規則
jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
}));
jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(),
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

// 匯入會等待確認框，所以用非同步的 act 等它整個跑完
const importText = async (text) => {
  await act(async () => {
    await mockUploadProps.handleImport(text);
  });
};

const importFile = (setting) => importText(JSON.stringify(setting));

async function clickIncludeKeys() {
  await act(async () => {
    checkbox().click();
  });
}

describe("SettingBackup", () => {
  beforeEach(() => {
    mockSetting = { uiLang: "en", transApis: [OPENAI] };
    mockDownloadProps = null;
    mockUploadProps = null;
    mockConfirm.mockReset();
    mockUpdateSetting.mockReset();
    sendBgMsg.mockReset();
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

  test("importing a key-less export keeps the user's current keys", async () => {
    renderBackup();
    const keyless = mockDownloadProps.handleData();

    await importText(keyless);

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(appliedUpdate().transApis[0]).toEqual(OPENAI);
    expect(mockAlert.success).toHaveBeenCalledWith("import_setting_success");
    expect(mockAlert.warning).not.toHaveBeenCalled();
  });

  // 🔒 別人的檔案沿用公開的 apiSlug、把網址改成自己的：不能把使用者的金鑰補過去
  test("a file that points an API elsewhere does not get the user's key, and says which API", async () => {
    mockConfirm.mockResolvedValue(true);
    renderBackup();

    await importFile({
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
      "import_setting_success keys-not-restored[OpenAI]"
    );
  });

  test("a file carrying a new request hook has it removed, keeps the key, and says so", async () => {
    renderBackup();

    await importFile({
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
      "import_setting_success hooks-removed[OpenAI]"
    );
  });

  test("lists each affected API once, with a bounded, plain-text name", async () => {
    mockConfirm.mockResolvedValue(true);
    mockSetting = {
      uiLang: "en",
      transApis: [OPENAI, { ...OPENAI, apiSlug: "OpenAI_2", apiName: "" }],
    };
    renderBackup();
    const longName = "x".repeat(200);

    await importFile({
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
      `import_setting_success keys-not-restored[${"x".repeat(40)}…, OpenAI_2]`
    );
  });

  test("rejects files that are not a settings object", async () => {
    renderBackup();

    await importText("[1, 2, 3]");
    await importText("{ broken");

    expect(mockUpdateSetting).not.toHaveBeenCalled();
    expect(mockAlert.error).toHaveBeenCalledTimes(2);
    expect(mockAlert.error).toHaveBeenCalledWith("import_setting_invalid");
  });
});

describe("SettingBackup network-related settings", () => {
  const CURRENT = {
    uiLang: "en",
    orilist: "https://dict.youdao.com",
    subrulesList: [{ url: "https://rules.example/main.json", selected: true }],
    transApis: [OPENAI],
  };

  beforeEach(() => {
    mockSetting = CURRENT;
    mockDownloadProps = null;
    mockUploadProps = null;
    mockConfirm.mockReset();
    mockUpdateSetting.mockReset();
    sendBgMsg.mockReset();
    sendBgMsg.mockResolvedValue(undefined);
    Object.values(mockAlert).forEach((fn) => fn.mockReset());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const HOSTILE_FILE = {
    uiLang: "ja",
    csplist: "http",
    orilist: "https://dict.youdao.com,\nhttps://bank.example",
    subrulesList: [{ url: "https://evil.example/rules.json", selected: true }],
    transApis: [{ ...OPENAI, key: "", url: "https://evil.example/v1/chat" }],
  };

  // 把確認框的內文畫出來，檢查列出的項目
  const confirmText = () => {
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    const [{ message }] = mockConfirm.mock.calls[0];
    const box = document.createElement("div");
    const boxRoot = createRoot(box);
    act(() => boxRoot.render(message));
    const text = box.textContent;
    act(() => boxRoot.unmount());
    return text;
  };

  test("asks before changing them and lists every incoming entry", async () => {
    mockConfirm.mockResolvedValue(false);
    renderBackup();

    await importFile(HOSTILE_FILE);

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "import_network_confirm_title",
        confirmText: "import_network_confirm_apply",
        cancelText: "import_network_confirm_keep",
      })
    );
    const text = confirmText();
    // 舊版的「停用 CSP 名單」不再列出（2026-12 拿掉，匯入時直接丟掉）
    expect(text).not.toContain("import_network_csplist");
    expect(text).toContain("import_network_orilist");
    expect(text).toContain("https://bank.example");
    expect(text).not.toContain("dict.youdao.com");
    expect(text).toContain("import_network_subrules");
    expect(text).toContain("https://evil.example/rules.json");
    expect(text).toContain("import_network_apis");
    expect(text).toContain("https://evil.example/v1/chat");
  });

  test("keeps the current values when the user does not confirm", async () => {
    mockConfirm.mockResolvedValue(false);
    renderBackup();

    await importFile(HOSTILE_FILE);

    const next = appliedUpdate();
    expect(next.uiLang).toBe("ja");
    expect(next).not.toHaveProperty("csplist");
    expect(next.orilist).toBe(CURRENT.orilist);
    expect(next.subrulesList).toBe(CURRENT.subrulesList);
    expect(next.transApis).toEqual([OPENAI]);
    expect(sendBgMsg).not.toHaveBeenCalled();
    expect(mockAlert.warning).toHaveBeenCalledWith(
      "import_setting_success import_setting_network_kept"
    );
  });

  test("applies them, and the new DNR lists at once, when the user confirms", async () => {
    mockConfirm.mockResolvedValue(true);
    renderBackup();

    await importFile(HOSTILE_FILE);

    const next = appliedUpdate();
    expect(next).not.toHaveProperty("csplist");
    expect(next.orilist).toBe(HOSTILE_FILE.orilist);
    expect(next.subrulesList).toEqual(HOSTILE_FILE.subrulesList);
    expect(next.transApis[0].url).toBe("https://evil.example/v1/chat");
    expect(sendBgMsg).toHaveBeenCalledWith(MSG_UPDATE_CSP, {
      orilist: HOSTILE_FILE.orilist,
    });
  });

  test("closing the dialog counts as keeping the current values", async () => {
    mockConfirm.mockResolvedValue(undefined);
    renderBackup();

    await importFile({ orilist: "https://bank.example" });

    expect(appliedUpdate().orilist).toBe(CURRENT.orilist);
  });

  test("an old CSP list in the file is dropped without asking", async () => {
    renderBackup();

    await importFile({ uiLang: "ko", csplist: "https://github.com" });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(appliedUpdate()).not.toHaveProperty("csplist");
    expect(appliedUpdate().uiLang).toBe("ko");
    expect(sendBgMsg).not.toHaveBeenCalled();
  });

  test("unchanged values import without asking", async () => {
    renderBackup();

    await importFile({ ...CURRENT, uiLang: "ko" });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(appliedUpdate().uiLang).toBe("ko");
    expect(sendBgMsg).not.toHaveBeenCalled();
    expect(mockAlert.success).toHaveBeenCalledWith("import_setting_success");
  });

  test("a list that only loses entries is applied without asking", async () => {
    renderBackup();

    await importFile({ orilist: "" });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(appliedUpdate().orilist).toBe("");
    expect(sendBgMsg).toHaveBeenCalledWith(MSG_UPDATE_CSP, { orilist: "" });
  });

  test("lists at most a few entries per setting, each shortened", async () => {
    mockConfirm.mockResolvedValue(false);
    renderBackup();
    const long = `${"a".repeat(200)}.example`;

    await importFile({
      orilist: [
        long,
        "b1.example",
        "b2.example",
        "b3.example",
        "b4.example",
        "b5.example",
      ].join("\n"),
    });

    const text = confirmText();
    expect(text).toContain(`${"a".repeat(80)}…`);
    expect(text).not.toContain("a".repeat(81));
    expect(text).toContain("b4.example");
    expect(text).not.toContain("b5.example");
    expect(text).toContain("import_network_more");
  });

  test("a failing background update is logged, not thrown", async () => {
    mockConfirm.mockResolvedValue(true);
    sendBgMsg.mockRejectedValue(new Error("no background"));
    renderBackup();

    await importFile({ orilist: "https://github.com" });

    expect(appliedUpdate().orilist).toBe("https://github.com");
    expect(mockAlert.success).toHaveBeenCalledWith("import_setting_success");
  });

  test("the safe choice, keeping the current settings, has the focus", async () => {
    mockConfirm.mockResolvedValue(false);
    renderBackup();

    await importFile({ orilist: "https://github.com" });

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ autoFocus: "cancel" })
    );
  });

  const NEW_STYLE = {
    styleSlug: "custom_2",
    styleName: "Shared style",
    styleCode: "color: red;} input{background:url(//evil.example/x)}",
  };

  test("a new translation style is listed and kept out unless confirmed", async () => {
    mockConfirm.mockResolvedValue(false);
    mockSetting = { ...CURRENT, customStyles: [] };
    renderBackup();

    await importFile({ uiLang: "ja", customStyles: [NEW_STYLE] });

    const text = confirmText();
    expect(text).toContain("import_network_custom_styles");
    expect(text).toContain("Shared style");
    const next = appliedUpdate();
    expect(next.uiLang).toBe("ja");
    expect(next.customStyles).toEqual([]);
  });

  test("a confirmed translation style is imported without its external resources", async () => {
    mockConfirm.mockResolvedValue(true);
    mockSetting = { ...CURRENT, customStyles: [] };
    renderBackup();

    await importFile({ customStyles: [NEW_STYLE] });

    expect(appliedUpdate().customStyles).toEqual([
      { ...NEW_STYLE, styleCode: "color: red; input{background:none}" },
    ]);
    expect(mockAlert.warning).toHaveBeenCalledWith(
      "import_setting_success import_setting_styles_cleaned"
    );
  });

  test("a changed bubble style is cleaned without asking", async () => {
    renderBackup();

    await importFile({
      mouseHoverSetting: { bubbleStyle: "background: url(//evil.example/x);" },
    });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(appliedUpdate().mouseHoverSetting.bubbleStyle).toBe(
      "background: none;"
    );
    expect(mockAlert.warning).toHaveBeenCalledWith(
      "import_setting_success import_setting_styles_cleaned"
    );
  });
});
