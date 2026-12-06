/**
 * 收藏的單字：翻譯框的愛心、設定頁的單字清單都可能開了很久，
 * 寫入時以儲存裡最新的單字為準，不能把這段時間在別處收藏的單字弄丟。
 * 用真正的 useStorage 與 libs/storage.js，底下換成 chrome.storage 的替身。
 */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { useFavWords } from "./FavWords";
import { KV_WORDS_KEY, STOKEY_SYNC, STOKEY_WORDS } from "../config";
import { syncDataPolyfill } from "../libs/syncPolyfill";
import {
  createGate,
  fakeControl,
  peekStored,
  resetFakeStorage,
  seedStored,
  writeElsewhere,
  writesTo,
} from "../libs/fakeExtStorage.testUtils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock(
  "webextension-polyfill",
  () => require("../libs/fakeExtStorage.testUtils").fakeBrowser
);
jest.mock("../libs/client", () => ({ isExt: true, isGm: false }));
jest.mock("../libs/syncPolyfill", () => ({ syncDataPolyfill: jest.fn() }));
jest.mock("../libs/log", () => ({
  ...jest.requireActual("../libs/log"),
  kissLog: jest.fn(),
}));

const roots = [];

function mount() {
  const view = { current: null };
  function Probe() {
    const fav = useFavWords();
    useEffect(() => {
      view.current = fav;
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => {
    root.render(<Probe />);
  });
  roots.push(root);
  return view;
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mountLoaded() {
  const view = mount();
  await settle();
  return view;
}

const advance = async (ms) => {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
};

const storedWords = () => Object.keys(peekStored(STOKEY_WORDS) || {}).sort();

beforeEach(() => {
  jest.useFakeTimers();
  resetFakeStorage();
  syncDataPolyfill.mockResolvedValue(undefined);
});

afterEach(() => {
  roots.splice(0).forEach((root) => act(() => root.unmount()));
  delete globalThis.__KISS_CONTEXT__;
  jest.useRealTimers();
});

describe("useFavWords", () => {
  describe.each([
    ["有收到別處寫入的通知", false],
    ["沒收到通知（例如另一個章節的 iframe 被凍結）", true],
  ])("%s", (_name, dropEvents) => {
    test("翻譯框開著時別處收藏了別的字：再按愛心收藏，兩個字都在", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const box = await mountLoaded();
      fakeControl.dropEvents = dropEvents;
      act(() =>
        writeElsewhere(STOKEY_WORDS, {
          apple: { createdAt: 1 },
          banana: { createdAt: 2 },
        })
      );
      await settle();

      await act(async () => {
        await box.current.toggleFav("cherry");
      });
      await settle();

      expect(storedWords()).toEqual(["apple", "banana", "cherry"]);
      expect(writesTo(STOKEY_WORDS)).toHaveLength(1);
      expect(Object.keys(box.current.favWords).sort()).toEqual([
        "apple",
        "banana",
        "cherry",
      ]);
    });

    test("取消收藏只拿掉那個字，別處後來收藏的字還在", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const box = await mountLoaded();
      fakeControl.dropEvents = dropEvents;
      act(() =>
        writeElsewhere(STOKEY_WORDS, {
          apple: { createdAt: 1 },
          banana: { createdAt: 2 },
        })
      );
      await settle();

      await act(async () => {
        await box.current.toggleFav("apple");
      });
      await settle();

      expect(storedWords()).toEqual(["banana"]);
    });
  });

  test("別處已經取消收藏、舊畫面還顯示已收藏：按下去是取消，不會反而又收藏回來", async () => {
    seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
    const box = await mountLoaded();
    fakeControl.dropEvents = true;
    writeElsewhere(STOKEY_WORDS, { banana: { createdAt: 2 } });

    await act(async () => {
      await box.current.toggleFav("apple");
    });
    await settle();

    expect(storedWords()).toEqual(["banana"]);
    expect(writesTo(STOKEY_WORDS)).toEqual([]);
    // 畫面換成最新的清單，愛心變回未收藏
    expect(Object.keys(box.current.favWords)).toEqual(["banana"]);
  });

  test("別處已經收藏、舊畫面還顯示未收藏：按下去是收藏，不會反而取消，原本存的資料也不動", async () => {
    seedStored(STOKEY_WORDS, {});
    const box = await mountLoaded();
    fakeControl.dropEvents = true;
    writeElsewhere(STOKEY_WORDS, {
      apple: { createdAt: 5, definition: "fruit" },
    });

    await act(async () => {
      await box.current.toggleFav("apple");
    });
    await settle();

    expect(peekStored(STOKEY_WORDS)).toEqual({
      apple: { createdAt: 5, definition: "fruit" },
    });
    expect(Object.keys(box.current.favWords)).toEqual(["apple"]);
  });

  test("兩個翻譯框（兩個章節 iframe）幾乎同時各收藏一個字，兩個都在", async () => {
    seedStored(STOKEY_WORDS, {});
    const boxA = await mountLoaded();
    const boxB = await mountLoaded();
    const gate = createGate();
    fakeControl.beforeGet = () => gate.promise;

    await act(async () => {
      const pending = Promise.all([
        boxA.current.toggleFav("apple"),
        boxB.current.toggleFav("banana"),
      ]);
      gate.open();
      await pending;
    });
    await settle();

    expect(storedWords()).toEqual(["apple", "banana"]);
    expect(Object.keys(boxA.current.favWords).sort()).toEqual([
      "apple",
      "banana",
    ]);
  });

  test("constructor、toString 這類字也能收藏和取消", async () => {
    seedStored(STOKEY_WORDS, {});
    const box = await mountLoaded();

    await act(async () => {
      await box.current.toggleFav("constructor");
    });
    await act(async () => {
      await box.current.toggleFav("toString");
    });
    expect(storedWords()).toEqual(["constructor", "toString"]);
    expect(typeof peekStored(STOKEY_WORDS).constructor.createdAt).toBe(
      "number"
    );

    await act(async () => {
      await box.current.toggleFav("constructor");
    });
    expect(storedWords()).toEqual(["toString"]);
  });

  test("收藏時只存有內容的欄位", async () => {
    seedStored(STOKEY_WORDS, {});
    const box = await mountLoaded();

    await act(async () => {
      await box.current.toggleFav("apple", 12, "", "a fruit", []);
    });

    const saved = peekStored(STOKEY_WORDS).apple;
    expect(Object.keys(saved).sort()).toEqual([
      "createdAt",
      "definition",
      "timestamp",
    ]);
    expect(saved.timestamp).toBe(12);
    expect(saved.definition).toBe("a fruit");
  });

  test("寫入後更新同步時間；沒有真的寫入就不更新", async () => {
    seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
    const box = await mountLoaded();

    // 匯入的字本來就都有：內容不變
    await act(async () => {
      await box.current.mergeWords(["apple"]);
    });
    await advance(400);
    expect(writesTo(STOKEY_WORDS)).toEqual([]);
    expect(peekStored(STOKEY_SYNC)).toBeUndefined();

    await act(async () => {
      await box.current.toggleFav("banana");
    });
    await advance(400);
    expect(
      peekStored(STOKEY_SYNC).syncMeta[KV_WORDS_KEY].updateAt
    ).toBeGreaterThan(0);
  });

  test("擴充功能重新載入後的舊分頁：按愛心不丟錯，畫面不變", async () => {
    seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
    const box = await mountLoaded();
    fakeControl.failWith = new Error("Extension context invalidated.");

    let result = "not set";
    await act(async () => {
      result = await box.current.toggleFav("banana");
    });
    await advance(400);

    expect(result).toBe(false);
    expect(Object.keys(box.current.favWords)).toEqual(["apple"]);
  });

  describe("設定頁的單字清單", () => {
    beforeEach(() => {
      globalThis.__KISS_CONTEXT__ = "options";
    });

    test("清單開著時網頁上又收藏了字：匯入單字不會把它蓋掉，原有的資料也不被覆寫", async () => {
      seedStored(STOKEY_WORDS, {
        apple: { createdAt: 1, definition: "fruit" },
      });
      const page = await mountLoaded();
      fakeControl.dropEvents = true;
      writeElsewhere(STOKEY_WORDS, {
        apple: { createdAt: 1, definition: "fruit" },
        banana: { createdAt: 2 },
      });

      await act(async () => {
        await page.current.mergeWords(["apple", "cherry"]);
      });
      await settle();

      expect(storedWords()).toEqual(["apple", "banana", "cherry"]);
      expect(peekStored(STOKEY_WORDS).apple).toEqual({
        createdAt: 1,
        definition: "fruit",
      });
      expect(page.current.wordList).toEqual(["apple", "banana", "cherry"]);
    });

    test("別處收藏的字會出現在開著的清單裡", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();

      act(() =>
        writeElsewhere(STOKEY_WORDS, {
          apple: { createdAt: 1 },
          banana: { createdAt: 2 },
        })
      );
      await settle();

      expect(page.current.wordList).toEqual(["apple", "banana"]);
      expect(writesTo(STOKEY_WORDS)).toEqual([]);
    });

    test("清空會清掉全部（包括清單還沒顯示出來的字），並照常排程雲端同步", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();
      fakeControl.dropEvents = true;
      writeElsewhere(STOKEY_WORDS, {
        apple: { createdAt: 1 },
        banana: { createdAt: 2 },
      });

      await act(async () => {
        await page.current.clearWords();
      });
      await advance(3000);

      expect(peekStored(STOKEY_WORDS)).toEqual({});
      expect(page.current.wordList).toEqual([]);
      expect(syncDataPolyfill).toHaveBeenCalledTimes(1);
      expect(syncDataPolyfill).toHaveBeenCalledWith(KV_WORDS_KEY, {});
    });

    test("匯入後照常排程雲端同步，送出的是合併後的完整清單", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();

      await act(async () => {
        await page.current.mergeWords(["cherry"]);
      });
      await advance(3000);

      expect(syncDataPolyfill).toHaveBeenCalledTimes(1);
      const [syncKey, value] = syncDataPolyfill.mock.calls[0];
      expect(syncKey).toBe(KV_WORDS_KEY);
      expect(Object.keys(value).sort()).toEqual(["apple", "cherry"]);
    });

    test("匯入回報真的新加入幾個字：已收藏的、檔案裡重複的不算", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();
      fakeControl.dropEvents = true;
      // 清單開著時網頁上收藏了 banana：以儲存裡最新的清單來算
      writeElsewhere(STOKEY_WORDS, {
        apple: { createdAt: 1 },
        banana: { createdAt: 2 },
      });

      let result;
      await act(async () => {
        result = await page.current.mergeWords([
          "apple",
          "banana",
          "cherry",
          "cherry",
        ]);
      });

      expect(result).toEqual({ added: 1, ok: true });
      expect(storedWords()).toEqual(["apple", "banana", "cherry"]);
    });

    test("同一次匯入的字收藏時間相同：「最新收藏在前」時這一批照字母排", async () => {
      seedStored(STOKEY_WORDS, {});
      const page = await mountLoaded();
      // 每次呼叫都差 1 毫秒，模擬大量匯入時時間往前走
      let now = 1000;
      const spy = jest.spyOn(Date, "now").mockImplementation(() => (now += 1));
      try {
        await act(async () => {
          await page.current.mergeWords(["kiwi", "apple", "mango"]);
        });
      } finally {
        spy.mockRestore();
      }

      const stored = peekStored(STOKEY_WORDS);
      expect(new Set(Object.values(stored).map((v) => v.createdAt)).size).toBe(
        1
      );
    });

    test("匯入的字全都收藏過：不寫入，回報加入 0 個、沒有失敗", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();

      let result;
      await act(async () => {
        result = await page.current.mergeWords(["apple"]);
      });

      expect(result).toEqual({ added: 0, ok: true });
      expect(writesTo(STOKEY_WORDS)).toEqual([]);
    });

    test("讀寫儲存失敗時匯入回報失敗，不會說成「加入 0 個」", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();
      fakeControl.failWith = new Error("Extension context invalidated.");

      let result;
      await act(async () => {
        result = await page.current.mergeWords(["banana"]);
      });

      expect(result).toEqual({ added: 0, ok: false });
    });

    test("刪除單一個字：只拿掉那個字，清單開著時別處收藏的字還在，並回傳原本的資料", async () => {
      seedStored(STOKEY_WORDS, {
        apple: { createdAt: 1, definition: "fruit" },
      });
      const page = await mountLoaded();
      fakeControl.dropEvents = true;
      writeElsewhere(STOKEY_WORDS, {
        apple: { createdAt: 1, definition: "fruit" },
        banana: { createdAt: 2 },
      });

      let removed;
      await act(async () => {
        removed = await page.current.removeWord("apple");
      });
      await advance(3000);

      expect(removed).toEqual({
        removed: { createdAt: 1, definition: "fruit" },
        ok: true,
      });
      expect(storedWords()).toEqual(["banana"]);
      expect(page.current.wordList).toEqual(["banana"]);
      // 和匯入、清空一樣排程雲端同步
      expect(syncDataPolyfill).toHaveBeenCalledWith(KV_WORDS_KEY, {
        banana: { createdAt: 2 },
      });
    });

    test("要刪的字別處已經刪掉：什麼都不寫，也不會反過來又收藏回去", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();
      fakeControl.dropEvents = true;
      writeElsewhere(STOKEY_WORDS, { banana: { createdAt: 2 } });

      let removed = "not set";
      await act(async () => {
        removed = await page.current.removeWord("apple");
      });
      await settle();

      // 沒有東西可以復原，但也不是失敗：畫面不提示錯誤
      expect(removed).toEqual({ removed: null, ok: true });
      expect(writesTo(STOKEY_WORDS)).toEqual([]);
      expect(storedWords()).toEqual(["banana"]);
    });

    test("constructor 這類字也能單獨刪除", async () => {
      seedStored(STOKEY_WORDS, {
        constructor: { createdAt: 1 },
        apple: { createdAt: 2 },
      });
      const page = await mountLoaded();

      await act(async () => {
        await page.current.removeWord("constructor");
      });
      await act(async () => {
        await page.current.removeWord("toString");
      });

      expect(storedWords()).toEqual(["apple"]);
    });

    test("復原：把刪掉的字連同原本的資料放回去，不動別處後來收藏的字", async () => {
      seedStored(STOKEY_WORDS, {
        apple: { createdAt: 1, definition: "fruit" },
      });
      const page = await mountLoaded();

      let removed;
      await act(async () => {
        ({ removed } = await page.current.removeWord("apple"));
      });
      fakeControl.dropEvents = true;
      writeElsewhere(STOKEY_WORDS, { banana: { createdAt: 2 } });
      let restored;
      await act(async () => {
        restored = await page.current.restoreWord("apple", removed);
      });
      await settle();

      expect(restored).toBe(true);

      expect(peekStored(STOKEY_WORDS)).toEqual({
        banana: { createdAt: 2 },
        apple: { createdAt: 1, definition: "fruit" },
      });
      expect(page.current.wordList).toEqual(["apple", "banana"]);
    });

    test("復原時別處已經又收藏了同一個字：保留別處那一筆", async () => {
      seedStored(STOKEY_WORDS, {});
      const page = await mountLoaded();
      fakeControl.dropEvents = true;
      writeElsewhere(STOKEY_WORDS, { apple: { createdAt: 9 } });

      let wrote;
      await act(async () => {
        wrote = await page.current.restoreWord("apple", { createdAt: 1 });
      });

      // 字已經在生詞本裡：不寫入，但也不算失敗
      expect(wrote).toBe(true);
      expect(writesTo(STOKEY_WORDS)).toEqual([]);
      expect(peekStored(STOKEY_WORDS)).toEqual({ apple: { createdAt: 9 } });
    });

    test("刪除時寫不進儲存：回報失敗，字還在", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();
      fakeControl.beforeSet = () => {
        throw new Error("QUOTA_BYTES quota exceeded");
      };

      let result;
      await act(async () => {
        result = await page.current.removeWord("apple");
      });

      expect(result).toEqual({ removed: null, ok: false });
      expect(storedWords()).toEqual(["apple"]);
    });

    test("刪除時連儲存都讀不到：回報失敗，不會當成別處已經刪掉", async () => {
      seedStored(STOKEY_WORDS, { apple: { createdAt: 1 } });
      const page = await mountLoaded();
      fakeControl.failWith = new Error("Extension context invalidated.");

      let result;
      await act(async () => {
        result = await page.current.removeWord("apple");
      });

      expect(result).toEqual({ removed: null, ok: false });
    });

    test("復原時寫不進儲存：回報失敗", async () => {
      seedStored(STOKEY_WORDS, {});
      const page = await mountLoaded();
      fakeControl.beforeSet = () => {
        throw new Error("QUOTA_BYTES quota exceeded");
      };

      let result;
      await act(async () => {
        result = await page.current.restoreWord("apple", { createdAt: 1 });
      });

      expect(result).toBe(false);
      expect(storedWords()).toEqual([]);
    });
  });
});
