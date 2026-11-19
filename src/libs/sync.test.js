jest.mock("../config", () => ({
  APP_LCNAME: "kiss-translator",
  KV_SETTING_KEY: "kiss-setting_v2.json",
  KV_RULES_KEY: "kiss-rules_v2.json",
  KV_WORDS_KEY: "kiss-words.json",
  KV_RULES_SHARE_KEY: "kiss-rules-share_v2.json",
  KV_SALT_SHARE: "share-salt",
  OPT_SYNCTYPE_WEBDAV: "WebDAV",
  OPT_SYNCTYPE_GIST: "GitHub Gist",
}));

jest.mock("./storage", () => ({
  getSyncWithDefault: jest.fn(),
  putSync: jest.fn(),
  getSettingWithDefault: jest.fn(),
  getRulesWithDefault: jest.fn(),
  getWordsWithDefault: jest.fn(),
  setSetting: jest.fn(),
  setRules: jest.fn(),
  setWords: jest.fn(),
}));

jest.mock("../apis", () => ({
  apiSyncData: jest.fn(),
  apiCreateGist: jest.fn(),
  apiListGists: jest.fn(),
  apiGetGist: jest.fn(),
  apiUpdateGistFile: jest.fn(),
  apiFetchText: jest.fn(),
}));

jest.mock("./utils", () => ({
  sha256: jest.fn(),
  removeEndchar: jest.fn((value) => value.replace(/\/$/, "")),
}));

jest.mock("webdav", () => ({
  createClient: jest.fn(),
  getPatcher: jest.fn(() => ({
    patch: jest.fn(),
  })),
}));

jest.mock("./fetch", () => ({
  fetchPatcher: jest.fn(),
}));

jest.mock("./log", () => ({
  kissLog: jest.fn(),
}));

jest.mock("./syncCrypto", () => ({
  encryptSyncValue: jest.fn(),
  decryptSyncValue: jest.fn(),
}));

import {
  SYNC_ERR_REMOTE_PLAINTEXT,
  changeSyncEncryptKey,
  syncData,
  syncSettingAndRules,
  trySyncRules,
} from "./sync";
import {
  apiCreateGist,
  apiGetGist,
  apiListGists,
  apiSyncData,
  apiUpdateGistFile,
} from "../apis";
import {
  getSettingWithDefault,
  getRulesWithDefault,
  getSyncWithDefault,
  getWordsWithDefault,
  putSync,
  setRules,
  setSetting,
  setWords,
} from "./storage";
import { decryptSyncValue, encryptSyncValue } from "./syncCrypto";
import { createClient, getPatcher } from "webdav";

const SYNC_DESCRIPTION = "kiss translator sync files";
const SYNC_KEY = "github-token";
const SYNC_ENCRYPT_KEY = "sync-encrypt-passphrase";
const NEW_SYNC_ENCRYPT_KEY = "new-sync-encrypt-passphrase";
const SETTING_KEY = "kiss-setting_v2.json";
const RULES_KEY = "kiss-rules_v2.json";
const WORDS_KEY = "kiss-words.json";

const gistFileContent = (value, updateAt) =>
  JSON.stringify({
    key: SETTING_KEY,
    value: JSON.stringify(value),
    updateAt,
  });

const encryptedGistFileContent = (value, updateAt) =>
  JSON.stringify({
    key: SETTING_KEY,
    value: `cipher:${Buffer.from(JSON.stringify(value)).toString("base64")}`,
    updateAt,
  });

// 攻擊情境：能寫入同步空間的人（WebDAV/Worker 營運者、外洩的 Gist token、
// http:// 中間人）塞進一份「未加密」且時間戳極新的規則，想讓它被套用成受信任規則
const PLANTED_RULES = [{ pattern: "*", injectJs: "x" }];
const PLANTED_UPDATE_AT = 9e12;
const plainSyncPayload = (key, value, updateAt) => ({
  key,
  value: JSON.stringify(value),
  updateAt,
});

