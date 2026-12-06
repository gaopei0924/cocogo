import {
  QUIET_INTERVAL,
  clearAllBatchQueue,
  getBatchQueue,
} from "./batchQueue";

const OPTIONS = { batchInterval: 10, batchSize: 5, batchLength: 1000 };

const echoTask = jest.fn();

describe("batchQueue", () => {
  beforeEach(() => {
    // CRA 的 jest 設定會在每個測試前重設 mock，實作要在這裡補上
    echoTask.mockImplementation(async (payloads) =>
      payloads.map((text) => [`T:${text}`, "en"])
    );
  });

  afterEach(() => {
    clearAllBatchQueue();
    jest.clearAllMocks();
  });

  test("reuses one queue per key", () => {
    expect(getBatchQueue("reuse", echoTask, OPTIONS)).toBe(
      getBatchQueue("reuse", echoTask, OPTIONS)
    );
  });

  test("merges tasks added within the interval into one batch", async () => {
    const queue = getBatchQueue("merge", echoTask, OPTIONS);

    await expect(
      Promise.all([queue.addTask("a"), queue.addTask("b")])
    ).resolves.toEqual([
      ["T:a", "en"],
      ["T:b", "en"],
    ]);
    expect(echoTask).toHaveBeenCalledTimes(1);
    expect(echoTask).toHaveBeenCalledWith(["a", "b"], undefined);
  });

  // 上游已修：清除後要真的從表裡拿掉，之後同一個 key 才會拿到全新的佇列
  test("clearAllBatchQueue drops queues so the next call gets a fresh one", () => {
    const before = getBatchQueue("fresh", echoTask, OPTIONS);

    clearAllBatchQueue();

    expect(getBatchQueue("fresh", echoTask, OPTIONS)).not.toBe(before);
  });

  test("clearAllBatchQueue rejects tasks that were still waiting", async () => {
    const queue = getBatchQueue("pending", echoTask, OPTIONS);
    const pending = queue.addTask("a");

    clearAllBatchQueue();

    await expect(pending).rejects.toThrow("Queue instance was destroyed.");
    expect(echoTask).not.toHaveBeenCalled();
  });

  test("a destroyed queue refuses new tasks instead of hanging", async () => {
    const stale = getBatchQueue("stale", echoTask, OPTIONS);

    clearAllBatchQueue();

    await expect(stale.addTask("late")).rejects.toThrow(
      "Queue instance was destroyed."
    );
    expect(echoTask).not.toHaveBeenCalled();
  });

  test("the fresh queue after clearing translates normally", async () => {
    getBatchQueue("again", echoTask, OPTIONS);
    clearAllBatchQueue();

    const queue = getBatchQueue("again", echoTask, OPTIONS);

    await expect(queue.addTask("x")).resolves.toEqual(["T:x", "en"]);
  });

  test("a batch in flight does not start more work after clearing", async () => {
    let release;
    const slowTask = jest.fn(
      (payloads) =>
        new Promise((resolve) => {
          release = () => resolve(payloads.map((text) => [text, ""]));
        })
    );
    const queue = getBatchQueue("inflight", slowTask, {
      ...OPTIONS,
      batchSize: 1,
    });

    const first = queue.addTask("first");
    const second = queue.addTask("second");
    await Promise.resolve();

    clearAllBatchQueue();
    release();

    await expect(first).resolves.toEqual(["first", ""]);
    await expect(second).rejects.toThrow("Queue instance was destroyed.");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(slowTask).toHaveBeenCalledTimes(1);
  });

  // 等待時間：一波段落到齊就送，batchInterval 只是最長等待時間
  describe("timing", () => {
    const flush = async () => {
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
    };

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    test("a lone task goes out after the quiet window, not the full interval", async () => {
      const queue = getBatchQueue("quiet", echoTask, {
        ...OPTIONS,
        batchInterval: 1000,
      });

      const result = queue.addTask("a");
      jest.advanceTimersByTime(QUIET_INTERVAL - 1);
      expect(echoTask).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(echoTask).toHaveBeenCalledWith(["a"], undefined);
      await expect(result).resolves.toEqual(["T:a", "en"]);
    });

    test("tasks that keep coming are merged but never wait past batchInterval", async () => {
      const queue = getBatchQueue("steady", echoTask, {
        batchInterval: 200,
        batchSize: 50,
        batchLength: 100000,
      });

      // 每 30 毫秒來一筆，永遠不會安靜到 QUIET_INTERVAL
      const results = [];
      for (let i = 0; i < 10; i += 1) {
        results.push(queue.addTask(`t${i}`));
        jest.advanceTimersByTime(30);
      }
      // 第一批在 200 毫秒時送出，只含那之前進來的 7 筆
      expect(echoTask).toHaveBeenCalledTimes(1);
      expect(echoTask.mock.calls[0][0]).toEqual([
        "t0",
        "t1",
        "t2",
        "t3",
        "t4",
        "t5",
        "t6",
      ]);

      await flush();
      jest.advanceTimersByTime(QUIET_INTERVAL);
      expect(echoTask).toHaveBeenCalledTimes(2);
      expect(echoTask.mock.calls[1][0]).toEqual(["t7", "t8", "t9"]);
      await expect(Promise.all(results)).resolves.toHaveLength(10);
    });

    test("tasks that piled up during a slow batch go right after it", async () => {
      let release;
      const slowTask = jest.fn(
        (payloads) =>
          new Promise((resolve) => {
            release = () => resolve(payloads.map((text) => [text, ""]));
          })
      );
      const queue = getBatchQueue("pileup", slowTask, {
        batchInterval: 400,
        batchSize: 50,
        batchLength: 100000,
      });

      const first = queue.addTask("first");
      jest.advanceTimersByTime(QUIET_INTERVAL);
      expect(slowTask).toHaveBeenCalledTimes(1);

      // 第一批還在等回應時進來的段落
      const second = queue.addTask("second");
      jest.advanceTimersByTime(1000);
      expect(slowTask).toHaveBeenCalledTimes(1);

      release();
      await expect(first).resolves.toEqual(["first", ""]);
      await flush();
      // 已經等超過 batchInterval，不必再等
      jest.advanceTimersByTime(0);
      expect(slowTask).toHaveBeenCalledTimes(2);
      expect(slowTask.mock.calls[1][0]).toEqual(["second"]);
      release();
      await expect(second).resolves.toEqual(["second", ""]);
    });
  });

  // 同一條佇列同時送出幾批（maxConcurrent）：只有湊滿的一批會提早送，請求數不變
  // 用假的計時器：安靜時間只有 QUIET_INTERVAL 毫秒，真的計時器在機器忙的時候會超過，
  // 本來該併成一批的段落被拆開，測試就會偶爾失敗
  describe("concurrent batches", () => {
    // 每一批各自的 release，依送出順序排；呼叫 releaseBatch(i) 讓第 i 批回來
    let releases;
    const slowTask = jest.fn();
    const releaseBatch = (index) => releases[index]();
    const flush = async () => {
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
      }
    };
    // 先讓已經回來的批次跑完收尾，再讓時間往前走 ms 毫秒，最後再讓因此送出的批次跑一輪
    const settle = async (ms = 0) => {
      await flush();
      jest.advanceTimersByTime(ms);
      await flush();
    };

    beforeEach(() => {
      jest.useFakeTimers();
      releases = [];
      slowTask.mockImplementation(
        (payloads) =>
          new Promise((resolve) => {
            releases.push(() => resolve(payloads.map((text) => [`T:${text}`])));
          })
      );
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const addAll = (queue, texts) => texts.map((text) => queue.addTask(text));

    test("a second full batch goes out while the first is still pending", async () => {
      const queue = getBatchQueue("overlap", slowTask, {
        ...OPTIONS,
        batchSize: 2,
        maxConcurrent: 2,
      });

      const first = addAll(queue, ["a", "b"]);
      expect(slowTask).toHaveBeenCalledTimes(1);
      const second = addAll(queue, ["c", "d"]);
      expect(slowTask).toHaveBeenCalledTimes(2);
      expect(slowTask.mock.calls.map(([payloads]) => payloads)).toEqual([
        ["a", "b"],
        ["c", "d"],
      ]);

      // 後送的那一批先回來：譯文仍各自對到自己的段落
      releaseBatch(1);
      await expect(Promise.all(second)).resolves.toEqual([["T:c"], ["T:d"]]);
      releaseBatch(0);
      await expect(Promise.all(first)).resolves.toEqual([["T:a"], ["T:b"]]);
    });

    test("a batch that is not full yet waits for the pending one", async () => {
      const queue = getBatchQueue("partial", slowTask, {
        ...OPTIONS,
        batchSize: 2,
        maxConcurrent: 2,
      });

      const first = addAll(queue, ["a", "b"]);
      const late = queue.addTask("c");
      await settle(100);
      // 只有一段，不提早送：等第一批回來再跟之後進來的段落一起送
      expect(slowTask).toHaveBeenCalledTimes(1);

      releaseBatch(0);
      await Promise.all(first);
      await settle(30);
      expect(slowTask).toHaveBeenCalledTimes(2);
      expect(slowTask.mock.calls[1][0]).toEqual(["c"]);
      releaseBatch(1);
      await expect(late).resolves.toEqual(["T:c"]);
    });

    test("never has more batches pending than maxConcurrent", async () => {
      const queue = getBatchQueue("limit", slowTask, {
        ...OPTIONS,
        batchSize: 2,
        maxConcurrent: 2,
      });

      const all = addAll(queue, ["a", "b", "c", "d", "e", "f"]);
      await settle();
      expect(slowTask).toHaveBeenCalledTimes(2);

      // 一批回來，空出的位置給已經湊滿的第三批
      releaseBatch(0);
      await settle();
      await settle();
      expect(slowTask).toHaveBeenCalledTimes(3);
      expect(slowTask.mock.calls[2][0]).toEqual(["e", "f"]);

      releaseBatch(1);
      releaseBatch(2);
      await expect(Promise.all(all)).resolves.toEqual(
        ["a", "b", "c", "d", "e", "f"].map((text) => [`T:${text}`])
      );
      // 總共還是三個請求
      await settle(100);
      expect(slowTask).toHaveBeenCalledTimes(3);
    });

    test("a batch that is full by length also goes out early", async () => {
      // 每段 5 個字，字數上限 10：兩段就湊滿一批
      const queue = getBatchQueue("length", slowTask, {
        batchInterval: 10,
        batchSize: 10,
        batchLength: 10,
        maxConcurrent: 2,
      });

      const all = addAll(queue, ["aaaaa", "bbbbb", "ccccc", "ddddd"]);
      await settle(100);
      expect(slowTask.mock.calls.map(([payloads]) => payloads)).toEqual([
        ["aaaaa", "bbbbb"],
        ["ccccc", "ddddd"],
      ]);

      releaseBatch(0);
      releaseBatch(1);
      await expect(Promise.all(all)).resolves.toHaveLength(4);
    });

    test("after the early batches return, the rest still waits for the quiet window", async () => {
      const queue = getBatchQueue("rest", slowTask, {
        batchInterval: 1000,
        batchSize: 3,
        batchLength: 1000,
        maxConcurrent: 2,
      });

      const all = addAll(queue, ["a", "b", "c", "d", "e", "f", "g"]);
      await settle();
      expect(slowTask).toHaveBeenCalledTimes(2);

      releaseBatch(0);
      releaseBatch(1);
      // 前兩批都回來了，剩下的一段照舊等安靜時間，不馬上送
      await settle(QUIET_INTERVAL - 1);
      expect(slowTask).toHaveBeenCalledTimes(2);

      // 安靜時間內進來的段落併進同一個請求，安靜時間從它進來時重新算
      all.push(queue.addTask("h"));
      await settle(QUIET_INTERVAL - 1);
      expect(slowTask).toHaveBeenCalledTimes(2);
      await settle(1);
      expect(slowTask).toHaveBeenCalledTimes(3);
      expect(slowTask.mock.calls[2][0]).toEqual(["g", "h"]);

      releaseBatch(2);
      await expect(Promise.all(all)).resolves.toHaveLength(8);
    });

    test("by default batches still go one at a time", async () => {
      const queue = getBatchQueue("serial", slowTask, {
        ...OPTIONS,
        batchSize: 2,
      });

      const all = addAll(queue, ["a", "b", "c", "d"]);
      await settle(100);
      expect(slowTask).toHaveBeenCalledTimes(1);

      releaseBatch(0);
      await settle(30);
      expect(slowTask).toHaveBeenCalledTimes(2);
      expect(slowTask.mock.calls[1][0]).toEqual(["c", "d"]);
      releaseBatch(1);
      await expect(Promise.all(all)).resolves.toHaveLength(4);
    });

    test("clearing with two batches pending lets them finish and starts nothing else", async () => {
      const queue = getBatchQueue("clear2", slowTask, {
        ...OPTIONS,
        batchSize: 2,
        maxConcurrent: 2,
      });

      const pending = addAll(queue, ["a", "b", "c", "d"]);
      const waiting = addAll(queue, ["e", "f"]);
      await settle();
      expect(slowTask).toHaveBeenCalledTimes(2);

      clearAllBatchQueue();
      releaseBatch(0);
      releaseBatch(1);

      await expect(Promise.all(pending)).resolves.toEqual(
        ["a", "b", "c", "d"].map((text) => [`T:${text}`])
      );
      for (const task of waiting) {
        await expect(task).rejects.toThrow("Queue instance was destroyed.");
      }
      await settle(30);
      expect(slowTask).toHaveBeenCalledTimes(2);
    });
  });

  // 「重新翻譯畫面上的段落」：這一批裡有重送的段落時，告訴 taskFn 是哪幾段（上下文據此少帶回合）；
  // 沒有的話照舊只傳第一筆任務的參數
  describe("re-sent paragraphs", () => {
    test("a batch without re-sent tasks passes the first task's args unchanged", async () => {
      const queue = getBatchQueue("plain-args", echoTask, OPTIONS);
      const args = { textFormat: "html" };
      await Promise.all([queue.addTask("a", args), queue.addTask("b", args)]);
      expect(echoTask).toHaveBeenCalledTimes(1);
      expect(echoTask.mock.calls[0][1]).toBe(args);
    });

    test("a batch with re-sent tasks lists their positions and keeps the rest of the args", async () => {
      const queue = getBatchQueue("refresh-args", echoTask, OPTIONS);
      const args = { textFormat: "html" };
      await Promise.all([
        queue.addTask("a", args),
        queue.addTask("b", { ...args, refresh: true }),
        queue.addTask("c", args),
        queue.addTask("d", { ...args, refresh: true }),
      ]);
      expect(echoTask).toHaveBeenCalledTimes(1);
      expect(echoTask.mock.calls[0][0]).toEqual(["a", "b", "c", "d"]);
      expect(echoTask.mock.calls[0][1]).toEqual({
        textFormat: "html",
        refreshIds: [1, 3],
      });
      // 呼叫端的參數物件沒有被改動
      expect(args).toEqual({ textFormat: "html" });
    });
  });
});
