// 回歸測試（上游 #1101 / #1172 的改寫版）：WebDAV 同步請求必須繞過瀏覽器 HTTP 快取，
// 否則 PROPFIND 看到的是最新檔案，GET 卻可能讀到快取裡的舊密文再拿去解密。
// 上游原版測試使用較新的 syncData(key, value, options) 簽章；本分支的 syncData
// 只收 (key, value)，同步設定改由 storage 的 getSyncWithDefault 提供。
import { createClient, getPatcher } from "webdav";
import { fetchPatcher } from "./fetch";
import { getSyncWithDefault } from "./storage";
import { syncData } from "./sync";
import { KV_WORDS_KEY, OPT_SYNCTYPE_WEBDAV } from "../config";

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
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
jest.mock("./fetch", () => ({ fetchPatcher: jest.fn() }));
jest.mock("webdav", () => ({
  createClient: jest.fn(),
  getPatcher: jest.fn(),
}));
jest.mock("../apis", () => ({
  apiSyncData: jest.fn(),
  apiCreateGist: jest.fn(),
  apiListGists: jest.fn(),
  apiGetGist: jest.fn(),
  apiUpdateGistFile: jest.fn(),
  apiFetchText: jest.fn(),
}));
jest.mock("./syncCrypto", () => ({
  encryptSyncValue: async (value) => `cipher:${value}`,
  decryptSyncValue: async (value) => ({
    value: value.slice(7),
    encrypted: true,
  }),
}));

test("webdav requests bypass the browser HTTP cache so a stale copy is never decrypted", async () => {
  const patch = jest.fn();
  getPatcher.mockReturnValue({ patch });
  createClient.mockReturnValue({
    exists: jest.fn(async () => true),
    getFileContents: jest.fn(async () =>
      JSON.stringify({ key: KV_WORDS_KEY, value: "cipher:{}", updateAt: 999 })
    ),
    putFileContents: jest.fn(async () => {}),
  });
  getSyncWithDefault.mockResolvedValue({
    syncType: OPT_SYNCTYPE_WEBDAV,
    syncUrl: "https://dav.example.invalid",
    syncUser: "user",
    syncKey: "token",
    syncEncryptKey: "passphrase",
    syncMeta: { [KV_WORDS_KEY]: { updateAt: 1, syncAt: 1 } },
  });

  const res = await syncData(KV_WORDS_KEY, {});
  expect(res).toEqual({ value: {}, isNew: true });

  expect(patch).toHaveBeenCalledTimes(1);
  expect(patch).toHaveBeenCalledWith("request", expect.any(Function));
  const request = patch.mock.calls[0][1];

  const url = `https://dav.example.invalid/cocogo/${KV_WORDS_KEY}`;
  const headers = { Authorization: "Basic dXNlcjp0b2tlbg==" };
  fetchPatcher.mockResolvedValue({ ok: true });
  await request({ url, method: "GET", headers, data: "payload" });

  expect(fetchPatcher).toHaveBeenCalledWith(url, {
    method: "GET",
    headers,
    body: "payload",
    cache: "no-store",
  });
});
