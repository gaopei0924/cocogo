import {
  debounceLeading,
  extractJson,
  isMatch,
  limitFloat,
  limitNumber,
  parseJsonObj,
  stripMarkdownCodeBlock,
  truncateWords,
  withTimeout,
} from "./utils";

describe("isMatch", () => {
  // Kobo 網址的正反例已由 subRules.test.js 經 matchRule 覆蓋，這裡只測比對規則本身
  test.each([
    ["完全相同的主機", "www.example.com", "www.example.com", true],
    [
      "中間的 * 可以跨過斜線",
      "https://a.example.com/x/y/z",
      "https://a.example.com/*/z",
      true,
    ],
    [
      "兩端自動補 *，前後多出的文字也算比對成功",
      "https://www.example.com/page?x=1",
      "example.com",
      true,
    ],
    ["不相干的網址", "https://other.org/", "example.com", false],
    ["網址比樣式短", "a.com", "https://a.com/", false],
  ])("%s", (_, s, p, expected) => {
    expect(isMatch(s, p)).toBe(expected);
  });

  test.each([
    ["", "example.com"],
    ["https://example.com/", ""],
    ["", ""],
  ])("空字串一律不比對成功（s=%p, p=%p）", (s, p) => {
    expect(isMatch(s, p)).toBe(false);
  });

  // 已知的過寬比對：* 會跨過斜線與問號，網址參數裡帶完整的 Kobo 網址時也會比對成功。
  // 說明見 src/config/rules.js 中 "https://*.kobo.com/, ..." 規則上方的註解，若之後改成嚴格比對要一併更新這裡
  test("網址參數裡帶完整的 https://www.kobo.com/ 時仍會比對成功", () => {
    expect(
      isMatch(
        "https://www.google.com/url?q=https://www.kobo.com/reader",
        "https://*.kobo.com/"
      )
    ).toBe(true);
  });
});

describe("stripMarkdownCodeBlock", () => {
  test.each([
    ["```json 圍欄", '```json\n{"a":1}\n```', '{"a":1}'],
    ["沒有語言標記的圍欄", "```\nhello\n```", "hello"],
    ["大寫語言標記", "```JSON\n[1]\n```", "[1]"],
    ["沒有圍欄時原樣回傳", "plain text", "plain text"],
  ])("%s", (_, input, expected) => {
    expect(stripMarkdownCodeBlock(input)).toBe(expected);
  });

  test("startOnly 只拿掉開頭的圍欄（串流途中結尾還沒到）", () => {
    expect(stripMarkdownCodeBlock('```json\n{"a":1', true)).toBe('{"a":1');
    expect(stripMarkdownCodeBlock("```json\n{}\n```", true)).toBe("{}\n```");
  });

  test.each([[""], [null], [undefined]])("空輸入回傳空字串（%p）", (input) => {
    expect(stripMarkdownCodeBlock(input)).toBe("");
  });
});

describe("extractJson", () => {
  test("從前後的說明文字中取出跨行的 JSON 物件", () => {
    expect(extractJson('Sure! Here it is:\n{"a":\n1}\nThanks.')).toBe(
      '{"a":\n1}'
    );
  });

  test("也能取出陣列", () => {
    expect(extractJson("result: [1,\n2] done")).toBe("[1,\n2]");
  });

  // 目前是貪婪比對：從第一個 { 一路取到最後一個 }
  test("有兩段 JSON 時會從第一個 { 取到最後一個 }", () => {
    expect(extractJson('a {"x":1} b {"y":2} c')).toBe('{"x":1} b {"y":2}');
  });

  test("沒有 JSON 時回傳 null", () => {
    expect(extractJson("no json here")).toBeNull();
  });
});

