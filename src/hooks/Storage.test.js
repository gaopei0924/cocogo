import { act } from "react";
import { createRoot } from "react-dom/client";
import { useStorage } from "./Storage";
import { storage } from "../libs/storage";
import { syncDataPolyfill } from "../libs/syncPolyfill";
import { isOptions } from "../libs/browser";
import { kissLog } from "../libs/log";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 這個檔案只看 hook 自己的讀寫與同步排程，不模擬別處寫入的通知
// （那一部分用真正的 libs/storage.js 測，見 Storage.external.test.js）
jest.mock("../libs/storage", () => ({
  storage: {
    getObj: jest.fn(),
    setObj: jest.fn(() => Promise.resolve()),
    del: jest.fn(() => Promise.resolve()),
  },
  onStorageKeyChanged: jest.fn(),
}));

// hooks/Storage.js 會被打包進 content.js，同步一律經由 syncPolyfill，不直接 import sync.js
jest.mock("../libs/syncPolyfill", () => ({
  syncDataPolyfill: jest.fn(() => Promise.resolve()),
}));

jest.mock("../libs/browser", () => ({
  isOptions: jest.fn(() => true),
}));

jest.mock("./DebouncedCallback", () => ({
  useDebouncedCallback: (callback) => {
    const debounced = (...args) => callback(...args);
    debounced.cancel = jest.fn();
    return debounced;
  },
}));

jest.mock("../libs/log", () => ({
  kissLog: jest.fn(),
}));

