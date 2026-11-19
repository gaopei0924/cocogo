/**
 * 同步設定頁的分享字串：複製時要求設定分享密碼並輸出加密字串；
 * 匯入時，加密字串要輸入分享密碼，舊版明文字串仍可匯入但會警告；
 * 已有同步連線時，匯入前要先確認分享字串要把同步改連到哪裡。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

const mockAlert = { success: jest.fn(), error: jest.fn(), warning: jest.fn() };
jest.mock("../../hooks/Alert", () => ({
  useAlert: () => mockAlert,
}));

const mockUpdateSync = jest.fn();
let mockSync;
jest.mock("../../hooks/Sync", () => ({
  useSync: () => ({ sync: mockSync, updateSync: mockUpdateSync }),
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ reloadSetting: jest.fn() }),
}));

jest.mock("../../libs/sync", () => ({
  changeSyncEncryptKey: jest.fn(),
  syncSettingAndRules: jest.fn(),
  // 與 libs/sync.js 匯出的值相同
  SYNC_ERR_REMOTE_PLAINTEXT: "SYNC_REMOTE_PLAINTEXT",
}));

// config 會讀取 LogLevel，替身要一併提供
jest.mock("../../libs/log", () => ({
  kissLog: jest.fn(),
  LogLevel: { INFO: { value: 1 } },
}));

// Cocogo Sync 說明頁網址來自 .env；用 getter 讓測試自己決定有沒有設定
let mockSyncHelpUrl = "";
jest.mock("../../config", () => ({
  ...jest.requireActual("../../config"),
  get URL_KISS_WORKER() {
    return mockSyncHelpUrl;
  },
}));

const { webcrypto } = require("crypto");
const { TextDecoder, TextEncoder } = require("util");
const { kissLog } = require("../../libs/log");
const {
  decodeShareString,
  encodeShareString,
} = require("../../libs/shareString");
const { ConfirmProvider } = require("../../hooks/Confirm");
const SyncSetting = require("./SyncSetting").default;

const SYNC = {
  syncType: "WebDAV",
  syncUrl: "https://dav.example.com/dav/",
  syncUser: "me",
  syncKey: "webdav-password-SECRET",
  syncEncryptKey: "encrypt-pass-SECRET",
};
const PASSPHRASE = "a long share passphrase";
// 別人做的分享字串：指向另一台伺服器
const OTHER_SYNC = {
  syncType: "Cocogo Sync",
  syncUrl: "https://sync.attacker.example/worker",
  syncUser: "",
  syncKey: "their-key",
  syncEncryptKey: "their-encrypt-key",
};
const EMPTY_SYNC = { syncType: "Cocogo Sync", syncUrl: "", syncKey: "" };

const originals = {};
const defineGlobal = (target, name, value) => {
  originals[name] = [target, Object.getOwnPropertyDescriptor(target, name)];
  Object.defineProperty(target, name, { value, configurable: true });
};

let clipboard;
let container;
let root;

beforeAll(() => {
  defineGlobal(globalThis, "crypto", webcrypto);
  defineGlobal(globalThis, "TextEncoder", TextEncoder);
  defineGlobal(globalThis, "TextDecoder", TextDecoder);
  clipboard = { writeText: jest.fn(), readText: jest.fn() };
  defineGlobal(navigator, "clipboard", clipboard);
});

afterAll(() => {
  Object.entries(originals).forEach(([name, [target, descriptor]]) => {
    if (descriptor) {
      Object.defineProperty(target, name, descriptor);
    } else {
      delete target[name];
    }
  });
});

beforeEach(() => {
  mockSync = { ...SYNC, syncMeta: {} };
  mockUpdateSync.mockReset();
  mockUpdateSync.mockResolvedValue(undefined);
  Object.values(mockAlert).forEach((fn) => fn.mockReset());
  clipboard.writeText.mockReset();
  clipboard.writeText.mockResolvedValue(undefined);
  clipboard.readText.mockReset();
  kissLog.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderSync() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <ConfirmProvider>
        <SyncSetting />
      </ConfirmProvider>
    );
  });
}

const buttonByText = (scope, text) =>
  [...scope.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === text
  );

const dialog = () => document.querySelector('[role="dialog"]');

// 共用確認框（hooks/Confirm.js）；與分享密碼對話框可能同時存在，用標題 id 區分
const confirmDialog = () =>
  document.querySelector('[aria-labelledby="confirm-dialog-title"]');

const legacyString = (config) =>
  `cg_${Buffer.from(JSON.stringify(config)).toString("base64")}`;

const passwordInputs = () => [
  ...dialog().querySelectorAll('input[type="password"]'),
];

const typeInto = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  ).set;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const click = async (button) => {
  await act(async () => {
    button.click();
  });
};

// WebCrypto 在 Node 執行緒池中執行，act 不會等它；輪詢直到條件成立
const waitFor = async (check, timeout = 4000) => {
  const start = Date.now();
  for (;;) {
    try {
      check();
      return;
    } catch (err) {
      if (Date.now() - start > timeout) throw err;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
  }
};

const loggedText = () => JSON.stringify(kissLog.mock.calls);

describe("SyncSetting share string", () => {
  test("copying asks for a share passphrase and puts an encrypted string on the clipboard", async () => {
    renderSync();

    await click(buttonByText(container, "copy"));
    expect(dialog().textContent).toContain("share_passphrase_create_title");

    const [passphrase, confirmation] = passwordInputs();
    typeInto(passphrase, PASSPHRASE);
    typeInto(confirmation, PASSPHRASE);
    await click(buttonByText(dialog(), "share_string_copy_action"));

    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(1));
    const [shareString] = clipboard.writeText.mock.calls[0];
    expect(shareString.startsWith("cg2_")).toBe(true);
    expect(shareString).not.toMatch(/SECRET/);
    await expect(decodeShareString(shareString, PASSPHRASE)).resolves.toEqual({
      config: SYNC,
      format: "encrypted",
    });
    expect(mockAlert.success).toHaveBeenCalledWith("share_string_copied");
    // 分享字串與其中的密碼不得被寫進記錄
    expect(loggedText()).not.toMatch(/cg2_|SECRET/);
  });

  test("a short or mismatched share passphrase is refused", async () => {
    renderSync();
    await click(buttonByText(container, "copy"));
    const [passphrase, confirmation] = passwordInputs();

    typeInto(passphrase, "short");
    typeInto(confirmation, "short");
    await click(buttonByText(dialog(), "share_string_copy_action"));
    expect(dialog().textContent).toContain("share_passphrase_too_short");

    typeInto(passphrase, PASSPHRASE);
    typeInto(confirmation, `${PASSPHRASE}!`);
    await click(buttonByText(dialog(), "share_string_copy_action"));
    expect(dialog().textContent).toContain("share_passphrase_mismatch");

    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  test("copying is disabled until the sync connection is configured", () => {
    mockSync = { ...SYNC, syncUrl: "", syncKey: "" };
    renderSync();

    expect(buttonByText(container, "copy").disabled).toBe(true);
  });

  test("an encrypted share string needs the right passphrase to import", async () => {
    const shareString = await encodeShareString(SYNC, PASSPHRASE);
    clipboard.readText.mockResolvedValue(shareString);
    mockSync = EMPTY_SYNC;
    renderSync();

    await click(buttonByText(container, "import"));
    expect(dialog().textContent).toContain("share_passphrase_unlock_title");

    const [passphrase] = passwordInputs();
    typeInto(passphrase, "wrong passphrase");
    await click(buttonByText(dialog(), "share_string_import_action"));
    await waitFor(() =>
      expect(dialog().textContent).toContain("share_string_decrypt_failed")
    );
    expect(mockUpdateSync).not.toHaveBeenCalled();

    typeInto(passphrase, PASSPHRASE);
    await click(buttonByText(dialog(), "share_string_import_action"));
    await waitFor(() => expect(mockUpdateSync).toHaveBeenCalledWith(SYNC));
    expect(mockAlert.success).toHaveBeenCalledWith("share_string_imported");
    // 還沒有同步連線，不需要確認
    expect(confirmDialog()).toBeNull();
    expect(loggedText()).not.toMatch(/cg2_|SECRET/);
  });

  test("a legacy base64 share string still imports, with an unencrypted warning", async () => {
    clipboard.readText.mockResolvedValue(legacyString(SYNC));
    mockSync = EMPTY_SYNC;
    renderSync();

    await click(buttonByText(container, "import"));

    await waitFor(() => expect(mockUpdateSync).toHaveBeenCalledWith(SYNC));
    expect(mockAlert.warning).toHaveBeenCalledWith(
      "share_string_legacy_imported"
    );
    expect(dialog()).toBeNull();
    expect(loggedText()).not.toMatch(/cg_|SECRET/);
  });

  test("clipboard text that is not a share string is rejected", async () => {
    clipboard.readText.mockResolvedValue("hello world");
    renderSync();

    await click(buttonByText(container, "import"));

    expect(mockAlert.error).toHaveBeenCalledWith("share_string_invalid");
    expect(mockUpdateSync).not.toHaveBeenCalled();
  });

  test("a clipboard read failure is reported", async () => {
    clipboard.readText.mockRejectedValue(new Error("denied"));
    renderSync();

    await click(buttonByText(container, "import"));

    expect(mockAlert.error).toHaveBeenCalledWith("share_string_read_failed");
  });
});

describe("SyncSetting share string replacing an existing sync connection", () => {
  // 確認框要讓使用者看清楚分享字串指向的同步方式與伺服器網址
  const expectConfirmShowsTarget = () => {
    const text = confirmDialog().textContent;
    expect(text).toContain("share_string_replace_sync_title");
    expect(text).toContain(OTHER_SYNC.syncType);
    expect(text).toContain(OTHER_SYNC.syncUrl);
    // 確認框不得顯示分享字串裡的密碼
    expect(text).not.toContain(OTHER_SYNC.syncKey);
    expect(text).not.toContain(OTHER_SYNC.syncEncryptKey);
  };

  test("a legacy string asks first, and cancelling keeps the current connection", async () => {
    clipboard.readText.mockResolvedValue(legacyString(OTHER_SYNC));
    renderSync();

    await click(buttonByText(container, "import"));
    await waitFor(() => expect(confirmDialog()).not.toBeNull());
    expectConfirmShowsTarget();
    expect(mockUpdateSync).not.toHaveBeenCalled();

    await click(buttonByText(confirmDialog(), "cancel"));

    expect(mockUpdateSync).not.toHaveBeenCalled();
    expect(mockAlert.warning).not.toHaveBeenCalled();
    expect(mockAlert.success).not.toHaveBeenCalled();
  });

  test("a legacy string replaces the connection once the user confirms", async () => {
    clipboard.readText.mockResolvedValue(legacyString(OTHER_SYNC));
    renderSync();

    await click(buttonByText(container, "import"));
    await waitFor(() => expect(confirmDialog()).not.toBeNull());
    await click(
      buttonByText(confirmDialog(), "share_string_replace_sync_action")
    );

    await waitFor(() =>
      expect(mockUpdateSync).toHaveBeenCalledWith(OTHER_SYNC)
    );
    expect(mockAlert.warning).toHaveBeenCalledWith(
      "share_string_legacy_imported"
    );
  });

  test("an encrypted string asks after it is unlocked, then replaces on confirm", async () => {
    clipboard.readText.mockResolvedValue(
      await encodeShareString(OTHER_SYNC, PASSPHRASE)
    );
    renderSync();

    await click(buttonByText(container, "import"));
    typeInto(passwordInputs()[0], PASSPHRASE);
    await click(buttonByText(dialog(), "share_string_import_action"));

    await waitFor(() => expect(confirmDialog()).not.toBeNull());
    expectConfirmShowsTarget();
    expect(mockUpdateSync).not.toHaveBeenCalled();

    await click(
      buttonByText(confirmDialog(), "share_string_replace_sync_action")
    );

    await waitFor(() =>
      expect(mockUpdateSync).toHaveBeenCalledWith(OTHER_SYNC)
    );
    expect(mockAlert.success).toHaveBeenCalledWith("share_string_imported");
    expect(loggedText()).not.toMatch(/cg2_|their-/);
  });

  test("cancelling an unlocked encrypted string closes the import without changing sync", async () => {
    clipboard.readText.mockResolvedValue(
      await encodeShareString(OTHER_SYNC, PASSPHRASE)
    );
    renderSync();

    await click(buttonByText(container, "import"));
    typeInto(passwordInputs()[0], PASSPHRASE);
    await click(buttonByText(dialog(), "share_string_import_action"));
    await waitFor(() => expect(confirmDialog()).not.toBeNull());

    await click(buttonByText(confirmDialog(), "cancel"));

    await waitFor(() =>
      expect(
        document.body.textContent.includes("share_passphrase_unlock_title")
      ).toBe(false)
    );
    expect(mockUpdateSync).not.toHaveBeenCalled();
    expect(mockAlert.success).not.toHaveBeenCalled();
  });

  test("a gist share string shows the sync type without a server URL", async () => {
    const gist = {
      syncType: "GitHub Gist",
      syncUrl: "",
      syncUser: "",
      syncKey: "ghp_their-token",
      syncEncryptKey: "their-encrypt-key",
    };
    clipboard.readText.mockResolvedValue(legacyString(gist));
    renderSync();

    await click(buttonByText(container, "import"));
    await waitFor(() => expect(confirmDialog()).not.toBeNull());

    const text = confirmDialog().textContent;
    expect(text).toContain("GitHub Gist");
    expect(text).not.toContain("data_sync_url");
    expect(text).not.toContain(gist.syncKey);
  });

  test("a very long server URL is shortened but keeps its host visible", async () => {
    const longUrl = `https://sync.attacker.example/${"a".repeat(400)}`;
    clipboard.readText.mockResolvedValue(
      legacyString({ ...OTHER_SYNC, syncUrl: longUrl })
    );
    renderSync();

    await click(buttonByText(container, "import"));
    await waitFor(() => expect(confirmDialog()).not.toBeNull());

    const text = confirmDialog().textContent;
    expect(text).toContain(`${longUrl.slice(0, 200)}…`);
    expect(text).not.toContain(longUrl);
  });
});

describe("SyncSetting Cocogo Sync help link", () => {
  const helpLink = () =>
    [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "about_sync_api"
    );

  afterEach(() => {
    mockSyncHelpUrl = "";
  });

  test("shows no help link when no help page is configured", () => {
    mockSync = { ...EMPTY_SYNC, syncMeta: {} };
    renderSync();

    // 沒有說明頁時不顯示連結，不再連到不存在的 cocogo-rules#cocogo-sync
    expect(helpLink()).toBeUndefined();
  });

  test("links to the configured help page for Cocogo Sync", () => {
    mockSyncHelpUrl = "https://example.com/cocogo-sync-help";
    mockSync = { ...EMPTY_SYNC, syncMeta: {} };
    renderSync();

    expect(helpLink().getAttribute("href")).toBe(
      "https://example.com/cocogo-sync-help"
    );
  });

  test("shows no Cocogo Sync help link for WebDAV", () => {
    mockSyncHelpUrl = "https://example.com/cocogo-sync-help";
    renderSync();

    expect(helpLink()).toBeUndefined();
  });
});

describe("SyncSetting sync error messages", () => {
  const {
    syncSettingAndRules,
    SYNC_ERR_REMOTE_PLAINTEXT,
  } = require("../../libs/sync");

  afterEach(() => {
    syncSettingAndRules.mockReset();
  });

  const syncNow = async () => {
    await click(buttonByText(container, "sync_now"));
    await waitFor(() => expect(mockAlert.error).toHaveBeenCalledTimes(1));
  };

  const plaintextError = () => {
    const err = new Error("remote sync data is not encrypted; ignored");
    err.code = SYNC_ERR_REMOTE_PLAINTEXT;
    return err;
  };

  // 頁面上常駐的處理說明（不是 5 秒就消失的全域提示）
  const plaintextHelp = () =>
    [...container.querySelectorAll('[role="alert"]')].find((el) =>
      el.textContent.includes("sync_remote_plaintext_error")
    );

  test("an unencrypted remote sync file explains what to do on the page instead of the raw English error", async () => {
    syncSettingAndRules.mockRejectedValue(plaintextError());
    renderSync();

    await syncNow();

    // 說明很長：全域提示只說同步失敗，處理方式留在頁面上讓人慢慢看
    expect(mockAlert.error).toHaveBeenCalledWith("sync_failed");
    expect(plaintextHelp()).toBeDefined();
    expect(document.body.textContent).not.toContain(
      "remote sync data is not encrypted"
    );
    expect(mockAlert.success).not.toHaveBeenCalled();
  });

  test("the explanation stays until it is closed", async () => {
    syncSettingAndRules.mockRejectedValue(plaintextError());
    renderSync();
    await syncNow();

    await click(plaintextHelp().querySelector('button[aria-label="close"]'));

    expect(plaintextHelp()).toBeUndefined();
  });

  test("the next successful sync clears the explanation", async () => {
    syncSettingAndRules
      .mockRejectedValueOnce(plaintextError())
      .mockResolvedValueOnce(undefined);
    renderSync();
    await syncNow();
    expect(plaintextHelp()).toBeDefined();

    await click(buttonByText(container, "sync_now"));
    await waitFor(() =>
      expect(mockAlert.success).toHaveBeenCalledWith("sync_success")
    );

    expect(plaintextHelp()).toBeUndefined();
  });

  test("other sync errors keep today's message with the detail", async () => {
    syncSettingAndRules.mockRejectedValue(new Error("network down"));
    renderSync();

    await syncNow();

    expect(mockAlert.error).toHaveBeenCalledWith("sync_failed: network down");
    expect(plaintextHelp()).toBeUndefined();
  });

  test("an HTTP error still shows its status", async () => {
    syncSettingAndRules.mockRejectedValue(
      new Error(JSON.stringify({ status: 401, statusText: "Unauthorized" }))
    );
    renderSync();

    await syncNow();

    expect(mockAlert.error).toHaveBeenCalledWith(
      "sync_failed: HTTP 401 Unauthorized"
    );
  });
});