describe("parseJsonObj", () => {
  test.each([
    ["補上缺少的大括號", '"a": 1, "b": "x"', { a: 1, b: "x" }],
    ["完整物件", '{"a":1}', { a: 1 }],
    ["開頭有空白的完整物件", '  {"a":1}', { a: 1 }],
  ])("%s", (_, input, expected) => {
    expect(parseJsonObj(input)).toEqual(expected);
  });

  test.each([
    ["not json"],
    ["{bad"],
    [""],
    [null],
    [undefined],
    [42],
    [{ a: 1 }],
  ])("無效輸入或不是字串時回傳空物件（%p）", (input) => {
    expect(parseJsonObj(input)).toEqual({});
  });
});

describe("withTimeout", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("任務先完成時回傳任務結果", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 1000)).resolves.toBe("ok");
  });

  test("也接受回傳 Promise 的函式", async () => {
    await expect(withTimeout(() => Promise.resolve(1), 1000)).resolves.toBe(1);
  });

  test("逾時後以指定訊息拒絕", async () => {
    const pending = withTimeout(new Promise(() => {}), 500, "too slow");
    jest.advanceTimersByTime(500);
    await expect(pending).rejects.toThrow("too slow");
  });

  test("沒給訊息時用預設的 Task timed out", async () => {
    const pending = withTimeout(new Promise(() => {}), 100);
    jest.advanceTimersByTime(100);
    await expect(pending).rejects.toThrow("Task timed out");
  });
});

describe("limitNumber / limitFloat", () => {
  test.each([
    [5, 0, 10, 5],
    [-1, 0, 10, 0],
    [11, 0, 10, 10],
    ["7.9", 0, 10, 7],
    ["abc", 3, 10, 3],
  ])("limitNumber(%p, %p, %p) = %p", (num, min, max, expected) => {
    expect(limitNumber(num, min, max)).toBe(expected);
  });

  test("limitNumber 預設範圍是 0 到 100", () => {
    expect(limitNumber(150)).toBe(100);
    expect(limitNumber(undefined)).toBe(0);
  });

  test.each([
    [1.5, 0, 2, 1.5],
    [-1, 0, 2, 0],
    [3, 0, 2, 2],
    ["abc", 0.5, 2, 0.5],
  ])("limitFloat(%p, %p, %p) = %p", (num, min, max, expected) => {
    expect(limitFloat(num, min, max)).toBe(expected);
  });
});

describe("truncateWords", () => {
  test("沒超過長度時原樣回傳", () => {
    expect(truncateWords("short text", 20)).toBe("short text");
    expect(truncateWords("12345", 5)).toBe("12345");
  });

  test("超過長度時在最後一個空白處截斷並加上省略號", () => {
    expect(truncateWords("aaa bbb ccc", 8)).toBe("aaa bbb …");
  });

  test("不是字串時回傳空字串", () => {
    expect(truncateWords(null)).toBe("");
    expect(truncateWords(123)).toBe("");
  });
});

describe("debounceLeading", () => {
  const flushMicrotasks = () => Promise.resolve();

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("the first call runs right after the current event, without waiting", async () => {
    const fn = jest.fn();
    const run = debounceLeading(fn, 100);

    run();
    run(); // 同一輪的呼叫一起處理
    expect(fn).not.toHaveBeenCalled();
    await flushMicrotasks();
    expect(fn).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("calls that keep coming are merged into one trailing run", async () => {
    const fn = jest.fn();
    const run = debounceLeading(fn, 100);

    run();
    await flushMicrotasks();
    for (let i = 0; i < 5; i += 1) {
      jest.advanceTimersByTime(30);
      run();
    }
    expect(fn).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(99);
    expect(fn).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  test("after a quiet period the next call runs right away again", async () => {
    const fn = jest.fn();
    const run = debounceLeading(fn, 100);

    run();
    await flushMicrotasks();
    jest.advanceTimersByTime(100);
    run();
    await flushMicrotasks();
    expect(fn).toHaveBeenCalledTimes(2);
  });

  test("cancel drops both the queued first run and the trailing run", async () => {
    const fn = jest.fn();
    const run = debounceLeading(fn, 100);

    run();
    run.cancel();
    await flushMicrotasks();
    jest.advanceTimersByTime(200);
    expect(fn).not.toHaveBeenCalled();
  });
});