// 與真正的 syncCrypto 一致：不是密文封包的 value 會原樣回傳並標記 encrypted=false
const mockDecryptLikeSyncCrypto = () =>
  decryptSyncValue.mockImplementation((value) => {
    if (typeof value === "string" && value.startsWith("bad-cipher:")) {
      return Promise.reject(new Error("decrypt failed"));
    }
    if (typeof value === "string" && value.startsWith("cipher:")) {
      return Promise.resolve({
        value: Buffer.from(value.slice("cipher:".length), "base64").toString(),
        encrypted: true,
      });
    }
    return Promise.resolve({ value, encrypted: false });
  });

describe("WebDAV sync", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getPatcher.mockReturnValue({ patch: jest.fn() });
    encryptSyncValue.mockImplementation((value) =>
      Promise.resolve(`cipher:${Buffer.from(value).toString("base64")}`)
    );
    mockDecryptLikeSyncCrypto();
  });

  test("applies different remote data with an equal initial timestamp", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "WebDAV",
      syncUrl: "https://dav.example.com",
      syncUser: "user",
      syncKey: "password",
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {},
    });
    const client = {
      exists: jest.fn().mockResolvedValue(true),
      getFileContents: jest.fn().mockResolvedValue(
        JSON.stringify({
          key: SETTING_KEY,
          value: `cipher:${Buffer.from(
            JSON.stringify({ remote: true })
          ).toString("base64")}`,
          updateAt: 0,
        })
      ),
      putFileContents: jest.fn(),
    };
    createClient.mockReturnValue(client);

    const result = await syncData(SETTING_KEY, { local: true });

    expect(client.putFileContents).not.toHaveBeenCalled();
    expect(result).toEqual({ value: { remote: true }, isNew: true });
  });

  test("does not mark equal-timestamp legacy remote data as new after a prior sync", async () => {
    const remoteLegacySetting = {
      version: 1,
      transApis: [{ systemPrompt: "legacy inline prompt" }],
    };
    const localMigratedSetting = {
      version: 3,
      prompts: [{ slug: "migrated-prompt" }],
      transApis: [{ batchPromptSlug: "migrated-prompt" }],
    };
    getSyncWithDefault.mockResolvedValue({
      syncType: "WebDAV",
      syncUrl: "https://dav.example.com",
      syncUser: "user",
      syncKey: "password",
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 100,
          syncAt: 1,
        },
      },
    });
    const client = {
      exists: jest.fn().mockResolvedValue(true),
      getFileContents: jest.fn().mockResolvedValue(
        JSON.stringify({
          key: SETTING_KEY,
          value: `cipher:${Buffer.from(
            JSON.stringify(remoteLegacySetting)
          ).toString("base64")}`,
          updateAt: 100,
        })
      ),
      putFileContents: jest.fn(),
    };
    createClient.mockReturnValue(client);

    const result = await syncData(SETTING_KEY, localMigratedSetting);

    expect(client.putFileContents).not.toHaveBeenCalled();
    expect(result.isNew).toBe(false);
  });

  test("🔒 rejects newer plaintext WebDAV data instead of applying or re-uploading it", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "WebDAV",
      syncUrl: "https://dav.example.com",
      syncUser: "user",
      syncKey: "password",
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [RULES_KEY]: {
          updateAt: 1,
          syncAt: 1,
        },
      },
    });
    const client = {
      exists: jest.fn().mockResolvedValue(true),
      getFileContents: jest
        .fn()
        .mockResolvedValue(
          JSON.stringify(
            plainSyncPayload(RULES_KEY, PLANTED_RULES, PLANTED_UPDATE_AT)
          )
        ),
      putFileContents: jest.fn(),
    };
    createClient.mockReturnValue(client);

    await expect(syncData(RULES_KEY, [])).rejects.toThrow(/not encrypted/);

    expect(client.putFileContents).not.toHaveBeenCalled();
    expect(putSync).not.toHaveBeenCalled();
  });

  test("🔒 changing the passphrase skips a plaintext WebDAV remote and overwrites it with local data", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "WebDAV",
      syncUrl: "https://dav.example.com",
      syncUser: "user",
      syncKey: "password",
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: { updateAt: 5, syncAt: 1 },
        [RULES_KEY]: { updateAt: 5, syncAt: 1 },
        [WORDS_KEY]: { updateAt: 5, syncAt: 1 },
      },
    });
    getSettingWithDefault.mockResolvedValue({ setting: true });
    getRulesWithDefault.mockResolvedValue([{ pattern: "local" }]);
    getWordsWithDefault.mockResolvedValue({ hello: true });
    const rulesFile = `/kiss-translator/${RULES_KEY}`;
    const client = {
      // 只有規則檔存在，而且是被塞進來的明文
      exists: jest.fn((path) =>
        Promise.resolve(path === "/kiss-translator" || path === rulesFile)
      ),
      createDirectory: jest.fn(),
      getFileContents: jest
        .fn()
        .mockResolvedValue(
          JSON.stringify(
            plainSyncPayload(RULES_KEY, PLANTED_RULES, PLANTED_UPDATE_AT)
          )
        ),
      putFileContents: jest.fn(),
    };
    createClient.mockReturnValue(client);

    await changeSyncEncryptKey(NEW_SYNC_ENCRYPT_KEY);

    expect(setRules).not.toHaveBeenCalled();
    const rulesUploads = client.putFileContents.mock.calls.filter(
      ([filename]) => filename === rulesFile
    );
    // 預先同步那一輪被拒收、不回寫；只有強制回寫那一次把本機規則用新口令加密蓋上去
    expect(rulesUploads).toHaveLength(1);
    const uploaded = JSON.parse(rulesUploads[0][1]);
    expect(
      JSON.parse(
        Buffer.from(uploaded.value.slice("cipher:".length), "base64").toString()
      )
    ).toEqual([{ pattern: "local" }]);
    expect(encryptSyncValue).toHaveBeenCalledWith(
      JSON.stringify([{ pattern: "local" }]),
      NEW_SYNC_ENCRYPT_KEY
    );
    client.putFileContents.mock.calls.forEach(([, content]) =>
      expect(content).not.toContain("injectJs")
    );
    expect(putSync).toHaveBeenLastCalledWith({
      syncEncryptKey: NEW_SYNC_ENCRYPT_KEY,
    });
  });
});

