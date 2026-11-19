/**
 * 子 frame 啟動時沿用分頁目前的翻譯開關：
 * Kobo 閱讀器在翻頁時才建立下一章的 iframe，若只看 iframe 自己比對到的規則（預設不翻譯），
 * 按過 Alt+Q 之後新章節仍是原文，再按一次又會把各 frame 反向切換，彼此越差越遠。
 *
 * 頂層在翻譯時，「僅顯示譯文」（transOnly）也一起沿用。
 *
 * 🔒 背景頁只回傳 {transOpen, transOnly?}，頂層 frame 回覆裡含 API 金鑰的設定不會轉給子 frame。
 */
import { MSG_TRANS_TOP_STATE } from "../config";
import { sendBgMsg } from "./msg";
import { kissLog } from "./log";
import {
  TOP_FRAME_STATE_TIMEOUT,
  applyTopFrameState,
  queryTopFrameState,
} from "./frameState";

jest.mock("./msg", () => ({
  sendBgMsg: jest.fn(),
}));

// config 會讀 LogLevel
jest.mock("./log", () => ({
  kissLog: jest.fn(),
  logger: { debug: jest.fn(), info: jest.fn() },
  LogLevel: { INFO: { value: 1 } },
}));

const never = () => new Promise(() => {});

describe("applyTopFrameState", () => {
  const RULE = Object.freeze({
    pattern: "*",
    transOpen: "false",
    selector: "p",
  });

  test.each(["true", "false"])(
    "頂層回報 transOpen %s 時覆寫，回傳新物件、不動原規則",
    (transOpen) => {
      const result = applyTopFrameState(RULE, { transOpen });

      expect(result).toEqual({ ...RULE, transOpen });
      expect(result).not.toBe(RULE);
      expect(RULE.transOpen).toBe("false");
    }
  );

  test.each([
    ["null", null],
    ["undefined", undefined],
    ["空物件", {}],
    ["布林值", { transOpen: true }],
    ["繼承全域", { transOpen: "*" }],
    ["其他字串", { transOpen: "yes" }],
    ["字串", "true"],
  ])("頂層狀態無效（%s）時原樣回傳", (_label, state) => {
    expect(applyTopFrameState(RULE, state)).toBe(RULE);
  });

  test("規則本身不存在時原樣回傳", () => {
    expect(applyTopFrameState(undefined, { transOpen: "true" })).toBe(
      undefined
    );
  });

  test("只覆寫 transOpen，回覆裡的其他欄位不會混進規則", () => {
    const result = applyTopFrameState(RULE, {
      transOpen: "true",
      selector: "script",
      setting: { apiKey: "sk-test-123" },
    });

    expect(result).toEqual({ ...RULE, transOpen: "true" });
  });

  describe("僅顯示譯文（transOnly）跟著頂層", () => {
    const BILINGUAL_RULE = Object.freeze({ ...RULE, transOnly: "false" });

    test("頂層在翻譯且是僅顯示譯文時，新章節也只顯示譯文", () => {
      const result = applyTopFrameState(BILINGUAL_RULE, {
        transOpen: "true",
        transOnly: "true",
      });

      expect(result).toEqual({
        ...BILINGUAL_RULE,
        transOpen: "true",
        transOnly: "true",
      });
      expect(BILINGUAL_RULE.transOnly).toBe("false");
    });

    test("頂層在翻譯且是雙語對照時，iframe 自己設成僅顯示譯文也改回雙語", () => {
      const result = applyTopFrameState(
        { ...RULE, transOnly: "true" },
        { transOpen: "true", transOnly: "false" }
      );

      expect(result.transOnly).toBe("false");
    });

    test("頂層沒在翻譯時也沿用 transOnly（之後按 Alt+Q 打開才會跟舊章節一致）", () => {
      const result = applyTopFrameState(BILINGUAL_RULE, {
        transOpen: "false",
        transOnly: "true",
      });

      expect(result).toEqual({
        ...BILINGUAL_RULE,
        transOpen: "false",
        transOnly: "true",
      });
    });

    test.each([
      ["數字", 1],
      ["布林值", true],
      ["其他字串", "yes"],
      ["繼承全域", "*"],
      ["物件", { value: "true" }],
      ["null", null],
    ])("transOnly 無效（%s）時只套用 transOpen", (_label, transOnly) => {
      const result = applyTopFrameState(BILINGUAL_RULE, {
        transOpen: "true",
        transOnly,
      });

      expect(result).toEqual({ ...BILINGUAL_RULE, transOpen: "true" });
    });
  });
});

describe("queryTopFrameState", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test("向背景頁詢問並只留下 transOpen", async () => {
    sendBgMsg.mockResolvedValue({
      transOpen: "true",
      setting: { apiKey: "sk-test-123" },
    });

    await expect(queryTopFrameState()).resolves.toEqual({ transOpen: "true" });
    expect(sendBgMsg).toHaveBeenCalledTimes(1);
    expect(sendBgMsg).toHaveBeenCalledWith(MSG_TRANS_TOP_STATE);
  });

  test("頂層的僅顯示譯文設定有效時一起留下，其他欄位照樣丟掉", async () => {
    sendBgMsg.mockResolvedValue({
      transOpen: "true",
      transOnly: "true",
      selector: "script",
      setting: { apiKey: "sk-test-123" },
    });

    const state = await queryTopFrameState();

    expect(state).toEqual({ transOpen: "true", transOnly: "true" });
    expect(Object.keys(state).sort()).toEqual(["transOnly", "transOpen"]);
  });

  test.each([1, true, "yes", "*", { value: "true" }, null])(
    "transOnly 無效（%p）時只留下 transOpen",
    async (transOnly) => {
      sendBgMsg.mockResolvedValue({ transOpen: "true", transOnly });

      await expect(queryTopFrameState()).resolves.toEqual({
        transOpen: "true",
      });
    }
  );

  test.each([null, undefined, {}, { transOpen: "*" }, { transOpen: true }])(
    "背景頁回覆 %p 時回傳 null",
    async (reply) => {
      sendBgMsg.mockResolvedValue(reply);

      await expect(queryTopFrameState()).resolves.toBeNull();
    }
  );

  test("背景頁回覆失敗時記錄並回傳 null", async () => {
    const err = new Error("Extension context invalidated.");
    sendBgMsg.mockRejectedValue(err);

    await expect(queryTopFrameState()).resolves.toBeNull();
    expect(kissLog).toHaveBeenCalledWith("query top frame state", err);
  });

  test("送不出訊息（同步丟錯）時回傳 null", async () => {
    sendBgMsg.mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined");
    });

    await expect(queryTopFrameState()).resolves.toBeNull();
    expect(kissLog).toHaveBeenCalled();
  });

  test("背景頁一直沒回覆時，約 1 秒後以 null 結束，不會卡住啟動", async () => {
    jest.useFakeTimers();
    sendBgMsg.mockReturnValue(never());

    let settled = false;
    const pending = queryTopFrameState().then((value) => {
      settled = true;
      return value;
    });

    jest.advanceTimersByTime(TOP_FRAME_STATE_TIMEOUT - 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    jest.advanceTimersByTime(1);
    await expect(pending).resolves.toBeNull();
    expect(TOP_FRAME_STATE_TIMEOUT).toBeLessThanOrEqual(1000);
  });

  test("先回覆時清掉計時器", async () => {
    jest.useFakeTimers();
    sendBgMsg.mockResolvedValue({ transOpen: "false" });

    await expect(queryTopFrameState()).resolves.toEqual({
      transOpen: "false",
    });
    expect(jest.getTimerCount()).toBe(0);
  });
});
