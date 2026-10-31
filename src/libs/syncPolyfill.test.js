// 雲端同步的跨環境入口：擴充功能前台請背景頁代為同步，油猴／網頁版直接在本地同步。
// 另外檢查建置期名單：擴充功能建置不得把 sync.js（連同 webdav）帶進前台。
import { trySyncRulesPolyfill, syncDataPolyfill } from "./syncPolyfill";
import { trySyncRules, syncData } from "./sync";
import { sendBgMsg } from "./msg";
import { isBg } from "./browser";
import { kissLog } from "./log";
import { CLIENT_EXTS, MSG_SYNC_DATA, MSG_SYNC_RULES } from "../config";

let mockIsExt = true;

jest.mock("./client", () => ({
  get isExt() {
    return mockIsExt;
  },
}));

jest.mock("./browser", () => ({
  isBg: jest.fn(() => false),
}));

jest.mock("./msg", () => ({
  sendBgMsg: jest.fn(),
}));

jest.mock("./sync", () => ({
  trySyncRules: jest.fn(),
  syncData: jest.fn(),
}));

jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const SETTING_KEY = "cocogo-setting_v2.json";

describe("trySyncRulesPolyfill", () => {
  beforeEach(() => {
    mockIsExt = true;
    isBg.mockReturnValue(false);
    sendBgMsg.mockResolvedValue(undefined);
    trySyncRules.mockResolvedValue(undefined);
  });

  test("an extension page asks the background to sync the rules", async () => {
    await trySyncRulesPolyfill();

    expect(sendBgMsg).toHaveBeenCalledWith(MSG_SYNC_RULES);
    expect(trySyncRules).not.toHaveBeenCalled();
  });

  test("an unreachable background is logged like a failed sync, not thrown", async () => {
    sendBgMsg.mockRejectedValue(new Error("Could not establish connection"));

    await expect(trySyncRulesPolyfill()).resolves.toBeUndefined();
    expect(kissLog).toHaveBeenCalledWith(
      "sync user rules",
      "Could not establish connection"
    );
  });

  test("the userscript syncs locally", async () => {
    mockIsExt = false;

    await trySyncRulesPolyfill();

    expect(trySyncRules).toHaveBeenCalledTimes(1);
    expect(sendBgMsg).not.toHaveBeenCalled();
  });
});

describe("syncDataPolyfill", () => {
  beforeEach(() => {
    mockIsExt = true;
    isBg.mockReturnValue(false);
  });

  test("an extension page gets the background's sync result", async () => {
    const remote = { value: { remote: true }, isNew: true };
    sendBgMsg.mockResolvedValue(remote);

    await expect(syncDataPolyfill(SETTING_KEY, { local: true })).resolves.toBe(
      remote
    );
    expect(sendBgMsg).toHaveBeenCalledWith(MSG_SYNC_DATA, {
      key: SETTING_KEY,
      value: { local: true },
    });
    expect(syncData).not.toHaveBeenCalled();
  });

  test("a background failure reaches the caller", async () => {
    sendBgMsg.mockRejectedValue(new Error("sync data got err"));

    await expect(syncDataPolyfill(SETTING_KEY, {})).rejects.toThrow(
      "sync data got err"
    );
  });

  test("the userscript syncs locally and returns the result", async () => {
    mockIsExt = false;
    const remote = { value: { remote: true }, isNew: false };
    syncData.mockResolvedValue(remote);

    await expect(syncDataPolyfill(SETTING_KEY, { local: true })).resolves.toBe(
      remote
    );
    expect(syncData).toHaveBeenCalledWith(SETTING_KEY, { local: true });
    expect(sendBgMsg).not.toHaveBeenCalled();
  });
});

describe("which builds bundle sync.js on the page side", () => {
  const originalClient = process.env.REACT_APP_CLIENT;

  afterEach(() => {
    if (originalClient === undefined) {
      delete process.env.REACT_APP_CLIENT;
    } else {
      process.env.REACT_APP_CLIENT = originalClient;
    }
  });

  /**
   * 以指定的 REACT_APP_CLIENT 重新載入 syncPolyfill，回報它有沒有載入 sync.js。
   * Jest 不會像 webpack 那樣在建置期代換 process.env，模組載入當下讀到的值就是建置值。
   */
  const loadsSyncFor = (client) => {
    if (client === undefined) {
      delete process.env.REACT_APP_CLIENT;
    } else {
      process.env.REACT_APP_CLIENT = client;
    }
    let loaded = false;
    // 檔案開頭的 import 已讓 Jest 快取 ./sync 的 mock，不清掉的話下面的 factory 不會執行
    jest.resetModules();
    jest.isolateModules(() => {
      jest.doMock("./sync", () => {
        loaded = true;
        return { trySyncRules: jest.fn(), syncData: jest.fn() };
      });
      require("./syncPolyfill");
    });
    return loaded;
  };

  test.each(CLIENT_EXTS)(
    "the %s extension leaves sync.js to the background",
    (client) => {
      expect(loadsSyncFor(client)).toBe(false);
    }
  );

  // Safari 版的 REACT_APP_CLIENT 是 "safari"，不在 CLIENT_EXTS 裡，isExt 為 false，前台得自己同步
  test.each(["userscript", "web", "safari", undefined])(
    "the %s build keeps sync.js for local sync",
    (client) => {
      expect(loadsSyncFor(client)).toBe(true);
    }
  );

  test("an extension background without bundled sync.js logs instead of throwing", async () => {
    process.env.REACT_APP_CLIENT = "chrome";
    let polyfill;
    let log;
    jest.isolateModules(() => {
      jest.doMock("./client", () => ({ isExt: true }));
      jest.doMock("./browser", () => ({ isBg: () => true }));
      jest.doMock("./log", () => ({
        ...jest.requireActual("./log"),
        kissLog: jest.fn(),
      }));
      polyfill = require("./syncPolyfill");
      log = require("./log");
    });

    await expect(polyfill.trySyncRulesPolyfill()).resolves.toBeUndefined();
    expect(log.kissLog).toHaveBeenCalledWith(
      "sync user rules",
      expect.stringContaining("background")
    );
    await expect(polyfill.syncDataPolyfill(SETTING_KEY, {})).rejects.toThrow(
      "background"
    );
  });
});
