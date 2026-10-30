/**
 * 匯入提示用真實的文案與備援規則組字（不替換 useI18n）：
 * 中文、日文句子之間不能多出半形空格，英文、韓文句子之間要有一個空格。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import SettingBackup from "./SettingBackup";
import { getI18n } from "../../hooks/I18n";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mockAlert = { success: jest.fn(), error: jest.fn(), warning: jest.fn() };
jest.mock("../../hooks/Alert", () => ({
  useAlert: () => mockAlert,
}));

const mockConfirm = jest.fn();
jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => mockConfirm,
}));

let mockSetting;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockSetting,
    updateSetting: jest.fn(),
  }),
}));

jest.mock("../../libs/log", () => ({
  kissLog: jest.fn(),
  LogLevel: { INFO: { value: 1 } },
}));

let mockUploadProps;
jest.mock("./UploadButton", () => {
  return function UploadButton(props) {
    mockUploadProps = props;
    return null;
  };
});
jest.mock("./DownloadButton", () => {
  return function DownloadButton() {
    return null;
  };
});

const OPENAI = {
  apiSlug: "OpenAI",
  apiName: "OpenAI",
  apiType: "OpenAI",
  url: "https://api.openai.com/v1/chat/completions",
  key: "sk-openai-secret",
};

let container;
let root;

// 匯入一份把 OpenAI 改連到別處的檔案並確認套用，
// 會出現「已匯入」加「沒有沿用金鑰」兩句
async function importRedirectedApi(uiLang) {
  mockSetting = { uiLang, transApis: [OPENAI] };
  mockConfirm.mockResolvedValue(true);
  container = document.createElement("div");
  root = createRoot(container);
  act(() => {
    root.render(<SettingBackup />);
  });
  await act(async () => {
    await mockUploadProps.handleImport(
      JSON.stringify({
        transApis: [{ ...OPENAI, key: "", url: "https://other.example/v1" }],
      })
    );
  });
  const [message] = mockAlert.warning.mock.calls[0];
  return message;
}

const sentences = (uiLang) => [
  getI18n(uiLang, "import_setting_success"),
  getI18n(uiLang, "import_setting_keys_not_restored").replace("{0}", "OpenAI"),
];

describe("SettingBackup import notice wording", () => {
  beforeEach(() => {
    mockConfirm.mockReset();
    Object.values(mockAlert).forEach((fn) => fn.mockReset());
  });

  afterEach(() => {
    act(() => root.unmount());
  });

  test.each(["zh_TW", "zh", "ja"])(
    "%s sentences are joined without an ASCII space",
    async (uiLang) => {
      const message = await importRedirectedApi(uiLang);

      expect(message).toBe(sentences(uiLang).join(""));
      expect(message).not.toMatch(/[。．] /);
    }
  );

  test.each(["en", "ko"])(
    "%s sentences are joined with one space",
    async (uiLang) => {
      const message = await importRedirectedApi(uiLang);

      expect(message).toBe(sentences(uiLang).join(" "));
    }
  );
});
