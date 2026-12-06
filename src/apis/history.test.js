/**
 * 智慧上下文的紀錄：以「回合」（一問一答）為單位保存。
 * 以前照訊息則數截斷，設定 3 只留下 [回覆, 問題, 回覆]，開頭是一句沒有問題的回答；
 * 現在設定幾回合就帶幾回合，並且有長度上限，不會讓每個請求多帶好幾萬字。
 */
import { CONTEXT_CHAR_BUDGET, clearMsgHistory, getMsgHistory } from "./history";
import { DEFAULT_CONTEXT_SIZE } from "../config";

const SLUG = "history-test";

const user = (n, content = `question ${n}`) => ({ role: "user", content });
const assistant = (n, content = `answer ${n}`) => ({
  role: "assistant",
  content,
});
const addRounds = (history, from, to) => {
  for (let n = from; n <= to; n += 1) {
    history.add(user(n), assistant(n));
  }
};
const contents = (history) =>
  history.getAll().map((message) => message.content);
const roles = (history) => history.getAll().map((message) => message.role);

afterEach(() => {
  clearMsgHistory(SLUG);
});

describe("MsgHistory rounds", () => {
  test("size 3 keeps three whole rounds, starting with a user message", () => {
    const history = getMsgHistory(SLUG, 3);
    addRounds(history, 1, 5);

    expect(contents(history)).toEqual([
      "question 3",
      "answer 3",
      "question 4",
      "answer 4",
      "question 5",
      "answer 5",
    ]);
    expect(roles(history)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
  });

  test("size 1 keeps exactly the last round", () => {
    const history = getMsgHistory(SLUG, 1);
    addRounds(history, 1, 3);

    expect(contents(history)).toEqual(["question 3", "answer 3"]);
  });

  test.each([2, 3, 4, 7, 20])("size %i never leaves half a round", (size) => {
    const history = getMsgHistory(SLUG, size);
    for (let n = 1; n <= 25; n += 1) {
      history.add(user(n), assistant(n));
      const all = history.getAll();
      expect(all.length % 2).toBe(0);
      expect(all.length).toBe(Math.min(n, size) * 2);
      expect(all[0].role).toBe("user");
      expect(all[all.length - 1]).toEqual(assistant(n));
    }
  });

  test("ignores a half round", () => {
    const history = getMsgHistory(SLUG, 3);
    history.add(user(1), assistant(1));
    history.add(user(2), undefined);
    history.add(null, assistant(3));
    history.add(user(4), "");

    expect(contents(history)).toEqual(["question 1", "answer 1"]);
  });

  test("getAll returns a copy", () => {
    const history = getMsgHistory(SLUG, 3);
    history.add(user(1), assistant(1));
    history.getAll().push({ role: "user", content: "extra" });

    expect(history.getAll()).toHaveLength(2);
  });

  test("clear removes everything", () => {
    const history = getMsgHistory(SLUG, 3);
    addRounds(history, 1, 2);
    history.clear();

    expect(history.getAll()).toEqual([]);
  });

  test("uses the default size when none is given", () => {
    const history = getMsgHistory(SLUG);
    addRounds(history, 1, DEFAULT_CONTEXT_SIZE + 4);

    expect(history.getAll()).toHaveLength(DEFAULT_CONTEXT_SIZE * 2);
  });

  // 舊設定裡可能留著 0 或不是數字的值：0 等於不帶上下文（跟以前一樣），其他用預設值
  test.each([
    [0, 0],
    [-2, 0],
    ["2", 2],
    [2.9, 2],
    ["abc", DEFAULT_CONTEXT_SIZE],
    [NaN, DEFAULT_CONTEXT_SIZE],
  ])("size %p keeps %i rounds", (size, expected) => {
    const history = getMsgHistory(SLUG, size);
    addRounds(history, 1, 10);

    expect(history.getAll()).toHaveLength(expected * 2);
  });
});

describe("MsgHistory length budget", () => {
  const long = (n, length) => `${n}:`.padEnd(length, "x");

  test("drops the oldest rounds first when the history is too long", () => {
    const history = getMsgHistory(SLUG, 10);
    const quarter = Math.floor(CONTEXT_CHAR_BUDGET / 4);
    // 每回合大約是上限的一半：放得下兩回合，第三回合進來時最舊的要讓位
    for (let n = 1; n <= 4; n += 1) {
      history.add(
        user(n, long(n, quarter - 40)),
        assistant(n, long(n, quarter - 40))
      );
    }

    const all = history.getAll();
    expect(all).toHaveLength(4);
    expect(all.map((message) => message.content.split(":")[0])).toEqual([
      "3",
      "3",
      "4",
      "4",
    ]);
    expect(JSON.stringify(all).length).toBeLessThanOrEqual(
      CONTEXT_CHAR_BUDGET + 10
    );
  });

  // 一整批 20 段的原文加譯文本來就超過上限：最新的一回合還是要帶，否則功能等於沒開
  test("always keeps the most recent round, even when it alone is over the budget", () => {
    const history = getMsgHistory(SLUG, 3);
    history.add(user(1), assistant(1));
    history.add(
      user(2, long(2, CONTEXT_CHAR_BUDGET)),
      assistant(2, long(2, CONTEXT_CHAR_BUDGET))
    );

    expect(history.getAll()).toHaveLength(2);
    expect(history.getAll()[0].content.startsWith("2:")).toBe(true);

    history.add(user(3), assistant(3));
    expect(contents(history)).toEqual(["question 3", "answer 3"]);
  });

  test("short rounds are all kept up to the round limit", () => {
    const history = getMsgHistory(SLUG, 5);
    addRounds(history, 1, 5);

    expect(history.getAll()).toHaveLength(10);
  });

  // Gemini 的訊息是 { role, parts }，沒有 content 字串：長度照序列化後的大小算
  test("measures Gemini-style messages too", () => {
    const history = getMsgHistory(SLUG, 10);
    const part = (n) => ({
      role: n % 2 ? "user" : "model",
      parts: [{ text: long(n, CONTEXT_CHAR_BUDGET / 2) }],
    });
    history.add(part(1), part(2));
    history.add(part(3), part(4));

    const all = history.getAll();
    expect(all).toHaveLength(2);
    expect(all[0].parts[0].text.startsWith("3:")).toBe(true);
  });
});

describe("getMsgHistory", () => {
  test("returns the same history for the same service", () => {
    const history = getMsgHistory(SLUG, 3);
    history.add(user(1), assistant(1));

    expect(getMsgHistory(SLUG, 3).getAll()).toHaveLength(2);
    expect(getMsgHistory("history-test-other", 3).getAll()).toEqual([]);
    clearMsgHistory("history-test-other");
  });

  test("a smaller size shrinks an existing history right away", () => {
    addRounds(getMsgHistory(SLUG, 5), 1, 5);

    const history = getMsgHistory(SLUG, 2);

    expect(contents(history)).toEqual([
      "question 4",
      "answer 4",
      "question 5",
      "answer 5",
    ]);
  });

  test("a larger size lets an existing history grow", () => {
    const history = getMsgHistory(SLUG, 1);
    addRounds(history, 1, 2);
    expect(history.getAll()).toHaveLength(2);

    addRounds(getMsgHistory(SLUG, 3), 3, 4);

    expect(history.getAll()).toHaveLength(6);
  });

  test("clearMsgHistory starts over", () => {
    addRounds(getMsgHistory(SLUG, 3), 1, 2);
    clearMsgHistory(SLUG);

    expect(getMsgHistory(SLUG, 3).getAll()).toEqual([]);
  });
});
