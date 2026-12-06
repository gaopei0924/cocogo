/**
 * useStorage 在「真正的 React 排程」下的行為：這個檔案不用 act()、也不用假的計時器。
 *
 * act() 會在每次更新後立刻把 effect 跑完。瀏覽器裡不是這樣：畫面一次 render 花超過幾毫秒
 * （設定頁；同一個網頁裡的翻譯框、懸浮球、面板各有一份設定）時，React 會先把畫面更新完，
 * 寫入儲存的 effect 晚一點才跑，中間可能插進下一個儲存事件。
 *
 * 要守住的事：從別處接手的值不寫回儲存、也不排程雲端同步，不管 effect 什麼時候才跑。
 * 寫回去的那一份可能已經比儲存裡的舊，會把正在編輯的那個畫面剛存的東西蓋掉。
 */
import { createRoot } from "react-dom/client";
import { useStorage } from "./Storage";
import { syncDataPolyfill } from "../libs/syncPolyfill";
import {
  fakeControl,
  peekStored,
  resetFakeStorage,
  seedStored,
  writeElsewhere,
  writesTo,
} from "../libs/fakeExtStorage.testUtils";

globalThis.IS_REACT_ACT_ENVIRONMENT = false;
// 用真的計時器等畫面穩定，機器忙的時候比預設的 5 秒久
jest.setTimeout(20000);

jest.mock(
  "webextension-polyfill",
  () => require("../libs/fakeExtStorage.testUtils").fakeBrowser
);
jest.mock("../libs/client", () => ({ isExt: true, isGm: false }));
jest.mock("../libs/syncPolyfill", () => ({ syncDataPolyfill: jest.fn() }));
// 雲端同步原本延後 3 秒才送：這裡一排程就送，測試才不用真的等 3 秒
jest.mock("./DebouncedCallback", () => ({
  useDebouncedCallback: (callback) => {
    const debounced = (...args) => callback(...args);
    debounced.cancel = () => {};
    return debounced;
  },
}));
jest.mock("../libs/log", () => ({
  ...jest.requireActual("../libs/log"),
  kissLog: jest.fn(),
}));

const KEY = "test_setting";
const SYNC_KEY = "kiss-setting_v2.json";
const DEFAULT = { isDefault: true };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 佔住主執行緒，模擬一次要花這麼久的 render
const busyWait = (ms) => {
  if (!ms) return;
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // 空轉
  }
};

// 等到條件成立（機器忙的時候計時器會晚到，不用固定的等待時間判斷結果）
const waitUntil = async (condition, timeoutMs = 5000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (condition()) return true;
    await sleep(5);
  }
  return condition();
};

// 排在「目前這段工作結束後」馬上執行，只跑一次：用來把儲存事件插進 commit 和 effect 之間。
// React 的排程器在不同環境用不同的方式排下一段工作，三種都排，先到的那個算數
const runSoonOnce = (fn) => {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    fn();
  };
  if (typeof setImmediate === "function") setImmediate(run);
  if (typeof MessageChannel === "function") {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      run();
    };
    channel.port2.postMessage(null);
  }
  setTimeout(run, 0);
};

const roots = [];

/**
 * 掛一個用 useStorage 的畫面。
 * @param {number} renderMs 每次 render 花多久
 * @param {(data: any) => void} [onRender] 每次 render 時呼叫
 */