describe("Worker sync", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    encryptSyncValue.mockImplementation((value) =>
      Promise.resolve(`cipher:${Buffer.from(value).toString("base64")}`)
    );
    mockDecryptLikeSyncCrypto();
    getSyncWithDefault.mockResolvedValue({
      syncType: "Worker",
      syncUrl: "https://worker.example.com/",
      syncKey: "worker-key",
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [RULES_KEY]: {
          updateAt: 1,
          syncAt: 1,
        },
      },
    });
  });

  test("applies newer encrypted Worker data", async () => {
    apiSyncData.mockResolvedValue({
      key: RULES_KEY,
      value: `cipher:${Buffer.from(JSON.stringify([{ pattern: "a" }])).toString(
        "base64"
      )}`,
      updateAt: 50,
    });

    const result = await syncData(RULES_KEY, []);

    expect(result).toEqual({ value: [{ pattern: "a" }], isNew: true });
  });

  test("🔒 rejects newer plaintext Worker data instead of applying or re-uploading it", async () => {
    apiSyncData.mockResolvedValue(
      plainSyncPayload(RULES_KEY, PLANTED_RULES, PLANTED_UPDATE_AT)
    );

    await expect(syncData(RULES_KEY, [])).rejects.toThrow(/not encrypted/);

    // 只有原本那一次同步請求，沒有把攻擊者資料加密後再回寫
    expect(apiSyncData).toHaveBeenCalledTimes(1);
    expect(putSync).not.toHaveBeenCalled();
  });

  test("🔒 the plaintext rejection carries a fixed error code", async () => {
    apiSyncData.mockResolvedValue(
      plainSyncPayload(RULES_KEY, PLANTED_RULES, PLANTED_UPDATE_AT)
    );

    // 修改口令（以及之後的設定頁提示）靠這個代碼辨識「可以安全用本機資料蓋掉」的拒收
    expect(SYNC_ERR_REMOTE_PLAINTEXT).toEqual(expect.any(String));
    await expect(syncData(RULES_KEY, [])).rejects.toMatchObject({
      code: SYNC_ERR_REMOTE_PLAINTEXT,
    });
  });

  test("🔒 trySyncRules logs plaintext remote rules and never stores them", async () => {
    const { kissLog } = jest.requireMock("./log");
    getRulesWithDefault.mockResolvedValue([{ pattern: "local" }]);
    apiSyncData.mockResolvedValue(
      plainSyncPayload(RULES_KEY, PLANTED_RULES, PLANTED_UPDATE_AT)
    );

    await trySyncRules();

    expect(setRules).not.toHaveBeenCalled();
    expect(putSync).not.toHaveBeenCalled();
    expect(kissLog).toHaveBeenCalledWith(
      "sync user rules",
      expect.stringMatching(/not encrypted/)
    );
  });
});

