/**
 * 批次裡有段落沒拿到譯文（模型漏段，補翻也沒補上）時，網頁上顯示的是白話的一句
 * 「這一段沒有收到譯文」，不是程式內部的英文訊息「No response for item at index 3」。
 * 靠具名的錯誤（MissingTranslationError）辨認，訊息原文只進紀錄。
 */
import { clearAllBatchQueue, getBatchQueue } from "./batchQueue";
import {
  MISSING_TRANSLATION_ERROR,
  createMissingTranslationError,
} from "./httpError";
import { formatPageErrorText } from "./pageErrorText";
import { I18N } from "../config";

describe("page text for a paragraph that got no translation", () => {
  const missing = () =>
    createMissingTranslationError("No response for item at index 3");

  test("zh_TW shows the plain hint instead of the internal message", () => {
    expect(formatPageErrorText(missing(), { uiLang: "zh_TW" })).toBe(
      "翻譯失敗\n這一段沒有收到譯文，請再試一次。"
    );
  });

  test.each(["zh", "en", "zh_TW", "ja", "ko"])(
    "%s has the hint and never the internal message",
    (uiLang) => {
      const text = formatPageErrorText(missing(), { uiLang });

      expect(text).toBe(
        `${I18N.page_error_generic[uiLang]}\n${I18N.page_error_hint_missing[uiLang]}`
      );
      expect(text).not.toMatch(/No response|index/);
    }
  );

  test("the other request-level messages use the same hint", () => {
    [
      "translate got empty response",
      "translate got an unexpected result",
    ].forEach((message) => {
      expect(
        formatPageErrorText(createMissingTranslationError(message), {
          uiLang: "zh_TW",
        })
      ).toBe("翻譯失敗\n這一段沒有收到譯文，請再試一次。");
    });
  });

  // 同樣的英文訊息，但不是具名的錯誤（例如舊版留下的）：照一般錯誤顯示，不亂套提示
  test("an ordinary error with the same message is not relabelled", () => {
    expect(
      formatPageErrorText(new Error("No response for item at index 3"), {
        uiLang: "zh_TW",
      })
    ).not.toContain("這一段沒有收到譯文");
  });

  test("zh_TW copy uses full-width punctuation", () => {
    expect(I18N.page_error_hint_missing.zh_TW).not.toMatch(/[:;,!?()]/);
  });
});

describe("batchQueue marks unanswered items with the named error", () => {
  const OPTIONS = { batchInterval: 10, batchSize: 5, batchLength: 1000 };

  afterEach(() => {
    clearAllBatchQueue();
  });

  test("an item the batch did not answer is rejected as MissingTranslationError", async () => {
    // 模擬批次只回了第一段
    const partialTask = async function* () {
      yield { id: 0, result: ["譯文一", "en"] };
    };
    const queue = getBatchQueue("missing-stream", partialTask, OPTIONS);

    const [first, second] = await Promise.allSettled([
      queue.addTask("one"),
      queue.addTask("two"),
    ]);

    expect(first).toEqual({ status: "fulfilled", value: ["譯文一", "en"] });
    expect(second.status).toBe("rejected");
    expect(second.reason.name).toBe(MISSING_TRANSLATION_ERROR);
    expect(second.reason.message).toBe("No response for item at index 1");
    expect(formatPageErrorText(second.reason, { uiLang: "zh_TW" })).toBe(
      "翻譯失敗\n這一段沒有收到譯文，請再試一次。"
    );
  });

  test("array results with a hole are rejected the same way", async () => {
    const holeTask = async () => [["譯文一", "en"], null];
    const queue = getBatchQueue("missing-array", holeTask, OPTIONS);

    const [, second] = await Promise.allSettled([
      queue.addTask("one"),
      queue.addTask("two"),
    ]);

    expect(second.status).toBe("rejected");
    expect(second.reason.name).toBe(MISSING_TRANSLATION_ERROR);
  });
});
