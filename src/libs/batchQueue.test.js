import { clearAllBatchQueue, getBatchQueue } from "./batchQueue";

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
});
