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
});