// 不給 defaultVal 時每次 render 都傳入新的預設值物件（載入 effect 會重跑）；
// 給的話整個測試共用同一個物件，和正式程式用模組常數當預設值一樣
function createHookHost(defaultVal) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const hookResult = {};

  function TestComponent() {
    Object.assign(
      hookResult,
      useStorage(
        "local-setting",
        defaultVal ?? { local: true },
        "kiss-setting_v2.json"
      )
    );
    return null;
  }

  return {
    hookResult,
    render: () => {
      act(() => {
        root.render(<TestComponent />);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function waitForLoaded(hookResult) {
  for (let i = 0; i < 5; i += 1) {
    await flushEffects();
    if (hookResult.isLoading === false) return;
  }
}

describe("useStorage remote sync", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    globalThis.__KISS_CONTEXT__ = "options";
    storage.getObj.mockResolvedValue({ local: true });
    storage.setObj.mockResolvedValue(undefined);
    storage.del.mockResolvedValue(undefined);
    syncDataPolyfill.mockResolvedValue(undefined);
    isOptions.mockReturnValue(true);
  });

  afterEach(() => {
    delete globalThis.__KISS_CONTEXT__;
    jest.useRealTimers();
  });

  test("syncs user saves after debounce", async () => {
    const host = createHookHost();
    host.render();
    await waitForLoaded(host.hookResult);
    await flushEffects();
    expect(host.hookResult.isLoading).toBe(false);
    expect(isOptions()).toBe(true);

    syncDataPolyfill.mockClear();
    jest.clearAllTimers();

    await act(async () => {
      host.hookResult.save({ changed: true });
    });

    await flushEffects();
    expect(storage.setObj).toHaveBeenCalledWith("local-setting", {
      changed: true,
    });
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    await flushEffects();

    expect(syncDataPolyfill).toHaveBeenCalledWith("kiss-setting_v2.json", {
      changed: true,
    });

    host.unmount();
  });

  test("does not remote sync data loaded through reload", async () => {
    const host = createHookHost();
    host.render();
    await waitForLoaded(host.hookResult);
    await flushEffects();

    syncDataPolyfill.mockClear();
    jest.clearAllTimers();
    storage.getObj.mockResolvedValueOnce({ reloaded: true });

    await act(async () => {
      await host.hookResult.reload();
    });

    await flushEffects();
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    await flushEffects();

    expect(syncDataPolyfill).not.toHaveBeenCalledWith("kiss-setting_v2.json", {
      reloaded: true,
    });

    host.unmount();
  });

  test("stores the remote value when sync reports newer data", async () => {
    const host = createHookHost();
    host.render();
    await waitForLoaded(host.hookResult);
    await flushEffects();

    syncDataPolyfill.mockResolvedValueOnce({
      value: { remote: true },
      isNew: true,
    });

    await act(async () => {
      host.hookResult.save({ changed: true });
    });
    await flushEffects();
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    await flushEffects();

    // 測試宿主每次 render 都傳入新的預設值物件，載入 effect 會重跑，所以看寫回儲存而非 hookResult.data
    expect(storage.setObj).toHaveBeenCalledWith("local-setting", {
      remote: true,
    });

    host.unmount();
  });

  test("logs a failed sync and keeps the local save", async () => {
    const host = createHookHost();
    host.render();
    await waitForLoaded(host.hookResult);
    await flushEffects();

    syncDataPolyfill.mockRejectedValueOnce(new Error("sync data got err"));

    await act(async () => {
      host.hookResult.save({ changed: true });
    });
    await flushEffects();
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    await flushEffects();

    expect(kissLog).toHaveBeenCalledWith("Sync failed", "kiss-setting_v2.json");
    expect(storage.setObj).toHaveBeenCalledWith("local-setting", {
      changed: true,
    });

    host.unmount();
  });

  test("does not update state when reload returns equivalent data", async () => {
    const host = createHookHost();
    host.render();
    await waitForLoaded(host.hookResult);
    await flushEffects();

    storage.setObj.mockClear();
    storage.getObj.mockResolvedValueOnce({ local: true });

    await act(async () => {
      await host.hookResult.reload();
    });
    await flushEffects();

    expect(storage.setObj).not.toHaveBeenCalled();

    host.unmount();
  });
});

// 設定約 30 KB，每個 frame、Popup、設定頁都會載入；剛讀到的值不必寫回，設定頁也不必排程同步
describe("useStorage does not write back what it just loaded", () => {
  const DEFAULT = { local: true, isDefault: true };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    globalThis.__KISS_CONTEXT__ = "options";
    storage.getObj.mockResolvedValue({ stored: true });
    storage.setObj.mockResolvedValue(undefined);
    storage.del.mockResolvedValue(undefined);
    syncDataPolyfill.mockResolvedValue(undefined);
    isOptions.mockReturnValue(true);
  });

  afterEach(() => {
    delete globalThis.__KISS_CONTEXT__;
    jest.useRealTimers();
  });

  const loadAndWait = async (host) => {
    host.render();
    await waitForLoaded(host.hookResult);
    await flushEffects();
    expect(host.hookResult.isLoading).toBe(false);
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    await flushEffects();
  };

  test("a stored value is neither written back nor synced after loading", async () => {
    const host = createHookHost(DEFAULT);
    await loadAndWait(host);

    expect(host.hookResult.data).toEqual({ stored: true });
    expect(storage.setObj).not.toHaveBeenCalled();
    expect(syncDataPolyfill).not.toHaveBeenCalled();

    host.unmount();
  });

  test("the default is written once when nothing is stored, and not synced", async () => {
    storage.getObj.mockResolvedValue(null);
    const host = createHookHost(DEFAULT);
    await loadAndWait(host);

    expect(storage.setObj).toHaveBeenCalledTimes(1);
    expect(storage.setObj).toHaveBeenCalledWith("local-setting", DEFAULT);
    expect(syncDataPolyfill).not.toHaveBeenCalled();

    host.unmount();
  });

  test("an update() migration right after loading is still saved and synced", async () => {
    const host = createHookHost(DEFAULT);
    await loadAndWait(host);

    await act(async () => {
      host.hookResult.update({ migrated: true });
    });
    await flushEffects();
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    await flushEffects();

    const migrated = { stored: true, migrated: true };
    expect(storage.setObj).toHaveBeenCalledTimes(1);
    expect(storage.setObj).toHaveBeenCalledWith("local-setting", migrated);
    expect(syncDataPolyfill).toHaveBeenCalledWith(
      "kiss-setting_v2.json",
      migrated
    );

    host.unmount();
  });

  test("switching back to the loaded object after a change is saved again", async () => {
    const host = createHookHost(DEFAULT);
    await loadAndWait(host);
    const loaded = host.hookResult.data;

    await act(async () => {
      host.hookResult.save({ changed: true });
    });
    await flushEffects();
    await act(async () => {
      host.hookResult.save(loaded);
    });
    await flushEffects();

    expect(storage.setObj).toHaveBeenCalledTimes(2);
    expect(storage.setObj).toHaveBeenLastCalledWith("local-setting", loaded);

    host.unmount();
  });
});