function mountScreen(renderMs, onRender) {
  const view = { current: null };
  function Host() {
    view.current = useStorage(KEY, DEFAULT, SYNC_KEY);
    busyWait(renderMs);
    if (onRender) onRender(view.current.data);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  root.render(<Host />);
  roots.push(root);
  return view;
}

// 像真的瀏覽器：讀寫都要等一下才有回應；儲存事件比寫入的回應早到
const useSlowStorage = (ipcMs = 1) => {
  fakeControl.beforeGet = () => sleep(ipcMs);
  fakeControl.beforeSet = () => sleep(ipcMs);
  fakeControl.afterSet = () => sleep(0);
};

const syncedValues = () => syncDataPolyfill.mock.calls.map((call) => call[1]);

beforeEach(() => {
  resetFakeStorage();
  syncDataPolyfill.mockResolvedValue(undefined);
});

afterEach(async () => {
  roots.splice(0).forEach((root) => root.unmount());
  await sleep(20);
  delete globalThis.__KISS_CONTEXT__;
});

describe.each([["options"], ["tranbox"]])(
  "render 很慢的畫面連續收到別處的修改（%s）",
  (context) => {
    beforeEach(() => {
      globalThis.__KISS_CONTEXT__ = context;
    });

    // 最要緊的一種：分頁剛打開、讀到的是舊金鑰，這時設定頁存了新金鑰
    test("剛載入、effect 還沒跑就收到別處的修改：不把剛載入的舊值寫回去", async () => {
      seedStored(KEY, { apiKey: "sk-old" });
      let sentNew = false;
      const view = mountScreen(8, (data) => {
        if (data?.apiKey === "sk-old" && !sentNew) {
          sentNew = true;
          runSoonOnce(() => writeElsewhere(KEY, { apiKey: "sk-new" }));
        }
      });

      await waitUntil(() => view.current?.data?.apiKey === "sk-new");
      await sleep(200);

      expect(view.current.data).toEqual({ apiKey: "sk-new" });
      expect(peekStored(KEY)).toEqual({ apiKey: "sk-new" });
      expect(writesTo(KEY)).toEqual([]);
      expect(syncedValues()).toEqual([]);
    });

    test.each([
      ["讀寫要等一下", 8, true],
      ["讀寫立刻完成", 8, false],
      ["render 花 20 毫秒", 20, true],
    ])(
      "第二個修改在第一個的 effect 還沒跑之前送到：都不寫回、不同步（%s）",
      async (_name, renderMs, slowStorage) => {
        seedStored(KEY, { v: 0 });
        let sentSecond = false;
        const view = mountScreen(renderMs, (data) => {
          if (data?.v === 1 && !sentSecond) {
            sentSecond = true;
            runSoonOnce(() => writeElsewhere(KEY, { v: 2 }));
          }
        });
        await waitUntil(() => view.current?.isLoading === false);
        expect(view.current.data).toEqual({ v: 0 });
        if (slowStorage) useSlowStorage();

        writeElsewhere(KEY, { v: 1 });
        await waitUntil(() => view.current.data?.v === 2);
        await sleep(200);

        expect(view.current.data).toEqual({ v: 2 });
        expect(peekStored(KEY)).toEqual({ v: 2 });
        expect(writesTo(KEY)).toEqual([]);
        expect(syncedValues()).toEqual([]);
      }
    );
  }
);

describe("同一個網頁裡三個畫面共用一份設定（翻譯框、懸浮球、面板）", () => {
  beforeEach(() => {
    globalThis.__KISS_CONTEXT__ = "contentPopup";
  });

  test("第二個修改在第一個的 effect 還沒跑之前送到：三個畫面都不寫回", async () => {
    seedStored(KEY, { v: 0 });
    let sentSecond = false;
    const views = [6, 6, 6].map((renderMs) =>
      mountScreen(renderMs, (data) => {
        if (data?.v === 1 && !sentSecond) {
          sentSecond = true;
          runSoonOnce(() => writeElsewhere(KEY, { v: 2 }));
        }
      })
    );
    await waitUntil(() =>
      views.every((view) => view.current?.isLoading === false)
    );
    useSlowStorage();

    writeElsewhere(KEY, { v: 1 });
    await waitUntil(() => views.every((view) => view.current.data?.v === 2));
    await sleep(300);

    expect(views.map((view) => view.current.data?.v)).toEqual([2, 2, 2]);
    expect(peekStored(KEY)).toEqual({ v: 2 });
    expect(writesTo(KEY)).toEqual([]);
  });

  test.each([
    [2, [3, 3, 3]],
    [6, [3, 3, 3]],
    [2, [6, 6, 6]],
    [6, [1, 1, 8]],
  ])(
    "別處隔 %i 毫秒連改兩次：三個畫面都停在最新的值，沒有人寫回",
    async (gapMs, renderTimes) => {
      seedStored(KEY, { v: 0 });
      const views = renderTimes.map((renderMs) => mountScreen(renderMs));
      await waitUntil(() =>
        views.every((view) => view.current?.isLoading === false)
      );
      useSlowStorage();

      writeElsewhere(KEY, { v: 1 });
      setTimeout(() => writeElsewhere(KEY, { v: 2 }), gapMs);
      await waitUntil(() => views.every((view) => view.current.data?.v === 2));
      // 舊版在這裡會 1、2、1、2 寫個不停
      await sleep(300);

      expect(views.map((view) => view.current.data)).toEqual([
        { v: 2 },
        { v: 2 },
        { v: 2 },
      ]);
      expect(peekStored(KEY)).toEqual({ v: 2 });
      expect(writesTo(KEY)).toEqual([]);
    }
  );
});

describe("放著沒動的設定頁，另一個畫面連續修改（拖滑桿、按住按鍵）", () => {
  beforeEach(() => {
    globalThis.__KISS_CONTEXT__ = "options";
  });

  test.each([
    [16, 20],
    [33, 40],
  ])(
    "每 %i 毫秒改一次、這一頁 render 要 %i 毫秒：最後一步不會被改回去",
    async (gapMs, renderMs) => {
      const LAST = 12;
      seedStored(KEY, { v: 0, key: "sk-new" });
      const view = mountScreen(renderMs);
      await waitUntil(() => view.current?.isLoading === false);
      useSlowStorage();

      for (let v = 1; v <= LAST; v += 1) {
        writeElsewhere(KEY, { v, key: "sk-new" });
        await sleep(gapMs);
      }
      await waitUntil(() => view.current.data?.v === LAST);
      await sleep(300);

      expect(view.current.data).toEqual({ v: LAST, key: "sk-new" });
      expect(peekStored(KEY)).toEqual({ v: LAST, key: "sk-new" });
      expect(writesTo(KEY)).toEqual([]);
      expect(syncedValues()).toEqual([]);
    }
  );
});

describe("自己的修改還沒寫進去，別處的修改就到了", () => {
  beforeEach(() => {
    globalThis.__KISS_CONTEXT__ = "options";
  });

  test.each([
    ["save", (view) => view.current.save({ v: "local" })],
    ["update", (view) => view.current.update({ v: "local" })],
  ])(
    "%s：只寫自己改的那一份，接手的值不寫回；畫面最後和儲存一致",
    async (_name, edit) => {
      seedStored(KEY, { v: 0 });
      let sentElsewhere = false;
      const view = mountScreen(8, (data) => {
        if (data?.v === "local" && !sentElsewhere) {
          sentElsewhere = true;
          runSoonOnce(() => writeElsewhere(KEY, { v: "elsewhere" }));
        }
      });
      await waitUntil(() => view.current?.isLoading === false);
      useSlowStorage();

      edit(view);
      await waitUntil(() => sentElsewhere && writesTo(KEY).length > 0);
      await sleep(300);
      // 畫面中途會先換成別處那一份，等它回到和儲存一致
      await waitUntil(() => view.current.data?.v === "local");

      expect(sentElsewhere).toBe(true);
      // 自己的寫入比別處的晚進儲存，後寫的贏；重點是「別處那一份」沒有被這一頁再寫一次
      expect(writesTo(KEY)).toEqual([{ v: "local" }]);
      expect(peekStored(KEY)).toEqual({ v: "local" });
      expect(view.current.data).toEqual({ v: "local" });
      expect(syncedValues()).toEqual([{ v: "local" }]);
    }
  );

  test("改完又換回最早載入的那個物件：照常寫入（接手過別的值也一樣）", async () => {
    seedStored(KEY, { v: 0 });
    const view = mountScreen(8);
    await waitUntil(() => view.current?.isLoading === false);
    const loaded = view.current.data;
    useSlowStorage();

    writeElsewhere(KEY, { v: "elsewhere" });
    await waitUntil(() => view.current.data?.v === "elsewhere");
    expect(writesTo(KEY)).toEqual([]);

    view.current.save(loaded);
    await waitUntil(() => peekStored(KEY)?.v === 0);
    await sleep(100);

    expect(writesTo(KEY)).toEqual([{ v: 0 }]);
    expect(view.current.data).toEqual({ v: 0 });
  });

  test("接手之後存了一個沒有變化的值：不寫回接手的那一份", async () => {
    seedStored(KEY, { v: 0 });
    let saved = false;
    const view = mountScreen(8);
    await waitUntil(() => view.current?.isLoading === false);
    useSlowStorage();

    writeElsewhere(KEY, { v: 1 });
    // 同一輪裡緊接著一次「沒有變化」的存檔（回傳原本的物件）
    view.current.save((prev) => {
      saved = true;
      return prev;
    });
    await waitUntil(() => view.current.data?.v === 1 && saved);
    await sleep(200);

    expect(view.current.data).toEqual({ v: 1 });
    expect(writesTo(KEY)).toEqual([]);
    expect(syncedValues()).toEqual([]);
  });
});