describe("GitHub Gist sync", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    encryptSyncValue.mockImplementation((value) =>
      Promise.resolve(`cipher:${Buffer.from(value).toString("base64")}`)
    );
    mockDecryptLikeSyncCrypto();
    jest.spyOn(Date, "now").mockReturnValue(1000);
  });

  afterEach(() => {
    Date.now.mockRestore();
  });

  test("skips sync when encryption passphrase is missing", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: "",
      syncMeta: {},
    });

    const result = await syncData(SETTING_KEY, { local: true });

    expect(result).toBeUndefined();
    expect(apiGetGist).not.toHaveBeenCalled();
    expect(encryptSyncValue).not.toHaveBeenCalled();
  });

  test("reuses the newest existing fixed-description gist when syncUrl is empty", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 100,
          syncAt: 1,
        },
      },
    });
    apiListGists.mockResolvedValue([
      {
        id: "legacy-timestamped",
        description: `${SYNC_DESCRIPTION}-1780891711256`,
        updated_at: "2026-06-08T01:00:00Z",
      },
      {
        id: "fixed-old",
        description: SYNC_DESCRIPTION,
        updated_at: "2026-06-08T02:00:00Z",
      },
      {
        id: "fixed-new",
        description: SYNC_DESCRIPTION,
        updated_at: "2026-06-08T03:00:00Z",
      },
    ]);
    apiGetGist.mockResolvedValue({
      files: {
        [SETTING_KEY]: {
          content: encryptedGistFileContent({ remote: true }, 200),
        },
      },
    });

    const result = await syncData(SETTING_KEY, { local: true });

    expect(apiCreateGist).not.toHaveBeenCalled();
    expect(apiGetGist).toHaveBeenCalledWith("fixed-new", SYNC_KEY);
    expect(putSync).toHaveBeenNthCalledWith(1, { syncUrl: "fixed-new" });
    expect(result).toEqual({ value: { remote: true }, isNew: true });
  });

  test("creates one fixed-description gist when syncUrl is empty and none exists", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {},
    });
    apiListGists.mockResolvedValue([]);
    apiCreateGist.mockResolvedValue({ id: "created-gist" });

    const result = await syncData(SETTING_KEY, { local: true });

    expect(apiCreateGist).toHaveBeenCalledWith(
      SYNC_KEY,
      {
        key: SETTING_KEY,
        content: JSON.stringify(
          {
            key: SETTING_KEY,
            value: `cipher:${Buffer.from(
              JSON.stringify({ local: true })
            ).toString("base64")}`,
            updateAt: 0,
          },
          null,
          2
        ),
      },
      SYNC_DESCRIPTION
    );
    expect(putSync).toHaveBeenNthCalledWith(1, { syncUrl: "created-gist" });
    expect(encryptSyncValue).toHaveBeenCalledWith(
      JSON.stringify({ local: true }),
      SYNC_ENCRYPT_KEY
    );
    expect(encryptSyncValue).not.toHaveBeenCalledWith(
      expect.any(String),
      SYNC_KEY
    );
    expect(result).toEqual({ value: { local: true }, isNew: false });
  });

  test("returns remote value when an existing gist file is newer", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "https://gist.github.com/example/existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 10,
          syncAt: 1,
        },
      },
    });
    apiGetGist.mockResolvedValue({
      files: {
        [SETTING_KEY]: {
          content: encryptedGistFileContent({ remote: true }, 50),
        },
      },
    });

    const result = await syncData(SETTING_KEY, { local: true });

    expect(apiListGists).not.toHaveBeenCalled();
    expect(apiUpdateGistFile).not.toHaveBeenCalled();
    expect(result).toEqual({ value: { remote: true }, isNew: true });
  });

  test("decrypts encrypted remote value when an existing gist file is newer", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 10,
          syncAt: 1,
        },
      },
    });
    apiGetGist.mockResolvedValue({
      files: {
        [SETTING_KEY]: {
          content: encryptedGistFileContent({ remote: true }, 50),
        },
      },
    });

    const result = await syncData(SETTING_KEY, { local: true });

    expect(apiUpdateGistFile).not.toHaveBeenCalled();
    expect(decryptSyncValue).toHaveBeenCalledWith(
      expect.any(String),
      SYNC_ENCRYPT_KEY
    );
    expect(decryptSyncValue).not.toHaveBeenCalledWith(
      expect.any(String),
      SYNC_KEY
    );
    expect(result).toEqual({ value: { remote: true }, isNew: true });
  });

  test("🔒 rejects newer plaintext gist data instead of applying or migrating it", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [RULES_KEY]: {
          updateAt: 10,
          syncAt: 1,
        },
      },
    });
    apiGetGist.mockResolvedValue({
      files: {
        [RULES_KEY]: {
          content: JSON.stringify(
            plainSyncPayload(RULES_KEY, PLANTED_RULES, PLANTED_UPDATE_AT)
          ),
        },
      },
    });

    await expect(syncData(RULES_KEY, [])).rejects.toThrow(/not encrypted/);

    expect(apiUpdateGistFile).not.toHaveBeenCalled();
    expect(putSync).not.toHaveBeenCalledWith({
      syncMeta: expect.anything(),
    });
  });

  test("🔒 a rejected plaintext gist setting never reaches setSetting", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 10,
          syncAt: 1,
        },
      },
    });
    getSettingWithDefault.mockResolvedValue({ local: true });
    apiGetGist.mockResolvedValue({
      files: {
        [SETTING_KEY]: {
          content: gistFileContent({ remote: true }, PLANTED_UPDATE_AT),
        },
      },
    });

    await expect(syncSettingAndRules()).rejects.toThrow(/not encrypted/);

    expect(setSetting).not.toHaveBeenCalled();
    expect(apiUpdateGistFile).not.toHaveBeenCalled();
  });

  test("patches the existing gist file when local data is newer", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 200,
          syncAt: 1,
        },
      },
    });
    apiGetGist.mockResolvedValue({
      files: {
        [SETTING_KEY]: {
          content: gistFileContent({ remote: true }, 100),
        },
      },
    });

    const result = await syncData(SETTING_KEY, { local: true });

    expect(apiUpdateGistFile).toHaveBeenCalledWith(
      "existing-gist",
      SYNC_KEY,
      SETTING_KEY,
      JSON.stringify(
        {
          key: SETTING_KEY,
          value: `cipher:${Buffer.from(
            JSON.stringify({ local: true })
          ).toString("base64")}`,
          updateAt: 200,
        },
        null,
        2
      )
    );
    expect(result).toEqual({ value: { local: true }, isNew: false });
  });

  test("replaces older legacy plaintext gist data with encrypted local content", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 200,
          syncAt: 1,
        },
      },
    });
    apiGetGist.mockResolvedValue({
      files: {
        [SETTING_KEY]: {
          content: gistFileContent({ remote: true }, 100),
        },
      },
    });

    await syncData(SETTING_KEY, { local: true });

    const uploadedContent = apiUpdateGistFile.mock.calls[0][3];
    expect(uploadedContent).not.toContain('"local":true');
    expect(JSON.parse(uploadedContent).value).toMatch(/^cipher:/);
  });

  test("stops setting sync when encrypted remote data cannot be decrypted", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 10,
          syncAt: 1,
        },
      },
    });
    getSettingWithDefault.mockResolvedValue({ local: true });
    apiGetGist.mockResolvedValue({
      files: {
        [SETTING_KEY]: {
          content: JSON.stringify({
            key: SETTING_KEY,
            value: "bad-cipher:value",
            updateAt: 50,
          }),
        },
      },
    });

    await expect(syncSettingAndRules()).rejects.toThrow("decrypt failed");

    expect(setSetting).not.toHaveBeenCalled();
    expect(apiUpdateGistFile).not.toHaveBeenCalled();
  });

  test("changes encryption passphrase after re-encrypting personal sync data", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 200,
          syncAt: 1,
        },
        [RULES_KEY]: {
          updateAt: 201,
          syncAt: 1,
        },
        [WORDS_KEY]: {
          updateAt: 202,
          syncAt: 1,
        },
      },
    });
    getSettingWithDefault.mockResolvedValue({ setting: true });
    getRulesWithDefault.mockResolvedValue([{ pattern: "*" }]);
    getWordsWithDefault.mockResolvedValue({ hello: true });
    apiGetGist.mockResolvedValue({ files: {} });

    Date.now.mockReturnValue(9999);

    await changeSyncEncryptKey(NEW_SYNC_ENCRYPT_KEY);

    expect(encryptSyncValue).toHaveBeenNthCalledWith(
      1,
      JSON.stringify({ setting: true }),
      SYNC_ENCRYPT_KEY
    );
    expect(encryptSyncValue).toHaveBeenNthCalledWith(
      2,
      JSON.stringify([{ pattern: "*" }]),
      SYNC_ENCRYPT_KEY
    );
    expect(encryptSyncValue).toHaveBeenNthCalledWith(
      3,
      JSON.stringify({ hello: true }),
      SYNC_ENCRYPT_KEY
    );
    expect(encryptSyncValue).toHaveBeenNthCalledWith(
      4,
      JSON.stringify({ setting: true }),
      NEW_SYNC_ENCRYPT_KEY
    );
    expect(encryptSyncValue).toHaveBeenNthCalledWith(
      5,
      JSON.stringify([{ pattern: "*" }]),
      NEW_SYNC_ENCRYPT_KEY
    );
    expect(encryptSyncValue).toHaveBeenNthCalledWith(
      6,
      JSON.stringify({ hello: true }),
      NEW_SYNC_ENCRYPT_KEY
    );
    const uploadedSetting = JSON.parse(apiUpdateGistFile.mock.calls[3][3]);
    const uploadedRules = JSON.parse(apiUpdateGistFile.mock.calls[4][3]);
    const uploadedWords = JSON.parse(apiUpdateGistFile.mock.calls[5][3]);
    expect(uploadedSetting.updateAt).toBe(9999);
    expect(uploadedRules.updateAt).toBe(9999);
    expect(uploadedWords.updateAt).toBe(9999);
    expect(putSync).toHaveBeenCalledWith({
      syncMeta: expect.objectContaining({
        [SETTING_KEY]: {
          updateAt: 9999,
          syncAt: 9999,
        },
      }),
    });
    expect(putSync).toHaveBeenCalledWith({
      syncMeta: expect.objectContaining({
        [RULES_KEY]: {
          updateAt: 9999,
          syncAt: 9999,
        },
      }),
    });
    expect(putSync).toHaveBeenCalledWith({
      syncMeta: expect.objectContaining({
        [WORDS_KEY]: {
          updateAt: 9999,
          syncAt: 9999,
        },
      }),
    });
    expect(putSync).toHaveBeenLastCalledWith({
      syncEncryptKey: NEW_SYNC_ENCRYPT_KEY,
    });
  });

  test("keeps old encryption passphrase when re-encryption fails", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: {
          updateAt: 200,
          syncAt: 1,
        },
      },
    });
    getSettingWithDefault.mockResolvedValue({ setting: true });
    apiGetGist.mockResolvedValue({ files: {} });
    apiUpdateGistFile.mockRejectedValue(new Error("upload failed"));

    await expect(changeSyncEncryptKey(NEW_SYNC_ENCRYPT_KEY)).rejects.toThrow(
      "upload failed"
    );

    expect(putSync).not.toHaveBeenCalledWith({
      syncEncryptKey: NEW_SYNC_ENCRYPT_KEY,
    });
  });

  test("🔒 changing the passphrase skips a plaintext gist remote and overwrites it with local data", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: { updateAt: 200, syncAt: 1 },
        [RULES_KEY]: { updateAt: 201, syncAt: 1 },
        [WORDS_KEY]: { updateAt: 202, syncAt: 1 },
      },
    });
    getSettingWithDefault.mockResolvedValue({ setting: true });
    getRulesWithDefault.mockResolvedValue([{ pattern: "local" }]);
    getWordsWithDefault.mockResolvedValue({ hello: true });
    // 只有規則檔，而且是時間戳極新的明文：一般同步永遠被拒收，以前修改口令也會卡在這裡
    apiGetGist.mockResolvedValue({
      files: {
        [RULES_KEY]: {
          content: JSON.stringify(
            plainSyncPayload(RULES_KEY, PLANTED_RULES, PLANTED_UPDATE_AT)
          ),
        },
      },
    });
    Date.now.mockReturnValue(9999);

    await changeSyncEncryptKey(NEW_SYNC_ENCRYPT_KEY);

    expect(setSetting).not.toHaveBeenCalled();
    expect(setRules).not.toHaveBeenCalled();
    expect(setWords).not.toHaveBeenCalled();
    const rulesUploads = apiUpdateGistFile.mock.calls.filter(
      ([, , filename]) => filename === RULES_KEY
    );
    expect(rulesUploads).toHaveLength(1);
    const uploaded = JSON.parse(rulesUploads[0][3]);
    expect(uploaded.updateAt).toBe(9999);
    expect(
      JSON.parse(
        Buffer.from(uploaded.value.slice("cipher:".length), "base64").toString()
      )
    ).toEqual([{ pattern: "local" }]);
    expect(encryptSyncValue).toHaveBeenCalledWith(
      JSON.stringify([{ pattern: "local" }]),
      NEW_SYNC_ENCRYPT_KEY
    );
    apiUpdateGistFile.mock.calls.forEach(([, , , content]) =>
      expect(content).not.toContain("injectJs")
    );
    expect(putSync).toHaveBeenLastCalledWith({
      syncEncryptKey: NEW_SYNC_ENCRYPT_KEY,
    });
  });

  test("🔒 changing the passphrase still stops when encrypted remote data cannot be decrypted", async () => {
    getSyncWithDefault.mockResolvedValue({
      syncType: "GitHub Gist",
      syncUrl: "existing-gist",
      syncKey: SYNC_KEY,
      syncEncryptKey: SYNC_ENCRYPT_KEY,
      syncMeta: {
        [SETTING_KEY]: { updateAt: 10, syncAt: 1 },
      },
    });
    getSettingWithDefault.mockResolvedValue({ local: true });
    // 可能是別台裝置用另一組口令寫的密文：不能被本機資料蓋掉
    apiGetGist.mockResolvedValue({
      files: {
        [SETTING_KEY]: {
          content: JSON.stringify({
            key: SETTING_KEY,
            value: "bad-cipher:value",
            updateAt: 50,
          }),
        },
      },
    });

    await expect(changeSyncEncryptKey(NEW_SYNC_ENCRYPT_KEY)).rejects.toThrow(
      "decrypt failed"
    );

    expect(apiUpdateGistFile).not.toHaveBeenCalled();
    expect(putSync).not.toHaveBeenCalledWith({
      syncEncryptKey: NEW_SYNC_ENCRYPT_KEY,
    });
  });
});
