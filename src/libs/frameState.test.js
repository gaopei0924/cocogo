/**
 * 子 frame 啟動時沿用分頁目前的翻譯開關：
 * Kobo 閱讀器在翻頁時才建立下一章的 iframe，若只看 iframe 自己比對到的規則（預設不翻譯），
 * 按過 Alt+Q 之後新章節仍是原文，再按一次又會把各 frame 反向切換，彼此越差越遠。
 *
 * 頂層在翻譯時，「僅顯示譯文」（transOnly）也一起沿用。
 * 讀者啟動後在頂層改過的規則欄位（Popup 換了翻譯服務、語言、譯文樣式等，patch）也一起沿用，
 * 翻到新的一章才不會又變回儲存的設定；翻譯服務要這個 frame 的設定裡有、而且沒停用才沿用。
 * 背景頁的答案逾時後才到時，交給 onLate 補上（common.js 與 TranslatorManager）。
 *
 * 🔒 背景頁只回傳 {transOpen, transOnly?, patch?}，頂層 frame 回覆裡含 API 金鑰的設定不會轉給子 frame；
 *    patch 只留執行期白名單裡、型別正確的欄位。
 */
import { MSG_TRANS_TOP_STATE } from "../config";
import { sendBgMsg } from "./msg";
import { kissLog } from "./log";
import {
  TOP_FRAME_STATE_TIMEOUT,
  applyTopFrameState,
  pickUsableFramePatch,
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

// Kobo 讀到一半在 Popup 換了翻譯服務、語言或譯文樣式：已經載入的章節當下就換了，
// 之後才建立的章節也要跟著，同一本書前後才一致
describe("讀者在頂層改過的規則欄位（patch）", () => {
  const RULE = Object.freeze({
    pattern: "*",
    transOpen: "false",
    transOnly: "false",
    apiSlug: "OpenAI",
    fromLang: "auto",
    toLang: "zh-TW",
    textStyle: "none",
    selector: "p",
  });
  const SETTING = Object.freeze({
    transApis: [
      { apiSlug: "OpenAI", key: "sk-test-1" },
      { apiSlug: "DeepSeek", key: "sk-test-2" },
      { apiSlug: "Hidden", isDisabled: true },
    ],
  });

  test("沿用頂層改過的欄位，沒改過的欄位照 iframe 自己的規則", () => {
    const result = applyTopFrameState(
      RULE,
      {
        transOpen: "true",
        patch: { apiSlug: "DeepSeek", toLang: "ja", textStyle: "dash_box" },
      },
      SETTING
    );

    expect(result).toEqual({
      ...RULE,
      transOpen: "true",
      apiSlug: "DeepSeek",
      toLang: "ja",
      textStyle: "dash_box",
    });
    expect(RULE.apiSlug).toBe("OpenAI");
  });

  test("🔒 白名單外的欄位、型別不對的值都不會混進規則", () => {
    const result = applyTopFrameState(
      RULE,
      {
        transOpen: "true",
        patch: {
          selector: "script",
          injectJs: "alert(1)",
          injectCss: "body{display:none}",
          toLang: 42,
          textStyle: "x".repeat(201),
          autoScan: "yes",
          fromLang: "en",
        },
      },
      SETTING
    );

    expect(result).toEqual({ ...RULE, transOpen: "true", fromLang: "en" });
  });

  // transOnly 跟著翻譯開關另外沿用；isPlainText 只給純文字的頂層頁面用
  test("patch 裡的 transOnly 與 isPlainText 不沿用", () => {
    const result = applyTopFrameState(
      RULE,
      { transOpen: "true", patch: { transOnly: "true", isPlainText: true } },
      SETTING
    );

    expect(result).toEqual({ ...RULE, transOpen: "true" });
  });

  // 🔒 不認得的服務代號會讓翻譯器退回預設的 Google 翻譯，文字就送到讀者沒選的服務
  test.each([
    ["這個 frame 的設定裡沒有", "Unknown"],
    ["被停用（不顯示）", "Hidden"],
  ])("翻譯服務%s時不沿用，其他欄位照樣沿用", (_label, apiSlug) => {
    const result = applyTopFrameState(
      RULE,
      { transOpen: "true", patch: { apiSlug, toLang: "ja" } },
      SETTING
    );

    expect(result).toEqual({ ...RULE, transOpen: "true", toLang: "ja" });
  });

  test("沒有傳設定時不沿用翻譯服務", () => {
    const result = applyTopFrameState(RULE, {
      transOpen: "true",
      patch: { apiSlug: "DeepSeek" },
    });

    expect(result).toEqual({ ...RULE, transOpen: "true" });
  });

  test("頂層沒在翻譯時也沿用（之後打開才會和舊章節一致）", () => {
    const result = applyTopFrameState(
      RULE,
      { transOpen: "false", patch: { textStyle: "dash_box" } },
      SETTING
    );

    expect(result).toEqual({ ...RULE, textStyle: "dash_box" });
  });

  test("pickUsableFramePatch 回傳新物件，不改傳入的 patch", () => {
    const patch = { apiSlug: "Unknown", toLang: "ja" };

    expect(pickUsableFramePatch(patch, SETTING)).toEqual({ toLang: "ja" });
    expect(patch).toEqual({ apiSlug: "Unknown", toLang: "ja" });
    expect(pickUsableFramePatch(undefined, SETTING)).toEqual({});
    expect(pickUsableFramePatch({ apiSlug: "OpenAI" }, {})).toEqual({});
  });
});

// Popup「隱藏原文」底下的「滑鼠停留時顯示原文」：頂層打開之後才建立的章節也要打開，
// 否則讀者翻到下一章，滑鼠停在譯文上就看不到原文了
describe("滑鼠停留時顯示原文（transOnlyRevert）跟著頂層", () => {
  const RULE = Object.freeze({
    pattern: "*",
    transOpen: "false",
    transOnly: "false",
    transOnlyRevert: "false",
  });

  test("頂層打開過：新章節也打開，連同僅顯示譯文", () => {
    const result = applyTopFrameState(RULE, {
      transOpen: "true",
      transOnly: "true",
      patch: { transOnlyRevert: "true" },
    });

    expect(result).toEqual({
      ...RULE,
      transOpen: "true",
      transOnly: "true",
      transOnlyRevert: "true",
    });
  });

  test("頂層關掉過：新章節自己的規則打開著也跟著關", () => {
    const result = applyTopFrameState(
      { ...RULE, transOnlyRevert: "true" },
      { transOpen: "true", patch: { transOnlyRevert: "false" } }
    );

    expect(result.transOnlyRevert).toBe("false");
  });

  test.each([true, "yes", "*", 1])(
    '🔒 不是字串 "true"／"false" 的值（%p）不沿用',
    (value) => {
      const result = applyTopFrameState(RULE, {
        transOpen: "true",
        patch: { transOnlyRevert: value },
      });

      expect(result).toEqual({ ...RULE, transOpen: "true" });
    }
  );

  test("背景頁轉來的答案驗過再留下", async () => {
    sendBgMsg.mockResolvedValueOnce({
      transOpen: "true",
      transOnly: "true",
      patch: { transOnlyRevert: "true", transOnlyRevertDelay: "0" },
      setting: { transApis: [{ key: "sk-secret" }] },
    });

    await expect(queryTopFrameState()).resolves.toEqual({
      transOpen: "true",
      transOnly: "true",
      patch: { transOnlyRevert: "true" },
    });
  });
});

describe("queryTopFrameState", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test("頂層改過的規則欄位驗過一次再留下，驗完是空的就不帶", async () => {
    sendBgMsg.mockResolvedValue({
      transOpen: "true",
      patch: { toLang: "ja", selector: "script", transOnly: "true" },
    });
    await expect(queryTopFrameState()).resolves.toEqual({
      transOpen: "true",
      patch: { toLang: "ja" },
    });

    sendBgMsg.mockResolvedValue({
      transOpen: "true",
      patch: { selector: "script" },
    });
    const state = await queryTopFrameState();
    expect(state).toEqual({ transOpen: "true" });
    expect(Object.keys(state)).toEqual(["transOpen"]);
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

  // 背景程式剛被喚醒、電腦又忙的時候，答案常常只是晚到：照樣交給呼叫端補上
  describe("逾時之後才到的答案（onLate）", () => {
    const deferred = () => {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    const flush = async () => {
      for (let i = 0; i < 5; i += 1) {
        await Promise.resolve();
      }
    };

    test("逾時先回傳 null，答案晚到時驗過再通知一次", async () => {
      jest.useFakeTimers();
      const reply = deferred();
      sendBgMsg.mockReturnValue(reply.promise);
      const onLate = jest.fn();

      const pending = queryTopFrameState(undefined, { onLate });
      jest.advanceTimersByTime(TOP_FRAME_STATE_TIMEOUT);
      await expect(pending).resolves.toBeNull();
      expect(onLate).not.toHaveBeenCalled();

      reply.resolve({
        transOpen: "true",
        transOnly: "true",
        patch: { textStyle: "dash_box", selector: "script" },
        setting: { apiKey: "sk-test-123" },
      });
      await flush();

      expect(onLate).toHaveBeenCalledTimes(1);
      expect(onLate).toHaveBeenCalledWith({
        transOpen: "true",
        transOnly: "true",
        patch: { textStyle: "dash_box" },
      });
    });

    test("準時回答時不呼叫 onLate", async () => {
      sendBgMsg.mockResolvedValue({ transOpen: "true" });
      const onLate = jest.fn();

      await expect(queryTopFrameState(undefined, { onLate })).resolves.toEqual({
        transOpen: "true",
      });
      await flush();
      expect(onLate).not.toHaveBeenCalled();
    });

    test.each([
      ["回答 null（頂層沒有接收端）", (reply) => reply.resolve(null)],
      ["回答的格式不對", (reply) => reply.resolve({ transOpen: "*" })],
    ])("晚到的答案%s時不呼叫 onLate", async (_label, settle) => {
      jest.useFakeTimers();
      const reply = deferred();
      sendBgMsg.mockReturnValue(reply.promise);
      const onLate = jest.fn();

      const pending = queryTopFrameState(undefined, { onLate });
      jest.advanceTimersByTime(TOP_FRAME_STATE_TIMEOUT);
      await pending;
      settle(reply);
      await flush();

      expect(onLate).not.toHaveBeenCalled();
    });

    test("晚到的是錯誤時只記錄，不呼叫 onLate，也不會變成沒人處理的拒絕", async () => {
      jest.useFakeTimers();
      const reply = deferred();
      sendBgMsg.mockReturnValue(reply.promise);
      const onLate = jest.fn();
      const unhandled = jest.fn();
      process.on("unhandledRejection", unhandled);

      const pending = queryTopFrameState(undefined, { onLate });
      jest.advanceTimersByTime(TOP_FRAME_STATE_TIMEOUT);
      await pending;
      const err = new Error("Extension context invalidated.");
      reply.reject(err);
      await flush();
      process.off("unhandledRejection", unhandled);

      expect(onLate).not.toHaveBeenCalled();
      expect(kissLog).toHaveBeenCalledWith("late top frame state", err);
      expect(unhandled).not.toHaveBeenCalled();
    });

    test("沒有給 onLate 時，晚到的答案直接丟掉（和以前一樣）", async () => {
      jest.useFakeTimers();
      const reply = deferred();
      sendBgMsg.mockReturnValue(reply.promise);

      const pending = queryTopFrameState();
      jest.advanceTimersByTime(TOP_FRAME_STATE_TIMEOUT);
      await expect(pending).resolves.toBeNull();
      reply.resolve({ transOpen: "true" });
      await flush();
    });
  });
});
