/**
 * 組下一批時，畫面上的段落先挑進去（任務帶 args.isUrgent）。
 *
 * 快速連翻好幾頁時，前面幾頁的段落早就排在佇列裡；先進先出的話，讀者停下來看的這一頁
 * 要等它們都送完。改成每次組下一批時先挑回答「急」的任務，其餘照進佇列的順序補滿。
 * 只改「哪幾筆進下一批」：一批裡面照舊是進佇列的先後（AI 要連續的段落才有前後文），
 * 什麼時候送、一批最多幾筆幾個字都不變，總共的請求數不會比先進先出多，也不丟掉任何任務；
 * 沒帶判斷的任務（劃詞翻譯框、字幕、字典）照舊先進先出。
 */
import { clearAllBatchQueue, getBatchQueue } from "./batchQueue";

describe("batchQueue: on-screen tasks go into the next batch first", () => {
  // 每一批各自的 release，依送出順序排；呼叫 releaseBatch(i) 讓第 i 批回來
  let releases;
  const slowTask = jest.fn();
  const releaseBatch = (index) => releases[index]();
  // 一筆任務要等安靜時間（這裡的 batchInterval 是 10 毫秒）才會送出
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 30));
  const batches = () => slowTask.mock.calls.map(([payloads]) => payloads);
  // 斷言失敗時 afterEach 銷毀佇列，還沒回來的任務會被拒絕：先接住，免得連累後面的測試
  const guard = (...tasks) =>
    tasks.flat().forEach((task) => task.catch(() => {}));

  beforeEach(() => {
    releases = [];
    slowTask.mockImplementation(
      (payloads) =>
        new Promise((resolve) => {
          releases.push(() => resolve(payloads.map((text) => [`T:${text}`])));
        })
    );
  });

  afterEach(() => {
    clearAllBatchQueue();
    jest.clearAllMocks();
  });

  // 第一批在路上時再進來的任務；urgent 是一個 Set，測試可以隨時改誰在畫面上
  const addWhileBusy = async (key, texts, urgent, options = {}) => {
    const queue = getBatchQueue(key, slowTask, {
      batchInterval: 10,
      batchSize: 1,
      batchLength: 1000,
      ...options,
    });
    const first = queue.addTask("first");
    await quiet();
    expect(slowTask).toHaveBeenCalledTimes(1);
    const later = texts.map((text) =>
      queue.addTask(
        text,
        urgent ? { isUrgent: () => urgent.has(text) } : undefined
      )
    );
    guard(first, later);
    return { queue, first, later };
  };

  test("the next batch takes the urgent tasks first, the earlier ones wait", async () => {
    // 讀者停在 C、D 那一頁；A、B 是先翻過去的頁
    const urgent = new Set(["C", "D"]);
    const { first, later } = await addWhileBusy(
      "urgent-order",
      ["A", "B", "C", "D"],
      urgent,
      { batchSize: 2 }
    );

    releaseBatch(0);
    await first;
    await quiet();
    expect(batches()[1]).toEqual(["C", "D"]);

    releaseBatch(1);
    await quiet();
    expect(batches()[2]).toEqual(["A", "B"]);
    releaseBatch(2);
    // 先後換了，譯文仍各自對到自己的任務
    await expect(Promise.all(later)).resolves.toEqual([
      ["T:A"],
      ["T:B"],
      ["T:C"],
      ["T:D"],
    ]);
  });

  test("inside a batch the tasks keep their queue order (consecutive paragraphs for the AI)", async () => {
    // 畫面邊緣的 A 量起來已經不在畫面上了，照樣跟在後面補滿這一批，但不會被移到 D 後面
    const urgent = new Set(["B", "D"]);
    const { first, later } = await addWhileBusy(
      "queue-order",
      ["A", "B", "C", "D"],
      urgent,
      { batchSize: 3 }
    );

    releaseBatch(0);
    await first;
    await quiet();
    expect(batches()[1]).toEqual(["A", "B", "D"]);

    releaseBatch(1);
    await quiet();
    expect(batches()[2]).toEqual(["C"]);
    releaseBatch(2);
    await Promise.all(later);
  });

  test("tasks without the callback keep exact first-in-first-out order", async () => {
    const { first, later } = await addWhileBusy("fifo", ["A", "B", "C"], null, {
      batchSize: 3,
    });

    releaseBatch(0);
    await first;
    await quiet();
    expect(batches()[1]).toEqual(["A", "B", "C"]);
    releaseBatch(1);
    await Promise.all(later);
  });

  test("urgency is asked when the batch is formed, not when the task arrives", async () => {
    // 進佇列時 A 在畫面上，讀者接著翻到 C 那一頁
    const urgent = new Set(["A"]);
    const { first, later } = await addWhileBusy(
      "late-question",
      ["A", "B", "C"],
      urgent,
      { batchSize: 2 }
    );
    urgent.clear();
    urgent.add("C");

    releaseBatch(0);
    await first;
    await quiet();
    // 挑的是 C 和補滿的 A，一批裡面照進佇列的先後
    expect(batches()[1]).toEqual(["A", "C"]);

    releaseBatch(1);
    await quiet();
    expect(batches()[2]).toEqual(["B"]);
    releaseBatch(2);
    await Promise.all(later);
  });

  test("tasks left behind keep their original order for the next batch", async () => {
    const urgent = new Set(["B", "D"]);
    const { first, later } = await addWhileBusy(
      "left-behind",
      ["A", "B", "C", "D", "E"],
      urgent,
      { batchSize: 2 }
    );

    releaseBatch(0);
    await first;
    await quiet();
    expect(batches()[1]).toEqual(["B", "D"]);

    // 讀者翻走了：剩下的照原本的先後，不是照上一次排過的順序
    urgent.clear();
    releaseBatch(1);
    await quiet();
    expect(batches()[2]).toEqual(["A", "C"]);

    releaseBatch(2);
    await quiet();
    expect(batches()[3]).toEqual(["E"]);
    releaseBatch(3);
    await expect(Promise.all(later)).resolves.toHaveLength(5);
  });

  test("never more requests or bigger batches than first-in-first-out, and nothing is dropped", async () => {
    const texts = ["a", "b", "c", "d", "e", "f", "g"];
    const urgent = new Set(["b", "d", "g"]);
    const { first, later } = await addWhileBusy("same-count", texts, urgent, {
      batchSize: 3,
    });

    releaseBatch(0);
    await first;
    for (let i = 1; i <= 3; i += 1) {
      await quiet();
      releaseBatch(i);
    }
    await expect(Promise.all(later)).resolves.toEqual(
      texts.map((text) => [`T:${text}`])
    );
    // 先進先出也是 first 加上 3、3、1 三批
    expect(slowTask).toHaveBeenCalledTimes(4);
    expect(batches().slice(1)).toEqual([
      ["b", "d", "g"],
      ["a", "c", "e"],
      ["f"],
    ]);
    expect(batches().flat().sort()).toEqual(["first", ...texts].sort());
  });

  test("the character limit still applies to the reordered batch", async () => {
    const urgent = new Set(["bbbbbbbb"]);
    const { first, later } = await addWhileBusy(
      "length-limit",
      ["aaaa", "bbbbbbbb", "cc"],
      urgent,
      { batchSize: 10, batchLength: 10 }
    );

    releaseBatch(0);
    await first;
    await quiet();
    // 8 + 4 超過 10 個字：aaaa 放不下就跳過，往後找放得下的 cc（8 + 2）
    expect(batches()[1]).toEqual(["bbbbbbbb", "cc"]);

    releaseBatch(1);
    await quiet();
    expect(batches()[2]).toEqual(["aaaa"]);
    releaseBatch(2);
    await Promise.all(later);
    // 先進先出也是兩個請求：[aaaa]、[bbbbbbbb, cc]
    expect(slowTask).toHaveBeenCalledTimes(3);
  });

  test("when the character limit decides, picking urgent first never costs an extra request", async () => {
    // 先進先出：[A, B]、[C, D] 兩個請求。急的 D 先挑會變成 [A, D]，剩下的 B、C 加起來 11 個字
    // 湊不成一批、要多送一個請求：這一批照先進先出，D 留到下一批（那時候它還是急的，排在 C 前面挑）
    const urgent = new Set(["dddd"]);
    const texts = ["aaaaa", "bbbbb", "cccccc", "dddd"];
    const { first, later } = await addWhileBusy("length-count", texts, urgent, {
      batchSize: 10,
      batchLength: 10,
    });

    releaseBatch(0);
    await first;
    await quiet();
    expect(batches()[1]).toEqual(["aaaaa", "bbbbb"]);
    releaseBatch(1);
    await quiet();
    expect(batches()[2]).toEqual(["cccccc", "dddd"]);
    releaseBatch(2);
    await expect(Promise.all(later)).resolves.toEqual(
      texts.map((text) => [`T:${text}`])
    );
    expect(slowTask).toHaveBeenCalledTimes(3);
  });

  test("a callback that throws counts as not urgent and does not stop the queue", async () => {
    const queue = getBatchQueue("throws", slowTask, {
      batchInterval: 10,
      batchSize: 1,
      batchLength: 1000,
    });
    const first = queue.addTask("first");
    await quiet();
    const broken = queue.addTask("A", {
      isUrgent: () => {
        throw new Error("node is gone");
      },
    });
    const urgent = queue.addTask("B", { isUrgent: () => true });
    guard(first, broken, urgent);

    releaseBatch(0);
    await first;
    await quiet();
    expect(batches()[1]).toEqual(["B"]);
    releaseBatch(1);
    await quiet();
    expect(batches()[2]).toEqual(["A"]);
    releaseBatch(2);
    await expect(Promise.all([broken, urgent])).resolves.toEqual([
      ["T:A"],
      ["T:B"],
    ]);
  });

  test("streamed results still reach their own task after reordering", async () => {
    let release;
    const streamTask = jest.fn(async function* (payloads) {
      await new Promise((resolve) => {
        release = resolve;
      });
      // 後面的先回來，id 是這一批裡的位置
      for (let id = payloads.length - 1; id >= 0; id -= 1) {
        yield { id, result: [`S:${payloads[id]}`, "en"] };
      }
    });
    const queue = getBatchQueue("stream", streamTask, {
      batchInterval: 10,
      batchSize: 2,
      batchLength: 1000,
    });
    const first = queue.addTask("first");
    await quiet();
    const later = ["A", "B", "C"].map((text) =>
      queue.addTask(text, { isUrgent: () => text === "C" })
    );
    guard(first, later);

    release();
    await first;
    await quiet();
    // 這一批是佇列裡不相鄰的 A 和 C（B 留到下一批）
    expect(streamTask.mock.calls[1][0]).toEqual(["A", "C"]);
    release();
    await quiet();
    expect(streamTask.mock.calls[2][0]).toEqual(["B"]);
    release();
    await expect(Promise.all(later)).resolves.toEqual([
      ["S:A", "en"],
      ["S:B", "en"],
      ["S:C", "en"],
    ]);
  });

  test("with two batches allowed, a waiting batch that is not full still waits", async () => {
    // 只改順序、不改送出的時機：沒湊滿的一批不會因為有急件就提早送
    const queue = getBatchQueue("concurrent", slowTask, {
      batchInterval: 10,
      batchSize: 3,
      batchLength: 1000,
      maxConcurrent: 2,
    });
    const first = ["x", "y", "z"].map((text) => queue.addTask(text));
    expect(slowTask).toHaveBeenCalledTimes(1);
    const later = ["A", "B"].map((text) =>
      queue.addTask(text, { isUrgent: () => text === "B" })
    );
    guard(first, later);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(slowTask).toHaveBeenCalledTimes(1);

    releaseBatch(0);
    await Promise.all(first);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(batches()[1]).toEqual(["A", "B"]);
    releaseBatch(1);
    await Promise.all(later);
  });
});
